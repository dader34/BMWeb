/**
 * @file Exact 80-bit extended floating point for the x87 unit: values are
 * {s, e, m} exactly as stored (sign, biased exponent, 64-bit significand
 * with explicit integer bit). Arithmetic is exact before one rounding by the
 * control word's mode and precision.
 */

if (typeof require === 'function' && typeof module !== 'undefined') {
  Object.assign(globalThis, require('./memory.js'));
}

/** Rounding modes (control word bits 10-11). */
const RC_NEAREST = 0;
const RC_DOWN = 1;
const RC_UP = 2;
const RC_ZERO = 3;

/** Exception flags (status word bits). */
const FX_IE = 0x1;
const FX_DE = 0x2;
const FX_ZE = 0x4;
const FX_OE = 0x8;
const FX_UE = 0x10;
const FX_PE = 0x20;

/** Target formats: precision bits and normal exponent range. */
const FMT_X = { p: 64, emin: -16382, emax: 16383 };
const FMT_D = { p: 53, emin: -1022, emax: 1023 };
const FMT_S = { p: 24, emin: -126, emax: 127 };
/** Precision control values 0, 2, 3 (1 is reserved and treated as 64). */
const FMT_PC = [
  { p: 24, emin: -16382, emax: 16383 },
  FMT_X,
  { p: 53, emin: -16382, emax: 16383 },
  FMT_X,
];

const M64 = (1n << 64n) - 1n;
const INT_BIT = 1n << 63n;
const QUIET_BIT = 1n << 62n;

/** A value: s sign 0/1, e biased exponent 0..0x7fff, m 64-bit significand. */
function fx(s, e, m) {
  return { s, e, m };
}

const FX_ZERO = fx(0, 0, 0n);
const FX_ONE = fx(0, 0x3fff, INT_BIT);
/** The default NaN produced by invalid operations. */
const FX_INDEFINITE = fx(1, 0x7fff, 0xc000000000000000n);

function fxIsNaN(x) {
  return x.e === 0x7fff && (x.m & ~INT_BIT) !== 0n;
}
function fxIsInf(x) {
  return x.e === 0x7fff && (x.m & ~INT_BIT) === 0n;
}
function fxIsZero(x) {
  return x.e === 0 && x.m === 0n;
}
function fxIsSignaling(x) {
  return fxIsNaN(x) && !(x.m & QUIET_BIT);
}
/** An exponent with a clear integer bit (not denormal): invalid on the x87. */
function fxIsUnnormal(x) {
  return x.e !== 0 && x.e !== 0x7fff && !(x.m & INT_BIT);
}

/** Number of bits in a non-negative BigInt. */
function bitLen(n) {
  if (n === 0n) return 0;
  let b = 0;
  // coarse steps, then exact
  while (n >= 1n << 1024n) {
    n >>= 1024n;
    b += 1024;
  }
  while (n >= 1n << 64n) {
    n >>= 64n;
    b += 64;
  }
  const hi = Number(n >> 32n);
  return b + (hi ? 32 + (32 - Math.clz32(hi)) : 32 - Math.clz32(Number(n)));
}

/**
 * A finite non-NaN value as sign, integer significand and exponent:
 * value = (-1)^s * m * 2^exp.
 */
function fxUnpack(x) {
  if (x.e === 0) return { s: x.s, m: x.m, exp: 1 - 16383 - 63 };
  return { s: x.s, m: x.m, exp: x.e - 16383 - 63 };
}

/**
 * Round sign * m * 2^exp to a format.
 * @param {number} s
 * @param {bigint} m - non-negative
 * @param {number} exp
 * @param {{p: number, emin: number, emax: number}} fmt
 * @param {number} rc
 * @returns {{s: number, m: bigint, exp: number, inf?: boolean, flags: number, up: boolean}}
 *   m < 2^p; `inf` on overflow to infinity; `up` when rounding raised the magnitude
 */
