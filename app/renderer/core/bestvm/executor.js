/**
 * @file The VM executor: one `case` per BEST2 opcode, plus flag arithmetic.
 * Extends Best2Vm (machine.js).
 */

if (typeof require === 'function' && typeof module !== 'undefined') {
  Object.assign(
    globalThis,
    require('./machine.js'),
    require('./operands.js'),
    require('./environment.js')
  );
}

/**
 * Flag test for each conditional jump (jt/jnt are in step()).
 * @type {Object<string, (f: import('./machine.js').VmFlags) => boolean>}
 */
const JUMP_TESTS = {
  jz: (f) => f.zero,
  jnz: (f) => !f.zero,
  jc: (f) => f.carry,
  jnc: (f) => !f.carry,
  jae: (f) => !f.carry,
  jbe: (f) => f.carry || f.zero,
  ja: (f) => !f.carry && !f.zero,
  jb: (f) => f.carry,
  jmi: (f) => f.sign,
  jpl: (f) => !f.sign,
  jv: (f) => f.overflow,
  jnv: (f) => !f.overflow,
  jg: (f) => !f.zero && f.sign === f.overflow,
  jge: (f) => f.sign === f.overflow,
  jl: (f) => f.sign !== f.overflow,
  jle: (f) => f.zero || f.sign !== f.overflow,
};

/**
 * Fixed width, signedness and EDIABAS result format of each erg* opcode.
 * @type {Object<string, [number, boolean, number]>} opcode -> [width, signed, format]
 */
const ERG_SPECS = {
  ergb: [1, false, 1],
  ergw: [2, false, 3],
  ergd: [4, false, 5],
  ergi: [2, true, 2],
  ergl: [4, true, 4],
};

/** Flag bits for `pushf`/`popf`. */
const FLAG_CARRY = 1;
const FLAG_ZERO = 2;
const FLAG_SIGN = 4;
const FLAG_OVERFLOW = 8;

/** `jt target, 32` aliases the unmapped trap bit 0. */
const TRAP_BIT_ALIAS_UNMAPPED = 32;

/** Trap bit of interface error IFH-0001; the errors up to IFH-0016 follow in order. */
const TRAP_IFH_FIRST = 11;
/** The last interface error with a trap bit of its own. */
const TRAP_IFH_LAST = 16;
/** Clock time one `ticks` read takes on the job's own clock, ms. */
const TICK_READ_MS = 1;

/**
 * The trap bit of an interface error, or -1 when it has none.
 * @param {*} err - An error with an `ifh` code such as 'IFH-0009'.
 * @returns {number}
 */
function ifhTrapBit(err) {
  const m = /^IFH-(\d{4})$/.exec((err && err.ifh) || '');
  const n = m ? Number(m[1]) : 0;
  return n >= 1 && n <= TRAP_IFH_LAST ? TRAP_IFH_FIRST + n - 1 : -1;
}

/** Interface name `xtype` reports; SGBDs branch on it. */
const INTERFACE_TYPE = 'OBD';

/** Interface version `xvers` reports (0xD1). */
const INTERFACE_VERSION = 209;

/**
 * CommParameter element width by the blob's byte 1.
 * @type {Object<number, number>}
 */
const COMM_PARAM_WIDTHS = { 0x00: 2, 0x01: 4, 0xff: 1 };

/** Offset of the baud rate in an EDIC CommParameter blob. */
const EDIC_BAUD_AT = 28;
/** Plausible EDIC baud range. */
const EDIC_BAUD_MIN = 1200;
const EDIC_BAUD_MAX = 500000;

const COMM_CONCEPT_MAX = 0x1ff;

/** BEST/2 `wait` is in seconds. */
const MS_PER_SECOND = 1000;

/**
 * Wrap a value to the unsigned range of a width.
 * @param {number} value
 * @param {number} width - Bytes.
 * @returns {number}
 */
function wrapToWidth(value, width) {
  const lim = 2 ** (8 * width);
  return ((value % lim) + lim) % lim;
}

/**
 * 32-bit two's-complement negation, unsigned.
 * @param {number} value
 * @returns {number}
 */
function negateU32(value) {
  return (0x100000000 - value) % 0x100000000;
}

/**
 * Unsigned 32-bit to signed.
 * @param {number} value
 * @returns {number}
 */
function toInt32(value) {
  return value >= 0x80000000 ? value - 0x100000000 : value;
}

/**
 * Zero-pad to two digits.
 * @param {number} n
 * @returns {string}
 */
function twoDigits(n) {
  return String(n).padStart(2, '0');
}

