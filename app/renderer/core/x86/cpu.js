/**
 * @file 32-bit x86 processor for running the scanner program's own code:
 * registers, lazily computed flags, the compiled-block cache, native
 * stand-ins (hooks) and the run loop. Instructions are compiled by
 * decode.js; the x87 unit is in fpu.js.
 */

if (typeof require === 'function' && typeof module !== 'undefined') {
  Object.assign(globalThis, require('./memory.js'));
}

const EAX = 0;
const ECX = 1;
const EDX = 2;
const EBX = 3;
const ESP = 4;
const EBP = 5;
const ESI = 6;
const EDI = 7;
const X86_REG_NAMES = ['eax', 'ecx', 'edx', 'ebx', 'esp', 'ebp', 'esi', 'edi'];

const F_CF = 0x1;
const F_PF = 0x4;
const F_AF = 0x10;
const F_ZF = 0x40;
const F_SF = 0x80;
const F_IF = 0x200;
const F_DF = 0x400;
const F_OF = 0x800;
/** The six flags arithmetic sets. */
const F_ARITH = F_CF | F_PF | F_AF | F_ZF | F_SF | F_OF;

/** How the last flag-setting operation is recorded for lazy evaluation. */
const LZ_ADD = 1;
const LZ_SUB = 2;
const LZ_ADC = 3;
const LZ_SBB = 4;
const LZ_LOGIC = 5;
const LZ_INC = 6;
const LZ_DEC = 7;

/** 1 where the byte has an even number of set bits. */
const X86_PARITY = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  let v = i;
  let n = 0;
  while (v) {
    n += v & 1;
    v >>= 1;
  }
  X86_PARITY[i] = n & 1 ? 0 : 1;
}

/**
 * Truncate to an operand size, unsigned.
 * @param {number} v
 * @param {number} s - 8, 16 or 32
 */
function x86Norm(v, s) {
  return s === 32 ? v >>> 0 : s === 16 ? v & 0xffff : v & 0xff;
}

/**
 * Sign-extend from an operand size.
 * @param {number} v
 * @param {number} s
 */
function x86Sx(v, s) {
  return s === 32 ? v | 0 : s === 16 ? (v << 16) >> 16 : (v << 24) >> 24;
}

/** The sign bit of an operand size, as a positive number. */
function x86Sign(s) {
  return s === 32 ? 0x80000000 : s === 16 ? 0x8000 : 0x80;
}

/** Value returned by `run`. */
const X86_STOPPED = 'stopped';
const X86_PAUSED = 'paused';
const X86_BUDGET = 'budget';

class X86Cpu {
  /**
   * @param {X86Memory} mem
   * @param {{codeLo?: number, codeHi?: number, stop?: number}} [opts] -
   *   `codeLo..codeHi` is where execution may go; `stop` is the address
   *   whose arrival ends a run
   */
  constructor(mem, opts = {}) {
    this.mem = mem;
    /** eax ecx edx ebx esp ebp esi edi @type {Int32Array} */
    // on memory made for translated code, the registers live in its state block
    this.r =
      mem.stateAt !== undefined
        ? new Int32Array(mem.buf, mem.stateAt, 8)
        : new Int32Array(8);
    this.eip = 0;
    this.fsBase = 0;
    this.gsBase = 0;
    // Materialised flags; bits in `dirty` are instead derived from the
    // last arithmetic operation (lop, la, lb, lres, lsz, lc).
    this.flags = 0x2 | F_IF;
    this.dirty = 0;
    this.lop = 0;
    this.la = 0;
    this.lb = 0;
    this.lres = 0;
    this.lsz = 32;
    this.lc = 0;
    /** -1 when the direction flag is set */
    this.dir = 1;

    this.codeLo = opts.codeLo ?? 0;
    this.codeHi = opts.codeHi ?? mem.size;
    this.stopAt = opts.stop ?? -1;
    /** more [lo, hi) ranges that may run, such as code the program builds at run time */
    this.execRanges = [];

    /** start address -> compiled block */
    this.blocks = new Map();
    /** the same blocks by offset from codeLo, for lookup without hashing */
    this.table = new Array(
      Math.min(Math.max(this.codeHi - this.codeLo, 0), 1 << 24)
    ).fill(undefined);
    /** page -> block starts on that page */
    this.pageBlocks = new Map();
    /** page -> how many compiled blocks cover each byte, so writes beside code cost nothing */
    this.codeBytes = new Map();
    /** address -> native stand-in, called instead of the instruction there */
    this.hooks = new Map();
    /** Set by a hook to leave `run` early; the caller resumes later. */
    this.pauseWith = null;
    /** instructions executed */
    this.steps = 0;
    this.fpu = typeof X86Fpu === 'function' ? new X86Fpu(this) : null;
    /** time stamp counter, advanced by the instruction count */
    this.tscBase = 0;
    /** instructions per compiled block; 1 for tracing */
    this.maxBlock = 64;
    /** turn often-run blocks into single functions (needs jit.js and `new Function`) */
    this.jit = typeof x86JitBlock === 'function';
    /** goes up whenever compiled code is dropped */
    this.gen = 0;
    /** translated code (X86Aot), entered where it starts @type {X86Aot|null} */
    this.aot = null;
    /** instruction index within the block, set when a block function throws */
    this.faultAt = 0;
    /** called before every block when set (use maxBlock 1 to see each instruction) */
    this.trace = null;

    mem.onCodeWrite = (page, a, n) => this.invalidatePage(page, a, n);
  }