function fxRound(s, m, exp, fmt, rc) {
  let flags = 0;
  if (m === 0n) return { s, m: 0n, exp: 0, flags, up: false };
  const n = bitLen(m);
  const E = exp + n - 1;
  let shift = n - fmt.p;
  const tiny = E < fmt.emin;
  if (tiny) shift += fmt.emin - E;
  let kept = m;
  let up = false;
  if (shift > 0) {
    const sh = BigInt(shift);
    kept = m >> sh;
    const rem = m & ((1n << sh) - 1n);
    if (rem !== 0n) {
      flags |= FX_PE;
      const half = 1n << (sh - 1n);
      let inc;
      switch (rc) {
        case RC_NEAREST:
          inc = rem > half || (rem === half && (kept & 1n) === 1n);
          break;
        case RC_DOWN:
          inc = s === 1;
          break;
        case RC_UP:
          inc = s === 0;
          break;
        default:
          inc = false;
      }
      if (inc) {
        kept += 1n;
        up = true;
      }
      if (tiny) flags |= FX_UE;
    }
    exp += shift;
    if (kept >> BigInt(fmt.p)) {
      kept >>= 1n;
      exp += 1;
    }
  } else if (shift < 0) {
    kept = m << BigInt(-shift);
    exp += shift;
  }
  if (kept !== 0n && exp + bitLen(kept) - 1 > fmt.emax) {
    flags |= FX_OE | FX_PE;
    const toInf =
      rc === RC_NEAREST ||
      (rc === RC_UP && s === 0) ||
      (rc === RC_DOWN && s === 1);
    if (toInf) return { s, m: 0n, exp: 0, inf: true, flags, up: true };
    return {
      s,
      m: (1n << BigInt(fmt.p)) - 1n,
      exp: fmt.emax - fmt.p + 1,
      flags,
      up: false,
    };
  }
  return { s, m: kept, exp, flags, up };
}

/** Pack a rounded result into the 80-bit layout. */
function fxPack(r) {
  if (r.inf) return fx(r.s, 0x7fff, INT_BIT);
  if (r.m === 0n) return fx(r.s, 0, 0n);
  const n = bitLen(r.m);
  const E = r.exp + n - 1;
  if (E < -16382) return fx(r.s, 0, r.m << BigInt(r.exp + 16445));
  return fx(r.s, E + 16383, r.m << BigInt(64 - n));
}

/** Read/write the 10-byte memory form. */
function fxFromBytes(b) {
  let m = 0n;
  for (let i = 7; i >= 0; i--) m = (m << 8n) | BigInt(b[i]);
  const se = b[8] | (b[9] << 8);
  return fx(se >> 15, se & 0x7fff, m);
}

function fxToBytes(x) {
  const b = new Uint8Array(10);
  let m = x.m;
  for (let i = 0; i < 8; i++) {
    b[i] = Number(m & 0xffn);
    m >>= 8n;
  }
  const se = (x.s << 15) | x.e;
  b[8] = se & 0xff;
  b[9] = se >> 8;
  return b;
}

/** From a 64-bit double's bits (as hi/lo words). */
function fxFromDoubleBits(hi, lo) {
  const s = hi >>> 31;
  const e = (hi >>> 20) & 0x7ff;
  const frac = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo >>> 0);
  if (e === 0x7ff) return fx(s, 0x7fff, INT_BIT | (frac << 11n));
  if (e === 0) {
    if (frac === 0n) return fx(s, 0, 0n);
    return fxPack({ s, m: frac, exp: -1074 });
  }
  return fx(s, e - 1023 + 16383, INT_BIT | (frac << 11n));
}

function fxFromSingleBits(v) {
  const s = v >>> 31;
  const e = (v >>> 23) & 0xff;
  const frac = BigInt(v & 0x7fffff);
  if (e === 0xff) return fx(s, 0x7fff, INT_BIT | (frac << 40n));
  if (e === 0) {
    if (frac === 0n) return fx(s, 0, 0n);
    return fxPack({ s, m: frac, exp: -149 });
  }
  return fx(s, e - 127 + 16383, INT_BIT | (frac << 40n));
}

const FX_DV = new DataView(new ArrayBuffer(8));

/** From a JS number (exact). */
function fxFromNumber(v) {
  FX_DV.setFloat64(0, v, true);
  return fxFromDoubleBits(FX_DV.getUint32(4, true), FX_DV.getUint32(0, true));
}

/** From a signed BigInt (exact for 64-bit values). */
function fxFromBigInt(v) {
  const s = v < 0n ? 1 : 0;
  const m = s ? -v : v;
  return fxPack(fxRound(s, m, 0, FMT_X, RC_NEAREST));
}

/**
 * To a 64-bit double's bits with a rounding mode.
 * @returns {{hi: number, lo: number, flags: number}}
 */