Object.assign(Best2Vm.prototype, {
  /**
   * Set Overflow when both operands share a sign the result lacks.
   * @param {number} v1
   * @param {number} v2
   * @param {number} result - Unwrapped.
   * @param {number} width - Bytes.
   * @returns {void}
   */
  setOverflow(v1, v2, result, width) {
    const sm = 2 ** (8 * width - 1);
    const s1 = (v1 & sm) !== 0,
      s2 = (v2 & sm) !== 0;
    const sr = (wrapToWidth(result, width) & sm) !== 0;
    this.flags.overflow = s1 === s2 && s1 !== sr;
  },

  /**
   * Set Zero and Sign from a result at a width.
   * @param {number} value - Unwrapped.
   * @param {number} width - Bytes.
   * @returns {void}
   */
  updateFlags(value, width) {
    const masked = wrapToWidth(value, width);
    this.flags.zero = masked === 0;
    this.flags.sign = masked >= 2 ** (8 * width - 1);
  },

  /**
   * Push `n` bytes, LSB first.
   * @param {number} value
   * @param {number} n
   * @returns {void}
   */
  pushBytes(value, n) {
    let v = value;
    for (let i = 0; i < n; i++) {
      this.stack.push(v & 0xff);
      v = Math.floor(v / 256);
    }
  },

  /**
   * Pop `n` bytes, MSB first; the caller checks the stack depth.
   * @param {number} n
   * @returns {number}
   */
  popValue(n) {
    let v = 0;
    for (let i = 0; i < n; i++) v = v * 256 + this.stack.pop();
    return v;
  },

  /**
   * Execute one instruction.
   * @param {string} name - Opcode.
   * @param {import('./machine.js').Operand[]} a
   * @param {number} pc - For error messages.
   * @returns {number|symbol|undefined} Jump target, STOP at `eoj`, or
   *   undefined to fall through.
   * @throws {VmError}
   */
  step(name, a, pc) {
    const A = a[0],
      B = a[1];
    const f = this.flags;

    switch (name) {
      case 'nop':
        return;
      case 'eoj':
        return STOP;

      // ---- stack (bytes, MSB on top) ----
      case 'push': {
        const w = this.widthOf(A);
        let v = this.val(A);
        if (opIsImm(A[0])) {
          // an immediate pushes 4 bytes
          this.pushBytes(v, 4);
          return;
        }
        this.pushBytes(v, w);
        return;
      }
      case 'pop': {
        const w = this.widthOf(A);
        if (this.stack.length < w) {
          this.store(A, 0);
          this.updateFlags(0, w);
          return;
        }
        const v = this.popValue(w);
        this.store(A, v);
        this.flags.overflow = false;
        this.updateFlags(v, w);
        return;
      }
      case 'atsp': {
        // read `pos` bytes down from the top without popping
        const w = this.widthOf(A);
        const pos = this.val(B);
        if (this.stack.length < w || pos < w) {
          this.store(A, 0);
          return;
        }
        let v = 0;
        for (let k = pos - w; k < pos; k++) {
          v = v * 256 + (this.stack[this.stack.length - 1 - k] ?? 0);
        }
        this.store(A, v);
        this.updateFlags(v, w);
        return;
      }
      case 'pushf': {
        const v =
          (f.carry ? FLAG_CARRY : 0) |
          (f.zero ? FLAG_ZERO : 0) |
          (f.sign ? FLAG_SIGN : 0) |
          (f.overflow ? FLAG_OVERFLOW : 0);
        this.pushBytes(v, 4);
        return;
      }
      case 'popf': {
        const v = this.stack.length >= 4 ? this.popValue(4) : 0;
        f.carry = !!(v & FLAG_CARRY);
        f.zero = !!(v & FLAG_ZERO);
        f.sign = !!(v & FLAG_SIGN);
        f.overflow = !!(v & FLAG_OVERFLOW);
        return;
      }

      case 'clear': {
        if (opIsStringReg(A)) {
          this.clearS(A[1]);
        } else {
          this.store(A, 0, false);
        }
        // same flags for every register type
        f.carry = false;
        f.zero = true;
        f.sign = false;
        f.overflow = false;
        return;
      }

      case 'move': {
        // String operands copy bytes; numbers are coerced to the destination width.
        const dstIsBytes =
          opIsStringReg(A) ||
          opIsRange(A[0]) ||
          B[0] === OpMode.IMM_STR ||
          opIsStringReg(B);
        if (dstIsBytes) {
          this.store(A, this.bytes(B), true);
          return;
        }
        const w = this.widthOf(A);
        const v = this.val(B, w);
        this.store(A, v);
        f.carry = false;
        f.overflow = false;
        this.updateFlags(v, w);
        return;
      }

      // ---- integer arithmetic ----
      case 'adds':
      case 'addc': {
        const w = this.widthOf(A);
        const x = this.val(A, w),
          y = this.val(B, w) + (name === 'addc' && f.carry ? 1 : 0);
        const sum = x + y;
        const lim = 2 ** (8 * w);
        f.carry = sum >= lim;
        this.setOverflow(x, y, sum, w);
        this.store(A, sum % lim);
        this.updateFlags(sum, w);
        return;
      }
      case 'subb':
      case 'subc': {
        const w = this.widthOf(A);
        const x = this.val(A, w),
          y = this.val(B, w) + (name === 'subc' && f.carry ? 1 : 0);
        const diff = x - y;
        f.carry = diff < 0;
        this.setOverflow(x, negateU32(y), diff, w);
        this.store(A, wrapToWidth(diff, w));
        this.updateFlags(diff, w);
        return;
      }
      case 'comp': {
        // Subtract without storing; negate in 32 bits, then mask (as EDIABAS).
        const w = this.widthOf(A);
        const x = this.val(A, w),
          y = this.val(B, w);
        const diff = x - y;
        f.carry = diff < 0;
        this.setOverflow(x, negateU32(y), diff, w);
        this.updateFlags(diff, w);
        return;
      }
      case 'mult': {
        // Signed 32-bit wrapping multiply; a register arg1 gets the high half
        // (always 0 at width 4).
        const w = this.widthOf(A);
        const lim = 2 ** (8 * w),
          half = lim / 2;
        const sx = (() => {
          const v = this.val(A, w);
          return v >= half ? v - lim : v;
        })();
        const sy = (() => {
          const v = this.val(B, w);
          return v >= half ? v - lim : v;
        })();
        const result = (w === 4 ? Math.imul(sx | 0, sy | 0) : sx * sy) >>> 0;
        this.store(A, result % lim);
        f.overflow = false;
        this.updateFlags(result, w);
        if (opIsNumReg(B)) {
          this.store(B, Math.floor(result / lim) % lim);
        }
        return;
      }
      case 'div':
      case 'divs': {
        // 32-bit signed division at every width; a register arg1 gets the remainder.
        const w = this.widthOf(A);
        const x = toInt32(this.val(A, w)),
          y = toInt32(this.val(B, w));
        if (y === 0) {
          // Divide by zero: trap, keep arg0, zero remainder.
          this.trapBit = TRAP_UNMAPPED;
          f.overflow = false;
          this.updateFlags(0, w);
          if (opIsNumReg(B)) {
            this.store(B, 0);
          }
          return;
        }
        const q = Math.trunc(x / y),
          rem = x % y;
        const stored = wrapToWidth(q, w);
        this.store(A, stored);
        f.overflow = false;
        this.updateFlags(stored, w);
        if (opIsNumReg(B)) {
          this.store(B, wrapToWidth(rem, w));
        }
        return;
      }
      case 'mod': {
        const w = this.widthOf(A);
        const d = this.val(B);
        const r = d === 0 ? 0 : this.val(A) % d;
        this.store(A, r);
        this.updateFlags(r, w);
        return;
      }
      case 'and':
      case 'or':
      case 'xor': {
        const w = this.widthOf(A);
        const x = BigInt(this.val(A, w)),
          y = BigInt(this.val(B, w));
        const r = Number(
          name === 'and' ? x & y : name === 'or' ? x | y : x ^ y
        );
        this.store(A, r);
        this.updateFlags(r, w);
        return;
      }
      case 'not': {
        const w = this.widthOf(A);
        const lim = 2 ** (8 * w);
        const r = lim - 1 - this.val(A);
        this.store(A, r);
        this.updateFlags(r, w);
        return;
      }
      case 'asl':
      case 'lsl': {
        const w = this.widthOf(A);
        const n = this.val(B);
        const v = this.val(A, w);
        const r = v * 2 ** n;
        // Carry = last bit shifted out; unchanged for a zero count.
        if (n > 0)
          f.carry = n <= 8 * w && Math.floor(v / 2 ** (8 * w - n)) % 2 === 1;
        this.store(A, r % 2 ** (8 * w));
        this.updateFlags(r, w);
        return;
      }
      case 'lsr':
      case 'asr': {
        // asr keeps the sign, lsr shifts in zeros; carry = last bit out.
        const w = this.widthOf(A);
        const n = this.val(B);
        const lim = 2 ** (8 * w);
        const u = this.val(A, w);
        let v = u;
        if (name === 'asr' && v >= lim / 2) v -= lim;
        if (n > 0 && n <= 8 * w) {
          f.carry = Math.floor(u / 2 ** (n - 1)) % 2 === 1;
        }
        const r = Math.floor(v / 2 ** n);
        this.store(A, wrapToWidth(r, w));
        this.updateFlags(r, w);
        return;
      }

      // ---- float ----
      case 'fix2flt':
      case 'ufix2flt': {
        // fix2flt sign-extends by the source width; ufix2flt does not.
        const w = this.widthOf(B) || 4;
        let v = this.val(B, w);
        if (name === 'fix2flt') {
          const lim = 2 ** (8 * w);
          if (v >= lim / 2) v -= lim;
        }
        this.fregs.set(A[1], v);
        return;
      }
      case 'flt2fix': {
        const w = this.widthOf(A);
        const v = Math.trunc(this.getReg(B[1]));
        this.store(A, wrapToWidth(v, w));
        this.updateFlags(v, w);
        return;
      }
      case 'fadd':
      case 'fsub':
      case 'fmul':
      case 'fdiv': {
        const x = this.getReg(A[1]);
        const y = this.floatOf(B);
        let r;
        if (name === 'fadd') r = x + y;
        else if (name === 'fsub') r = x - y;
        else if (name === 'fmul') r = x * y;
        else {
          // an infinite or NaN quotient traps
          r = x / y;
          if (!Number.isFinite(r)) this.trapBit = TRAP_FLOAT;
        }
        this.fregs.set(A[1], r);
        return;
      }
      case 'fcomp': {
        // set flags so both signed and unsigned jumps read as < and >
        const x = this.floatOf(A),
          y = this.floatOf(B);
        f.zero = x === y;
        f.sign = x < y;
        f.carry = x < y;
        f.overflow = false;
        return;
      }
      case 'y42flt':
      case 'y82flt': {
        // 4/8 bytes to IEEE float, little-endian
        const n = name === 'y42flt' ? 4 : 8;
        const [m, a, b, c] = B;
        let src;
        if (opIsIndexed(m)) {
          const raw = this.getSraw(a);
          let i = m === OpMode.IDX_IMM ? b : this.getReg(b);
          if (m === OpMode.IDX_REG_IMM) i += c || 0;
          src = raw.slice(i, i + n);
        } else {
          src = Uint8Array.from(this.bytes(B)).slice(0, n);
        }
        const buf = new Uint8Array(n);
        buf.set(src.slice(0, n));
        const dv = new DataView(buf.buffer);
        this.fregs.set(
          A[1],
          n === 4 ? dv.getFloat32(0, true) : dv.getFloat64(0, true)
        );
        return;
      }
      case 'flt2y4':
      case 'flt2y8': {
        const n = name === 'flt2y4' ? 4 : 8;
        const buf = new Uint8Array(n);
        const dv = new DataView(buf.buffer);
        const v = this.getReg(B[1]);
        if (n === 4) dv.setFloat32(0, v, true);
        else dv.setFloat64(0, v, true);
        this.store(A, buf, true);
        return;
      }
      case 'a2flt': {
        const txt = this.textOf(B);
        this.fregs.set(A[1], Best2Codec.parseNum(txt));
        return;
      }
      case 'a2fix': {
        // integer parse with 0x hex and 0y binary
        const w = this.widthOf(A);
        const txt = this.textOf(B);
        const v = Best2Codec.strToValue(txt);
        this.store(A, wrapToWidth(v, w));
        // flags cleared whatever the value
        f.zero = false;
        f.sign = false;
        f.overflow = false;
        return;
      }
      case 'flt2a': {
        this.storeText(
          A,
          Best2Codec.fltText(this.getReg(B[1]), this.floatPrecision)
        );
        return;
      }
      case 'setflt': {
        // significant digits for later flt2a
        this.floatPrecision = Math.max(1, this.val(A) >>> 0);
        return;
      }
      case 'cfgig':
      case 'cfgsg': {
        // Engine config: only the keys SGBDs ask for; others leave the register.
        const key = String(this.textOf(B) || '').toUpperCase();
        if (name === 'cfgig') {
          if (key === 'SIMULATION') this.store(A, 0);
          else if (key === 'RETRYCOMM') this.store(A, 1);
          return;
        }
        if (key === 'BIPECUFILE') {
          this.storeText(A, String((this.code && this.code.sgbd) || ''));
        } else if (key === 'SIMULATION') this.storeText(A, '0');
        else if (key === 'RETRYCOMM') this.storeText(A, '1');
        return;
      }
      case 'fix2a':
      case 'ufix2a': {
        this.storeText(A, String(this.val(B)));
        return;
      }
      case 'fix2dez':
      case 'ufix2dez': {
        // width from the source
        const w = this.widthOf(B) || 1;
        let v = this.val(B);
        if (name === 'fix2dez') {
          const lim = 2 ** (8 * w);
          if (v >= lim / 2) v -= lim;
        }
        this.storeText(A, String(v));
        return;
      }

      // ---- byte/text conversions ----
      case 'fix2hex':
      case 'ufix2hex': {
        // "0x" plus 2/4/8 hex digits by source width; table lookups rely on it.
        const w = this.widthOf(B) || 1;
        const digits = w >= 4 ? 8 : w === 2 ? 4 : 2;
        const v = this.val(B);
        const txt =
          '0x' + (v >>> 0).toString(16).toUpperCase().padStart(digits, '0');
        this.storeText(A, txt);
        return;
      }
      case 'y2hex': {
        let s = '';
        for (const x of this.bytes(B)) {
          s += x.toString(16).toUpperCase().padStart(2, '0');
        }
        this.storeText(A, s);
        return;
      }
      case 'y2bcd': {
        // a nibble above 9 prints '*'
        let s = '';
        for (const x of this.bytes(B)) {
          for (const n of [(x >> 4) & 0xf, x & 0xf]) {
            s += n <= 9 ? String(n) : '*';
          }
        }
        this.storeText(A, s);
        return;
      }
      case 'hex2y': {
        const txt = Best2Codec.cstr(this.bytes(B)).replace(/[^0-9A-Fa-f]/g, '');
        const out = new Uint8Array(Math.floor(txt.length / 2));
        for (let i = 0; i < out.length; i++) {
          out[i] = parseInt(txt.substr(i * 2, 2), 16);
        }
        this.store(A, out, true);
        return;
      }

      // ---- strings ----
      case 'slen':
      case 'strlen': {
        const b = this.bytes(B);
        const n = name === 'strlen' ? Best2Codec.cstr(b).length : b.length;
        this.store(A, n);
        this.updateFlags(n, this.widthOf(A));
        return;
      }
      case 'scat':
      case 'strcat': {
        const x = this.bytes(A),
          y = this.bytes(B);
        const base =
          name === 'strcat' ? Best2Codec.strBytes(Best2Codec.cstr(x)) : x;
        const add =
          name === 'strcat' ? Best2Codec.strBytes(Best2Codec.cstr(y)) : y;
        const out = new Uint8Array(base.length + add.length);
        out.set(base);
        out.set(add, base.length);
        this.store(A, out, true);
        return;
      }
      case 'scut': {
        // Removes len-1 bytes (len counts the NUL). Unverified right after a
        // storeText, which keeps its NUL; don't change without engine evidence.
        const reg = A[1];
        const buf = this.getS(reg);
        const n = Math.max(0, this.val(B) - 1);
        this.setS(
          reg,
          n >= buf.length ? new Uint8Array(0) : buf.slice(0, buf.length - n)
        );
        return;
      }
      case 'spaste': {
        // insert; nothing at or past the end
        const reg = A[1];
        const idx = A[0] === OpMode.IDX_IMM ? A[2] : this.getReg(A[2]);
        const src = this.bytes(B);
        const buf = this.getS(reg);
        if (idx >= buf.length) return;
        const out = new Uint8Array(buf.length + src.length);
        out.set(buf.slice(0, idx), 0);
        out.set(src, idx);
        out.set(buf.slice(idx), idx + src.length);
        this.setS(reg, out);
        return;
      }
      case 'scmp': {
        // Zero means equal
        const x = this.bytes(A),
          y = this.bytes(B);
        f.zero = x.length === y.length && x.every((v, i) => v === y[i]);
        return;
      }
      case 'strcmp': {
        // Inverted: Zero means the strings differ.
        const xs = Best2Codec.cstr(this.bytes(A));
        const ys = this.textOf(B);
        f.zero = xs !== ys;
        return;
      }
      case 'serase': {
        // Delete `len` bytes at the index, clipped to the string.
        const reg = A[1];
        const idx = A[0] === OpMode.IDX_IMM ? A[2] : this.getReg(A[2]);
        const n = this.val(B);
        const buf = this.getS(reg);
        const from = Math.max(0, Math.min(buf.length, idx));
        const to = Math.max(from, Math.min(buf.length, idx + Math.max(0, n)));
        const out = new Uint8Array(buf.length - (to - from));
        out.set(buf.subarray(0, from), 0);
        out.set(buf.subarray(to), from);
        this.setS(reg, out);
        return;
      }
      case 'srevrs': {
        const b = Uint8Array.from(this.bytes(A)).reverse();
        this.store(A, b, true);
        return;
      }
      case 'strim': {
        this.store(
          A,
          Best2Codec.strBytes(Best2Codec.cstr(this.bytes(A)).trim()),
          true
        );
        return;
      }
      case 'swap': {
        const [m, reg, bIdx, cLen] = A;
        const idx = this.resolveIdx(m, bIdx ?? 0);
        const n = this.resolveLen(m, cLen ?? 0);
        const buf = Uint8Array.from(this.getS(reg));
        const part = buf.slice(idx, idx + n).reverse();
        buf.set(part, idx);
        this.setS(reg, buf);
        return;
      }
      case 'setspc': {
        // separators and 1-based token number for the next stoken
        this.tokenSep = Best2Codec.cstr(this.bytes(A));
        this.tokenIdx = this.val(B);
        return;
      }
      case 'stoken': {
        // Store the selected token; Zero means no such token.
        const src = Best2Codec.cstr(this.bytes(B));
        const seps = this.tokenSep || ' ';
        const parts = src
          .split(
            new RegExp(`[${seps.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')}]+`)
          )
          .filter((t) => t !== '');
        const tok = this.tokenIdx >= 1 ? parts[this.tokenIdx - 1] : undefined;
        this.storeText(A, tok ?? '');
        f.zero = tok === undefined;
        return;
      }
      case 'test': {
        // AND that sets flags only
        const w = this.widthOf(A);
        const r = Number(BigInt(this.val(A)) & BigInt(this.val(B)));
        f.overflow = false;
        this.updateFlags(r, w);
        return;
      }
      case 'setc':
        f.carry = true;
        return;
      case 'clrc':
        f.carry = false;
        return;
      case 'clrv':
        f.overflow = false;
        return;
      case 'sett':
        this.trapBit = this.val(A) || TRAP_USER;
        return;
      case 'ssize': {
        const n = this.bytes(A).length;
        this.store(B, n);
        return;
      }

      // ---- control flow ----
      case 'jump':
        if (A[1] === null) throw new VmError(`unresolved jump at ${pc}`);
        return A[1];
      case 'jt':
      case 'jnt': {
        // With a bit: jump when the trap equals it; without: on any trap.
        // jnt without a bit copies an EDIABAS bug that SGBDs rely on.
        let hit;
        if (B && B[0] !== OpMode.NONE) {
          const bit = this.val(B, 1);
          hit =
            bit > 0
              ? this.trapBit === bit ||
                (this.trapBit === TRAP_UNMAPPED &&
                  bit === TRAP_BIT_ALIAS_UNMAPPED)
              : this.trapBit >= TRAP_USER;
        } else {
          hit = name === 'jt' ? this.trapBit >= 0 : this.trapBit >= TRAP_USER;
        }
        if (name === 'jnt') hit = !hit;
        if (!hit) return;
        if (A[1] === null) throw new VmError(`unresolved jump at ${pc}`);
        return A[1];
      }
      case 'clrt':
        this.trapBit = TRAP_CLEAN;
        return;
      case 'jz':
      case 'jnz':
      case 'jc':
      case 'jnc':
      case 'jae':
      case 'jbe':
      case 'ja':
      case 'jb':
      case 'jmi':
      case 'jpl':
      case 'jv':
      case 'jnv':
      case 'jg':
      case 'jge':
      case 'jl':
      case 'jle': {
        const test = JUMP_TESTS[name];
        if (!test) throw new VmError(`no test for ${name}`);
        if (!test(f)) return;
        if (A[1] === null) throw new VmError(`unresolved jump at ${pc}`);
        return A[1];
      }

      // ---- results ----
      case 'ergb':
      case 'ergw':
      case 'ergd':
      case 'ergi':
      case 'ergl': {
        const [w, signed, format] = ERG_SPECS[name];
        let v = this.val(B, w) % 2 ** (8 * w);
        if (signed && v >= 2 ** (8 * w - 1)) v -= 2 ** (8 * w);
        this.emit(this.textOf(A), v, format);
        return;
      }
      case 'ergr': {
        this.emit(this.textOf(A), this.floatOf(B), 8);
        return;
      }
      case 'ergs': {
        const txt = this.textOf(B);
        this.emit(this.textOf(A), txt, 6);
        return;
      }
      case 'ergy': {
        this.emit(this.textOf(A), Array.from(this.bytes(B)), 7);
        return;
      }
      case 'ergc': {
        // signed 8-bit number, not a character
        let v = this.val(B, 1) & 0xff;
        if (v >= 0x80) v -= 0x100;
        this.emit(this.textOf(A), v, 0);
        return;
      }
      case 'enewset':
        this.flush();
        return;
      case 'etag': {
        // Skip a result's block when the caller asked only for other results.
        if (!this.wanted || this.wanted.size === 0) return;
        const nm = B ? this.textOf(B) : '';
        if (this.wanted.has(String(nm || '').toUpperCase())) return;
        if (A[1] === null) throw new VmError(`unresolved etag at ${pc}`);
        return A[1];
      }

      // ---- tables ----
      case 'tabset':
      case 'tabsetex': {
        // tabsetex: arg1 names another SGBD file (empty keeps this one).
        const t = this.textOf(A);
        let rows;
        if (name === 'tabsetex') {
          const file = B ? this.textOf(B) : '';
          rows = file ? this.findExtTable(file, t) : this.findTable(t);
        } else {
          rows = this.findTable(t);
        }
        this.table = rows ? { name: t, rows, row: null } : null;
        // missing table traps; a found one clears the trap
        f.zero = !rows;
        this.trapBit = rows ? TRAP_CLEAN : TRAP_TABLE;
        return;
      }
      case 'tabseek':
      case 'tabseeku': {
        if (!this.table) {
          f.zero = true;
          this.trapBit = TRAP_TABLE;
          return;
        }
        // tabseek: case-insensitive text match; tabseeku: numeric. No wildcards.
        const col = this.textOf(A);
        const keyOp = B || A;
        const numeric = name === 'tabseeku';
        const keyNum = numeric ? this.val(keyOp) : null;
        const keyTxt = numeric ? null : this.textOf(keyOp).toLowerCase();
        const hit = this.table.rows.find((r) => {
          const c = sgbdTableCell(r, col);
          if (c === undefined) return false;
          if (numeric) return Best2Codec.strToValue(String(c)) === keyNum;
          return String(c).toLowerCase() === keyTxt;
        });
        // A miss selects the last (catch-all) row and sets Zero.
        this.table.row =
          hit || this.table.rows[this.table.rows.length - 1] || null;
        f.zero = !hit;
        return;
      }
      case 'tabget': {
        const col = this.textOf(B);
        const cell =
          this.table && this.table.row
            ? sgbdTableCell(this.table.row, col)
            : undefined;
        this.storeText(
          A,
          cell === undefined || cell === null ? '' : String(cell)
        );
        f.zero = cell === undefined || cell === null;
        return;
      }
      case 'tabrows': {
        // the header row counts
        this.store(A, this.table ? this.table.rows.length + 1 : 0);
        return;
      }
      case 'tabcols': {
        this.store(
          A,
          this.table && this.table.rows[0]
            ? Object.keys(this.table.rows[0]).length
            : 0
        );
        return;
      }
      case 'tabline': {
        // 0-based; out of range selects the last row and sets Zero.
        const i = this.val(A);
        if (!this.table) {
          f.zero = true;
          return;
        }
        const inRange = i >= 0 && i < this.table.rows.length;
        this.table.row = inRange
          ? this.table.rows[i]
          : this.table.rows[this.table.rows.length - 1] || null;
        f.zero = !inRange;
        return;
      }

      // ---- job arguments (1-based; Zero = missing or empty) ----
      case 'pars': {
        const parts = this.args();
        const i = this.val(B) - 1;
        f.zero = true;
        let txt = '';
        if (i >= 0 && i < parts.length && parts[i] !== '') {
          txt = parts[i];
          f.zero = false;
        }
        this.storeText(A, txt);
        return;
      }
      case 'parb':
      case 'parw':
      case 'parl':
      case 'pard':
      case 'pari': {
        const parts = this.args();
        const i = this.val(B) - 1;
        f.zero = true;
        f.carry = false;
        f.sign = false;
        f.overflow = false;
        let v = 0;
        if (i >= 0 && i < parts.length && parts[i] !== '') {
          v = Best2Codec.strToValue(parts[i]);
          f.zero = false;
        }
        this.store(A, v);
        return;
      }
      case 'parr': {
        const parts = this.args();
        const i = this.val(B) - 1;
        f.zero = true;
        f.carry = false;
        f.sign = false;
        f.overflow = false;
        let v = 0;
        if (i >= 0 && i < parts.length && parts[i] !== '') {
          v = Best2Codec.parseNum(parts[i]);
          f.zero = false;
        }
        this.fregs.set(A[1], v);
        return;
      }
      case 'parn': {
        const n = this.args().length;
        this.store(A, n);
        f.overflow = false;
        this.updateFlags(this.val(A), this.widthOf(A));
        return;
      }
      case 'pary': {
        // the whole binary argument
        f.zero = this.argBytes.length === 0;
        this.store(A, this.argBytes, true);
        return;
      }

      // ---- telegrams ----
      case 'xsend':
      case 'xsendf':
      case 'xsendr':
      case 'xsendex':
      case 'xrequf':
      case 'xraw': {
        // answer goes to arg0; request is arg1, else arg0
        const req = B ? this.bytes(B) : this.bytes(A);
        // Write guard: a write job never sends unless allowWrites is set.
        if (this.writeJob && !this.allowWrites) {
          throw new VmError(
            `refusing to transmit for write job ${this.jobName}: ` +
              'construct the VM with {allowWrites: true} to permit it'
          );
        }
        // pass wire parameters, plus any pending `wait`
        let comm = this.comm;
        if (this.pendingWaitMs) {
          comm = { ...(comm || {}), waitMs: this.pendingWaitMs };
          this.pendingWaitMs = 0;
        }
        let ans;
        try {
          ans = this.send(Array.from(req), comm) || [];
        } catch (e) {
          // An interface error the job masked sets its trap bit and leaves
          // the register as it was; any other ends the job.
          const bit = ifhTrapBit(e);
          if (bit < 0 || !((this.trapMask >>> bit) & 1)) throw e;
          this.passTime(e.elapsedMs);
          this.trapBit = bit;
          return;
        }
        this.passTime(ans.elapsedMs);
        if (ans.length > this.arraySize) {
          // Never half-store an oversized answer.
          throw new VmError(
            `answer of ${ans.length} bytes exceeds the ` +
              `job's array size (${this.arraySize})`
          );
        }
        this.answer = Uint8Array.from(ans);
        this.store(A, this.answer, true);
        f.zero = this.answer.length === 0;
        return;
      }

      // ---- environment ----
      // shared data persists across jobs in a session
      case 'shmset': {
        this.shared.set(this.shmKey(A), Uint8Array.from(this.bytes(B)));
        return;
      }
      case 'shmget': {
        // Carry = key absent
        const hit = this.shared.get(this.shmKey(B));
        f.carry = !hit;
        this.store(A, hit || new Uint8Array(0), true);
        return;
      }
      case 'xsetpar': {
        // Wire parameters for send().
        const raw = Array.from(this.bytes(A));
        // EDIC baud-rate blob: only the rate changes.
        if (raw.length >= EDIC_BAUD_AT + 4 && raw[0] === 0 && raw[1] === 0xff) {
          const baud = Best2Codec.leValue(raw, EDIC_BAUD_AT, 4);
          if (this.comm && baud >= EDIC_BAUD_MIN && baud <= EDIC_BAUD_MAX)
            this.comm = Object.assign({}, this.comm, { baud });
          return;
        }
        const width = raw.length >= 2 ? COMM_PARAM_WIDTHS[raw[1]] || 0 : 0;
        let words = [];
        if (width && raw.length % width === 0) {
          for (let i = 0; i + width - 1 < raw.length; i += width) {
            words.push(Best2Codec.leValue(raw, i, width));
          }
        }
        if (words.length >= 2 && words[0] > 0 && words[0] <= COMM_CONCEPT_MAX) {
          // New parameters keep the repeat count; the answer length goes
          // back to the concept's own until the next `xawlen`.
          const repeats = this.comm ? this.comm.repeats : undefined;
          this.comm = Best2Codec.decodeCommParams(words);
          if (repeats !== undefined) this.comm.repeats = repeats;
        }
        return;
      }
      case 'a2y': {
        // Hex text to bytes; Carry marks a non-hex character, where it stops.
        const txt = Best2Codec.cstr(this.bytes(B)).trim();
        const clean = txt.replace(/^0x/i, '');
        const out = [];
        let bad = false;
        for (let i = 0; i < clean.length;) {
          if (/[\s,;:]/.test(clean[i])) {
            i += 1;
            continue;
          }
          const pair = clean.slice(i, i + 2);
          if (!/^[0-9a-fA-F]{2}$/.test(pair)) {
            bad = true;
            break;
          }
          out.push(parseInt(pair, 16));
          i += 2;
        }
        this.store(A, Uint8Array.from(out), true);
        f.carry = bad;
        f.zero = out.length === 0;
        return;
      }
      case 'eerr': {
        // Fail rather than continue past a flash guard.
        throw new VmError(`SGBD raised error via eerr (trap ${this.trapBit})`);
      }
      case 'xtype': {
        this.store(
          A,
          Best2Codec.strBytes(this.interfaceType || INTERFACE_TYPE),
          true
        );
        return;
      }
      case 'xvers': {
        this.store(A, INTERFACE_VERSION);
        return;
      }
      case 'settmr': {
        // trap mask (not a timer): error bits the SGBD handles itself
        this.trapMask = this.val(A) >>> 0;
        return;
      }
      case 'gettmr': {
        this.store(A, this.trapMask >>> 0);
        return;
      }
      case 'ticks': {
        // ms; on the job's own clock each read takes a moment, owed to the wire
        if (this.now) {
          this.elapsedMs += TICK_READ_MS;
          this.pendingWaitMs = (this.pendingWaitMs || 0) + TICK_READ_MS;
        }
        this.store(A, this.clock().getTime() >>> 0);
        return;
      }
      case 'date': {
        // dd.MM.yyyy
        const d = this.clock();
        this.storeText(
          A,
          `${twoDigits(d.getDate())}.${twoDigits(d.getMonth() + 1)}.${d.getFullYear()}`
        );
        return;
      }
      case 'time': {
        const d = this.clock();
        this.storeText(
          A,
          `${twoDigits(d.getHours())}:${twoDigits(d.getMinutes())}:${twoDigits(d.getSeconds())}`
        );
        return;
      }
      case 'wait': {
        // Seconds; the transport waits before the next exchange.
        const ms = this.val(A) * MS_PER_SECOND;
        this.pendingWaitMs = (this.pendingWaitMs || 0) + ms;
        this.elapsedMs += ms;
        return;
      }
      case 'waitex': {
        // milliseconds
        this.pendingWaitMs = (this.pendingWaitMs || 0) + this.val(A);
        this.elapsedMs += this.val(A);
        return;
      }
      case 'generr': {
        // Raise an error into the trap register.
        this.trapBit = this.val(A) || TRAP_USER;
        return;
      }
      case 'fopen': {
        // No filesystem: every open fails.
        this.store(A, 0);
        f.zero = true;
        f.carry = true;
        return;
      }
      case 'freadln':
      case 'fread': {
        this.store(A, new Uint8Array(0), true);
        f.zero = true;
        f.carry = true;
        return;
      }
      case 'xawlen': {
        // DS2 answer length as int16 pairs, passed to the transport.
        const raw = Array.from(this.bytes(A));
        const al = [];
        for (let i = 0; i + 1 < raw.length; i += 2) {
          const v = raw[i] | (raw[i + 1] << 8);
          al.push(v & 0x8000 ? v - 0x10000 : v);
        }
        this.comm = Object.assign({}, this.comm || {}, { answerLen: al });
        return;
      }
      case 'xreps': {
        // resend count for unanswered telegrams, passed to the transport
        const n = this.val(A) >>> 0;
        this.comm = Object.assign({}, this.comm || {}, { repeats: n });
        return;
      }
      case 'xconnect':
        // The interface starts over: no repeats, the concept's own answer
        // length; the protocol set last stays.
        if (this.comm) {
          this.comm = Object.assign({}, this.comm, { repeats: 0 });
          delete this.comm.answerLen;
        }
        return;
      case 'xhangup':
      case 'xstopf':
      case 'xkeyb':
      case 'xkeybytes':
      case 'xprog':
      case 'xreset':
      case 'clrflt':
      case 'cfgss':
      case 'trap':
      case 'plink':
      case 'pjob':
      case 'pexec':
      case 'fclose':
      case 'fseekln':
      case 'fwrite':
      case 'ergsysi':
      case 'iupdate':
      case 'realf':
        return;

      default:
        throw new VmError(`unimplemented opcode ${name} at ${pc}`);
    }
  },
});

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    JUMP_TESTS,
    ERG_SPECS,
    FLAG_CARRY,
    FLAG_ZERO,
    FLAG_SIGN,
    FLAG_OVERFLOW,
    TRAP_BIT_ALIAS_UNMAPPED,
    INTERFACE_TYPE,
    INTERFACE_VERSION,
    COMM_PARAM_WIDTHS,
    COMM_CONCEPT_MAX,
    MS_PER_SECOND,
    wrapToWidth,
    negateU32,
    toInt32,
    twoDigits,
    ifhTrapBit,
  };
}