  // ---- flags -------------------------------------------------------------

  /** Record an arithmetic result for lazy flags. */
  lazy(kind, a, b, res, s) {
    this.lop = kind;
    this.la = a;
    this.lb = b;
    this.lres = res;
    this.lsz = s;
    this.dirty = F_ARITH;
  }

  /** Record a logic result (CF, OF and AF clear). */
  lazyLogic(res, s) {
    this.lop = LZ_LOGIC;
    this.lres = res;
    this.lsz = s;
    this.dirty = F_ARITH;
  }

  /** Record inc/dec: every arithmetic flag but CF. */
  lazyIncDec(kind, a, res, s) {
    if (this.dirty & F_CF) this.flags = (this.flags & ~F_CF) | this.lzCF();
    this.lop = kind;
    this.la = a;
    this.lb = 1;
    this.lres = res;
    this.lsz = s;
    this.dirty = F_ARITH & ~F_CF;
  }

  /** @private */
  lzCF() {
    const a = this.la;
    const b = this.lb;
    const r = this.lres;
    switch (this.lop) {
      case LZ_ADD:
        return r < a ? 1 : 0;
      case LZ_ADC:
        return (this.lc ? r <= a : r < a) ? 1 : 0;
      case LZ_SUB:
        return a < b ? 1 : 0;
      case LZ_SBB:
        return (this.lc ? a <= b : a < b) ? 1 : 0;
      default:
        return 0;
    }
  }

  /** @private */
  lzOF() {
    const a = this.la;
    const b = this.lb;
    const r = this.lres;
    const sign = x86Sign(this.lsz);
    switch (this.lop) {
      case LZ_ADD:
      case LZ_ADC:
        return ((a ^ r) & (b ^ r) & sign) !== 0 ? 1 : 0;
      case LZ_SUB:
      case LZ_SBB:
        return ((a ^ b) & (a ^ r) & sign) !== 0 ? 1 : 0;
      case LZ_INC:
        return r === sign ? 1 : 0;
      case LZ_DEC:
        return r === sign - 1 ? 1 : 0;
      default:
        return 0;
    }
  }

  /** @private */
  lzAF() {
    if (this.lop === LZ_LOGIC) return 0;
    return (this.la ^ this.lb ^ this.lres) & 0x10 ? 1 : 0;
  }

  cf() {
    return this.dirty & F_CF ? this.lzCF() : this.flags & F_CF;
  }

  zf() {
    return this.dirty & F_ZF
      ? this.lres === 0
        ? 1
        : 0
      : (this.flags >> 6) & 1;
  }

  sf() {
    return this.dirty & F_SF
      ? (this.lres & x86Sign(this.lsz)) !== 0
        ? 1
        : 0
      : (this.flags >> 7) & 1;
  }

  of() {
    return this.dirty & F_OF ? this.lzOF() : (this.flags >> 11) & 1;
  }

  pf() {
    return this.dirty & F_PF
      ? X86_PARITY[this.lres & 0xff]
      : (this.flags >> 2) & 1;
  }

