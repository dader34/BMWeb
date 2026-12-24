/**
 * @file Compares two stored scans (no DOM). Faults match per module on the
 * DTC or location number, never on text; presence changes do not count.
 */

/* exported garageFaultKeys, garageDiffScans, garageFaultKey, garageDiffCounts */

/**
 * What changed between two scans.
 * @typedef {object} GarageDiff
 * @property {GarageScan} from
 * @property {GarageScan} to
 * @property {'faults'|'ident'|'mixed'} kind
 * @property {GarageDiffModule[]} modules - In the newer scan's order.
 * @property {GarageDiffSilence[]} silence - Modules whose answering changed.
 */

/**
 * One module's changes.
 * @typedef {object} GarageDiffModule
 * @property {string} sgbd
 * @property {string} label
 * @property {object[]} added - Only in the newer scan.
 * @property {object[]} cleared - Only in the older scan.
 * @property {object[]} same
 * @property {GarageDiffField[]} fields - Changed ident fields.
 * @property {boolean} [unread] - Missing from the newer read.
 * @property {boolean} changed
 */

/**
 * One changed ident field.
 * @typedef {object} GarageDiffField
 * @property {string} key - EDIABAS result name.
 * @property {string} label
 * @property {string} from - '' when absent.
 * @property {string} to - '' when absent.
 */

/**
 * A module whose answering changed.
 * @typedef {object} GarageDiffSilence
 * @property {string} target - Address or SGBD.
 * @property {string} label
 * @property {'silent'|'answering'} state
 * @property {string} [error]
 */

/**
 * A fault's primary identity key within its module.
 * @param {object} code - An FS_LESEN entry.
 * @returns {string} '' when it has none.
 */
function garageFaultKey(code) {
  return garageFaultKeys(code)[0] || '';
}

/**
 * Every identity key a fault carries, strongest first; faults match on any shared key.
 * @param {object} code - An FS_LESEN entry.
 * @returns {string[]} 'H:<hex>' and 'N:<location nr>' keys.
 */
function garageFaultKeys(code) {
  const c = code || {};
  const out = [];
  // Only the two DTC bytes of F_HEX_CODE, without separators.
  const hex = String(c.F_HEX_CODE == null ? '' : c.F_HEX_CODE)
    .trim()
    .toUpperCase()
    .replace(/^0X/, '')
    .replace(/[^0-9A-F]/g, '')
    .slice(0, 4);
  if (hex) out.push('H:' + hex);
  const nr = c.F_ORT_NR;
  if (nr != null && String(nr).trim() !== '' && Number.isFinite(Number(nr)))
    out.push('N:' + String(Number(nr)));
  // The DTC leading the text is the same hex key.
  const m = /^([0-9A-F]{3,5})\b/i.exec(String(c.F_ORT_TEXT || '').trim());
  if (m) {
    const t = 'H:' + m[1].toUpperCase();
    if (!out.includes(t)) out.push(t);
  }
  return out;
}

/**
 * A report's modules by SGBD.
 * @param {object} report
 * @returns {Map<string, object>}
 */
function garageModuleMap(report) {
  const m = new Map();
  for (const mod of (report && report.modules) || [])
    m.set(String(mod.sgbd || '').toLowerCase(), mod);
  return m;
}

/**
 * A module's faults by identity key.
 * @param {object} mod
 * @returns {Map<string, object>}
 */
function garageFaultMap(mod) {
  const m = new Map();
  for (const c of (mod && mod.codes) || []) {
    for (const k of garageFaultKeys(c)) if (!m.has(k)) m.set(k, c);
  }
  return m;
}

/**
 * The other read's entry sharing any of the fault's keys.
 * @param {Map<string, object>} map
 * @param {object} code
 * @returns {object|null}
 */
function garageFaultMatch(map, code) {
  for (const k of garageFaultKeys(code)) {
    const hit = map.get(k);
    if (hit) return hit;
  }
  return null;
}

/**
 * The ident fields that differ between two module records.
 * @param {object} a - Older.
 * @param {object} b - Newer.
 * @returns {GarageDiffField[]}
 */
