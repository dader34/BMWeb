/**
 * @file x86 instruction compiler: turns the bytes at an address into one JS
 * closure per instruction, grouped into straight-line blocks that end at
 * the first jump, call, return or hook. 32-bit protected-mode user code
 * only; anything else compiles to a closure that raises an X86Fault.
 */

if (typeof require === 'function' && typeof module !== 'undefined') {
  Object.assign(globalThis, require('./memory.js'), require('./cpu.js'));
}

/** Instructions per block at most. */
const X86_MAX_BLOCK = 64;

/** Selector values reported for `mov r/m, sreg` (es cs ss ds fs gs). */
const X86_SELECTORS = [0x23, 0x1b, 0x23, 0x23, 0x3b, 0x00];

/** Byte cursor over memory, with the prefixes seen. */
class X86Dec {
  constructor(mem, at) {
    this.mem = mem;
    this.start = at;
    this.p = at;
    this.os = 32;
    this.seg = -1;
    this.rep = 0;
    this.lock = false;
  }
  u8() {
    return this.mem.r8(this.p++);
  }
  s8() {
    return (this.u8() << 24) >> 24;
  }
  u16() {
    const v = this.mem.r16(this.p);
    this.p += 2;
    return v;
  }
  s32() {
    const v = this.mem.r32(this.p);
    this.p += 4;
    return v;
  }
  /** An immediate of the operand size. */
  imm(s) {
    return s === 32 ? this.s32() : s === 16 ? this.u16() : this.u8();
  }
  bytes() {
    return Array.from(
      this.mem.read(this.start, Math.min(this.p - this.start + 1, 15))
    );
  }
}

// ---- operand access ----------------------------------------------------------

/** @returns {(c: X86Cpu) => number} */
function x86RegGet(s, n) {
  if (s === 32) return (c) => c.r[n];
  if (s === 16) return (c) => c.r[n] & 0xffff;
  if (n < 4) return (c) => c.r[n] & 0xff;
  const m = n - 4;
  return (c) => (c.r[m] >> 8) & 0xff;
}

/** @returns {(c: X86Cpu, v: number) => void} */
function x86RegSet(s, n) {
  if (s === 32)
    return (c, v) => {
      c.r[n] = v;
    };
  if (s === 16)
    return (c, v) => {
      c.r[n] = (c.r[n] & ~0xffff) | (v & 0xffff);
    };
  if (n < 4)
    return (c, v) => {
      c.r[n] = (c.r[n] & ~0xff) | (v & 0xff);
    };
  const m = n - 4;
  return (c, v) => {
    c.r[m] = (c.r[m] & ~0xff00) | ((v & 0xff) << 8);
  };
}

function x86MemGet(s, ea) {
  if (s === 32) return (c) => c.mem.r32(ea(c));
  if (s === 16) return (c) => c.mem.r16(ea(c));
  return (c) => c.mem.r8(ea(c));
}

function x86MemSet(s, ea) {
  if (s === 32) return (c, v) => c.mem.w32(ea(c), v);
  if (s === 16) return (c, v) => c.mem.w16(ea(c), v);
  return (c, v) => c.mem.w8(ea(c), v);
}

/** Reader for the r/m operand of a decoded ModRM. */
function x86EGet(s, M) {
  return M.ea ? x86MemGet(s, M.ea) : x86RegGet(s, M.rm);
}

/** Writer for the r/m operand of a decoded ModRM. */
function x86ESet(s, M) {
  return M.ea ? x86MemSet(s, M.ea) : x86RegSet(s, M.rm);
}

/**
 * Read-modify-write of the r/m operand with the address computed once.
 * @param {number} s
 * @param {object} M
 * @param {(c: X86Cpu, old: number) => number} f - returns the new value
 */
function x86Rmw(s, M, f) {
  if (!M.ea) {
    const g = x86RegGet(s, M.rm);
    const st = x86RegSet(s, M.rm);
    return (c) => st(c, f(c, g(c)));
  }
  const ea = M.ea;
  if (s === 32)
    return (c) => {
      const a = ea(c);
      c.mem.w32(a, f(c, c.mem.r32(a)));
    };
  if (s === 16)
    return (c) => {
      const a = ea(c);
      c.mem.w16(a, f(c, c.mem.r16(a)));
    };
  return (c) => {
    const a = ea(c);
    c.mem.w8(a, f(c, c.mem.r8(a)));
  };
}

/** Effective-address closure; `segBase` reads the segment base from the cpu. */
function x86MakeEA(base, index, scale, disp, seg) {
  let f;
  if (base < 0 && index < 0) {
    const a = disp | 0;
    f = () => a;
  } else if (index < 0) {
    f = disp ? (c) => (c.r[base] + disp) | 0 : (c) => c.r[base];
  } else if (base < 0) {
    f = disp
      ? (c) => ((c.r[index] << scale) + disp) | 0
      : (c) => c.r[index] << scale;
  } else if (disp) {
    f = (c) => (c.r[base] + (c.r[index] << scale) + disp) | 0;
  } else {
    f = (c) => (c.r[base] + (c.r[index] << scale)) | 0;
  }
  return x86WithSeg(f, seg);
}

function x86WithSeg(f, seg) {
  if (seg === 4) return (c) => (f(c) + c.fsBase) | 0;
  if (seg === 5) return (c) => (f(c) + c.gsBase) | 0;
  return f;
}

/**
 * Decode a ModRM (and SIB/displacement).
 * @param {X86Dec} d
 * @returns {{mod: number, reg: number, rm: number, ea: Function|null, lea: Function|null}}
 */