  af() {
    return this.dirty & F_AF ? this.lzAF() : (this.flags >> 4) & 1;
  }

  /** @returns {number} the full EFLAGS value */
  getFlags() {
    if (this.dirty) {
      let f = this.flags & ~this.dirty;
      const d = this.dirty;
      if (d & F_CF) f |= this.lzCF();
      if (d & F_PF) f |= X86_PARITY[this.lres & 0xff] << 2;
      if (d & F_AF) f |= this.lzAF() << 4;
      if (d & F_ZF) f |= (this.lres === 0 ? 1 : 0) << 6;
      if (d & F_SF) f |= ((this.lres & x86Sign(this.lsz)) !== 0 ? 1 : 0) << 7;
      if (d & F_OF) f |= this.lzOF() << 11;
      this.flags = f;
      this.dirty = 0;
    }
    return (this.flags & ~F_DF) | (this.dir < 0 ? F_DF : 0) | 0x2;
  }

  /** EFLAGS without settling the lazy state (for tracing). */
  peekFlags() {
    const { flags, dirty } = this;
    const v = this.getFlags();
    this.flags = flags;
    this.dirty = dirty;
    return v;
  }

  /**
   * Replace EFLAGS bits.
   * @param {number} v - new value
   * @param {number} [mask] - which bits to take from it
   */
  setFlags(v, mask = 0x3f7fd5) {
    const cur = this.getFlags();
    const f = (cur & ~mask) | (v & mask);
    this.flags = (f & ~F_DF) | 0x2;
    this.dir = f & F_DF ? -1 : 1;
    this.dirty = 0;
  }

  /** Set CF alone, keeping the rest. */
  setCF(v) {
    if (this.dirty & F_CF) this.dirty &= ~F_CF;
    this.flags = (this.flags & ~F_CF) | (v ? F_CF : 0);
  }

  /** Set CF and OF, keeping the rest. */
  setCFOF(cf, of) {
    this.getFlags();
    this.flags =
      (this.flags & ~(F_CF | F_OF)) | (cf ? F_CF : 0) | (of ? F_OF : 0);
  }

  /** Set all six arithmetic flags from a result plus explicit CF/OF/AF. */
  setResult(res, s, cf, of, af = 0) {
    this.flags =
      (this.flags & ~F_ARITH) |
      (cf ? F_CF : 0) |
      (X86_PARITY[res & 0xff] << 2) |
      (af ? F_AF : 0) |
      (res === 0 ? F_ZF : 0) |
      ((res & x86Sign(s)) !== 0 ? F_SF : 0) |
      (of ? F_OF : 0);
    this.dirty = 0;
  }

  /**
   * Evaluate a condition code (the low nibble of jcc/setcc/cmovcc).
   * @param {number} cc
   * @returns {boolean}
   */
  cond(cc) {
    if (this.dirty === F_ARITH && this.lop === LZ_SUB) {
      const a = this.la;
      const b = this.lb;
      switch (cc) {
        case 2:
          return a < b;
        case 3:
          return a >= b;
        case 4:
          return a === b;
        case 5:
          return a !== b;
        case 6:
          return a <= b;
        case 7:
          return a > b;
        case 12:
          return x86Sx(a, this.lsz) < x86Sx(b, this.lsz);
        case 13:
          return x86Sx(a, this.lsz) >= x86Sx(b, this.lsz);
        case 14:
          return x86Sx(a, this.lsz) <= x86Sx(b, this.lsz);
        case 15:
          return x86Sx(a, this.lsz) > x86Sx(b, this.lsz);
      }
    }
    switch (cc) {
      case 0:
        return this.of() === 1;
      case 1:
        return this.of() === 0;
      case 2:
        return this.cf() === 1;
      case 3:
        return this.cf() === 0;
      case 4:
        return this.zf() === 1;
      case 5:
        return this.zf() === 0;
      case 6:
        return (this.cf() | this.zf()) === 1;
      case 7:
        return (this.cf() | this.zf()) === 0;
      case 8:
        return this.sf() === 1;
      case 9:
        return this.sf() === 0;
      case 10:
        return this.pf() === 1;
      case 11:
        return this.pf() === 0;
      case 12:
        return this.sf() !== this.of();
      case 13:
        return this.sf() === this.of();
      case 14:
        return this.zf() === 1 || this.sf() !== this.of();
      default:
        return this.zf() === 0 && this.sf() === this.of();
    }
  }

