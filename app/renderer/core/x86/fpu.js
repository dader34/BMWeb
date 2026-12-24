/**
 * @file x87 floating-point unit for the x86 engine. Registers hold exact
 * 80-bit values (f80.js); add, subtract, multiply, divide, square root,
 * conversions and rounding are bit-exact. Sine, cosine, tangent,
 * arctangent, logarithms and 2^x go through doubles.
 */

if (typeof require === 'function' && typeof module !== 'undefined') {
  Object.assign(
    globalThis,
    require('./memory.js'),
    require('./cpu.js'),
    require('./f80.js')
  );
}

/** Status word condition bits. */
const FPU_C0 = 0x100;
const FPU_C1 = 0x200;
const FPU_C2 = 0x400;
const FPU_C3 = 0x4000;
const FPU_CC = FPU_C0 | FPU_C1 | FPU_C2 | FPU_C3;
/** Stack fault. */
const FPU_SF = 0x40;
/** Exponent of 2^63, from which sine, cosine and tangent take no operand. */
const FPU_TRIG_EXP = 0x3fff + 63;

class X86Fpu {
  /** @param {X86Cpu} cpu */
  constructor(cpu) {
    this.cpu = cpu;
    /** physical registers @type {{s: number, e: number, m: bigint}[]} */
    this.st = new Array(8).fill(FX_ZERO);
    this.empty = new Uint8Array(8).fill(1);
    this.top = 0;
    this.cw = 0x037f;
    this.sw = 0;
  }

  reset() {
    this.st.fill(FX_ZERO);
    this.empty.fill(1);
    this.top = 0;
    this.cw = 0x037f;
    this.sw = 0;
  }

  /** Rounding mode. */
  get rc() {
    return (this.cw >> 10) & 3;
  }

  /** Arithmetic in the control word's precision and rounding. */
  math() {
    return new FxMath(FMT_PC[(this.cw >> 8) & 3], this.rc);
  }

  /** Record exception flags; raise the unmasked ones. */
  flag(flags, what) {
    if (!flags) return;
    this.sw |= flags & 0x3f;
    const unmasked = flags & ~this.cw & 0x3f;
    if (unmasked) {
      this.sw |= 0x8080;
      const names = {
        1: 'invalid operation',
        2: 'denormal operand',
        4: 'division by zero',
        8: 'overflow',
        16: 'underflow',
        32: 'inexact result',
      };
      const bit = unmasked & -unmasked;
      throw new X86Fault('x87', `x87 ${names[bit]} in ${what}`);
    }
  }

  /** Take a {r, flags, up} result: flags, C1 for round-up. */
  result(res, what) {
    this.sw = (this.sw & ~FPU_C1) | (res.up ? FPU_C1 : 0);
    this.flag(res.flags, what);
    return res.r;
  }

  get(i) {
    const p = (this.top + i) & 7;
    if (this.empty[p]) {
      this.sw = (this.sw | FPU_SF) & ~FPU_C1;
      this.flag(FX_IE, 'a read of an empty register');
      return FX_INDEFINITE;
    }
    return this.st[p];
  }

  set(i, v) {
    const p = (this.top + i) & 7;
    this.st[p] = v;
    this.empty[p] = 0;
  }

  push(v) {
    const p = (this.top - 1) & 7;
    if (!this.empty[p]) {
      this.sw |= FPU_SF | FPU_C1;
      this.flag(FX_IE, 'a push onto a full stack');
      v = FX_INDEFINITE;
    }
    this.top = p;
    this.st[p] = v;
    this.empty[p] = 0;
  }

  pop() {
    this.empty[this.top] = 1;
    this.top = (this.top + 1) & 7;
  }

  /** Status word with TOP filled in. */
  status() {
    return (this.sw & ~0x3800) | (this.top << 11);
  }

  /** Two-operand arithmetic. k: 0 add 1 mul 4 sub 5 subr 6 div 7 divr. */
  arith(k, x, y) {
    const m = this.math();
    let res;
    switch (k) {
      case 0:
        res = m.add(x, y, false);
        break;
      case 1:
        res = m.mul(x, y);
        break;
      case 4:
        res = m.add(x, y, true);
        break;
      case 5:
        res = m.add(y, x, true);
        break;
      case 6:
        res = m.div(x, y);
        break;
      default:
        res = m.div(y, x);
        break;
    }
    return this.result(
      res,
      ['fadd', 'fmul', '', '', 'fsub', 'fsubr', 'fdiv', 'fdivr'][k]
    );
  }

