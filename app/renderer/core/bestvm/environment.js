/**
 * @file The job's environment: the constant pool, the argument list,
 * shared-memory keys and SGBD table lookup. Extends Best2Vm (machine.js).
 */

if (typeof require === 'function' && typeof module !== 'undefined') {
  Object.assign(globalThis, require('./machine.js'), require('./operands.js'));
}

/**
 * A cell by column name, exact match first, then case-insensitive.
 * @param {import('./machine.js').TableRow} row
 * @param {string} col
 * @returns {string|undefined}
 */
function sgbdTableCell(row, col) {
  if (row[col] !== undefined) return row[col];
  const k = Object.keys(row).find(
    (x) => x.toUpperCase() === String(col).toUpperCase()
  );
  return k === undefined ? undefined : row[k];
}

Object.assign(Best2Vm.prototype, {
  /**
   * A constant-pool entry as text.
   * @param {number} i
   * @returns {string} '' when missing.
   */
  lit(i) {
    const v = this.code.strings[i];
    if (Array.isArray(v)) return Best2Codec.cstr(Uint8Array.from(v));
    return v ?? '';
  },

  /**
   * A shared-data key: text up to the first NUL (may be empty), uppercased.
   * @param {import('./machine.js').Operand} op
   * @returns {string}
   */
  shmKey(op) {
    const raw =
      op[0] === OpMode.IMM_STR ? this.code.strings[op[1]] : this.bytes(op);
    const bytes = Array.isArray(raw) ? Uint8Array.from(raw) : raw;
    return Best2Codec.cstr(bytes).toUpperCase();
  },

  /**
   * Job arguments split on ';' (empty text gives none).
   * @returns {string[]}
   */
  args() {
    if (this._args === undefined) {
      this._args = this.argText.length > 0 ? this.argText.split(';') : [];
    }
    return this._args;
  },

  /**
   * Find one of the SGBD's tables, exact name first, then case-insensitive.
   * @param {string} name
   * @returns {?import('./machine.js').TableRow[]}
   */
  findTable(name) {
    if (!name) return null;
    if (this.tables[name]) return this.tables[name];
    const want = String(name).toUpperCase();
    if (!this._tabIndex) {
      this._tabIndex = new Map();
      for (const k of Object.keys(this.tables)) {
        this._tabIndex.set(k.toUpperCase(), this.tables[k]);
      }
    }
    return this._tabIndex.get(want) || null;
  },

  /**
   * Find a table in another SGBD file (`tabsetex`), case-insensitive, with
   * no fallback to this SGBD's tables.
   * @param {string} file
   * @param {string} name
   * @returns {?import('./machine.js').TableRow[]}
   */
  findExtTable(file, name) {
    if (!file || !name) return null;
    const wantFile = String(file).toUpperCase();
    let group = null;
    for (const k of Object.keys(this.extTables)) {
      if (k.toUpperCase() === wantFile) {
        group = this.extTables[k];
        break;
      }
    }
    if (!group) return null;
    if (group[name]) return group[name];
    const want = String(name).toUpperCase();
    for (const k of Object.keys(group)) {
      if (k.toUpperCase() === want) return group[k];
    }
    return null;
  },
});

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { sgbdTableCell };
}
