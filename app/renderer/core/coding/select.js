/**
 * @file Picks which module fills a coding slot, and which coding file to
 * use, from the car's equipment rather than the bus. Published as `CodingSelect`.
 *
 * - Each SGET row is one candidate with an equipment predicate; no predicate
 *   means every car.
 * - Rows can overlap: the first match wins and the ambiguity is reported.
 * - Modules SGET doesn't list are returned unchanged.
 */

/**
 * One SGET row from data/sget.js.
 * @typedef {Object} SgetRow
 * @property {string} [SGBD] - module to run jobs against.
 * @property {string} [SGNAME] - coding file base name.
 * @property {string} [CBD] - coding file extension.
 * @property {string} [CABD] - coding script name.
 * @property {string} [UMRSG] - slot.
 * @property {string} [exprHex] - equipment predicate as hex.
 */

/**
 * One slot resolved against the car's equipment.
 * @typedef {Object} SlotSelection
 * @property {string} sgbd - lowercase.
 * @property {string|null} cabd
 * @property {string|null} sgname
 * @property {string|null} cbd
 * @property {string|null} file - the coding file.
 * @property {string|null} umrsg
 * @property {SgetRow} row - the winning row.
 * @property {number} matched - rows that applied.
 * @property {boolean} ambiguous - applying rows name different modules.
 * @property {string[]} alternatives - the other modules.
 */