  /** Set C3/C2/C0 from comparing x with y; `quiet` raises only on signaling NaNs. */
  compare(x, y, quiet) {
    this.sw &= ~FPU_CC;
    const c = fxCompare(x, y);
    if (Number.isNaN(c)) {
      this.sw |= FPU_C3 | FPU_C2 | FPU_C0;
      if (!quiet || fxIsSignaling(x) || fxIsSignaling(y))
        this.flag(FX_IE, 'a compare with NaN');
    } else if (c < 0) this.sw |= FPU_C0;
    else if (c === 0) this.sw |= FPU_C3;
  }

  /** Set ZF/PF/CF from comparing x with y (fcomi/fucomi). */
  compareFlags(x, y, quiet) {
    const c = fxCompare(x, y);
    let f = 0;
    if (Number.isNaN(c)) {
      f = F_ZF | F_PF | F_CF;
      if (!quiet || fxIsSignaling(x) || fxIsSignaling(y))
        this.flag(FX_IE, 'a compare with NaN');
    } else if (c < 0) f = F_CF;
    else if (c === 0) f = F_ZF;
    this.cpu.setFlags(f, F_ARITH);
    this.sw &= ~FPU_C1;
  }

  // ---- memory formats ----------------------------------------------------------

  loadBytes(a, n) {
    const m = this.cpu.mem;
    const b = new Uint8Array(n);
    for (let i = 0; i < n; i++) b[i] = m.r8(a + i);
    return b;
  }

  storeBytes(a, b) {
    const m = this.cpu.mem;
    for (let i = 0; i < b.length; i++) m.w8(a + i, b[i]);
  }

  /** Read a memory operand as an exact value. kind: f32 f64 f80 i16 i32 i64 bcd. */
  load(kind, a) {
    const m = this.cpu.mem;
    let v;
    switch (kind) {
      case 'f32':
        v = fxFromSingleBits(m.r32(a) >>> 0);
        break;
      case 'f64':
        v = fxFromDoubleBits(m.r32(a + 4) >>> 0, m.r32(a) >>> 0);
        break;
      case 'f80':
        return fxFromBytes(this.loadBytes(a, 10));
      case 'i16':
        return fxFromBigInt(BigInt((m.r16(a) << 16) >> 16));
      case 'i32':
        return fxFromBigInt(BigInt(m.r32(a)));
      case 'i64':
        return fxFromBigInt(
          (BigInt(m.r32(a + 4)) << 32n) | BigInt(m.r32(a) >>> 0)
        );
      default: {
        const b = this.loadBytes(a, 10);
        let n = 0n;
        for (let i = 8; i >= 0; i--)
          n = n * 100n + BigInt((b[i] >> 4) * 10 + (b[i] & 0xf));
        if (n === 0n) return fx(b[9] >> 7, 0, 0n);
        return fxFromBigInt(b[9] & 0x80 ? -n : n);
      }
    }
    if (fxIsSignaling(v)) {
      this.flag(FX_IE, 'a load of a signaling NaN');
      v = fx(v.s, v.e, v.m | (1n << 62n));
    } else if (v.e === 0 && v.m !== 0n) this.flag(FX_DE, 'a denormal load');
    return v;
  }

