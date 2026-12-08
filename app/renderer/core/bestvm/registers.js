/**
 * @file The register file: B/I/L/A views of one 32-byte array, F doubles
 * and S string registers. Extends Best2Vm (machine.js).
 */

if (typeof require === 'function' && typeof module !== 'undefined') {
  Object.assign(globalThis, require('./machine.js'));
}

const A_REG_OFFSET = 16;

/**
 * Where a numeric register lives in the 32-byte file.
 * @param {string} name - B0..BF, A0..AF, I0..IF, L0..L7.
 * @returns {?[number, number]} `[byteOffset, width]`, or null.
 */
Best2Vm.regSpan = function regSpan(name) {
  const kind = name[0];
  const idx = parseInt(name.slice(1), 16);
  if (!Number.isFinite(idx)) return null;
  if (kind === 'B') return [idx, 1];
  if (kind === 'A') return [A_REG_OFFSET + idx, 1];
  if (kind === 'I') return [idx * 2, 2];
  if (kind === 'L') return [idx * 4, 4];
  return null;
};

Object.assign(Best2Vm.prototype, {
  /**
   * Read a register by name.
   * @param {string} name
   * @returns {number|Uint8Array} Bytes for an S register.
   * @throws {VmError}
   */
  getReg(name) {
    if (name[0] === 'F') return this.fregs.get(name) || 0;
    if (name[0] === 'S') return this.getS(name);
    const span = Best2Vm.regSpan(name);
    if (!span) throw new VmError(`unknown register ${name}`);
    return Best2Codec.leValue(this.regBuf, span[0], span[1]);
  },

  /**
   * Write a register by name.
   * @param {string} name
   * @param {number|Uint8Array|number[]} value - Bytes for an S register.
   * @returns {void}
   * @throws {VmError}
   */
  setReg(name, value) {
    if (name[0] === 'F') {
      this.fregs.set(name, value);
      return;
    }
    if (name[0] === 'S') {
      this.setS(name, value);
      return;
    }
    const span = Best2Vm.regSpan(name);
    if (!span) throw new VmError(`unknown register ${name}`);
    let v = Math.trunc(Number(value));
    if (v < 0) v += 2 ** (8 * span[1]);
    this.regBuf.set(Best2Codec.leBytes(v, span[1]), span[0]);
  },

  /**
   * A string register, created on first use. Indexed reads see the whole
   * buffer, past the logical length.
   * @param {string} name
   * @returns {import('./machine.js').StringRegister}
   */
  sd(name) {
    let d = this.sregs.get(name);
    if (!d) {
      d = { buf: new Uint8Array(this.arraySize), len: 0 };
      this.sregs.set(name, d);
    }
    return d;
  },

  /**
   * A string register's logical contents.
   * @param {string} name
   * @returns {Uint8Array}
   */
  getS(name) {
    const d = this.sd(name);
    return d.buf.subarray(0, d.len);
  },

  /**
   * A string register's whole buffer.
   * @param {string} name
   * @returns {Uint8Array}
   */
  getSraw(name) {
    return this.sd(name).buf;
  },

  /**
   * Replace a string register's contents.
   * @param {string} name
   * @param {Uint8Array|number[]} bytes
   * @param {boolean} [keepLength]
   * @returns {void}
   */
  setS(name, bytes, keepLength) {
    const d = this.sd(name);
    const src =
      bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes || []);
    if (src.length > d.buf.length) {
      // over capacity: trap, no write
      this.trapBit = TRAP_UNMAPPED;
      return;
    }
    d.buf.set(src, 0);
    if (!keepLength) d.len = src.length;
  },

  /**
   * Zero a string register's buffer and length.
   * @param {string} name
   * @returns {void}
   */
  clearS(name) {
    const d = this.sd(name);
    d.buf.fill(0);
    d.len = 0;
  },
});

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { A_REG_OFFSET };
}