function garageIdentFields(a, b) {
  const ia = (a && a.ident) || null;
  const ib = (b && b.ident) || null;
  if (!ia && !ib) return [];
  const rows =
    typeof IPO_IDENT_ROWS !== 'undefined'
      ? IPO_IDENT_ROWS
      : [[['VARIANTE'], 'Variant']];
  const out = [];
  const seen = new Set();
  const val = (id, k) => (id && id[k] != null ? String(id[k]).trim() : '');
  for (const [keys, cap] of rows) {
    for (const k of keys) {
      seen.add(k);
      const from = val(ia, k);
      const to = val(ib, k);
      if (from !== to)
        out.push({
          key: k,
          label: keys.length > 1 ? `${cap} (${k})` : cap,
          from,
          to,
        });
    }
  }
  // Uncaptioned fields count too.
  const extra = new Set([...Object.keys(ia || {}), ...Object.keys(ib || {})]);
  for (const k of extra) {
    if (seen.has(k) || k.startsWith('_')) continue;
    const from = val(ia, k);
    const to = val(ib, k);
    if (from !== to) out.push({ key: k, label: k, from, to });
  }
  return out;
}

/**
 * Compares two stored scans.
 * @param {GarageScan} from - Older.
 * @param {GarageScan} to - Newer.
 * @returns {GarageDiff}
 */
function garageDiffScans(from, to) {
  const ra = (from && from.report) || { modules: [], silent: [] };
  const rb = (to && to.report) || { modules: [], silent: [] };
  const A = garageModuleMap(ra);
  const B = garageModuleMap(rb);
  const kind = ra.kind === rb.kind ? rb.kind || 'faults' : 'mixed';

  /** @type {GarageDiffModule[]} */
  const modules = [];
  // Newer scan's order, then modules only the older one has.
  const order = [...B.keys(), ...[...A.keys()].filter((k) => !B.has(k))];
  /** @type {GarageDiffSilence[]} */
  const silence = [];
  const noted = new Set();
  const note = (target, label, state, error) => {
    const t = String(target || '').toLowerCase();
    if (!t || noted.has(t)) return;
    noted.add(t);
    silence.push({ target: t, label: label || t.toUpperCase(), state, error });
  };
  for (const sgbd of order) {
    const a = A.get(sgbd);
    const b = B.get(sgbd);
    // Missing from the newer read: unread, not cleared.
    if (a && !b) {
      note(a.via || sgbd, a.label, 'silent', 'not read this time');
      modules.push({
        sgbd,
        label: a.label || sgbd,
        added: [],
        cleared: [],
        same: [],
        fields: [],
        unread: true,
        changed: false,
      });
      continue;
    }
    if (!a && b) note(b.via || sgbd, b.label, 'answering');
    const fa = garageFaultMap(a);
    const fb = garageFaultMap(b);
    const added = [];
    const cleared = [];
    const same = [];
    // Counters and freeze frames are not compared.
    const matched = new Set(); // Older entries that found a match.
    for (const c of (b && b.codes) || []) {
      if (!garageFaultKeys(c).length) continue;
      const old = garageFaultMatch(fa, c);
      if (!old) {
        added.push(c);
        continue;
      }
      matched.add(old);
      same.push(c);
    }
    for (const c of (a && a.codes) || [])
      if (
        garageFaultKeys(c).length &&
        !matched.has(c) &&
        !garageFaultMatch(fb, c)
      )
        cleared.push(c);
    const fields = kind === 'faults' ? [] : garageIdentFields(a, b);
    modules.push({
      sgbd,
      label: (b && b.label) || (a && a.label) || sgbd,
      added,
      cleared,
      same,
      fields,
      changed: !!(added.length || cleared.length || fields.length),
    });
  }

  // Modules that went silent or started answering.
  const silentA = new Map(
    (ra.silent || []).map((s) => [String(s.target || '').toLowerCase(), s])
  );
  const silentB = new Map(
    (rb.silent || []).map((s) => [String(s.target || '').toLowerCase(), s])
  );
  for (const [t, s] of silentB)
    if (!silentA.has(t)) note(t, s.label, 'silent', s.error);
  for (const [t, s] of silentA)
    if (!silentB.has(t)) note(t, s.label, 'answering');

  return { from, to, kind, modules, silence };
}

/**
 * A diff's headline counts.
 * @param {GarageDiff} diff
 * @returns {{added: number, cleared: number, same: number, fields: number, silence: number, modules: number}}
 */
function garageDiffCounts(diff) {
  const mods = (diff && diff.modules) || [];
  const n = (pick) => mods.reduce((t, m) => t + m[pick].length, 0);
  return {
    added: n('added'),
    cleared: n('cleared'),
    same: n('same'),
    fields: n('fields'),
    silence: ((diff && diff.silence) || []).length,
    modules: mods.filter((m) => m.changed).length,
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    garageDiffScans,
    garageFaultKey,
    garageFaultKeys,
    garageDiffCounts,
    garageIdentFields,
  };
}