  /** Write a value to memory in a format, rounding by the control word. */
  store(kind, a, v) {
    const m = this.cpu.mem;
    switch (kind) {
      case 'f32': {
        const r = fxToSingleBits(v, this.rc);
        this.flag(r.flags, 'fst m32');
        m.w32(a, r.v | 0);
        return;
      }
      case 'f64': {
        const r = fxToDoubleBits(v, this.rc);
        this.flag(r.flags, 'fst m64');
        m.w32(a, r.lo | 0);
        m.w32(a + 4, r.hi | 0);
        return;
      }
      case 'f80':
        this.storeBytes(a, fxToBytes(v));
        return;
      case 'i16':
      case 'i32':
      case 'i64':
        return this.storeInt(kind, a, v, this.rc);
      default: {
        const b = new Uint8Array(10);
        let ok = !fxIsNaN(v) && !fxIsInf(v);
        let n = 0n;
        if (ok) {
          const r = fxToBigInt(v, this.rc);
          n = r.v < 0n ? -r.v : r.v;
          ok = n < 10n ** 18n;
          if (ok) this.flag(r.flags, 'fbstp');
        }
        if (!ok) {
          this.flag(FX_IE, 'fbstp out of range');
          b.set([0, 0, 0, 0, 0, 0, 0, 0xc0, 0xff, 0xff]);
        } else {
          for (let i = 0; i < 9; i++) {
            const lo = Number(n % 10n);
            n /= 10n;
            const hi = Number(n % 10n);
            n /= 10n;
            b[i] = (hi << 4) | lo;
          }
          b[9] = v.s ? 0x80 : 0;
        }
        this.storeBytes(a, b);
      }
    }
  }

  /** Integer store with a rounding mode; out of range stores the integer indefinite. */
  storeInt(kind, a, v, rc) {
    const m = this.cpu.mem;
    const bits = kind === 'i16' ? 16n : kind === 'i32' ? 32n : 64n;
    const lim = 1n << (bits - 1n);
    let n = null;
    if (!fxIsNaN(v) && !fxIsInf(v)) {
      const r = fxToBigInt(v, rc);
      if (r.v >= -lim && r.v < lim) {
        n = r.v;
        this.flag(r.flags, 'fist');
      }
    }
    if (n === null) {
      this.flag(FX_IE, 'fist out of range');
      n = -lim;
    }
    const u = BigInt.asUintN(Number(bits), n);
    if (kind === 'i16') m.w16(a, Number(u));
    else if (kind === 'i32') m.w32(a, Number(u) | 0);
    else {
      m.w32(a, Number(u & 0xffffffffn) | 0);
      m.w32(a + 4, Number(u >> 32n) | 0);
    }
  }

  // ---- environment ---------------------------------------------------------------

  tagWord() {
    let t = 0;
    for (let p = 0; p < 8; p++) {
      let tag;
      const v = this.st[p];
      if (this.empty[p]) tag = 3;
      else if (fxIsZero(v)) tag = 1;
      else if (v.e === 0x7fff || v.e === 0 || !(v.m & INT_BIT)) tag = 2;
      else tag = 0;
      t |= tag << (2 * p);
    }
    return t;
  }

  storeEnv(a) {
    const m = this.cpu.mem;
    m.w32(a, this.cw | 0xffff0000);
    m.w32(a + 4, this.status() | 0xffff0000);
    m.w32(a + 8, this.tagWord() | 0xffff0000);
    for (let k = 12; k < 28; k += 4) m.w32(a + k, 0);
  }

  loadEnv(a) {
    const m = this.cpu.mem;
    this.cw = m.r16(a);
    const sw = m.r16(a + 4);
    this.sw = sw & ~0x3800;
    this.top = (sw >> 11) & 7;
    const tag = m.r16(a + 8);
    for (let p = 0; p < 8; p++)
      this.empty[p] = ((tag >> (2 * p)) & 3) === 3 ? 1 : 0;
  }

  /** A function of doubles applied to a value (transcendentals). */
  viaDouble(v, f) {
    const r = f(fxToNumber(v));
    this.sw |= FX_PE;
    return fxFromNumber(r);
  }

  /** The default NaN, with the invalid-operation flag. */
  invalid(what) {
    return this.result(FxMath.invalid(), what);
  }

  /**
   * The answer to NaN and unsupported operands, or null for any other.
   * @param {string} what - the instruction
   * @param {{s: number, e: number, m: bigint}} a
   * @param {{s: number, e: number, m: bigint}} [b]
   */
  notNumber(what, a, b) {
    if (fxIsUnnormal(a) || (b && fxIsUnnormal(b))) return this.invalid(what);
    if (fxIsNaN(a) || (b && fxIsNaN(b)))
      return this.result(FxMath.nan(a, b), what);
    return null;
  }