function fxToDoubleBits(x, rc) {
  if (fxIsNaN(x)) {
    const frac = (x.m >> 11n) & ((1n << 52n) - 1n);
    const q = frac | (1n << 51n);
    return {
      hi: (x.s << 31) | 0x7ff00000 | Number(q >> 32n),
      lo: Number(q & 0xffffffffn),
      flags: fxIsSignaling(x) ? FX_IE : 0,
    };
  }
  if (fxIsInf(x)) return { hi: (x.s << 31) | 0x7ff00000, lo: 0, flags: 0 };
  const u = fxUnpack(x);
  const r = fxRound(u.s, u.m, u.exp, FMT_D, rc);
  if (r.inf) return { hi: (r.s << 31) | 0x7ff00000, lo: 0, flags: r.flags };
  if (r.m === 0n) return { hi: r.s << 31, lo: 0, flags: r.flags };
  const n = bitLen(r.m);
  const E = r.exp + n - 1;
  let bits;
  if (E < -1022) bits = r.m << BigInt(r.exp + 1074);
  else
    bits =
      (BigInt(E + 1023) << 52n) |
      ((r.m << BigInt(53 - n)) & ((1n << 52n) - 1n));
  return {
    hi: ((r.s << 31) | Number(bits >> 32n)) >>> 0,
    lo: Number(bits & 0xffffffffn),
    flags: r.flags,
  };
}

/** To a single's bits with a rounding mode. */
function fxToSingleBits(x, rc) {
  if (fxIsNaN(x)) {
    const frac = Number((x.m >> 40n) & 0x7fffffn) | 0x400000;
    return {
      v: ((x.s << 31) | 0x7f800000 | frac) >>> 0,
      flags: fxIsSignaling(x) ? FX_IE : 0,
    };
  }
  if (fxIsInf(x)) return { v: ((x.s << 31) | 0x7f800000) >>> 0, flags: 0 };
  const u = fxUnpack(x);
  const r = fxRound(u.s, u.m, u.exp, FMT_S, rc);
  if (r.inf) return { v: ((r.s << 31) | 0x7f800000) >>> 0, flags: r.flags };
  if (r.m === 0n) return { v: (r.s << 31) >>> 0, flags: r.flags };
  const n = bitLen(r.m);
  const E = r.exp + n - 1;
  const m = Number(r.m);
  const bits =
    E < -126
      ? m * Math.pow(2, r.exp + 149)
      : ((E + 127) << 23) | ((m * Math.pow(2, 24 - n)) & 0x7fffff);
  return { v: ((r.s << 31) | bits) >>> 0, flags: r.flags };
}

/** To a JS number, rounding to nearest. */
function fxToNumber(x) {
  const d = fxToDoubleBits(x, RC_NEAREST);
  FX_DV.setUint32(4, d.hi, true);
  FX_DV.setUint32(0, d.lo, true);
  return FX_DV.getFloat64(0, true);
}

/**
 * Round to an integer by a rounding mode.
 * @returns {{v: bigint, flags: number}}
 */
function fxToBigInt(x, rc) {
  const u = fxUnpack(x);
  if (u.exp >= 0)
    return { v: (u.s ? -1n : 1n) * (u.m << BigInt(u.exp)), flags: 0 };
  const sh = -u.exp;
  if (sh > 70) {
    // |x| < 1/2^6: only the rounding direction matters
    const nz = u.m !== 0n;
    let v = 0n;
    if (nz && ((rc === RC_UP && !u.s) || (rc === RC_DOWN && u.s))) v = 1n;
    return { v: u.s ? -v : v, flags: nz ? FX_PE : 0 };
  }
  const b = BigInt(sh);
  let kept = u.m >> b;
  const rem = u.m & ((1n << b) - 1n);
  let flags = 0;
  if (rem) {
    flags = FX_PE;
    const half = 1n << (b - 1n);
    let inc;
    if (rc === RC_NEAREST)
      inc = rem > half || (rem === half && (kept & 1n) === 1n);
    else if (rc === RC_DOWN) inc = u.s === 1;
    else if (rc === RC_UP) inc = u.s === 0;
    else inc = false;
    if (inc) kept += 1n;
  }
  return { v: u.s ? -kept : kept, flags };
}

/** Integer square root of a BigInt. */
function isqrt(n) {
  if (n < 2n) return n;
  let x = 1n << BigInt((bitLen(n) >> 1) + 1);
  for (;;) {
    const y = (x + n / x) >> 1n;
    if (y >= x) return x;
    x = y;
  }
}

