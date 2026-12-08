/**
 * @file Central coding key (ZCS): matches the three keys against the ZST and
 * SABITS tables to name the chassis and the SA option numbers.
 * An unresolved keyword means "unknown", not "option absent".
 */

/**
 * The three coding keys, hex bodies without check characters.
 * @typedef {object} ZcsKeys
 * @property {string} gm - Base features, 8 hex digits.
 * @property {string} sa - Options bit field, 16 hex digits.
 * @property {string} vn - Version number, 10 hex digits.
 */

/**
 * One chassis's claim on a set of keys, from chassisFromKeys.
 * @typedef {object} ChassisClaim
 * @property {string} chassis - Chassis id (E39).
 * @property {string} key - The type key that held (DE93).
 * @property {string[]} keywords - body, engine, gearbox, market
 * @property {boolean} exact - The GM equals the row's mask.
 * @property {number} bits - Bits in the row's GM mask.
 * @property {number} rows - How many type rows held.
 */

/**
 * What the coding keys say about the car's equipment.
 * @typedef {object} ZcsEquipment
 * @property {string[]} codes - SA numbers, unpadded and sorted.
 * @property {string[]} keywords - Every keyword that held.
 * @property {Object<string, number>} ci - Coding-index stamps by module short name.
 * @property {string[]} unresolved - Keywords with no SA number.
 * @property {boolean} resolved - At least one code came through.
 * @property {number} rows - ZST rows that held.
 * @property {number} [bits] - SABITS rows that held.
 * @property {boolean} [blank] - The SA key was blank; nothing matched.
 */

/**
 * The three keys from a raw 20-byte region.
 * @typedef {object} RegionKeys
 * @property {string} gm
 * @property {string} sa
 * @property {string} vn
 * @property {object} region - The parsed region from core/coding/zcs.js.
 */