  /** Sine, cosine or tangent of an operand in range. */
  trig(v, f, what) {
    const odd = this.notNumber(what, v);
    if (odd) return odd;
    return fxIsInf(v) ? this.invalid(what) : this.viaDouble(v, f);
  }

  /** Set C2 to whether st(0) is out of range for sine, cosine and tangent. */
  trigRange() {
    const v = this.get(0);
    const out = v.e >= FPU_TRIG_EXP && v.e !== 0x7fff;
    this.sw = (this.sw & ~FPU_C2) | (out ? FPU_C2 : 0);
    return !out;
  }

  /**
   * y * log2(x), or y * log2(x + 1).
   * @param {{s: number, e: number, m: bigint}} x
   * @param {{s: number, e: number, m: bigint}} y
   * @param {boolean} plusOne
   */
  yLog2(x, y, plusOne) {
    const what = plusOne ? 'fyl2xp1' : 'fyl2x';
    const odd = this.notNumber(what, x, y);
    if (odd) return odd;
    // the sign of the logarithm; it is infinite for infinity and log2(0)
    const side = fxCompare(x, plusOne ? FX_ZERO : FX_ONE);
    const pole = !plusOne && fxIsZero(x);
    const infinite = pole || fxIsInf(x);
    const negative = plusOne
      ? fxCompare(x, fx(1, FX_ONE.e, FX_ONE.m)) < 0
      : x.s === 1 && !pole;
    if (negative || (fxIsInf(y) && side === 0) || (fxIsZero(y) && infinite))
      return this.invalid(what);
    const s = y.s ^ (side < 0 ? 1 : 0);
    if (infinite || fxIsInf(y))
      return this.result(
        {
          r: fx(s, 0x7fff, INT_BIT),
          flags: pole && !fxIsInf(y) ? FX_ZE : 0,
          up: false,
        },
        what
      );
    if (side === 0) return fx(plusOne ? y.s ^ x.s : y.s, 0, 0n);
    if (fxIsZero(y)) return fx(s, 0, 0n);
    const n = fxToNumber(x);
    let log = Math.log2(plusOne ? 1 + n : n);
    if (!plusOne && !Number.isFinite(log)) {
      // past a double's range: the exponent and the significand apart
      const u = fxUnpack(x);
      log = u.exp + Math.log2(Number(u.m));
    }
    this.sw |= FX_PE;
    const r = fxToNumber(y) * log;
    if (Number.isFinite(r)) return fxFromNumber(r);
    return this.result(
      new FxMath(FMT_X, this.rc).mul(y, fxFromNumber(log)),
      what
    );
  }
}

// ---- decoder -----------------------------------------------------------------------

/** D8/DC/DA/DE memory arithmetic operand kinds. */
const FPU_ARITH_KIND = { 0xd8: 'f32', 0xda: 'i32', 0xdc: 'f64', 0xde: 'i16' };

/**
 * Compile one x87 instruction (opcodes D8-DF).
 * @param {X86Dec} d
 * @param {number} op
 */