function x86ModRM(d) {
  const m = d.u8();
  const mod = m >> 6;
  const reg = (m >> 3) & 7;
  const rm = m & 7;
  if (mod === 3) return { mod, reg, rm, ea: null, lea: null };
  let base = -1;
  let index = -1;
  let scale = 0;
  let disp = 0;
  if (rm === 4) {
    const sib = d.u8();
    scale = sib >> 6;
    index = (sib >> 3) & 7;
    base = sib & 7;
    if (index === 4) index = -1;
    if (base === 5 && mod === 0) {
      base = -1;
      disp = d.s32();
    }
  } else if (rm === 5 && mod === 0) {
    disp = d.s32();
  } else {
    base = rm;
  }
  if (mod === 1) disp = d.s8();
  else if (mod === 2) disp = d.s32();
  return {
    mod,
    reg,
    rm,
    ea: x86MakeEA(base, index, scale, disp, d.seg),
    lea: x86MakeEA(base, index, scale, disp, -1),
  };
}

// ---- arithmetic --------------------------------------------------------------

/** add or adc sbb and sub xor cmp, as (cpu, a, b, size) -> result. */
const X86_ALU = [
  (c, a, b, s) => {
    a = x86Norm(a, s);
    b = x86Norm(b, s);
    const r = x86Norm(a + b, s);
    c.lazy(LZ_ADD, a, b, r, s);
    return r;
  },
  (c, a, b, s) => {
    const r = x86Norm(a | b, s);
    c.lazyLogic(r, s);
    return r;
  },
  (c, a, b, s) => {
    a = x86Norm(a, s);
    b = x86Norm(b, s);
    const cf = c.cf();
    const r = x86Norm(a + b + cf, s);
    c.lazy(LZ_ADC, a, b, r, s);
    c.lc = cf;
    return r;
  },
  (c, a, b, s) => {
    a = x86Norm(a, s);
    b = x86Norm(b, s);
    const cf = c.cf();
    const r = x86Norm(a - b - cf, s);
    c.lazy(LZ_SBB, a, b, r, s);
    c.lc = cf;
    return r;
  },
  (c, a, b, s) => {
    const r = x86Norm(a & b, s);
    c.lazyLogic(r, s);
    return r;
  },
  (c, a, b, s) => {
    a = x86Norm(a, s);
    b = x86Norm(b, s);
    const r = x86Norm(a - b, s);
    c.lazy(LZ_SUB, a, b, r, s);
    return r;
  },
  (c, a, b, s) => {
    const r = x86Norm(a ^ b, s);
    c.lazyLogic(r, s);
    return r;
  },
  (c, a, b, s) => {
    a = x86Norm(a, s);
    b = x86Norm(b, s);
    c.lazy(LZ_SUB, a, b, x86Norm(a - b, s), s);
    return a;
  },
];

function x86Inc(c, v, s) {
  v = x86Norm(v, s);
  const r = x86Norm(v + 1, s);
  c.lazyIncDec(LZ_INC, v, r, s);
  return r;
}

function x86Dec(c, v, s) {
  v = x86Norm(v, s);
  const r = x86Norm(v - 1, s);
  c.lazyIncDec(LZ_DEC, v, r, s);
  return r;
}

/** An ALU op between the r/m operand and a value source. */
function x86AluE(op, s, M, src) {
  const f = X86_ALU[op];
  if (op === 7) {
    const g = x86EGet(s, M);
    return (c) => {
      f(c, g(c), src(c), s);
    };
  }
  return x86Rmw(s, M, (c, old) => f(c, old, src(c), s));
}

// ---- string instructions -----------------------------------------------------