/**
 * x87 arithmetic in exact precision with one rounding.
 * Each returns {r, flags, up}.
 */
class FxMath {
  /** @param {{p, emin, emax}} fmt @param {number} rc */
  constructor(fmt, rc) {
    this.fmt = fmt;
    this.rc = rc;
  }

  /** NaN operand rules: signaling raises IE; the larger significand wins. */
  static nan(a, b) {
    let flags = 0;
    if (fxIsSignaling(a) || (b && fxIsSignaling(b))) flags |= FX_IE;
    const q = (x) => fx(x.s, x.e, x.m | QUIET_BIT | INT_BIT);
    let r;
    if (fxIsNaN(a) && b && fxIsNaN(b))
      r = (a.m & ~QUIET_BIT) >= (b.m & ~QUIET_BIT) ? q(a) : q(b);
    else r = fxIsNaN(a) ? q(a) : q(b);
    return { r, flags, up: false };
  }

  static invalid() {
    return { r: FX_INDEFINITE, flags: FX_IE, up: false };
  }

  done(s, m, exp) {
    const rr = fxRound(s, m, exp, this.fmt, this.rc);
    return { r: fxPack(rr), flags: rr.flags, up: rr.up };
  }

  static denormFlag(a, b) {
    return (a.e === 0 && a.m !== 0n) || (b && b.e === 0 && b.m !== 0n)
      ? FX_DE
      : 0;
  }

  add(a, b, negB) {
    if (fxIsNaN(a) || fxIsNaN(b)) return FxMath.nan(a, b);
    if (fxIsUnnormal(a) || fxIsUnnormal(b)) return FxMath.invalid();
    const bs = negB ? b.s ^ 1 : b.s;
    if (fxIsInf(a) || fxIsInf(b)) {
      if (fxIsInf(a) && fxIsInf(b) && a.s !== bs) return FxMath.invalid();
      return { r: fxIsInf(a) ? a : fx(bs, b.e, b.m), flags: 0, up: false };
    }
    const de = FxMath.denormFlag(a, b);
    const A = fxUnpack(a);
    const B = fxUnpack(b);
    B.s = bs;
    if (A.m === 0n && B.m === 0n) {
      const s = A.s === B.s ? A.s : this.rc === RC_DOWN ? 1 : 0;
      return { r: fx(s, 0, 0n), flags: de, up: false };
    }
    if (A.m === 0n) return this.withFlags(this.done(B.s, B.m, B.exp), de);
    if (B.m === 0n) return this.withFlags(this.done(A.s, A.m, A.exp), de);
    // align; a far smaller operand only contributes a sticky bit
    let [P, Q] = A.exp + bitLen(A.m) >= B.exp + bitLen(B.m) ? [A, B] : [B, A];
    const topP = P.exp + bitLen(P.m);
    const topQ = Q.exp + bitLen(Q.m);
    if (topP - topQ > 140) Q = { s: Q.s, m: 1n, exp: topP - 200 };
    const base = Math.min(P.exp, Q.exp);
    const vp = P.m << BigInt(P.exp - base);
    const vq = Q.m << BigInt(Q.exp - base);
    let sum = (P.s ? -vp : vp) + (Q.s ? -vq : vq);
    if (sum === 0n)
      return {
        r: fx(this.rc === RC_DOWN ? 1 : 0, 0, 0n),
        flags: de,
        up: false,
      };
    const s = sum < 0n ? 1 : 0;
    if (s) sum = -sum;
    return this.withFlags(this.done(s, sum, base), de);
  }

  mul(a, b) {
    if (fxIsNaN(a) || fxIsNaN(b)) return FxMath.nan(a, b);
    if (fxIsUnnormal(a) || fxIsUnnormal(b)) return FxMath.invalid();
    const s = a.s ^ b.s;
    if (fxIsInf(a) || fxIsInf(b)) {
      if (fxIsZero(a) || fxIsZero(b)) return FxMath.invalid();
      return { r: fx(s, 0x7fff, INT_BIT), flags: 0, up: false };
    }
    const de = FxMath.denormFlag(a, b);
    const A = fxUnpack(a);
    const B = fxUnpack(b);
    if (A.m === 0n || B.m === 0n)
      return { r: fx(s, 0, 0n), flags: de, up: false };
    return this.withFlags(this.done(s, A.m * B.m, A.exp + B.exp), de);
  }