function x86FpuOp(d, op) {
  const M = x86ModRM(d);
  const reg = M.reg;
  if (M.ea) return x86FpuMem(d, op, reg, M.ea);
  const i = M.rm;
  const F = (c) => c.fpu;
  switch (op) {
    case 0xd8:
      return x86FpuArithReg(reg, 0, i, false);
    case 0xdc:
      return x86FpuArithReg(reg, i, 0, false);
    case 0xde:
      if (reg === 3 && i === 1)
        return (c) => {
          const f = F(c);
          f.compare(f.get(0), f.get(1), false);
          f.pop();
          f.pop();
        };
      return x86FpuArithReg(reg, i, 0, true);
    case 0xd9:
      switch (reg) {
        case 0:
          return (c) => {
            const f = F(c);
            f.push(f.get(i));
          };
        case 1:
          return (c) => {
            const f = F(c);
            const v = f.get(0);
            const w = f.get(i);
            f.set(0, w);
            f.set(i, v);
            f.sw &= ~FPU_C1;
          };
        case 2:
          return () => {};
        case 4:
          return x86FpuD9E(d, i);
        case 5:
          return x86FpuConst(d, i);
        case 6:
        case 7:
          return x86FpuD9F(d, reg, i);
      }
      break;
    case 0xda:
    case 0xdb: {
      if (op === 0xda && reg === 5 && i === 1)
        return (c) => {
          const f = F(c);
          f.compare(f.get(0), f.get(1), true);
          f.pop();
          f.pop();
        };
      if (reg < 4) {
        // fcmovcc: b e be u, negated under 0xDB
        const ccs = [2, 4, 6, 10];
        const cc = ccs[reg] + (op === 0xdb ? 1 : 0);
        return (c) => {
          const f = F(c);
          if (c.cond(cc)) f.set(0, f.get(i));
        };
      }
      if (op === 0xdb) {
        if (reg === 4 && i === 2) return (c) => (F(c).sw &= ~0x80ff);
        if (reg === 4 && i === 3) return (c) => F(c).reset();
        if (reg === 4) return () => {};
        if (reg === 5 || reg === 6)
          return (c) => {
            const f = F(c);
            f.compareFlags(f.get(0), f.get(i), reg === 5);
          };
      }
      break;
    }
    case 0xdd:
      switch (reg) {
        case 0:
          return (c) => (F(c).empty[(F(c).top + i) & 7] = 1);
        case 2:
        case 3:
          return (c) => {
            const f = F(c);
            f.set(i, f.get(0));
            if (reg === 3) f.pop();
          };
        case 4:
        case 5:
          return (c) => {
            const f = F(c);
            f.compare(f.get(0), f.get(i), true);
            if (reg === 5) f.pop();
          };
      }
      break;
    case 0xdf:
      if (reg === 4 && i === 0)
        return (c) => {
          c.r[EAX] = (c.r[EAX] & ~0xffff) | c.fpu.status();
        };
      if (reg === 0)
        return (c) => {
          const f = F(c);
          f.empty[(f.top + i) & 7] = 1;
          f.pop();
        };
      if (reg === 5 || reg === 6)
        return (c) => {
          const f = F(c);
          f.compareFlags(f.get(0), f.get(i), reg === 5);
          f.pop();
        };
      break;
  }
  return x86Raise(
    'unsupported',
    `x87 0x${op.toString(16)} /${reg} st(${i})`,
    d
  );
}

/** Register arithmetic: dst = dst op src, with D8/DC sub/div direction rules. */
function x86FpuArithReg(reg, dst, src, popAfter) {
  if (reg === 2 || reg === 3)
    return (c) => {
      const f = c.fpu;
      f.compare(f.get(0), f.get(dst === 0 ? src : dst), false);
      if (reg === 3 || popAfter) f.pop();
    };
  // with st(i) as the destination the encoding swaps sub<->subr and div<->divr
  const k = dst === 0 ? reg : reg >= 4 ? reg ^ 1 : reg;
  return (c) => {
    const f = c.fpu;
    f.set(dst, f.arith(k, f.get(dst), f.get(src)));
    if (popAfter) f.pop();
  };
}

/** D9 E0-E7: fchs fabs ftst fxam. */
function x86FpuD9E(d, i) {
  switch (i) {
    case 0:
      return (c) => {
        const v = c.fpu.get(0);
        c.fpu.set(0, fx(v.s ^ 1, v.e, v.m));
        c.fpu.sw &= ~FPU_C1;
      };
    case 1:
      return (c) => {
        const v = c.fpu.get(0);
        c.fpu.set(0, fx(0, v.e, v.m));
        c.fpu.sw &= ~FPU_C1;
      };
    case 4:
      return (c) => c.fpu.compare(c.fpu.get(0), FX_ZERO, false);
    case 5:
      return (c) => {
        const f = c.fpu;
        const p = f.top;
        const v = f.st[p];
        f.sw &= ~FPU_CC;
        if (v.s) f.sw |= FPU_C1;
        if (f.empty[p]) f.sw |= FPU_C3 | FPU_C0;
        else if (fxIsNaN(v)) f.sw |= FPU_C0;
        else if (fxIsInf(v)) f.sw |= FPU_C2 | FPU_C0;
        else if (fxIsZero(v)) f.sw |= FPU_C3;
        else if (v.e === 0) f.sw |= FPU_C3 | FPU_C2;
        else if (fxIsUnnormal(v)) {
          /* unsupported: all clear */
        } else f.sw |= FPU_C2;
      };
  }
  return x86Raise('unsupported', `x87 d9 e${i}`, d);
}