function x86StringOp(kind, s, rep, seg) {
  const n = s >> 3;
  const rd = s === 32 ? 'r32' : s === 16 ? 'r16' : 'r8';
  const wr = s === 32 ? 'w32' : s === 16 ? 'w16' : 'w8';
  const acc = x86RegGet(s, EAX);
  const accSet = x86RegSet(s, EAX);
  const segOf =
    seg === 4 ? (c) => c.fsBase : seg === 5 ? (c) => c.gsBase : () => 0;
  switch (kind) {
    case 'movs':
      return (c) => {
        const m = c.mem;
        const step = n * c.dir;
        let si = c.r[ESI];
        let di = c.r[EDI];
        const sb = segOf(c);
        if (!rep) {
          m[wr](di, m[rd]((si + sb) | 0));
          c.r[ESI] = si + step;
          c.r[EDI] = di + step;
          return;
        }
        let cnt = c.r[ECX] >>> 0;
        if (!cnt) return;
        const total = cnt * n;
        const src = (si + sb) >>> 0;
        const dst = di >>> 0;
        if (c.dir > 0) {
          if (!(dst > src && dst < src + total)) m.move(dst, src, total);
          else
            for (let k = 0; k < total; k += n) m[wr](dst + k, m[rd](src + k));
        } else {
          const lowSrc = src - total + n;
          const lowDst = dst - total + n;
          if (lowDst >= lowSrc || lowDst + total <= lowSrc)
            m.move(lowDst, lowSrc, total);
          else
            for (let k = 0; k < total; k += n) m[wr](dst - k, m[rd](src - k));
        }
        c.r[ESI] = si + step * cnt;
        c.r[EDI] = di + step * cnt;
        c.r[ECX] = 0;
      };
    case 'stos':
      return (c) => {
        const m = c.mem;
        const step = n * c.dir;
        const v = acc(c);
        let di = c.r[EDI];
        if (!rep) {
          m[wr](di, v);
          c.r[EDI] = di + step;
          return;
        }
        const cnt = c.r[ECX] >>> 0;
        if (!cnt) return;
        const total = cnt * n;
        const b0 = v & 0xff;
        const same =
          n === 1 ||
          (n === 2 ? (v & 0xffff) === b0 * 0x101 : v >>> 0 === b0 * 0x1010101);
        if (same) m.fill(c.dir > 0 ? di : di - total + n, total, b0);
        else for (let k = 0; k < cnt; k++) m[wr](di + k * step, v);
        c.r[EDI] = di + step * cnt;
        c.r[ECX] = 0;
      };
    case 'lods':
      return (c) => {
        const step = n * c.dir;
        const sb = segOf(c);
        let cnt = rep ? c.r[ECX] >>> 0 : 1;
        if (!cnt) return;
        let si = c.r[ESI];
        while (cnt--) {
          accSet(c, c.mem[rd]((si + sb) | 0));
          si += step;
        }
        c.r[ESI] = si;
        if (rep) c.r[ECX] = 0;
      };
    case 'scas':
      return (c) => {
        const m = c.mem;
        const step = n * c.dir;
        const a = x86Norm(acc(c), s);
        let di = c.r[EDI];
        if (!rep) {
          X86_ALU[7](c, a, m[rd](di), s);
          c.r[EDI] = di + step;
          return;
        }
        let cnt = c.r[ECX] >>> 0;
        if (!cnt) return;
        let b;
        do {
          b = x86Norm(m[rd](di), s);
          di += step;
          cnt--;
        } while (cnt && (rep === 0xf3 ? a === b : a !== b));
        X86_ALU[7](c, a, b, s);
        c.r[EDI] = di;
        c.r[ECX] = cnt;
      };
    case 'cmps':
      return (c) => {
        const m = c.mem;
        const step = n * c.dir;
        const sb = segOf(c);
        let si = c.r[ESI];
        let di = c.r[EDI];
        if (!rep) {
          X86_ALU[7](c, m[rd]((si + sb) | 0), m[rd](di), s);
          c.r[ESI] = si + step;
          c.r[EDI] = di + step;
          return;
        }
        let cnt = c.r[ECX] >>> 0;
        if (!cnt) return;
        let a;
        let b;
        do {
          a = x86Norm(m[rd]((si + sb) | 0), s);
          b = x86Norm(m[rd](di), s);
          si += step;
          di += step;
          cnt--;
        } while (cnt && (rep === 0xf3 ? a === b : a !== b));
        X86_ALU[7](c, a, b, s);
        c.r[ESI] = si;
        c.r[EDI] = di;
        c.r[ECX] = cnt;
      };
  }
  return null;
}

// ---- helpers for faults ------------------------------------------------------

function x86Raise(kind, msg, d) {
  const eip = d.start;
  const bytes = d.bytes();
  return () => {
    throw new X86Fault(
      kind,
      `${msg} at 0x${eip.toString(16)} (${bytes.map((b) => b.toString(16).padStart(2, '0')).join(' ')})`,
      {
        eip,
        bytes,
      }
    );
  };
}

// ---- the decoder -------------------------------------------------------------

/**
 * Compile one instruction.
 * @param {X86Cpu} cpu
 * @param {number} addr
 * @returns {{fn: (c: X86Cpu) => void, len: number, flow: boolean}}
 */
function x86Decode(cpu, addr) {
  const d = new X86Dec(cpu.mem, addr);
  for (;;) {
    const b = d.mem.r8(d.p);
    if (b === 0x66) d.os = 16;
    else if (b === 0xf0) d.lock = true;
    else if (b === 0xf2 || b === 0xf3) d.rep = b;
    else if (b === 0x26 || b === 0x2e || b === 0x36 || b === 0x3e) d.seg = -1;
    else if (b === 0x64) d.seg = 4;
    else if (b === 0x65) d.seg = 5;
    else if (b === 0x67) {
      d.p++;
      return {
        fn: x86Raise('unsupported', '16-bit addressing', d),
        len: d.p - addr,
        flow: true,
      };
    } else break;
    d.p++;
    if (d.p - addr > 14)
      return {
        fn: x86Raise('invalid-opcode', 'too many prefixes', d),
        len: 1,
        flow: true,
      };
  }
  const op = d.u8();
  const r = x86Op(d, op);
  if (typeof r === 'function') return { fn: r, len: d.p - addr, flow: false };
  return { fn: r.fn, len: d.p - addr, flow: true };
}

/** A control-transfer result. */
function x86Flow(fn) {
  return { fn };
}

/**
 * @param {X86Dec} d
 * @param {number} op
 * @returns {Function|{fn: Function}} a closure, or {fn} when it changes eip
 */
