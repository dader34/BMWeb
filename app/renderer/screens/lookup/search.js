/**
 * @file Fault lookup search: filter state, query parsing and matching.
 * No DOM.
 */

/* exported lookupState, LOOKUP_MAX, lookupLabels, lookupModuleLabel, lookupParseTerms, lookupSearch */

/**
 * One parsed search term.
 * @typedef {object} LookupTerm
 * @property {string} text - lower-cased
 * @property {string|null} alt - a P-code's BMW hex
 * @property {string|null} hi - a 4-hex code's high byte
 */

/**
 * A finished search.
 * @typedef {object} LookupSearchResult
 * @property {boolean} useHiByte - matched by high byte only
 * @property {LookupResultGroup[]} groups - per module
 * @property {number} total
 */

/** The screen's filters. */
const lookupState = { q: '', chassis: '', module: '' };

/** Max rows drawn. */
const LOOKUP_MAX = 400;

/** Max rows from the F/G-series fault list. */
const ISTA_META_MAX = 400;

/** Length of an F/G-series fault code. */
const LOOKUP_FLEET_CODE_LEN = 6;

// Readable module labels per chassis: { chassis: { module: label } }.
/** @type {Record<string, Record<string, string>>} */
const lookupLabels = {};

/**
 * A module's readable label, else its raw name.
 * @param {string} chassis
 * @param {string} moduleValue
 * @returns {string}
 */
function lookupModuleLabel(chassis, moduleValue) {
  const m = lookupLabels[chassis];
  return (m && m[moduleValue]) || moduleValue;
}

/**
 * A fault row's searchable text, lower-cased.
 * @param {LookupFaultRow} row
 * @returns {string}
 */
function lookupHaystack([k, en, code]) {
  return (k + ' ' + en + ' ' + (code || '')).toLowerCase();
}

/**
 * A location code as 2 lower-case hex, or null for full 4-hex codes.
 * @param {string} code
 * @returns {string|null}
 */
function lookupCodeLocByte(code) {
  const c = (code || '').replace(/^0x/i, '').toLowerCase();
  return /^[0-9a-f]{1,2}$/.test(c) ? c.padStart(2, '0') : null;
}

/**
 * Parse a search string into terms; a 4-hex code also keeps its high byte,
 * since some fault tables list only that.
 * @param {string} q
 * @returns {LookupTerm[]}
 */
function lookupParseTerms(q) {
  return q
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => {
      // Codes are listed without the 0x.
      const t = word.replace(/^0x(?=[0-9a-f]{2,}$)/, '');
      // A P-code also matches its BMW hex.
      const alt =
        /^p[0-9a-u][0-9a-f]{3}$/i.test(t) && typeof hexForPcode === 'function'
          ? (hexForPcode(t) || '').toLowerCase() || null
          : null;
      const m = (alt || t).match(/^([0-9a-f]{4})$/i);
      return { text: t, alt, hi: m ? m[1].slice(0, 2).toLowerCase() : null };
    });
}

/**
 * Whether a term matches by its text or its P-code's hex.
 * @param {LookupTerm} t
 * @param {string} hay
 * @returns {boolean}
 */
function lookupTermHits(t, hay) {
  return hay.includes(t.text) || !!(t.alt && hay.includes(t.alt));
}

/**
 * An index entry's rows that pass the filters and every term.
 * @param {LookupIndexEntry} entry
 * @param {LookupTerm[]} terms
 * @param {boolean} useHiByte - also match 4-hex terms by high byte
 * @returns {LookupFaultRow[]|null} null when filtered out
 */
function lookupMatches(entry, terms, useHiByte) {
  if (lookupState.chassis && entry.chassis !== lookupState.chassis) return null;
  if (lookupState.module && entry.module !== lookupState.module) return null;
  if (!terms.length) return entry.faults;
  return entry.faults.filter((row) => {
    const hay = lookupHaystack(row);
    const loc = lookupCodeLocByte(row[2]);
    return terms.every(
      (t) =>
        lookupTermHits(t, hay) || (useHiByte && t.hi && loc && loc === t.hi)
    );
  });
}

/**
 * Whether the exact code is anywhere in the index (true when no code terms).
 * @param {LookupIndexEntry[]} index
 * @param {LookupTerm[]} terms
 * @returns {boolean}
 */
function lookupHasExactCodeHit(index, terms) {
  const hexTerms = terms.filter((t) => t.hi);
  if (!hexTerms.length) return true;
  return index.some((e) =>
    e.faults.some((row) => {
      const hay = lookupHaystack(row);
      return terms.every((t) => lookupTermHits(t, hay));
    })
  );
}

/**
 * Search the F/G-series fault list for 6-digit codes matching all terms,
 * one group per SGBD, skipping codes already found.
 * @param {Record<string, { pcodes?: string[], variants?: FaultMetaVariant[] }>} meta - window.BMW_FAULT_META
 * @param {LookupTerm[]} terms
 * @param {Set<string>} seenCodes - upper-cased
 * @returns {LookupResultGroup[]}
 */
function lookupMatchIsta(meta, terms, seenCodes) {
  const bySgbd = new Map(); // sgbd -> [hex, name, hex] rows
  let n = 0;
  for (const hex in meta) {
    if (n >= ISTA_META_MAX) break;
    if (hex.length !== LOOKUP_FLEET_CODE_LEN) continue;
    if (seenCodes.has(hex)) continue;
    const e = meta[hex];
    const pcodes = (e.pcodes || []).join(' ').toLowerCase();
    const hl = hex.toLowerCase();
    for (const v of e.variants || []) {
      const hay = hl + ' ' + (v.name || '').toLowerCase() + ' ' + pcodes;
      const ok = terms.every(
        (t) => hay.includes(t.text) || (t.alt && hl.includes(t.alt))
      );
      if (!ok) continue;
      if (!bySgbd.has(v.sgbd)) bySgbd.set(v.sgbd, []);
      bySgbd.get(v.sgbd).push([hex, v.name, hex]);
      n++;
      if (n >= ISTA_META_MAX) break;
    }
  }
  return [...bySgbd.entries()].map(([sgbd, rows]) => ({
    chassis: 'ISTA',
    module: sgbd,
    sgbd,
    scheme: 'code',
    rows,
  }));
}

/**
 * Search the fault index, then the F/G-series list for 6-digit codes.
 * @param {LookupIndexEntry[]} index
 * @param {LookupTerm[]} terms
 * @returns {LookupSearchResult}
 */
function lookupSearch(index, terms) {
  // No exact hit: match 4-hex codes by their high byte.
  const useHiByte = !lookupHasExactCodeHit(index, terms);

  const groups = [];
  let total = 0;
  const seenCodes = new Set();
  for (const entry of index) {
    const rows = lookupMatches(entry, terms, useHiByte);
    if (!rows || !rows.length) continue;
    total += rows.length;
    rows.forEach((r) => {
      if (r[2]) seenCodes.add(String(r[2]).toUpperCase());
    });
    groups.push({
      chassis: entry.chassis,
      module: entry.module,
      sgbd: entry.sgbd,
      scheme: entry.scheme,
      rows,
    });
  }

  // F/G-series list: only with no chassis or module filter (it has no chassis).
  const meta = (typeof window !== 'undefined' && window.BMW_FAULT_META) || null;
  const wants6 = terms.some((t) => /^[0-9a-f]{6}$/i.test(t.text));
  if (meta && wants6 && !lookupState.chassis && !lookupState.module) {
    for (const g of lookupMatchIsta(meta, terms, seenCodes)) {
      total += g.rows.length;
      groups.push(g);
    }
  }
  return { useHiByte, groups, total };
}