(function (root) {
  'use strict';

  const VI = root.VehicleIdentity || (root.VehicleIdentity = {});
  const Tables = VI.tablesFor ? VI : require('./tables.js');

  /**
   * The coding-key codec (core/coding/zcs.js).
   * @returns {object|null}
   */
  function loadCodingZcs() {
    if (typeof window !== 'undefined' && window.CodingZcs)
      return window.CodingZcs;
    if (typeof require !== 'function') return null;
    for (const p of ['../coding/zcs.js', '../coding-zcs.js']) {
      try {
        return require(p);
      } catch (e) {
        /* not this layout */
      }
    }
    return null;
  }
  const Zcs = loadCodingZcs();

  /** Bytes in a ZCS region, check characters included. */
  const ZCS_REGION_BYTES = 20;

  /** The key fields a row may constrain. */
  const KEY_FIELDS = ['gm', 'sa', 'vn'];

  /**
   * A value reduced to its hex digits, upper case.
   * @param {unknown} s - null yields ''.
   * @returns {string}
   */
  function up(s) {
    return s == null
      ? ''
      : String(s)
          .replace(/[^0-9A-Fa-f]/g, '')
          .toUpperCase();
  }

  /**
   * Does the hex `key` have every bit of the hex `mask` set? Compared by
   * nibble, since keys exceed a JS number's exact range.
   * @param {string|null|undefined} key
   * @param {string|null|undefined} mask - same width
   * @returns {boolean} an all-zero mask matches nothing
   */
  function maskHolds(key, mask) {
    if (!key || !mask || key.length !== mask.length) return false;
    let any = false;
    for (let i = 0; i < mask.length; i++) {
      const m = parseInt(mask[i], 16);
      if (!m) continue;
      any = true;
      const k = parseInt(key[i], 16);
      if (Number.isNaN(k) || (k & m) !== m) return false;
    }
    return any;
  }

  /**
   * Does a table row hold: it constrains at least one key field, and all of
   * those hold? An all-zero mask retires an entry rather than matching all.
   * @param {ZstRow|SabitsRow} row
   * @param {ZcsKeys} keys - normalised
   * @returns {boolean}
   */
  function rowHolds(row, keys) {
    let held = false;
    for (const field of KEY_FIELDS) {
      const mask = row[field];
      if (!mask || !/[^0]/.test(mask)) continue;
      if (!maskHolds(keys[field], mask)) return false;
      held = true;
    }
    return held;
  }

  /**
   * The keys reduced to their hex digits.
   * @param {Partial<ZcsKeys>|null|undefined} keys
   * @returns {ZcsKeys} '' where missing
   */
  function normKeys(keys) {
    return {
      gm: up(keys && keys.gm),
      sa: up(keys && keys.sa),
      vn: up(keys && keys.vn),
    };
  }

  /**
   * Every live ZST row that holds for these keys.
   * @param {string|null|undefined} chassis
   * @param {Partial<ZcsKeys>|null|undefined} keys
   * @returns {ZstRow[]} in table order
   */
  function zstMatches(chassis, keys) {
    const t = Tables.tablesFor(chassis);
    const rows = (t && t.zst) || [];
    const k = normKeys(keys);
    return rows.filter((r) => !r.empty && rowHolds(r, k));
  }

  /**
   * Every SABITS (encoding table) row that holds for these keys; it lists
   * options the decoding table lacks.
   * @param {string|null|undefined} chassis
   * @param {Partial<ZcsKeys>|null|undefined} keys
   * @returns {SabitsRow[]} in table order
   */
  function sabitsMatches(chassis, keys) {
    const t = Tables.tablesFor(chassis);
    const rows = (t && t.sabits) || [];
    const k = normKeys(keys);
    return rows.filter((r) => rowHolds(r, k));
  }

  /**
   * Bits set in a hex mask.
   * @param {string|null|undefined} mask
   * @returns {number}
   */
  function popcount(mask) {
    let n = 0;
    for (const ch of String(mask || '')) {
      const v = parseInt(ch, 16);
      if (!Number.isNaN(v))
        n += (v & 1) + ((v >> 1) & 1) + ((v >> 2) & 1) + ((v >> 3) & 1);
    }
    return n;
  }

  /**
   * The type-key rows that hold for the GM key, best first: an exact value,
   * then the most mask bits. Only the first names the car.
   * @param {string|null|undefined} chassis
   * @param {Partial<ZcsKeys>|null|undefined} keys - only gm is read
   * @returns {ZstRow[]}
   */
  function typeRows(chassis, keys) {
    const gm = up(keys && keys.gm);
    const t = Tables.tablesFor(chassis);
    const rows = (t && t.zst) || [];
    return rows
      .filter(
        (r) =>
          !r.empty &&
          r.gm &&
          /[^0]/.test(r.gm) &&
          !/^\d+$/.test(r.key) &&
          maskHolds(gm, r.gm)
      )
      .sort((a, b) => {
        const ea = a.gm === gm ? 1 : 0;
        const eb = b.gm === gm ? 1 : 0;
        return (
          eb - ea ||
          popcount(b.gm) - popcount(a.gm) ||
          b.keywords.length - a.keywords.length
        );
      });
  }

  /**
   * The chassis whose type rows hold for the GM key, best first.
   * @param {Partial<ZcsKeys>|null|undefined} keys
   * @returns {ChassisClaim[]} exact matches first, then by mask bits
   */
  function chassisFromKeys(keys) {
    const t = Tables.tables();
    if (!t) return [];
    const gm = up(keys && keys.gm);
    const out = [];
    for (const chassis of Object.keys(t)) {
      if (chassis.startsWith('_')) continue;
      const held = typeRows(chassis, keys);
      if (!held.length) continue;
      const best = held[0];
      out.push({
        chassis,
        key: best.key,
        keywords: best.keywords,
        exact: best.gm === gm,
        bits: popcount(best.gm),
        rows: held.length,
      });
    }
    return out.sort(
      (a, b) => (b.exact ? 1 : 0) - (a.exact ? 1 : 0) || b.bits - a.bits
    );
  }

  /**
   * Empty equipment, flagged blank.
   * @returns {ZcsEquipment}
   */
  function blankEquipment() {
    return {
      codes: [],
      keywords: [],
      ci: {},
      unresolved: [],
      resolved: false,
      rows: 0,
      blank: true,
    };
  }

  /**
   * The car's SA option numbers from its coding keys. A blank SA key returns
   * blank, since matching it would invent options.
   * @param {string|null|undefined} chassis
   * @param {Partial<ZcsKeys>|null|undefined} keys
   * @returns {ZcsEquipment}
   */
  function saCodesFromZcs(chassis, keys) {
    if (
      Zcs &&
      typeof Zcs.isBlankSaKey === 'function' &&
      Zcs.isBlankSaKey(keys && keys.sa)
    ) {
      return blankEquipment();
    }
    const t = Tables.tablesFor(chassis);
    const at = (t && t.at) || null;
    const rows = zstMatches(chassis, keys);
    // Skip all type rows but the best one.
    const types = typeRows(chassis, keys);
    const spoken = new Set(types.slice(1));
    const keywords = [];
    const ci = {};
    for (const r of rows) {
      if (spoken.has(r)) continue;
      for (const k of r.keywords) if (!keywords.includes(k)) keywords.push(k);
      for (const sg of Object.keys(r.ci || {})) ci[sg] = r.ci[sg];
    }
    const codes = [];
    const unresolved = [];
    for (const k of keywords) {
      const nums = at && at.kw && at.kw[k];
      if (nums && nums.length) {
        for (const n of nums) if (!codes.includes(n)) codes.push(n);
      } else {
        unresolved.push(k);
      }
    }
    // A row keyed by a number is an option row; the key is the SA number.
    for (const r of rows) {
      if (!/^\d+$/.test(r.key)) continue;
      const n = String(parseInt(r.key, 10));
      if (!codes.includes(n)) codes.push(n);
    }
    const bits = sabitsMatches(chassis, keys);
    for (const r of bits) {
      const n = String(parseInt(r.key, 10));
      if (!codes.includes(n)) codes.push(n);
    }
    return {
      codes: codes.sort((a, b) => Number(a) - Number(b)),
      keywords,
      ci,
      unresolved,
      resolved: codes.length > 0,
      rows: rows.length,
      bits: bits.length,
    };
  }

  /**
   * Pull the three keys out of a 20-byte ZCS region.
   * @param {number[]|null|undefined} bytes
   * @returns {RegionKeys|null}
   */
  function keysFromRegion(bytes) {
    if (!Zcs || !bytes || bytes.length < ZCS_REGION_BYTES) return null;
    try {
      const r = Zcs.parseZcsRegion(bytes.slice(0, ZCS_REGION_BYTES));
      return { gm: r.gm, sa: r.sa, vn: r.vn, region: r };
    } catch (e) {
      return null;
    }
  }

  const api = {
    maskHolds,
    zstMatches,
    sabitsMatches,
    typeRows,
    chassisFromKeys,
    saCodesFromZcs,
    keysFromRegion,
  };
  Object.assign(VI, api);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