function x86Op(d, op) {
  const os = d.os;
  // ALU block: 00-3F except the segment/BCD slots
  if (op < 0x40 && (op & 7) < 6) {
    const k = op >> 3;
    const f = X86_ALU[k];
    switch (op & 7) {
      case 0:
      case 1: {
        const s = op & 1 ? os : 8;
        const M = x86ModRM(d);
        return x86AluE(k, s, M, x86RegGet(s, M.reg));
      }
      case 2:
      case 3: {
        const s = op & 1 ? os : 8;
        const M = x86ModRM(d);
        const g = x86EGet(s, M);
        const rg = x86RegGet(s, M.reg);
        if (k === 7)
          return (c) => {
            f(c, rg(c), g(c), s);
          };
        const st = x86RegSet(s, M.reg);
        // xor/sub reg,reg is the zeroing idiom; it still sets flags
        return (c) => st(c, f(c, rg(c), g(c), s));
      }
      case 4: {
        const v = d.u8();
        const g = x86RegGet(8, EAX);
        if (k === 7)
          return (c) => {
            f(c, g(c), v, 8);
          };
        const st = x86RegSet(8, EAX);
        return (c) => st(c, f(c, g(c), v, 8));
      }
      case 5: {
        const v = d.imm(os);
        const g = x86RegGet(os, EAX);
        if (k === 7)
          return (c) => {
            f(c, g(c), v, os);
          };
        const st = x86RegSet(os, EAX);
        return (c) => st(c, f(c, g(c), v, os));
      }
    }
  }
  switch (op) {
    case 0x27:
    case 0x2f:
    case 0x37:
    case 0x3f:
      return x86Bcd(op);
    case 0x0f:
      return x86Op0F(d);
  }
  if (op >= 0x40 && op <= 0x47) {
    const n = op - 0x40;
    const g = x86RegGet(os, n);
    const st = x86RegSet(os, n);
    return (c) => st(c, x86Inc(c, g(c), os));
  }
  if (op >= 0x48 && op <= 0x4f) {
    const n = op - 0x48;
    const g = x86RegGet(os, n);
    const st = x86RegSet(os, n);
    return (c) => st(c, x86Dec(c, g(c), os));
  }
  if (op >= 0x50 && op <= 0x57) {
    const n = op - 0x50;
    if (os === 16) return (c) => c.push16(c.r[n] & 0xffff);
    return (c) => c.push(c.r[n]);
  }
  if (op >= 0x58 && op <= 0x5f) {
    const n = op - 0x58;
    if (os === 16) {
      const st = x86RegSet(16, n);
      return (c) => st(c, c.pop16());
    }
    return (c) => {
      const v = c.pop();
      c.r[n] = v;
    };
  }
  if (op >= 0x70 && op <= 0x7f) {
    const rel = d.s8();
    const next = d.p;
    const to = (next + rel) >>> 0;
    const cc = op & 15;
    return x86Flow((c) => {
      c.eip = c.cond(cc) ? to : next;
    });
  }
  if (op >= 0x91 && op <= 0x97) {
    const n = op - 0x90;
    const g = x86RegGet(os, n);
    const st = x86RegSet(os, n);
    const ga = x86RegGet(os, EAX);
    const sa = x86RegSet(os, EAX);
    return (c) => {
      const t = g(c);
      st(c, ga(c));
      sa(c, t);
    };
  }
  if (op >= 0xb0 && op <= 0xb7) {
    const v = d.u8();
    const st = x86RegSet(8, op - 0xb0);
    return (c) => st(c, v);
  }
  if (op >= 0xb8 && op <= 0xbf) {
    const v = d.imm(os);
    const st = x86RegSet(os, op - 0xb8);
    return (c) => st(c, v);
  }
  if (op >= 0xd8 && op <= 0xdf) return x86FpuOp(d, op);

  switch (op) {
    case 0x60:
      return (c) => {
        const sp = c.r[ESP];
        for (let n = 0; n < 8; n++) c.push(n === ESP ? sp : c.r[n]);
      };
    case 0x61:
      return (c) => {
        for (let n = 7; n >= 0; n--) {
          const v = c.pop();
          if (n !== ESP) c.r[n] = v;
        }
      };
    case 0x68: {
      const v = d.imm(os);
      if (os === 16) return (c) => c.push16(v);
      return (c) => c.push(v);
    }
    case 0x6a: {
      const v = d.s8();
      if (os === 16) return (c) => c.push16(v & 0xffff);
      return (c) => c.push(v);
    }
    case 0x69:
    case 0x6b: {
      const M = x86ModRM(d);
      const v = op === 0x69 ? d.imm(os) : d.s8();
      const g = x86EGet(os, M);
      const st = x86RegSet(os, M.reg);
      return (c) => st(c, c.imul2(g(c), v, os));
    }
    case 0x80:
    case 0x81:
    case 0x82:
    case 0x83: {
      const s = op & 1 ? os : 8;
      const M = x86ModRM(d);
      let v = op === 0x81 ? d.imm(os) : op === 0x83 ? d.s8() : d.u8();
      return x86AluE(M.reg, s, M, () => v);
    }
    case 0x84:
    case 0x85: {
      const s = op & 1 ? os : 8;
      const M = x86ModRM(d);
      const g = x86EGet(s, M);
      const rg = x86RegGet(s, M.reg);
      return (c) => {
        X86_ALU[4](c, g(c), rg(c), s);
      };
    }
    case 0x86:
    case 0x87: {
      const s = op & 1 ? os : 8;
      const M = x86ModRM(d);
      const rg = x86RegGet(s, M.reg);
      const rs = x86RegSet(s, M.reg);
      return x86Rmw(s, M, (c, old) => {
        const t = rg(c);
        rs(c, old);
        return t;
      });
    }
    case 0x88:
    case 0x89: {
      const s = op & 1 ? os : 8;
      const M = x86ModRM(d);
      const rg = x86RegGet(s, M.reg);
      if (!M.ea) {
        const st = x86RegSet(s, M.rm);
        return (c) => st(c, rg(c));
      }
      const ea = M.ea;
      if (s === 32) return (c) => c.mem.w32(ea(c), c.r[M.reg]);
      const st = x86MemSet(s, ea);
      return (c) => st(c, rg(c));
    }
    case 0x8a:
    case 0x8b: {
      const s = op & 1 ? os : 8;
      const M = x86ModRM(d);
      const g = x86EGet(s, M);
      if (s === 32) {
        const n = M.reg;
        if (M.ea) {
          const ea = M.ea;
          return (c) => {
            c.r[n] = c.mem.r32(ea(c));
          };
        }
        const m = M.rm;
        return (c) => {
          c.r[n] = c.r[m];
        };
      }
      const st = x86RegSet(s, M.reg);
      return (c) => st(c, g(c));
    }
    case 0x8c: {
      const M = x86ModRM(d);
      const v = X86_SELECTORS[M.reg] ?? 0;
      const st = M.ea ? x86MemSet(16, M.ea) : x86RegSet(32, M.rm);
      return (c) => st(c, v);
    }
    case 0x8d: {
      const M = x86ModRM(d);
      if (!M.lea)
        return x86Raise('invalid-opcode', 'lea with a register operand', d);
      const ea = M.lea;
      const st = x86RegSet(os, M.reg);
      return (c) => st(c, ea(c));
    }
    case 0x8e: {
      x86ModRM(d);
      return () => {};
    }
    case 0x8f: {
      const M = x86ModRM(d);
      if (!M.ea) {
        const st = x86RegSet(os, M.rm);
        return os === 16 ? (c) => st(c, c.pop16()) : (c) => st(c, c.pop());
      }
      const ea = M.ea;
      if (os === 16)
        return (c) => {
          const v = c.pop16();
          c.mem.w16(ea(c), v);
        };
      return (c) => {
        const v = c.pop();
        c.mem.w32(ea(c), v);
      };
    }
    case 0x90:
      return () => {};
    case 0x98:
      if (os === 16)
        return (c) =>
          (c.r[EAX] =
            (c.r[EAX] & ~0xffff) | (((c.r[EAX] << 24) >> 24) & 0xffff));
      return (c) => {
        c.r[EAX] = (c.r[EAX] << 16) >> 16;
      };
    case 0x99:
      if (os === 16)
        return (c) =>
          (c.r[EDX] = (c.r[EDX] & ~0xffff) | (c.r[EAX] & 0x8000 ? 0xffff : 0));
      return (c) => {
        c.r[EDX] = c.r[EAX] >> 31;
      };
    case 0x9b:
      return () => {};
    case 0x9c:
      if (os === 16) return (c) => c.push16(c.getFlags() & 0xffff);
      return (c) => c.push(c.getFlags() & 0x00fcffff);
    case 0x9d:
      if (os === 16) return (c) => c.setFlags(c.pop16(), F_ARITH | F_DF);
      return (c) => c.setFlags(c.pop(), F_ARITH | F_DF | 0x40000 | 0x200000);
    case 0x9e:
      return (c) =>
        c.setFlags((c.r[EAX] >> 8) & 0xff, F_CF | F_PF | F_AF | F_ZF | F_SF);
    case 0x9f:
      return (c) => {
        const f = c.getFlags() & 0xd5;
        c.r[EAX] = (c.r[EAX] & ~0xff00) | ((f | 2) << 8);
      };
    case 0xa0:
    case 0xa1:
    case 0xa2:
    case 0xa3: {
      const s = op & 1 ? os : 8;
      const at = d.s32();
      const ea = x86WithSeg(() => at, d.seg);
      if (op < 0xa2) {
        const g = x86MemGet(s, ea);
        const st = x86RegSet(s, EAX);
        return (c) => st(c, g(c));
      }
      const st = x86MemSet(s, ea);
      const g = x86RegGet(s, EAX);
      return (c) => st(c, g(c));
    }
    case 0xa4:
    case 0xa5:
      return x86StringOp('movs', op & 1 ? os : 8, d.rep, d.seg);
    case 0xa6:
    case 0xa7:
      return x86StringOp('cmps', op & 1 ? os : 8, d.rep, d.seg);
    case 0xa8:
    case 0xa9: {
      const s = op & 1 ? os : 8;
      const v = d.imm(s);
      const g = x86RegGet(s, EAX);
      return (c) => {
        X86_ALU[4](c, g(c), v, s);
      };
    }
    case 0xaa:
    case 0xab:
      return x86StringOp('stos', op & 1 ? os : 8, d.rep, -1);
    case 0xac:
    case 0xad:
      return x86StringOp('lods', op & 1 ? os : 8, d.rep, d.seg);
    case 0xae:
    case 0xaf:
      return x86StringOp('scas', op & 1 ? os : 8, d.rep, -1);
    case 0xc0:
    case 0xc1:
    case 0xd0:
    case 0xd1:
    case 0xd2:
    case 0xd3: {
      const s = op & 1 ? os : 8;
      const M = x86ModRM(d);
      const kind = M.reg;
      if (op <= 0xc1) {
        const n = d.u8();
        return x86Rmw(s, M, (c, v) => c.shift(kind, v, n, s));
      }
      if (op <= 0xd1) return x86Rmw(s, M, (c, v) => c.shift(kind, v, 1, s));
      return x86Rmw(s, M, (c, v) => c.shift(kind, v, c.r[ECX] & 0xff, s));
    }
    case 0xc2: {
      const n = d.u16();
      return x86Flow((c) => c.ret(n));
    }
    case 0xc3:
      return x86Flow((c) => c.ret(0));
    case 0xc6:
    case 0xc7: {
      const s = op & 1 ? os : 8;
      const M = x86ModRM(d);
      const v = d.imm(s);
      const st = x86ESet(s, M);
      return (c) => st(c, v);
    }
    case 0xc8: {
      const size = d.u16();
      const level = d.u8() & 31;
      return (c) => {
        c.push(c.r[EBP]);
        const frame = c.r[ESP];
        if (level > 0) {
          let bp = c.r[EBP];
          for (let k = 1; k < level; k++) {
            bp = (bp - 4) | 0;
            c.push(c.mem.r32(bp));
          }
          c.push(frame);
        }
        c.r[EBP] = frame;
        c.r[ESP] = (c.r[ESP] - size) | 0;
      };
    }
    case 0xc9:
      return (c) => {
        c.r[ESP] = c.r[EBP];
        c.r[EBP] = c.pop();
      };
    case 0xcc:
      return x86Raise('breakpoint', 'int3', d);
    case 0xcd: {
      const n = d.u8();
      return x86Raise('privileged', `int 0x${n.toString(16)}`, d);
    }
    case 0xd4: {
      const base = d.u8();
      return (c) => {
        if (!base) throw new X86Fault('divide', 'aam 0');
        const al = c.r[EAX] & 0xff;
        const v = ((((al / base) | 0) & 0xff) << 8) | (al % base);
        c.r[EAX] = (c.r[EAX] & ~0xffff) | v;
        c.setResult(v & 0xff, 8, 0, 0);
      };
    }
    case 0xd5: {
      const base = d.u8();
      return (c) => {
        const ax = c.r[EAX];
        const v = ((ax & 0xff) + ((ax >> 8) & 0xff) * base) & 0xff;
        c.r[EAX] = (ax & ~0xffff) | v;
        c.setResult(v, 8, 0, 0);
      };
    }
    case 0xd6:
      return (c) => {
        c.r[EAX] = (c.r[EAX] & ~0xff) | (c.cf() ? 0xff : 0);
      };
    case 0xd7: {
      const ea = x86WithSeg((c) => (c.r[EBX] + (c.r[EAX] & 0xff)) | 0, d.seg);
      return (c) => {
        c.r[EAX] = (c.r[EAX] & ~0xff) | c.mem.r8(ea(c));
      };
    }
    case 0xe0:
    case 0xe1:
    case 0xe2:
    case 0xe3: {
      const rel = d.s8();
      const next = d.p;
      const to = (next + rel) >>> 0;
      if (op === 0xe3)
        return x86Flow((c) => (c.eip = c.r[ECX] === 0 ? to : next));
      return x86Flow((c) => {
        const n = (c.r[ECX] = (c.r[ECX] - 1) | 0);
        const go =
          n !== 0 &&
          (op === 0xe2 || (op === 0xe1 ? c.zf() === 1 : c.zf() === 0));
        c.eip = go ? to : next;
      });
    }
    case 0xe8: {
      const rel = d.s32();
      const next = d.p;
      const to = (next + rel) >>> 0;
      return x86Flow((c) => {
        c.push(next);
        c.eip = to;
      });
    }
    case 0xe9: {
      const rel = d.s32();
      const to = (d.p + rel) >>> 0;
      return x86Flow((c) => (c.eip = to));
    }
    case 0xeb: {
      const rel = d.s8();
      const to = (d.p + rel) >>> 0;
      return x86Flow((c) => (c.eip = to));
    }
    case 0xf4:
      return x86Raise('privileged', 'hlt', d);
    case 0xf5:
      return (c) => c.setCF(!c.cf());
    case 0xf6:
    case 0xf7: {
      const s = op & 1 ? os : 8;
      const M = x86ModRM(d);
      const g = x86EGet(s, M);
      switch (M.reg) {
        case 0:
        case 1: {
          const v = d.imm(s);
          return (c) => {
            X86_ALU[4](c, g(c), v, s);
          };
        }
        case 2:
          return x86Rmw(s, M, (c, v) => x86Norm(~v, s));
        case 3:
          return x86Rmw(s, M, (c, v) => X86_ALU[5](c, 0, v, s));
        case 4:
          return (c) => c.mul1(false, g(c), s);
        case 5:
          return (c) => c.mul1(true, g(c), s);
        case 6:
          return (c) => c.div1(false, g(c), s);
        default:
          return (c) => c.div1(true, g(c), s);
      }
    }
    case 0xf8:
      return (c) => c.setCF(0);
    case 0xf9:
      return (c) => c.setCF(1);
    case 0xfa:
    case 0xfb:
      return x86Raise('privileged', op === 0xfa ? 'cli' : 'sti', d);
    case 0xfc:
      return (c) => {
        c.dir = 1;
      };
    case 0xfd:
      return (c) => {
        c.dir = -1;
      };
    case 0xfe:
    case 0xff: {
      const s = op & 1 ? os : 8;
      const M = x86ModRM(d);
      switch (M.reg) {
        case 0:
          return x86Rmw(s, M, (c, v) => x86Inc(c, v, s));
        case 1:
          return x86Rmw(s, M, (c, v) => x86Dec(c, v, s));
      }
      if (op === 0xfe)
        return x86Raise('invalid-opcode', 'undefined 0xfe form', d);
      const g = x86EGet(32, M);
      const next = d.p;
      switch (M.reg) {
        case 2:
          return x86Flow((c) => {
            const to = g(c) >>> 0;
            c.push(next);
            c.eip = to;
          });
        case 4:
          return x86Flow((c) => (c.eip = g(c) >>> 0));
        case 6: {
          if (os === 16) {
            const g16 = x86EGet(16, M);
            return (c) => c.push16(g16(c));
          }
          return (c) => c.push(g(c));
        }
        default:
          return x86Raise('unsupported', 'far call/jmp', d);
      }
    }
  }
  return x86Raise('invalid-opcode', `opcode 0x${op.toString(16)}`, d);
}