  // ---- stack ---------------------------------------------------------------

  push(v) {
    const sp = (this.r[ESP] - 4) | 0;
    this.mem.w32(sp, v);
    this.r[ESP] = sp;
  }

  pop() {
    const sp = this.r[ESP];
    const v = this.mem.r32(sp);
    this.r[ESP] = (sp + 4) | 0;
    return v;
  }

  push16(v) {
    const sp = (this.r[ESP] - 2) | 0;
    this.mem.w16(sp, v);
    this.r[ESP] = sp;
  }

  pop16() {
    const sp = this.r[ESP];
    const v = this.mem.r16(sp);
    this.r[ESP] = (sp + 2) | 0;
    return v;
  }

  /**
   * Return from a hooked routine: pop the return address and `n` argument bytes.
   * @param {number} [n]
   */
  ret(n = 0) {
    const sp = this.r[ESP];
    this.eip = this.mem.r32(sp) >>> 0;
    this.r[ESP] = (sp + 4 + n) | 0;
  }

  /** Stack argument `i` (0-based) at entry of a hooked routine. */
  arg(i) {
    return this.mem.r32((this.r[ESP] + 4 + 4 * i) | 0);
  }

  // ---- arithmetic helpers used by compiled instructions ---------------------

  /**
   * Shift or rotate (the 0xC0/0xC1/0xD0-0xD3 group).
   * @param {number} op - 0 rol 1 ror 2 rcl 3 rcr 4 shl 5 shr 6 sal 7 sar
   * @param {number} v
   * @param {number} cnt
   * @param {number} s
   * @returns {number} result, unsigned
   */
  shift(op, v, cnt, s) {
    cnt &= 31;
    v = x86Norm(v, s);
    if (!cnt) return v;
    const sign = x86Sign(s);
    switch (op) {
      case 0: {
        const c = cnt % s;
        const r = c ? x86Norm((v << c) | (v >>> (s - c)), s) : v;
        const cf = r & 1;
        this.setCFOF(cf, ((r & sign) !== 0 ? 1 : 0) ^ cf);
        return r;
      }
      case 1: {
        const c = cnt % s;
        const r = c ? x86Norm((v >>> c) | (v << (s - c)), s) : v;
        const msb = (r & sign) !== 0 ? 1 : 0;
        const next = (r & (sign >>> 1)) !== 0 ? 1 : 0;
        this.setCFOF(msb, msb ^ next);
        return r;
      }
      case 2: {
        let c = s === 32 ? cnt : cnt % (s + 1);
        let cf = this.cf();
        let r = v;
        while (c--) {
          const out = (r & sign) !== 0 ? 1 : 0;
          r = x86Norm((r << 1) | cf, s);
          cf = out;
        }
        this.setCFOF(cf, ((r & sign) !== 0 ? 1 : 0) ^ cf);
        return r;
      }
      case 3: {
        let c = s === 32 ? cnt : cnt % (s + 1);
        let cf = this.cf();
        const of = ((v & sign) !== 0 ? 1 : 0) ^ cf;
        let r = v;
        while (c--) {
          const out = r & 1;
          r = x86Norm((r >>> 1) | (cf ? sign : 0), s);
          cf = out;
        }
        this.setCFOF(cf, of);
        return r;
      }
      case 4:
      case 6: {
        const r = x86Norm(v << cnt, s);
        const cf = cnt <= s ? (v >>> (s - cnt)) & 1 : 0;
        this.setResult(r, s, cf, ((r & sign) !== 0 ? 1 : 0) ^ cf);
        return r;
      }
      case 5: {
        const r = cnt >= 32 ? 0 : v >>> cnt;
        const cf = (v >>> (cnt - 1)) & 1;
        this.setResult(r, s, cf, (v & sign) !== 0 ? 1 : 0);
        return r;
      }
      default: {
        const sv = x86Sx(v, s);
        const r = x86Norm(sv >> cnt, s);
        this.setResult(r, s, (sv >> (cnt - 1)) & 1, 0);
        return r;
      }
    }
  }

