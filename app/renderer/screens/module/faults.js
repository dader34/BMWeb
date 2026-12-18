/**
 * @file The fault-name database, a fault's display fields and its
 * freeze-frame values.
 */

/* exported loadFaultDb, faultFields, envPairs */

/**
 * One fault's display fields, shared by screens and reports.
 * @typedef {object} FaultFields
 * @property {string} code - the code shown
 * @property {string} hex - raw fault word, when it differs from `code`
 * @property {string} pcode - P-code, when it differs from `code`
 * @property {string} name - English name
 * @property {boolean} present - present now, not just stored
 * @property {string} ftype - 'static', 'intermittent' or the ECU's text
 * @property {string|number} count - occurrence count
 */

/**
 * The module a fault view is drawn for.
 * @typedef {object} FaultEcu
 * @property {string} sgbd
 * @property {string} [label]
 * @property {string} [chassis]
 */

/**
 * The pending fault-name database load.
 * @type {Promise<void>|null}
 */
let _faultDbPromise = null;

/** Mirrors of faultdb.js, when the build has no local copy. */
const FAULT_DB_HF = hfFolderMirrors(HF_MIRRORS, 'faults/faultdb.js');

/** Highest F_UWn field number. */
const ENV_FIELDS_MAX = 8;
/** The unit EDIABAS reports for a unitless value. */
const ENV_NO_UNIT = '0-n';

/**
 * Load the fault-name database on demand, from the local copy, then the
 * mirrors. Screens start it before rendering.
 * @returns {Promise<void>} resolves when loaded or unavailable
 */
function loadFaultDb() {
  if (typeof loadPcodes === 'function') loadPcodes();
  if (typeof loadFaultMeta === 'function') loadFaultMeta();
  if (window.BMW_FAULT_DB) return Promise.resolve();
  if (_faultDbPromise) return _faultDbPromise;
  const base = typeof WEB_BASE === 'string' ? WEB_BASE : '';
  const urls = [`${base}/data/faultdb.js`, ...FAULT_DB_HF];
  _faultDbPromise = webInjectFirst(urls).then((loaded) => {
    if (!loaded) _faultDbPromise = null;
  });
  return _faultDbPromise;
}

/**
 * This ECU's own fault names (code -> English), which win over the shared
 * table since codes clash across ECUs.
 * @param {string|null|undefined} sgbd
 * @returns {Object<string, string>|null}
 */
function scopedFaultDb(sgbd) {
  const s =
    (typeof window !== 'undefined' && window.BMW_FAULT_DB_SCOPED) || null;
  return (s && sgbd && s[String(sgbd).toLowerCase()]) || null;
}

/**
 * A fault's English name: the ECU's own table, the shared table, else a
 * translation of the text. Original mode keeps the German.
 * @param {string|null|undefined} loc - F_ORT_TEXT
 * @param {string} hex - dashed hex
 * @param {string|null|undefined} sgbd
 * @param {string|number|null} [nr] - F_ORT_NR
 * @returns {string} "CODE Name" when known
 */
function faultName(loc, hex, sgbd, nr) {
  if (lang() === 'orig') return loc || '';
  const code = bmwCode(loc, hex, nr);
  const own = scopedFaultDb(sgbd);
  if (code && own && own[code]) return `${code} ${own[code]}`;
  const db = (typeof window !== 'undefined' && window.BMW_FAULT_DB) || {};
  if (code && db[code]) return `${code} ${db[code]}`;
  return phraseText(loc) || loc || '';
}

/**
 * A fault's display fields. A 16-bit F_ORT_NR is either a full code or a
 * location byte plus detail; the ECU's own table decides.
 * @param {FaultEntry} c
 * @param {string|null|undefined} sgbd
 * @returns {FaultFields}
 */
function faultFields(c, sgbd) {
  const hex = hexText(c.F_HEX_CODE);
  // Only a code the fault text itself starts with.
  const textCode = bmwTextCode(c.F_ORT_TEXT, c.F_HEX_CODE, c.F_ORT_NR);
  const pstr = c.F_PCODE_STRING || c.F_PCODE7_STRING || '';
  const vt = String(c.F_VORHANDEN_TEXT || '').toLowerCase();
  const present =
    vt.includes('momentan vorhanden') && !vt.includes('nicht vorhanden');
  const ortFull = ortNrFull(c.F_ORT_NR);
  const own = scopedFaultDb(sgbd);
  const flat = (typeof window !== 'undefined' && window.BMW_FAULT_DB) || {};
  // A module with its own table reports full 16-bit codes, named or not.
  const knownFull = ortFull && (own ? true : !!flat[ortFull]);
  const ortNr = knownFull ? ortFull : ortNrCode(c.F_ORT_NR);
  const art = c.F_ART1_TEXT || '';
  const ftype = /statisch/i.test(art)
    ? 'static'
    : /sporadisch/i.test(art)
      ? 'intermittent'
      : phraseText(art) || art || '';
  const count = c.F_HFK || c.F_LZ || '';
  // A fault that already has its code and text is shown as it came.
  const worded = c.F_CODE_STRING != null && c.F_CODE_STRING !== '';
  const code = worded
    ? String(c.F_CODE_STRING)
    : textCode || pstr || ortNr || hex || '—';
  const pcode = c.F_PCODE_STRING || c.F_PCODE7_STRING || '';
  return {
    code,
    hex: hex !== code ? hex : '',
    pcode: pcode !== code ? pcode : '',
    name: worded
      ? String(c.F_ORT_TEXT || '')
      : faultName(c.F_ORT_TEXT, hex, sgbd, c.F_ORT_NR),
    present,
    ftype,
    count,
  };
}

/**
 * One freeze-frame value with its unit, decimals rounded to 2 places.
 * @param {unknown} val - F_UWn_WERT
 * @param {unknown} unit - F_UWn_EINH
 * @returns {string}
 */
function envValueText(val, unit) {
  const s = String(val);
  let shown = s;
  const n = parseFloat(s);
  if (isFinite(n) && !Number.isInteger(n) && /^-?\d/.test(s))
    shown = n.toFixed(2);
  const u = unit && String(unit) !== ENV_NO_UNIT ? ` ${unit}` : '';
  return envLabel(String(shown)) + u;
}

/**
 * The values captured when the fault was stored, as [label, value] pairs;
 * only after a detailed read.
 * @param {FaultEntry} c
 * @returns {[string, string][]}
 */
function envPairs(c) {
  const out = [];
  for (let i = 1; i <= ENV_FIELDS_MAX; i++) {
    const t = c[`F_UW${i}_TEXT`];
    if (t == null) continue;
    const val = c[`F_UW${i}_WERT`];
    if (val == null) continue;
    out.push([envLabel(t), envValueText(val, c[`F_UW${i}_EINH`])]);
  }
  return out;
}