/** daa das aaa aas. */
function x86Bcd(op) {
  return (c) => {
    let al = c.r[EAX] & 0xff;
    let cf = c.cf();
    let af = c.af();
    if (op === 0x27 || op === 0x2f) {
      const old = al;
      const oldCf = cf;
      cf = 0;
      if ((al & 0xf) > 9 || af) {
        al = op === 0x27 ? al + 6 : al - 6;
        cf = oldCf | (op === 0x27 ? (al > 0xff ? 1 : 0) : al < 0 ? 1 : 0);
        al &= 0xff;
        af = 1;
      } else af = 0;
      if (old > 0x99 || oldCf) {
        al = (op === 0x27 ? al + 0x60 : al - 0x60) & 0xff;
        cf = 1;
      }
      c.r[EAX] = (c.r[EAX] & ~0xff) | al;
      c.setResult(al, 8, cf, 0, af);
      return;
    }
    let ax = c.r[EAX] & 0xffff;
    if ((al & 0xf) > 9 || af) {
      ax = op === 0x37 ? ax + 0x106 : ax - 0x106;
      af = cf = 1;
    } else af = cf = 0;
    ax = (ax & 0xff00) | (ax & 0x0f);
    c.r[EAX] = (c.r[EAX] & ~0xffff) | (ax & 0xffff);
    c.setResult(ax & 0xff, 8, cf, 0, af);
  };
}