  /**
   * Double-precision shift (shld/shrd).
   * @param {boolean} left
   * @param {number} dst
   * @param {number} src
   * @param {number} cnt
   * @param {number} s - 16 or 32
   */
  shiftDouble(left, dst, src, cnt, s) {
    cnt &= 31;
    dst = x86Norm(dst, s);
    src = x86Norm(src, s);
    if (!cnt) return dst;
    const sign = x86Sign(s);
    let r;
    let cf;
    if (s === 32) {
      if (left) {
        r = ((dst << cnt) | (src >>> (32 - cnt))) >>> 0;
        cf = (dst >>> (32 - cnt)) & 1;
      } else {
        r = ((dst >>> cnt) | (src << (32 - cnt))) >>> 0;
        cf = (dst >>> (cnt - 1)) & 1;
      }
    } else {
      // 16-bit: shift through a 32-bit concatenation; counts past 16 are undefined
      if (left) {
        const w = ((dst << 16) | src) >>> 0;
        const x =
          cnt < 32 ? (w << cnt) | (cnt > 16 ? dst << (cnt - 16) : 0) : 0;
        r = (x >>> 16) & 0xffff;
        cf = cnt <= 16 ? (dst >>> (16 - cnt)) & 1 : (src >>> (32 - cnt)) & 1;
      } else {
        const w = ((src << 16) | dst) >>> 0;
        r = (w >>> cnt) & 0xffff;
        cf = (w >>> (cnt - 1)) & 1;
      }
    }
    this.setResult(r, s, cf, ((r ^ dst) & sign) !== 0 ? 1 : 0);
    return r;
  }

  /**
   * Unsigned 32x32 multiply.
   * @returns {[number, number]} low, high (unsigned)
   */
  static mulU32(a, b) {
    a >>>= 0;
    b >>>= 0;
    const al = a & 0xffff;
    const ah = a >>> 16;
    const bl = b & 0xffff;
    const bh = b >>> 16;
    const ll = al * bl;
    const lh = al * bh;
    const hl = ah * bl;
    const mid = (ll >>> 16) + (lh & 0xffff) + (hl & 0xffff);
    const lo = (((mid & 0xffff) << 16) | (ll & 0xffff)) >>> 0;
    const hi =
      (ah * bh + (lh >>> 16) + (hl >>> 16) + Math.floor(mid / 0x10000)) >>> 0;
    return [lo, hi];
  }

  /**
   * One-operand mul/imul (0xF6/0xF7 /4 /5).
   * @param {boolean} signed
   * @param {number} src
   * @param {number} s
   */
  mul1(signed, src, s) {
    const r = this.r;
    if (s === 8) {
      const a = r[EAX] & 0xff;
      const p = signed ? x86Sx(a, 8) * x86Sx(src, 8) : a * (src & 0xff);
      const ax = p & 0xffff;
      r[EAX] = (r[EAX] & ~0xffff) | ax;
      const over = signed ? x86Sx(ax & 0xff, 8) !== p : ax >> 8 !== 0;
      this.setResult(ax & 0xff, 8, over, over);
    } else if (s === 16) {
      const a = r[EAX] & 0xffff;
      const p = signed ? x86Sx(a, 16) * x86Sx(src, 16) : a * (src & 0xffff);
      const lo = p & 0xffff;
      const hi = (p >> 16) & 0xffff;
      r[EAX] = (r[EAX] & ~0xffff) | lo;
      r[EDX] = (r[EDX] & ~0xffff) | hi;
      const over = signed ? x86Sx(lo, 16) !== p : hi !== 0;
      this.setResult(lo, 16, over, over);
    } else {
      const a = r[EAX];
      let [lo, hi] = X86Cpu.mulU32(a, src);
      if (signed) {
        if (a < 0) hi = (hi - (src >>> 0)) >>> 0;
        if ((src | 0) < 0) hi = (hi - (a >>> 0)) >>> 0;
      }
      r[EAX] = lo;
      r[EDX] = hi;
      const over = signed
        ? hi !== (lo & 0x80000000 ? 0xffffffff : 0)
        : hi !== 0;
      this.setResult(lo, 32, over, over);
    }
  }

  /**
   * Two/three-operand imul.
   * @returns {number} the truncated product
   */
  imul2(a, b, s) {
    if (s === 32) {
      const lo = Math.imul(a, b);
      const over = (a | 0) * (b | 0) !== lo;
      this.setResult(lo >>> 0, 32, over, over);
      return lo;
    }
    const p = x86Sx(a, 16) * x86Sx(b, 16);
    const lo = p & 0xffff;
    const over = x86Sx(lo, 16) !== p;
    this.setResult(lo, 16, over, over);
    return lo;
  }

