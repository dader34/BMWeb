/**
 * @file User-defined coding parameters, stored in localStorage and merged
 * onto BMW's field list (same field shape). Published as the `CodingCustom`
 * global.
 *
 * - Never change BMW_DATEN_MAP; merge into a copy.
 * - Custom ids start at 0xF000, above BMW's.
 * - A wrong mask writes the wrong bits: validate strictly.
 */

/**
 * A custom row as the user submits it.
 * @typedef {Object} CustomRowInput
 * @property {string} name
 * @property {number|string} word - Byte offset.
 * @property {number|string} [byte] - Width in bytes (default 1).
 * @property {number|string} [mask] - First-byte mask (default 0xFF).
 * @property {number|string} [block] - Coding block (default 0).
 * @property {Array<[string, string]>} [values] - `[label, hex]` pairs.
 * @property {string} [note]
 */

/**
 * @typedef {{ok: true, field: DatenField} | {ok: false, err: string}} AddCustomResult
 */

(function (root) {
  'use strict';

  const STORE_KEY = 'bmweb.coding.custom';
  /** First custom id, above BMW's. */
  const ID_BASE = 0xf000;
  const ID_MAX = 0xffff;
  const NOTE_MAX = 200;
  /** Widest custom field, in bytes. */
  const WIDTH_MAX = 64;

  /**
   * localStorage, or null when unavailable.
   * @returns {Storage|null}
   */
  function store() {
    try {
      if (typeof localStorage !== 'undefined') return localStorage;
    } catch (e) {
      /* unavailable */
    }
    return null;
  }

  /**
   * Every stored overlay, by module key.
   * @returns {Record<string, DatenField[]>}
   */
  function readAll() {
    const s = store();
    if (!s) return {};
    try {
      const v = JSON.parse(s.getItem(STORE_KEY) || '{}');
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    } catch (e) {
      return {};
    }
  }

  /**
   * Save every overlay.
   * @param {Record<string, DatenField[]>} all
   * @returns {boolean} false when storage is missing or full.
   */
  function writeAll(all) {
    const s = store();
    if (!s) return false;
    try {
      s.setItem(STORE_KEY, JSON.stringify(all));
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Overlay key per module, chassis and coding variant (bytes differ
   * between variants).
   * @param {string} sgbd
   * @param {string} chassis
   * @param {string} variant - e.g. `C05+C06`
   * @returns {string} `sgbd|CHASSIS|variant`.
   */
  function keyOf(sgbd, chassis, variant) {
    return [
      String(sgbd || '').toLowerCase(),
      String(chassis || '').toUpperCase(),
      String(variant || ''),
    ].join('|');
  }

  /**
   * Is this field a user-defined row?
   * @param {DatenField|null|undefined} field
   * @returns {boolean}
   */
  function isCustom(field) {
    return !!(field && field.custom);
  }

  // ---- validation ----

  /**
   * Check a row before it can address real bytes.
   * @param {CustomRowInput} row
   * @param {DatenField[]} [existing] - Module's fields, for name clashes.
   * @returns {string|null} An error message, or null when valid.
   */
  function validate(row, existing) {
    if (!row || typeof row !== 'object') return 'no parameter given';

    const name = String(row.name || '').trim();
    if (!name) return 'name is required';
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(name)) {
      return (
        'name must start with a letter and use only letters, digits, ' +
        '_ or - (max 40)'
      );
    }

    const word = Number(row.word);
    if (!Number.isInteger(word) || word < 0 || word > 0xffff) {
      return 'byte offset must be a whole number between 0 and 65535';
    }

    const width = Number(row.byte == null ? 1 : row.byte);
    if (!Number.isInteger(width) || width < 1 || width > WIDTH_MAX) {
      return 'width must be a whole number of bytes between 1 and 64';
    }

    const mask = Number(row.mask == null ? 0xff : row.mask);
    if (!Number.isInteger(mask) || mask < 0 || mask > 0xff) {
      return 'mask must be a byte between 0x00 and 0xFF';
    }
    if (mask === 0) return 'mask 0x00 selects no bits';

    // Wide fields must use whole bytes, or unrequested bits get written.
    if (width > 1 && mask !== 0xff) {
      return 'a field wider than one byte must use mask 0xFF';
    }

    const values = Array.isArray(row.values) ? row.values : [];
    for (const v of values) {
      if (!Array.isArray(v) || v.length !== 2) {
        return 'each value must be a [label, hex] pair';
      }
      if (!String(v[0] || '').trim()) return 'a value label is empty';
      if (!/^[0-9a-fA-F]+$/.test(String(v[1] || ''))) {
        return `value "${v[0]}" must be hex`;
      }
    }
    const labels = values.map((v) => String(v[0]).toLowerCase());
    if (new Set(labels).size !== labels.length) {
      return 'two values share a label';
    }

    // name clash with any existing field, BMW's included
    const lower = name.toLowerCase();
    for (const f of existing || []) {
      if (String(f.name || '').toLowerCase() === lower) {
        return `"${name}" already exists in this module`;
      }
    }
    return null;
  }

  /**
   * Names of fields whose bits this row overlaps (a warning, not an error).
   * @param {CustomRowInput} row
   * @param {DatenField[]} [fields]
   * @returns {string[]}
   */
  function overlaps(row, fields) {
    const hits = [];
    const word = Number(row.word);
    const mask = Number(row.mask == null ? 0xff : row.mask);
    for (const f of fields || []) {
      if (Number(f.word) !== word) continue;
      const fm = Number(f.mask == null ? 0xff : f.mask);
      if ((fm & mask) !== 0) hits.push(f.name);
    }
    return hits;
  }

  // ---- CRUD ----

  /**
   * The custom rows for one module/chassis/variant.
   * @param {string} sgbd
   * @param {string} chassis
   * @param {string} variant
   * @returns {DatenField[]}
   */
  function list(sgbd, chassis, variant) {
    const all = readAll();
    const rows = all[keyOf(sgbd, chassis, variant)];
    return Array.isArray(rows) ? rows : [];
  }

  /**
   * Lowest unused custom id.
   * @param {DatenField[]} rows
   * @returns {number}
   */
  function nextId(rows) {
    let id = ID_BASE;
    const used = new Set((rows || []).map((r) => Number(r.id)));
    while (used.has(id) && id < ID_MAX) id++;
    return id;
  }

  /**
   * Validate and store a custom row.
   * @param {string} sgbd
   * @param {string} chassis
   * @param {string} variant
   * @param {CustomRowInput} row
   * @param {DatenField[]} [existing] - Module's fields, for name clashes.
   * @returns {AddCustomResult}
   */
  function addCustom(sgbd, chassis, variant, row, existing) {
    const err = validate(row, existing);
    if (err) return { ok: false, err };

    const rows = list(sgbd, chassis, variant);
    const width = Number(row.byte == null ? 1 : row.byte);
    const mask = Number(row.mask == null ? 0xff : row.mask);
    // shift = trailing zeros of the mask
    let shift = 0;
    while (shift < 8 && !((mask >> shift) & 1)) shift++;

    /** @type {DatenField} */
    const field = {
      id: nextId(rows),
      name: String(row.name).trim(),
      block: Number(row.block == null ? 0 : row.block),
      word: Number(row.word),
      byte: width,
      mask,
      shift,
      values: (row.values || []).map((v) => [
        String(v[0]).trim(),
        String(v[1]).toUpperCase(),
      ]),
      custom: true,
      note: row.note ? String(row.note).slice(0, NOTE_MAX) : undefined,
    };

    rows.push(field);
    const all = readAll();
    all[keyOf(sgbd, chassis, variant)] = rows;
    if (!writeAll(all)) {
      return {
        ok: false,
        err: 'could not save (browser storage unavailable ' + 'or full)',
      };
    }
    return { ok: true, field };
  }

  /**
   * Remove a custom row by id.
   * @param {string} sgbd
   * @param {string} chassis
   * @param {string} variant
   * @param {number} id
   * @returns {boolean} true when removed and saved.
   */
  function removeCustom(sgbd, chassis, variant, id) {
    const all = readAll();
    const k = keyOf(sgbd, chassis, variant);
    const rows = Array.isArray(all[k]) ? all[k] : [];
    const keep = rows.filter((r) => Number(r.id) !== Number(id));
    if (keep.length === rows.length) return false;
    if (keep.length) all[k] = keep;
    else delete all[k];
    return writeAll(all);
  }

  // ---- the overlay ----

  /**
   * Merge custom rows into a copy of BMW's fields, each after its block.
   * @param {DatenField[]} fields
   * @param {string} sgbd
   * @param {string} chassis
   * @param {string} variant
   * @returns {DatenField[]} The input itself when there are no custom rows.
   */
  function mergeCustom(fields, sgbd, chassis, variant) {
    const rows = list(sgbd, chassis, variant);
    if (!rows.length) return fields;
    const out = (fields || []).slice();
    for (const r of rows) {
      let at = -1;
      for (let i = out.length - 1; i >= 0; i--) {
        if (Number(out[i].block) === Number(r.block)) {
          at = i + 1;
          break;
        }
      }
      if (at < 0) out.push(r);
      else out.splice(at, 0, r);
    }
    return out;
  }

  /**
   * Every custom row, for export.
   * @returns {Record<string, DatenField[]>}
   */
  function exportAll() {
    return readAll();
  }

  /**
   * Import overlays, merging or replacing.
   * @param {Record<string, DatenField[]>} obj
   * @param {{merge?: boolean}} [opts] - `merge: false` replaces the store.
   * @returns {boolean} true when saved.
   */
  function importAll(obj, { merge = true } = {}) {
    if (!obj || typeof obj !== 'object') return false;
    const all = merge ? readAll() : {};
    for (const [k, rows] of Object.entries(obj)) {
      if (Array.isArray(rows)) all[k] = rows;
    }
    return writeAll(all);
  }

  const api = {
    ID_BASE,
    isCustom,
    validate,
    overlaps,
    list,
    addCustom,
    removeCustom,
    mergeCustom,
    exportAll,
    importAll,
    _keyOf: keyOf,
  };
  root.CodingCustom = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