/** Bit test family on an r/m operand. op: 0 bt 1 bts 2 btr 3 btc. */
function x86BitOp(d, M, s, kind, offset, fromReg) {
  const mask = s - 1;
  if (!M.ea) {
    const g = x86RegGet(s, M.rm);
    const st = x86RegSet(s, M.rm);
    return (c) => {
      const v = g(c);
      const bit = offset(c) & mask;
      c.setCF((v >>> bit) & 1);
      if (kind === 1) st(c, v | (1 << bit));
      else if (kind === 2) st(c, v & ~(1 << bit));
      else if (kind === 3) st(c, v ^ (1 << bit));
    };
  }
  const ea = M.ea;
  const n = s >> 3;
  const rd = s === 32 ? 'r32' : 'r16';
  const wr = s === 32 ? 'w32' : 'w16';
  return (c) => {
    let off = offset(c);
    let a = ea(c);
    if (fromReg) {
      const so = s === 32 ? off | 0 : (off << 16) >> 16;
      a = (a + n * Math.floor(so / s)) | 0;
      off = ((so % s) + s) % s;
    } else off &= mask;
    const v = c.mem[rd](a);
    c.setCF((v >>> off) & 1);
    if (kind === 1) c.mem[wr](a, v | (1 << off));
    else if (kind === 2) c.mem[wr](a, v & ~(1 << off));
    else if (kind === 3) c.mem[wr](a, v ^ (1 << off));
  };
}