  /**
   * div/idiv (0xF6/0xF7 /6 /7).
   * @param {boolean} signed
   * @param {number} src
   * @param {number} s
   */
  div1(signed, src, s) {
    const r = this.r;
    const fail = (why) => {
      throw new X86Fault('divide', `${signed ? 'idiv' : 'div'} ${why}`);
    };
    if (s === 8) {
      const d = signed ? x86Sx(src, 8) : src & 0xff;
      if (!d) fail('by zero');
      const n = signed ? x86Sx(r[EAX] & 0xffff, 16) : r[EAX] & 0xffff;
      const q = Math.trunc(n / d);
      const m = n - q * d;
      if (signed ? q < -128 || q > 127 : q > 0xff) fail('overflow');
      r[EAX] = (r[EAX] & ~0xffff) | ((m & 0xff) << 8) | (q & 0xff);
      return;
    }
    if (s === 16) {
      const d = signed ? x86Sx(src, 16) : src & 0xffff;
      if (!d) fail('by zero');
      const u = (((r[EDX] & 0xffff) << 16) | (r[EAX] & 0xffff)) >>> 0;
      const n = signed ? u | 0 : u;
      const q = Math.trunc(n / d);
      const m = n - q * d;
      if (signed ? q < -32768 || q > 32767 : q > 0xffff) fail('overflow');
      r[EAX] = (r[EAX] & ~0xffff) | (q & 0xffff);
      r[EDX] = (r[EDX] & ~0xffff) | (m & 0xffff);
      return;
    }
    const d = signed ? src | 0 : src >>> 0;
    if (!d) fail('by zero');
    const hi = signed ? r[EDX] : r[EDX] >>> 0;
    const lo = r[EAX] >>> 0;
    let q;
    let m;
    if (hi >= -0x200000 && hi < 0x200000) {
      const n = hi * 4294967296 + lo;
      q = Math.trunc(n / d);
      m = n - q * d;
      // float division is exact enough below 2^53; settle any last-place error
      if (m !== 0 && Math.sign(m) !== Math.sign(n)) {
        q -= Math.sign(d) * Math.sign(n);
        m = n - q * d;
      }
      while (Math.abs(m) >= Math.abs(d)) {
        q += Math.sign(d) * Math.sign(n);
        m = n - q * d;
      }
    } else {
      const n = (BigInt(hi) << 32n) | BigInt(lo);
      const bd = BigInt(d);
      const bq = n / bd;
      q = Number(bq);
      m = Number(n - bq * bd);
    }
    if (signed ? q < -2147483648 || q > 2147483647 : q > 0xffffffff)
      fail('overflow');
    r[EAX] = q;
    r[EDX] = m;
  }

  // ---- blocks ------------------------------------------------------------------

  /**
   * Install a native stand-in at an address. The function runs instead of
   * the instruction there and must leave `eip` somewhere valid (`cpu.ret()`).
   * @param {number} addr
   * @param {(cpu: X86Cpu) => void} fn
   */
  hook(addr, fn) {
    this.hooks.set(addr >>> 0, fn);
    this.flushBlocks();
  }

  /** Drop every compiled block. */
  flushBlocks() {
    this.gen++;
    for (const b of this.blocks.values()) {
      b.dead = true;
      const slot = b.start - this.codeLo;
      if (slot >= 0 && slot < this.table.length) this.table[slot] = undefined;
    }
    this.blocks.clear();
    this.pageBlocks.clear();
    this.codeBytes.clear();
    this.mem.codePage.fill(0);
  }

  /** @private Byte ranges a block was made from. */
  static spans(b) {
    return b.spans ? [[b.start, b.end], ...b.spans] : [[b.start, b.end]];
  }

  /** @private Count a block's bytes in (+1) or out (-1). */
  markBytes(b, delta) {
    for (const [lo, hi] of X86Cpu.spans(b))
      for (let a = lo; a < hi; a++) {
        const page = a >>> X86_PAGE_SHIFT;
        let mask = this.codeBytes.get(page);
        if (!mask)
          this.codeBytes.set(page, (mask = new Uint16Array(X86_PAGE_SIZE)));
        const i = a & (X86_PAGE_SIZE - 1);
        mask[i] = Math.max(0, mask[i] + delta);
      }
  }