/** D9 E8-EF: constants. */
function x86FpuConst(d, i) {
  const K = FX_CONST;
  const vals = [K.one, K.l2t, K.l2e, K.pi, K.lg2, K.ln2, K.zero];
  if (i > 6) return x86Raise('invalid-opcode', 'x87 d9 ef', d);
  const v = vals[i];
  return (c) => {
    c.fpu.push(v);
    c.fpu.sw &= ~FPU_C1;
  };
}

/** D9 F0-FF: transcendental and stack control. */
function x86FpuD9F(d, reg, i) {
  const n = (reg - 6) * 8 + i;
  const F = (c) => c.fpu;
  switch (n) {
    case 0:
      return (c) => {
        const f = F(c);
        const v = f.get(0);
        f.set(
          0,
          f.notNumber('f2xm1', v) || f.viaDouble(v, (x) => Math.pow(2, x) - 1)
        );
      };
    case 1:
    case 9:
      return (c) => {
        const f = F(c);
        f.set(1, f.yLog2(f.get(0), f.get(1), n === 9));
        f.pop();
      };
    case 2:
      return (c) => {
        const f = F(c);
        if (!f.trigRange()) return;
        const r = f.trig(f.get(0), Math.tan, 'fptan');
        f.set(0, r);
        // a NaN fills both registers
        f.push(fxIsNaN(r) ? r : FX_ONE);
      };
    case 3:
      return (c) => {
        const f = F(c);
        const v = f.get(0);
        const w = f.get(1);
        f.set(
          1,
          f.notNumber('fpatan', v, w) ||
            f.viaDouble(w, (y) => Math.atan2(y, fxToNumber(v)))
        );
        f.pop();
      };
    case 4:
      return (c) => {
        const f = F(c);
        const v = f.get(0);
        if (fxIsZero(v)) {
          f.flag(FX_ZE, 'fxtract of zero');
          f.set(0, fx(1, 0x7fff, INT_BIT));
          f.push(v);
          return;
        }
        const odd = f.notNumber('fxtract', v);
        if (odd || fxIsInf(v)) {
          f.set(0, odd || fx(0, 0x7fff, INT_BIT));
          f.push(odd || v);
          return;
        }
        // normalise denormals, then split exponent and significand
        const u = fxUnpack(v);
        const E = u.exp + bitLen(u.m) - 1;
        f.set(0, fxFromBigInt(BigInt(E)));
        f.push(fx(v.s, 0x3fff, u.m << BigInt(64 - bitLen(u.m))));
      };
    case 5:
    case 8:
      return (c) => {
        const f = F(c);
        const r = fxRemainder(f.get(0), f.get(1), n === 5);
        f.flag(r.flags, n === 5 ? 'fprem1' : 'fprem');
        f.set(0, r.r);
        const q = r.q < 0n ? -r.q : r.q;
        f.sw &= ~FPU_CC;
        if (r.partial) {
          f.sw |= FPU_C2;
          return;
        }
        if (q & 1n) f.sw |= FPU_C1;
        if (q & 2n) f.sw |= FPU_C3;
        if (q & 4n) f.sw |= FPU_C0;
      };
    case 6:
      return (c) => {
        F(c).top = (F(c).top - 1) & 7;
        F(c).sw &= ~FPU_C1;
      };
    case 7:
      return (c) => {
        F(c).top = (F(c).top + 1) & 7;
        F(c).sw &= ~FPU_C1;
      };
    case 10:
      return (c) => {
        const f = F(c);
        f.set(0, f.result(f.math().sqrt(f.get(0)), 'fsqrt'));
      };
    case 11:
      return (c) => {
        const f = F(c);
        if (!f.trigRange()) return;
        const v = f.get(0);
        f.set(0, f.trig(v, Math.sin, 'fsincos'));
        f.push(f.trig(v, Math.cos, 'fsincos'));
      };
    case 12:
      return (c) => {
        const f = F(c);
        f.set(0, f.result(f.math().roundInt(f.get(0)), 'frndint'));
      };
    case 13:
      return (c) => {
        const f = F(c);
        f.set(
          0,
          f.result(new FxMath(FMT_X, f.rc).scale(f.get(0), f.get(1)), 'fscale')
        );
      };
    case 14:
      return (c) => {
        const f = F(c);
        if (f.trigRange()) f.set(0, f.trig(f.get(0), Math.sin, 'fsin'));
      };
    default:
      return (c) => {
        const f = F(c);
        if (f.trigRange()) f.set(0, f.trig(f.get(0), Math.cos, 'fcos'));
      };
  }
}