/** cmpxchg8b: swap edx:eax with ecx:ebx in memory when equal; only ZF changes. */
function x86CmpXchg8b(ea) {
  return (c) => {
    const a = ea(c);
    const lo = c.mem.r32(a);
    const hi = c.mem.r32(a + 4);
    const equal = lo === c.r[EAX] && hi === c.r[EDX];
    if (equal) {
      c.mem.w32(a, c.r[EBX]);
      c.mem.w32(a + 4, c.r[ECX]);
    } else {
      c.r[EAX] = lo;
      c.r[EDX] = hi;
    }
    c.setFlags(equal ? F_ZF : 0, F_ZF);
  };
}

/** Two-byte opcodes (0x0F xx). */
function x86Op0F(d) {
  const op = d.u8();
  const os = d.os;
  if (op >= 0x80 && op <= 0x8f) {
    const rel = os === 16 ? (d.u16() << 16) >> 16 : d.s32();
    const next = d.p;
    const to = (next + rel) >>> 0;
    const cc = op & 15;
    return x86Flow((c) => {
      c.eip = c.cond(cc) ? to : next;
    });
  }
  if (op >= 0x90 && op <= 0x9f) {
    const M = x86ModRM(d);
    const st = x86ESet(8, M);
    const cc = op & 15;
    return (c) => st(c, c.cond(cc) ? 1 : 0);
  }
  if (op >= 0x40 && op <= 0x4f) {
    const M = x86ModRM(d);
    const g = x86EGet(os, M);
    const st = x86RegSet(os, M.reg);
    const cc = op & 15;
    return (c) => {
      const v = g(c);
      if (c.cond(cc)) st(c, v);
    };
  }
  if (op >= 0xc8 && op <= 0xcf) {
    const n = op - 0xc8;
    return (c) => {
      const v = c.r[n];
      c.r[n] =
        ((v & 0xff) << 24) |
        ((v & 0xff00) << 8) |
        ((v >>> 8) & 0xff00) |
        (v >>> 24);
    };
  }
  switch (op) {
    case 0x0b:
      return x86Raise('invalid-opcode', 'ud2', d);
    case 0x0d:
    case 0x18:
    case 0x19:
    case 0x1a:
    case 0x1b:
    case 0x1c:
    case 0x1d:
    case 0x1e:
    case 0x1f:
      x86ModRM(d);
      return () => {};
    case 0x31:
      return (c) => {
        const t = c.tscBase + c.steps * 4;
        c.r[EAX] = t % 4294967296;
        c.r[EDX] = Math.floor(t / 4294967296);
      };
    case 0xa2:
      return (c) => {
        const leaf = c.r[EAX];
        if (leaf === 0) {
          c.r[EAX] = 1;
          c.r[EBX] = 0x756e6547;
          c.r[EDX] = 0x49656e69;
          c.r[ECX] = 0x6c65746e;
        } else if (leaf === 1) {
          // FPU, TSC, CX8 and CMOV only, so the program keeps to x87 code paths
          c.r[EAX] = 0x633;
          c.r[EBX] = 0;
          c.r[ECX] = 0;
          c.r[EDX] = 0x1 | 0x10 | 0x100 | 0x8000;
        } else {
          c.r[EAX] = c.r[EBX] = c.r[ECX] = c.r[EDX] = 0;
        }
      };
    case 0xa3:
    case 0xab:
    case 0xb3:
    case 0xbb: {
      const M = x86ModRM(d);
      const rg = x86RegGet(os, M.reg);
      const kind = { 0xa3: 0, 0xab: 1, 0xb3: 2, 0xbb: 3 }[op];
      return x86BitOp(d, M, os, kind, rg, true);
    }
    case 0xba: {
      const M = x86ModRM(d);
      const n = d.u8();
      if (M.reg < 4)
        return x86Raise('invalid-opcode', 'undefined 0f ba form', d);
      return x86BitOp(d, M, os, M.reg - 4, () => n, false);
    }
    case 0xa4:
    case 0xa5:
    case 0xac:
    case 0xad: {
      const M = x86ModRM(d);
      const left = op < 0xa8;
      const rg = x86RegGet(os, M.reg);
      if (op & 1)
        return x86Rmw(os, M, (c, v) =>
          c.shiftDouble(left, v, rg(c), c.r[ECX] & 0xff, os)
        );
      const n = d.u8();
      return x86Rmw(os, M, (c, v) => c.shiftDouble(left, v, rg(c), n, os));
    }
    case 0xaf: {
      const M = x86ModRM(d);
      const g = x86EGet(os, M);
      const rg = x86RegGet(os, M.reg);
      const st = x86RegSet(os, M.reg);
      return (c) => st(c, c.imul2(rg(c), g(c), os));
    }
    case 0xb0:
    case 0xb1: {
      const s = op & 1 ? os : 8;
      const M = x86ModRM(d);
      const rg = x86RegGet(s, M.reg);
      const ga = x86RegGet(s, EAX);
      const sa = x86RegSet(s, EAX);
      return x86Rmw(s, M, (c, v) => {
        const acc = ga(c);
        X86_ALU[7](c, acc, v, s);
        if (x86Norm(acc, s) === x86Norm(v, s)) return rg(c);
        sa(c, v);
        return v;
      });
    }
    case 0xb6:
    case 0xb7:
    case 0xbe:
    case 0xbf: {
      const M = x86ModRM(d);
      const from = op & 1 ? 16 : 8;
      const g = x86EGet(from, M);
      const st = x86RegSet(os, M.reg);
      if (op >= 0xbe) return (c) => st(c, x86Sx(g(c), from));
      return (c) => st(c, g(c));
    }
    case 0xbc:
    case 0xbd: {
      const M = x86ModRM(d);
      const g = x86EGet(os, M);
      const st = x86RegSet(os, M.reg);
      const fwd = op === 0xbc;
      return (c) => {
        const v = x86Norm(g(c), os);
        const f = c.getFlags();
        if (!v) {
          c.setFlags(f | F_ZF, F_ZF);
          return;
        }
        c.setFlags(f & ~F_ZF, F_ZF);
        st(c, fwd ? 31 - Math.clz32(v & -v) : 31 - Math.clz32(v));
      };
    }
    case 0xc0:
    case 0xc1: {
      const s = op & 1 ? os : 8;
      const M = x86ModRM(d);
      const rg = x86RegGet(s, M.reg);
      const rs = x86RegSet(s, M.reg);
      return x86Rmw(s, M, (c, v) => {
        const sum = X86_ALU[0](c, v, rg(c), s);
        rs(c, v);
        return sum;
      });
    }
    case 0xc7: {
      const M = x86ModRM(d);
      if (M.reg !== 1 || !M.ea)
        return x86Raise('invalid-opcode', 'undefined 0f c7 form', d);
      return x86CmpXchg8b(M.ea);
    }
  }
  return x86Raise('invalid-opcode', `opcode 0x0f 0x${op.toString(16)}`, d);
}

/**
 * Compile a straight-line block starting at an address.
 * @param {X86Cpu} cpu
 * @param {number} start
 */
function x86CompileBlock(cpu, start) {
  const fns = [];
  const addrs = [];
  let at = start;
  let flow = false;
  const hook = cpu.hooks.get(start);
  if (hook)
    return { start, end: start + 1, fns: [hook], addrs: [start], flow: true };
  const max = Math.min(cpu.maxBlock, X86_MAX_BLOCK);
  while (fns.length < max) {
    if (fns.length && cpu.hooks.has(at)) break;
    if (at === cpu.stopAt) break;
    const ins = x86Decode(cpu, at);
    fns.push(ins.fn);
    addrs.push(at);
    at += ins.len;
    if (ins.flow) {
      flow = true;
      break;
    }
  }
  return { start, end: at, fns, addrs, flow };
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = {
    X86Dec,
    x86Decode,
    x86CompileBlock,
    x86ModRM,
    x86RegGet,
    x86RegSet,
    x86EGet,
    x86ESet,
    x86MemGet,
    x86MemSet,
    x86Rmw,
    x86Raise,
    x86Flow,
    X86_ALU,
  };