  /**
   * Drop the compiled blocks on a page that a write of `n` bytes at `a`
   * changed; without `a`, every block on the page.
   * @private
   */
  invalidatePage(page, a, n) {
    if (this.aot !== null) this.aot.dropPage(page);
    const starts = this.pageBlocks.get(page);
    if (!starts) return;
    if (a !== undefined) {
      // a write beside the code on this page changes nothing compiled
      const mask = this.codeBytes.get(page);
      const base = page << X86_PAGE_SHIFT;
      const lo = Math.max(a, base) - base;
      const hi = Math.min(a + n, base + X86_PAGE_SIZE) - base;
      let hit = !mask;
      for (let i = lo; !hit && i < hi; i++) hit = mask[i] !== 0;
      if (!hit) {
        this.mem.markCode(base);
        return;
      }
    }
    this.gen++;
    const keep = [];
    const seen = new Set();
    for (const s of starts) {
      if (seen.has(s)) continue;
      seen.add(s);
      const b = this.blocks.get(s);
      if (!b) continue;
      if (
        a !== undefined &&
        X86Cpu.spans(b).every(([lo, hi]) => hi <= a || lo >= a + n)
      ) {
        keep.push(s);
        continue;
      }
      b.dead = true;
      this.markBytes(b, -1);
      this.blocks.delete(s);
      const slot = s - this.codeLo;
      if (slot >= 0 && slot < this.table.length) this.table[slot] = undefined;
    }
    if (keep.length) {
      this.pageBlocks.set(page, keep);
      this.mem.markCode(page << X86_PAGE_SHIFT);
    } else this.pageBlocks.delete(page);
  }

  /**
   * Run the program's own instruction at eip, passing over a hook there: a
   * hook that leaves a call to the program's code calls this and returns.
   */
  stepOriginal() {
    const at = this.eip >>> 0;
    const d = x86Decode(this, at);
    d.fn(this);
    if (!d.flow) this.eip = (at + d.len) >>> 0;
  }

  /** @private */
  compile(addr) {
    if (addr < this.codeLo || addr >= this.codeHi) {
      if (
        !this.hooks.has(addr) &&
        !this.execRanges.some(([lo, hi]) => addr >= lo && addr < hi)
      )
        throw new X86Fault(
          'exec',
          `execution left the program at 0x${addr.toString(16)}`,
          { eip: addr }
        );
    }
    const b = x86CompileBlock(this, addr);
    // the two blocks last seen to follow this one; `dead` once dropped
    b.n1 = null;
    b.n2 = null;
    b.dead = false;
    b.hits = 0;
    b.fn = null;
    this.blocks.set(addr, b);
    const slot = addr - this.codeLo;
    if (slot >= 0 && slot < this.table.length) this.table[slot] = b;
    this.markBytes(b, 1);
    const p0 = addr >>> X86_PAGE_SHIFT;
    const p1 = (b.end - 1) >>> X86_PAGE_SHIFT;
    for (let p = p0; p <= p1; p++) {
      let list = this.pageBlocks.get(p);
      if (!list) this.pageBlocks.set(p, (list = []));
      list.push(addr);
      this.mem.markCode(p << X86_PAGE_SHIFT);
    }
    return b;
  }

  /** @private Give a block its single function; turns the feature off where the page forbids it. */
  compileFn(b) {
    let fn;
    try {
      fn = x86JitBlock(this, b);
    } catch {
      this.jit = false;
      return;
    }
    if (!fn) {
      delete b.spans;
      return;
    }
    this.markBytes({ start: 0, end: 0, spans: b.spans }, 1);
    // a write to any byte the function was made from drops the block
    for (const p of b.pages) {
      let list = this.pageBlocks.get(p);
      if (!list) this.pageBlocks.set(p, (list = []));
      if (!list.includes(b.start)) list.push(b.start);
      this.mem.markCode(p << X86_PAGE_SHIFT);
    }
    b.fn = fn;
  }