  div(a, b) {
    if (fxIsNaN(a) || fxIsNaN(b)) return FxMath.nan(a, b);
    if (fxIsUnnormal(a) || fxIsUnnormal(b)) return FxMath.invalid();
    const s = a.s ^ b.s;
    if (fxIsInf(a)) {
      if (fxIsInf(b)) return FxMath.invalid();
      return { r: fx(s, 0x7fff, INT_BIT), flags: 0, up: false };
    }
    if (fxIsInf(b)) return { r: fx(s, 0, 0n), flags: 0, up: false };
    const de = FxMath.denormFlag(a, b);
    const A = fxUnpack(a);
    const B = fxUnpack(b);
    if (B.m === 0n) {
      if (A.m === 0n) return FxMath.invalid();
      return { r: fx(s, 0x7fff, INT_BIT), flags: FX_ZE, up: false };
    }
    if (A.m === 0n) return { r: fx(s, 0, 0n), flags: de, up: false };
    const k = Math.max(0, 70 + bitLen(B.m) - bitLen(A.m));
    const num = A.m << BigInt(k);
    let q = num / B.m;
    let exp = A.exp - B.exp - k;
    if (num % B.m !== 0n) {
      q = (q << 1n) | 1n;
      exp -= 1;
    }
    return this.withFlags(this.done(s, q, exp), de);
  }

  sqrt(a) {
    if (fxIsNaN(a)) return FxMath.nan(a);
    if (fxIsUnnormal(a)) return FxMath.invalid();
    if (fxIsZero(a)) return { r: a, flags: 0, up: false };
    if (a.s) return FxMath.invalid();
    if (fxIsInf(a)) return { r: a, flags: 0, up: false };
    const A = fxUnpack(a);
    let k = Math.max(0, 140 - bitLen(A.m));
    if ((A.exp - k) & 1) k++;
    const M = A.m << BigInt(k);
    let r = isqrt(M);
    let exp = (A.exp - k) / 2;
    if (r * r !== M) {
      r = (r << 1n) | 1n;
      exp -= 1;
    }
    return this.withFlags(this.done(0, r, exp), FxMath.denormFlag(a));
  }

  /** Round to an integer value by the rounding mode (frndint). */
  roundInt(a) {
    if (fxIsNaN(a)) return FxMath.nan(a);
    if (fxIsUnnormal(a)) return FxMath.invalid();
    if (fxIsInf(a) || fxIsZero(a)) return { r: a, flags: 0, up: false };
    const { v, flags } = fxToBigInt(a, this.rc);
    if (v === 0n) return { r: fx(a.s, 0, 0n), flags, up: false };
    const r = fxFromBigInt(v);
    return { r, flags, up: false };
  }

  /** Scale by 2^trunc(b) (fscale). */
  scale(a, b) {
    if (fxIsUnnormal(a) || fxIsUnnormal(b)) return FxMath.invalid();
    if (fxIsNaN(a) || fxIsNaN(b)) return FxMath.nan(a, b);
    if (fxIsInf(b)) {
      if (b.s && fxIsInf(a)) return FxMath.invalid();
      if (!b.s && fxIsZero(a)) return FxMath.invalid();
      return {
        r: b.s ? fx(a.s, 0, 0n) : fx(a.s, 0x7fff, INT_BIT),
        flags: 0,
        up: false,
      };
    }
    if (fxIsInf(a) || fxIsZero(a)) return { r: a, flags: 0, up: false };
    const n = fxToBigInt(b, RC_ZERO).v;
    const lim = 70000n;
    const sh = Number(n > lim ? lim : n < -lim ? -lim : n);
    const A = fxUnpack(a);
    const rr = fxRound(A.s, A.m, A.exp + sh, FMT_X, this.rc);
    return { r: fxPack(rr), flags: rr.flags, up: rr.up };
  }

  withFlags(res, f) {
    res.flags |= f;
    return res;
  }
}

/**
 * Compare two values.
 * @returns {number} -1, 0, 1, or NaN when unordered
 */
