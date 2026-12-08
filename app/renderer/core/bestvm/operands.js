/**
 * @file Operand addressing modes: reading, writing and sizing operands.
 * Extends Best2Vm (machine.js).
 */

if (typeof require === 'function' && typeof module !== 'undefined') {
  Object.assign(globalThis, require('./machine.js'));
}

/**
 * Operand addressing modes. Payloads: REG_* [name]; IMM* [value] (IMM32
 * also jump targets); IMM_STR [poolIndex]; IDX_* [reg, idx, off|len].
 */
const OpMode = Object.freeze({
  NONE: 0,
  REG_S: 1,
  REG_AB: 2,
  REG_I: 3,
  REG_L: 4,
  IMM8: 5,
  IMM16: 6,
  IMM32: 7,
  IMM_STR: 8,
  IDX_IMM: 9,
  IDX_REG: 10,
  IDX_REG_IMM: 11,
  IDX_IMM_LEN_IMM: 12,
  IDX_IMM_LEN_REG: 13,
  IDX_REG_LEN_IMM: 14,
  IDX_REG_LEN_REG: 15,
});

/**
 * Plain register?
 * @param {number} m
 * @returns {boolean}
 */
function opIsReg(m) {
  return m >= OpMode.REG_S && m <= OpMode.REG_L;
}

/**
 * Numeric immediate?
 * @param {number} m
 * @returns {boolean}
 */
function opIsImm(m) {
  return m >= OpMode.IMM8 && m <= OpMode.IMM32;
}

/**
 * Single indexed byte?
 * @param {number} m
 * @returns {boolean}
 */
function opIsIndexed(m) {
  return m >= OpMode.IDX_IMM && m <= OpMode.IDX_REG_IMM;
}

/**
 * Byte range?
 * @param {number} m
 * @returns {boolean}
 */
function opIsRange(m) {
  return m >= OpMode.IDX_IMM_LEN_IMM && m <= OpMode.IDX_REG_LEN_REG;
}

/**
 * Whole string register (`S0`, not `S0[i]`)?
 * @param {import('./machine.js').Operand} op
 * @returns {boolean}
 */
function opIsStringReg(op) {
  return opIsReg(op[0]) && !!op[1] && op[1][0] === 'S';
}

/**
 * Numeric register (not S)?
 * @param {import('./machine.js').Operand|undefined} op
 * @returns {boolean}
 */
function opIsNumReg(op) {
  return !!op && opIsReg(op[0]) && String(op[1])[0] !== 'S';
}