  /**
   * Run until the stop address, a hook's pause, or the step budget.
   * @param {number} [budget] - instructions
   * @returns {string} X86_STOPPED, X86_PAUSED or X86_BUDGET
   */
  run(budget = Infinity) {
    const limit = this.steps + budget;
    const blocks = this.blocks;
    const table = this.table;
    const lo = this.codeLo;
    const span = table.length;
    let b = null;
    let i = 0;
    let viaFn = false;
    /** translated code ran in this call (fault reports name the eip as after a block) */
    let ranBefore = false;
    // a hook may have paused again while finishing the previous pause
    if (this.pauseWith !== null) return X86_PAUSED;
    try {
      while (this.steps < limit) {
        const eip = this.eip;
        if (eip === this.stopAt) return X86_STOPPED;
        // translated code runs from here; when it runs nothing, this engine takes the step
        if (this.aot !== null && this.trace === null && this.aot.has(eip)) {
          const n = this.aot.enter(limit - this.steps);
          if (n > 0) {
            this.steps += n;
            b = null;
            ranBefore = true;
            continue;
          }
        }
        // follow the remembered successor before searching the map
        let nb = b === null ? null : b.n1;
        if (nb === null || nb.start !== eip || nb.dead) {
          const alt = b === null ? null : b.n2;
          if (alt !== null && alt.start === eip && !alt.dead) nb = alt;
          else {
            const slot = eip - lo;
            nb = slot >= 0 && slot < span ? table[slot] : blocks.get(eip);
            if (nb === undefined) nb = this.compile(eip);
            if (b !== null) {
              b.n2 = b.n1;
              b.n1 = nb;
            }
          }
        }
        b = nb;
        if (this.trace !== null) this.trace(this, b);
        const fns = b.fns;
        const n = fns.length;
        if (b.fn !== null && this.trace === null) {
          viaFn = true;
          this.steps += b.fn(this);
          viaFn = false;
        } else {
          for (i = 0; i < n; i++) fns[i](this);
          if (++b.hits === X86_JIT_AFTER && this.jit) this.compileFn(b);
          this.steps += n;
          if (!b.flow) this.eip = b.end;
        }
        if (this.pauseWith !== null) return X86_PAUSED;
      }
    } catch (e) {
      if (e instanceof X86Fault && e.eip === undefined && b)
        e.eip = viaFn ? b.taddrs[this.faultAt] : b.addrs[i];
      if (e instanceof X86Fault && (b || (ranBefore && e.eip !== undefined)))
        e.message += ` (eip 0x${(e.eip >>> 0).toString(16)})`;
      throw e;
    }
    return X86_BUDGET;
  }

  /**
   * Call a routine with the Delphi register convention and run it to its return.
   * @param {number} fn - entry address
   * @param {{eax?: number, edx?: number, ecx?: number, stack?: number[]}} [args] -
   *   `stack` is pushed right to left, so stack[0] ends up nearest the return address
   * @param {number} [budget]
   * @returns {number} eax
   */
  call(fn, args = {}, budget = 50_000_000) {
    if (this.stopAt < 0) throw new Error('call needs a stop address');
    const st = args.stack || [];
    for (let k = st.length - 1; k >= 0; k--) this.push(st[k]);
    this.push(this.stopAt);
    this.r[EAX] = args.eax || 0;
    this.r[EDX] = args.edx || 0;
    this.r[ECX] = args.ecx || 0;
    this.eip = fn >>> 0;
    const why = this.run(budget);
    if (why === X86_BUDGET)
      throw new X86Fault(
        'steps',
        `routine 0x${fn.toString(16)} ran past ${budget} instructions`,
        { eip: this.eip }
      );
    return this.r[EAX];
  }
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = {
    X86Cpu,
    X86_REG_NAMES,
    X86_PARITY,
    X86_STOPPED,
    X86_PAUSED,
    X86_BUDGET,
    x86Norm,
    x86Sx,
    x86Sign,
    EAX,
    ECX,
    EDX,
    EBX,
    ESP,
    EBP,
    ESI,
    EDI,
    F_CF,
    F_PF,
    F_AF,
    F_ZF,
    F_SF,
    F_IF,
    F_DF,
    F_OF,
    F_ARITH,
    LZ_ADD,
    LZ_SUB,
    LZ_ADC,
    LZ_SBB,
    LZ_LOGIC,
    LZ_INC,
    LZ_DEC,
  };