(function (root) {
  'use strict';

  const Auftrag =
    typeof window !== 'undefined' && window.CodingAuftrag
      ? window.CodingAuftrag
      : typeof require === 'function'
        ? require('./auftrag.js')
        : null;

  /**
   * Hex to bytes.
   * @param {string|null|undefined} hex
   * @returns {number[]|null} null when unusable.
   */
  function exprBytes(hex) {
    if (!hex) return null;
    const m = String(hex).match(/../g);
    if (!m) return null;
    const out = m.map((h) => parseInt(h, 16));
    return out.some((b) => Number.isNaN(b)) ? null : out;
  }

  // Never count an unreadable predicate as a match.
  /**
   * Does this row apply to a car with these codes?
   * @param {SgetRow|null|undefined} row
   * @param {EquipmentCodes|null|undefined} codes
   * @returns {boolean}
   */
  function rowApplies(row, codes) {
    if (!row) return false;
    if (!row.exprHex) return true;
    const bytes = exprBytes(row.exprHex);
    if (!bytes || !Auftrag) return false;
    try {
      return Auftrag.matchesAuftrag(bytes, codes || []);
    } catch (e) {
      return false;
    }
  }

  /**
   * The SGET rows for a chassis.
   * @param {string} chassisId
   * @returns {SgetRow[]} [] when none are loaded.
   */
  function rowsFor(chassisId) {
    const all = (typeof window !== 'undefined' && window.BMW_SGET) || null;
    const ch = all && all[String(chassisId || '').toUpperCase()];
    return (ch && ch.rows) || [];
  }

  /**
   * Every candidate for a slot, in file order.
   * @param {string} chassisId
   * @param {string} umrsg
   * @returns {SgetRow[]}
   */
  function candidatesForSlot(chassisId, umrsg) {
    const want = String(umrsg || '').toUpperCase();
    return rowsFor(chassisId).filter(
      (r) => String(r.UMRSG || '').toUpperCase() === want
    );
  }

  // Config and SGET name modules differently, so match on SGBD, SGNAME and UMRSG.
  /**
   * The slots this module is a candidate for.
   * @param {string} chassisId
   * @param {string} sgbd - any of the three names.
   * @returns {string[]} uppercase, in file order.
   */
  function slotsForSgbd(chassisId, sgbd) {
    const want = String(sgbd || '').toLowerCase();
    if (!want) return [];
    const out = [];
    for (const r of rowsFor(chassisId)) {
      const names = [r.SGBD, r.SGNAME, r.UMRSG].map((x) =>
        String(x || '').toLowerCase()
      );
      if (!names.includes(want)) continue;
      const u = String(r.UMRSG || '').toUpperCase();
      if (u && !out.includes(u)) out.push(u);
    }
    return out;
  }

  /**
   * The coding SGBD a row stands for, falling back to the family table.
   * @param {string} chassisId
   * @param {SgetRow} row
   * @returns {string} lowercase, '' when unknown.
   */
  function sgbdOfRow(chassisId, row) {
    const own = String(row.SGBD || '').toLowerCase();
    if (own) return own;
    const tables = root.BMW_TABLES || {};
    const ch = tables[String(chassisId || '').toUpperCase()];
    const fam = (ch && ch.sgfam) || {};
    for (const key of [row.UMRSG, row.SGNAME]) {
      const hit = key && fam[String(key).toUpperCase()];
      if (hit && hit.cabd) return String(hit.cabd).toLowerCase();
    }
    return '';
  }

  // Predicates test keyword ids (the chassis's keyword table), not option
  // numbers. They come from the vehicle order (AT table), the coding key
  // (ZST table) and a module's coding file (SGVT table).

  /**
   * Keyword names to ids, unknown names left out.
   * @param {object} ch - the chassis's tables.
   * @param {Iterable<string>} names
   * @param {Set<number>} into
   */
  function addNames(ch, names, into) {
    const asw = (ch && ch.asw) || {};
    for (const kw of names || []) {
      const id = asw[String(kw || '').toUpperCase()];
      if (id != null) into.add(id);
    }
  }

  /**
   * An AT row's date: `V0302` = built before 03/02, `N0302` = from then on.
   * Years compare as two characters, so "99" counts as after "02".
   * @param {string} date - `V` or `N` and MMYY.
   * @param {string} time - the car's MMYY.
   * @returns {boolean}
   */
  function dateHolds(date, time) {
    if (!/^\d{4}$/.test(time || '')) return false;
    const rm = date.slice(1, 3);
    const ry = date.slice(3, 5);
    const cm = time.slice(0, 2);
    const cy = time.slice(2, 4);
    const before = cy < ry || (cy === ry && cm < rm);
    return date[0].toUpperCase() === 'V' ? before : !before;
  }

  /**
   * An AT row's code condition, e.g. `205+(EU31,EV91)`: `+` and, `,` or,
   * `!` not, `?` any character.
   * @param {string} cond - without its `=`.
   * @param {Set<string>} codes
   * @returns {boolean}
   */
  function condHolds(cond, codes) {
    const toks =
      String(cond)
        .toUpperCase()
        .match(/[!+,()]|[^!+,()&]+/g) || [];
    let i = 0;
    const has = (pat) => {
      for (const c of codes) {
        if (c.length !== pat.length) continue;
        let ok = true;
        for (let k = 0; k < pat.length && ok; k++)
          ok = pat[k] === '?' || pat[k] === c[k];
        if (ok) return true;
      }
      return false;
    };
    const factor = () => {
      if (toks[i] === '!') {
        i++;
        return !factor();
      }
      if (toks[i] === '(') {
        i++;
        const v = or();
        if (toks[i++] !== ')') throw new Error(`AT condition ${cond}`);
        return v;
      }
      const t = toks[i++];
      if (!t || /[!+,()]/.test(t)) throw new Error(`AT condition ${cond}`);
      return has(t);
    };
    const and = () => {
      let v = factor();
      while (toks[i] === '+') {
        i++;
        v = factor() && v;
      }
      return v;
    };
    const or = () => {
      let v = and();
      while (toks[i] === ',') {
        i++;
        v = and() || v;
      }
      return v;
    };
    const v = or();
    if (i !== toks.length) throw new Error(`AT condition ${cond}`);
    return v;
  }

  /**
   * The keywords a vehicle order gives through the AT table: `Z`/`A` rows
   * match the time criterion, others need their code, date and condition.
   * @param {string} chassisId
   * @param {{codes: string[], time?: string|null}} order - codes without
   *   markers; time as `0904` or `#0904`.
   * @returns {{keywords: string[], errors: string[]}|null} null without an AT table.
   */
  function atKeywords(chassisId, order) {
    const tables = root.BMW_TABLES || {};
    const ch = tables[String(chassisId || '').toUpperCase()];
    const rows = ch && ch.at && ch.at.rows;
    if (!rows) return null;
    const codes = new Set(
      (order.codes || []).map((c) => String(c).trim().toUpperCase())
    );
    const time = String(order.time || '').replace(/^#/, '');
    const keywords = [];
    const errors = [];
    for (const r of rows) {
      let holds;
      if (r.k === 'Z' || r.k === 'A') holds = r.code === time;
      else {
        holds = codes.has(r.code);
        if (holds && r.date) {
          if (!time) {
            errors.push(
              `the order has no time criterion, and AT row ${r.k} ${r.code} ${r.date} needs one`
            );
            holds = false;
          } else holds = dateHolds(r.date, time);
        }
        if (holds && r.cond)
          try {
            holds = condHolds(r.cond, codes);
          } catch (e) {
            errors.push(String(e.message || e));
            holds = false;
          }
      }
      if (!holds) continue;
      for (const kw of r.kw) if (!keywords.includes(kw)) keywords.push(kw);
    }
    return { keywords, errors };
  }

  /**
   * A key's hex digits, upper case.
   * @param {unknown} s
   * @returns {string}
   */
  function hexOf(s) {
    return String(s == null ? '' : s)
      .replace(/[^0-9A-Fa-f]/g, '')
      .toUpperCase();
  }

  /**
   * Does the car's key carry every bit of the row's field?
   * @param {string} car - hex.
   * @param {string} row - hex.
   * @returns {boolean}
   */
  function bitsHold(car, row) {
    for (let i = 0; i < row.length; i++) {
      const m = parseInt(row[i], 16);
      if (!m) continue;
      const k = parseInt(car[i] || '0', 16);
      if ((k & m) !== m) return false;
    }
    return true;
  }

  /**
   * Does a ZST row's GM fit the car's? Chars 1-4, 5-6 and 8 must equal
   * (zeros = any); char 7 is a mask.
   * @param {string} car - 8 hex digits.
   * @param {string} row
   * @returns {boolean}
   */
  function gmHolds(car, row) {
    const c = car.padEnd(8, '0');
    const r = row.padEnd(8, '0');
    const same = (a, b) =>
      /^0+$/.test(r.slice(a, b)) || r.slice(a, b) === c.slice(a, b);
    const m = parseInt(r[6], 16);
    return (
      same(0, 4) && same(4, 6) && (parseInt(c[6], 16) & m) === m && same(7, 8)
    );
  }

  /**
   * The keywords a coding key gives through the ZST table, `*_CI_nn` included.
   * @param {string} chassisId
   * @param {{gm?: string, sa?: string, vn?: string}} keys
   * @returns {string[]|null} null without a ZST table.
   */
  function zstKeywords(chassisId, keys) {
    const tables = root.BMW_TABLES || {};
    const ch = tables[String(chassisId || '').toUpperCase()];
    const rows = ch && ch.zst;
    if (!rows) return null;
    const gm = hexOf(keys && keys.gm);
    const sa = hexOf(keys && keys.sa);
    const vn = hexOf(keys && keys.vn);
    const out = [];
    for (const r of rows) {
      if (!gmHolds(gm, r.gm) || !bitsHold(sa, r.sa) || !bitsHold(vn, r.vn))
        continue;
      const names =
        r.names ||
        r.keywords.concat(
          Object.entries(r.ci || {}).map(
            ([sg, n]) => `${sg}_CI_${String(n).padStart(2, '0')}`
          )
        );
      for (const n of names) if (!out.includes(n)) out.push(n);
    }
    return out;
  }

  /**
   * A module's version-table (SGVT) row: does its coding file fit the car,
   * and which keywords does it add?
   * @param {string} chassisId
   * @param {string} family - e.g. `KMB`.
   * @param {string} cbd - e.g. `C08`.
   * @param {number[]} ids - keyword ids so far.
   * @returns {{found: boolean, holds: boolean, add: number[]}}
   */
  function sgvtRow(chassisId, family, cbd, ids) {
    const tables = root.BMW_TABLES || {};
    const ch = tables[String(chassisId || '').toUpperCase()];
    const fam = String(family || '').toUpperCase();
    const c = String(cbd || '').toUpperCase();
    const row = ((ch && ch.sgvt) || []).find(
      (r) => r.fam === fam && r.cbd === c
    );
    if (!row) return { found: false, holds: true, add: [] };
    const holds = rowApplies(row, ids);
    return { found: true, holds, add: holds ? row.asw.slice() : [] };
  }

  /**
   * The car's equipment as keyword ids.
   * @param {string} chassisId
   * @param {Array<string|number>|null|undefined} orderCodes - without markers.
   * @param {string[]|null|undefined} [keywords] - already known.
   * @param {string|null|undefined} [time] - `#0904` or `0904`.
   * @returns {number[]|null} null without a keyword table.
   */
  function aswIds(chassisId, orderCodes, keywords, time) {
    const tables = root.BMW_TABLES || {};
    const ch = tables[String(chassisId || '').toUpperCase()];
    if (!ch || !ch.asw) return null;
    const ids = new Set();
    addNames(ch, keywords, ids);
    if ((orderCodes && orderCodes.length) || time) {
      const at = atKeywords(chassisId, { codes: orderCodes || [], time });
      if (at) addNames(ch, at.keywords, ids);
    }
    return Array.from(ids).sort((x, y) => x - y);
  }

  /**
   * The order codes matched against the AT table: type key, options, HO and
   * E words; not paint, upholstery or build numbers.
   * @param {object|null} fa - from VehicleIdentity.parseFa.
   * @returns {string[]}
   */
  function orderCodes(fa) {
    if (!fa) return [];
    return [fa.typ, ...(fa.sa || []), ...(fa.howort || []), ...(fa.ewort || [])]
      .filter(Boolean)
      .map((c) => String(c).toUpperCase());
  }

  /**
   * The car's equipment from its vehicle order, else its coding key.
   * @param {string} chassisId
   * @param {{fa?: string|object|null, zcs?: object|null,
   *   keywords?: string[]}} car - `keywords` are entered by hand and added.
   * @returns {{ids: number[]|null, keywords: string[], source: string|null,
   *   time: string|null, errors: string[]}}
   */
  function carEquipment(chassisId, car) {
    const VI = root.VehicleIdentity;
    let fa = car && car.fa;
    if (typeof fa === 'string')
      fa = fa && VI && VI.parseFa ? VI.parseFa(fa) : null;
    const tables = root.BMW_TABLES || {};
    const ch = tables[String(chassisId || '').toUpperCase()];
    const out = {
      ids: null,
      keywords: [],
      source: null,
      time: null,
      errors: [],
    };
    if (!ch || !ch.asw) return out;
    if (fa) {
      out.source = 'FA';
      out.time = fa.date ? String(fa.date).replace(/^#/, '') : null;
      const at = atKeywords(chassisId, {
        codes: orderCodes(fa),
        time: out.time,
      });
      if (at) {
        out.keywords = at.keywords;
        out.errors.push(...at.errors);
      }
    } else if (car && car.zcs) {
      out.source = 'ZCS';
      out.keywords = zstKeywords(chassisId, car.zcs) || [];
    } else if (car && car.keywords && car.keywords.length)
      out.source = 'keywords';
    else return out;
    for (const kw of (car && car.keywords) || [])
      if (!out.keywords.includes(kw)) out.keywords.push(kw);
    const ids = new Set();
    addNames(ch, out.keywords, ids);
    out.ids = Array.from(ids).sort((x, y) => x - y);
    return out;
  }

  /**
   * Resolve one slot against the car's equipment.
   * @param {string} chassisId
   * @param {string} umrsg
   * @param {EquipmentCodes|null|undefined} codes
   * @returns {SlotSelection|null} null when the slot is unknown or nothing applies.
   */
  function resolveSlot(chassisId, umrsg, codes) {
    const rows = candidatesForSlot(chassisId, umrsg);
    if (!rows.length) return null;
    const hits = rows.filter((r) => rowApplies(r, codes));
    if (!hits.length) return null;
    // First match wins; rows are already in lookup order.
    const first = hits[0];
    const sgbds = [];
    for (const h of hits) {
      const s = sgbdOfRow(chassisId, h);
      if (s && !sgbds.includes(s)) sgbds.push(s);
    }
    const chosen = sgbdOfRow(chassisId, first);
    if (!chosen) return null;
    return {
      sgbd: chosen,
      cabd: first.CABD || null,
      sgname: first.SGNAME || null,
      cbd: first.CBD || null,
      file: first.SGNAME && first.CBD ? `${first.SGNAME}.${first.CBD}` : null,
      umrsg: first.UMRSG || null,
      row: first,
      matched: hits.length,
      ambiguous: sgbds.length > 1,
      alternatives: sgbds.filter((s) => s !== chosen),
    };
  }

  /**
   * Resolve a module by its configured SGBD name.
   * @param {string} chassisId
   * @param {string} sgbd
   * @param {EquipmentCodes|null|undefined} codes
   * @returns {SlotSelection|null} null when SGET doesn't mention it.
   */
  function resolveModule(chassisId, sgbd, codes) {
    const slots = slotsForSgbd(chassisId, sgbd);
    if (!slots.length) return null;
    for (const slot of slots) {
      const got = resolveSlot(chassisId, slot, codes);
      if (got) return got;
    }
    return null;
  }

  // Keep the module's sgbd: jobs still run against the diagnostic name.
  /**
   * Attach each module's selected coding variant as `select`.
   * @template {{sgbd: string}} M
   * @param {string} chassisId
   * @param {M[]} mods
   * @param {EquipmentCodes|null|undefined} codes - keyword ids (see aswIds).
   * @returns {Array<M & {select?: SlotSelection}>}
   */
  function applySelection(chassisId, mods, codes) {
    if (!Array.isArray(mods) || !mods.length) return mods || [];
    if (!codes || !codes.length) return mods;
    if (!rowsFor(chassisId).length) return mods;
    return mods.map((m) => {
      const got = resolveModule(chassisId, m.sgbd, codes);
      return got ? { ...m, select: got } : m;
    });
  }

  const api = {
    aswIds,
    atKeywords,
    zstKeywords,
    sgvtRow,
    orderCodes,
    carEquipment,
    gmHolds,
    dateHolds,
    rowApplies,
    rowsFor,
    candidatesForSlot,
    slotsForSgbd,
    resolveSlot,
    resolveModule,
    applySelection,
  };

  root.CodingSelect = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