Object.assign(Best2Vm.prototype, {
  /**
   * Index of an indexed or ranged operand (immediate or register).
   * @param {number} mode
   * @param {number|string} a - Number or register name.
   * @returns {number}
   */
  resolveIdx(mode, a) {
    if (
      mode === OpMode.IDX_IMM ||
      mode === OpMode.IDX_IMM_LEN_IMM ||
      mode === OpMode.IDX_IMM_LEN_REG
    ) {
      return a; // imm
    }
    return this.getReg(a); // reg
  },

  /**
   * Length of a ranged operand (immediate or register).
   * @param {number} mode
   * @param {number|string} a - Number or register name.
   * @returns {number}
   */
  resolveLen(mode, a) {
    if (mode === OpMode.IDX_IMM_LEN_IMM || mode === OpMode.IDX_REG_LEN_IMM) {
      return a; // imm
    }
    return this.getReg(a);
  },

  /**
   * Read as an unsigned number; byte sources read `width` bytes
   * little-endian.
   * @param {import('./machine.js').Operand} op
   * @param {number} [width] - Bytes to read; default the whole source (one
   *   byte when indexed).
   * @returns {number}
   * @throws {VmError}
   */
  val(op, width) {
    const [m, a, b, c] = op;
    if (opIsImm(m)) return a;
    if (m === OpMode.IMM_STR) return 0;
    if (opIsReg(m)) {
      if (a[0] === 'S') {
        const buf = this.getS(a);
        return Best2Codec.leValue(buf, 0, width || buf.length);
      }
      return this.getReg(a);
    }
    if (opIsIndexed(m)) {
      const buf = this.getSraw(a); // whole buffer, past the length too
      let i = m === OpMode.IDX_IMM ? b : this.getReg(b);
      if (m === OpMode.IDX_REG_IMM) i += c || 0;
      return Best2Codec.leValue(buf, i, width || 1);
    }
    if (opIsRange(m)) {
      const buf = this.bytes(op);
      return Best2Codec.leValue(buf, 0, width || buf.length);
    }
    throw new VmError(`operand mode ${m} as value`);
  },

  /**
   * Read as bytes.
   * @param {import('./machine.js').Operand} op
   * @returns {Uint8Array} Treat as read-only.
   * @throws {VmError}
   */
  bytes(op) {
    const [m, a, b, c] = op;
    if (m === OpMode.IMM_STR) {
      const lit = this.code.strings[a];
      return Array.isArray(lit)
        ? Uint8Array.from(lit)
        : Best2Codec.strBytes(lit ?? '');
    }
    if (opIsReg(m)) {
      if (a[0] === 'S') return this.getS(a);
      const span = Best2Vm.regSpan(a);
      return this.regBuf.slice(span[0], span[0] + span[1]);
    }
    if (m === OpMode.IDX_IMM || m === OpMode.IDX_REG) {
      const buf = this.getSraw(a);
      const i = m === OpMode.IDX_IMM ? b : this.getReg(b);
      return i < buf.length ? buf.slice(i, i + 1) : new Uint8Array(0);
    }
    if (opIsRange(m)) {
      const buf = this.getSraw(a);
      const i = this.resolveIdx(m, b);
      const n = this.resolveLen(m, c);
      // reading past the end returns what exists
      return buf.slice(i, i + Math.max(0, n));
    }
    if (opIsImm(m)) {
      return Uint8Array.from([a & 0xff]);
    }
    throw new VmError(`operand mode ${m} as bytes`);
  },

  /**
   * Write to an operand.
   * @param {import('./machine.js').Operand} op
   * @param {number|Uint8Array|number[]} value
   * @param {boolean} [asBytes]
   * @returns {void}
   * @throws {VmError}
   */
  store(op, value, asBytes) {
    const [m, a, b, c] = op;
    if (opIsReg(m)) {
      if (asBytes) {
        if (a[0] === 'S') {
          this.setS(a, value);
          return;
        }
        const span = Best2Vm.regSpan(a);
        for (let i = 0; i < span[1]; i++) {
          this.regBuf[span[0] + i] = i < value.length ? value[i] : 0;
        }
        return;
      }
      this.setReg(a, value);
      return;
    }
    if (opIsIndexed(m)) {
      let i = m === OpMode.IDX_IMM ? b : this.getReg(b);
      if (m === OpMode.IDX_REG_IMM) i += c || 0;
      const d = this.sd(a);
      if (i >= d.buf.length) return; // over capacity: no write
      // a number stores as one byte
      const src = asBytes ? value : Uint8Array.from([Number(value) & 0xff]);
      for (let k = 0; k < src.length && i + k < d.buf.length; k++) {
        d.buf[i + k] = src[k];
      }
      d.len = Math.max(d.len, i + src.length); // grows, never shrinks
      return;
    }
    if (opIsRange(m)) {
      const i = this.resolveIdx(m, b);
      const n = this.resolveLen(m, c);
      const src = asBytes ? value : Uint8Array.from([Number(value) & 0xff]);
      const d = this.sd(a);
      for (let k = 0; k < n && i + k < d.buf.length; k++) {
        d.buf[i + k] = k < src.length ? src[k] : 0;
      }
      d.len = Math.max(d.len, Math.min(i + Math.max(0, n), d.buf.length));
      return;
    }
    throw new VmError(`operand mode ${m} as destination`);
  },

  /**
   * Store text plus a NUL (none for empty text); `scmp` relies on the NUL.
   * @param {import('./machine.js').Operand} op
   * @param {*} txt
   * @returns {void}
   */
  storeText(op, txt) {
    const b = Best2Codec.strBytes(String(txt ?? ''));
    if (b.length === 0) {
      this.store(op, b, true);
      return;
    }
    const out = new Uint8Array(b.length + 1);
    out.set(b);
    this.store(op, out, true);
  },

  /**
   * Operand width in bytes; arithmetic uses the destination's.
   * @param {import('./machine.js').Operand} op
   * @returns {number} 0 for a mode without one.
   */
  widthOf(op) {
    const m = op[0];
    if (opIsReg(m)) {
      const r = op[1];
      if (r[0] === 'S') return this.getS(r).length;
      const span = Best2Vm.regSpan(r);
      return span ? span[1] : 4;
    }
    if (m === OpMode.IMM8) return 1;
    if (m === OpMode.IMM16) return 2;
    if (m === OpMode.IMM32) return 4;
    if (m === OpMode.IMM_STR) return this.bytes(op).length;
    if (opIsIndexed(m)) return 1; // write mode
    if (opIsRange(m)) return this.bytes(op).length;
    return 0;
  },

  /**
   * Read as NUL-terminated text.
   * @param {import('./machine.js').Operand} op
   * @returns {string}
   */
  textOf(op) {
    if (op[0] === OpMode.IMM_STR) return this.lit(op[1]);
    return Best2Codec.cstr(this.bytes(op));
  },

  /**
   * Read as a float.
   * @param {import('./machine.js').Operand} op
   * @returns {number}
   */
  floatOf(op) {
    if (op[0] === OpMode.IMM_STR) return Best2Codec.parseNum(this.lit(op[1]));
    if (op[1] && String(op[1])[0] === 'F') return this.getReg(op[1]);
    return this.val(op);
  },
});

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    OpMode,
    opIsReg,
    opIsImm,
    opIsIndexed,
    opIsRange,
    opIsStringReg,
    opIsNumReg,
  };
}