function fxCompare(a, b) {
  if (fxIsNaN(a) || fxIsNaN(b)) return NaN;
  const za = fxIsZero(a);
  const zb = fxIsZero(b);
  if (za && zb) return 0;
  if (a.s !== b.s) return a.s ? -1 : 1;
  const sign = a.s ? -1 : 1;
  if (fxIsInf(a) || fxIsInf(b)) {
    if (fxIsInf(a) && fxIsInf(b)) return 0;
    return fxIsInf(a) ? sign : -sign;
  }
  const A = fxUnpack(a);
  const B = fxUnpack(b);
  const ta = A.m === 0n ? -Infinity : A.exp + bitLen(A.m);
  const tb = B.m === 0n ? -Infinity : B.exp + bitLen(B.m);
  if (ta !== tb) return ta > tb ? sign : -sign;
  const base = Math.min(A.exp, B.exp);
  const va = A.m << BigInt(A.exp - base);
  const vb = B.m << BigInt(B.exp - base);
  return va === vb ? 0 : va > vb ? sign : -sign;
}

/**
 * Partial remainder (fprem, or fprem1 when `ieee`), computed exactly.
 * @returns {{r, flags, q: bigint}} q is the low quotient bits
 */
function fxRemainder(a, b, ieee) {
  if (fxIsNaN(a) || fxIsNaN(b)) return { ...FxMath.nan(a, b), q: 0n };
  if (fxIsInf(a) || fxIsZero(b) || fxIsUnnormal(a) || fxIsUnnormal(b))
    return { ...FxMath.invalid(), q: 0n };
  if (fxIsInf(b) || fxIsZero(a)) return { r: a, flags: 0, q: 0n };
  const A = fxUnpack(a);
  const B = fxUnpack(b);
  const base = Math.min(A.exp, B.exp);
  const va = A.m << BigInt(A.exp - base);
  const vb = B.m << BigInt(B.exp - base);
  // exponent difference of 64 or more: one partial step, reduced by y*2^(D-N), C2 set
  const D = A.exp + bitLen(A.m) - (B.exp + bitLen(B.m));
  if (D >= 64) {
    const sh = BigInt(D - (32 + (D % 32)));
    const q = va / (vb << sh);
    const mag = va - q * (vb << sh);
    if (mag === 0n)
      return { r: fx(a.s, 0, 0n), flags: 0, q: 0n, partial: true };
    const rr = fxRound(a.s, mag, base, FMT_X, RC_NEAREST);
    return { r: fxPack(rr), flags: rr.flags & FX_UE, q: 0n, partial: true };
  }
  let q = va / vb;
  let r = va - q * vb;
  if (ieee) {
    const twice = r << 1n;
    if (twice > vb || (twice === vb && (q & 1n) === 1n)) {
      q += 1n;
      r -= vb;
    }
  }
  const s = r < 0n ? a.s ^ 1 : a.s;
  const mag = r < 0n ? -r : r;
  if (mag === 0n) return { r: fx(a.s, 0, 0n), flags: 0, q };
  const rr = fxRound(s, mag, base, FMT_X, RC_NEAREST);
  return { r: fxPack(rr), flags: rr.flags & FX_UE, q };
}

/** Hardware values of the load-constant instructions (round to nearest). */
const FX_CONST = {
  one: FX_ONE,
  l2t: fx(0, 0x4000, 0xd49a784bcd1b8afen),
  l2e: fx(0, 0x3fff, 0xb8aa3b295c17f0bcn),
  pi: fx(0, 0x4000, 0xc90fdaa22168c235n),
  lg2: fx(0, 0x3ffd, 0x9a209a84fbcff799n),
  ln2: fx(0, 0x3ffe, 0xb17217f7d1cf79acn),
  zero: FX_ZERO,
};

if (typeof module !== 'undefined' && module.exports)
  module.exports = {
    RC_NEAREST,
    RC_DOWN,
    RC_UP,
    RC_ZERO,
    FX_IE,
    FX_DE,
    FX_ZE,
    FX_OE,
    FX_UE,
    FX_PE,
    FMT_X,
    FMT_D,
    FMT_S,
    FMT_PC,
    FX_ZERO,
    FX_ONE,
    FX_INDEFINITE,
    FX_CONST,
    M64,
    INT_BIT,
    fx,
    fxIsNaN,
    fxIsInf,
    fxIsZero,
    fxIsSignaling,
    fxIsUnnormal,
    fxUnpack,
    fxRound,
    fxPack,
    fxFromBytes,
    fxToBytes,
    fxFromDoubleBits,
    fxFromSingleBits,
    fxFromNumber,
    fxFromBigInt,
    fxToDoubleBits,
    fxToSingleBits,
    fxToNumber,
    fxToBigInt,
    fxCompare,
    fxRemainder,
    FxMath,
    bitLen,
  };