/** Memory-operand forms. */
function x86FpuMem(d, op, reg, ea) {
  const F = (c) => c.fpu;
  const arithKind = FPU_ARITH_KIND[op];
  if (arithKind) {
    if (reg === 2 || reg === 3)
      return (c) => {
        const f = F(c);
        f.compare(f.get(0), f.load(arithKind, ea(c)), false);
        if (reg === 3) f.pop();
      };
    return (c) => {
      const f = F(c);
      const y = f.load(arithKind, ea(c));
      f.set(0, f.arith(reg, f.get(0), y));
    };
  }
  const loadPush = (kind) => (c) => {
    const f = F(c);
    f.push(f.load(kind, ea(c)));
    f.sw &= ~FPU_C1;
  };
  const store = (kind, popAfter) => (c) => {
    const f = F(c);
    f.store(kind, ea(c), f.get(0));
    if (popAfter) f.pop();
  };
  const truncStore = (kind) => (c) => {
    const f = F(c);
    f.storeInt(kind, ea(c), f.get(0), RC_ZERO);
    f.pop();
  };
  switch (op) {
    case 0xd9:
      switch (reg) {
        case 0:
          return loadPush('f32');
        case 2:
          return store('f32', false);
        case 3:
          return store('f32', true);
        case 4:
          return (c) => F(c).loadEnv(ea(c));
        case 5:
          return (c) => (F(c).cw = c.mem.r16(ea(c)));
        case 6:
          return (c) => {
            F(c).storeEnv(ea(c));
            // fnstenv masks every exception after the store
            F(c).cw |= 0x3f;
          };
        case 7:
          return (c) => c.mem.w16(ea(c), F(c).cw);
      }
      break;
    case 0xdb:
      switch (reg) {
        case 0:
          return loadPush('i32');
        case 1:
          return truncStore('i32');
        case 2:
          return store('i32', false);
        case 3:
          return store('i32', true);
        case 5:
          return loadPush('f80');
        case 7:
          return store('f80', true);
      }
      break;
    case 0xdd:
      switch (reg) {
        case 0:
          return loadPush('f64');
        case 1:
          return truncStore('i64');
        case 2:
          return store('f64', false);
        case 3:
          return store('f64', true);
        case 4:
          return (c) => {
            const f = F(c);
            const a = ea(c);
            f.loadEnv(a);
            for (let k = 0; k < 8; k++)
              f.st[(f.top + k) & 7] = fxFromBytes(
                f.loadBytes(a + 28 + 10 * k, 10)
              );
          };
        case 6:
          return (c) => {
            const f = F(c);
            const a = ea(c);
            f.storeEnv(a);
            for (let k = 0; k < 8; k++)
              f.storeBytes(a + 28 + 10 * k, fxToBytes(f.st[(f.top + k) & 7]));
            f.reset();
          };
        case 7:
          return (c) => c.mem.w16(ea(c), F(c).status());
      }
      break;
    case 0xdf:
      switch (reg) {
        case 0:
          return loadPush('i16');
        case 1:
          return truncStore('i16');
        case 2:
          return store('i16', false);
        case 3:
          return store('i16', true);
        case 4:
          return loadPush('bcd');
        case 5:
          return loadPush('i64');
        case 6:
          return store('bcd', true);
        case 7:
          return store('i64', true);
      }
      break;
  }
  return x86Raise('unsupported', `x87 0x${op.toString(16)} /${reg} memory`, d);
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { X86Fpu, x86FpuOp };
