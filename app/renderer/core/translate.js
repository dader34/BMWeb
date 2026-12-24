/* exported phraseText, envLabel, ortNrCode, bmwCode, bmwTextCode, ortNrFull, loadPcodes, loadFaultMeta, loadFaultInfo, loadCodingMap, loadDatenMap, loadSget, loadCvt, loadTables, loadSaNames, variantsForHex, faultInfoFor, pcodeForHex, hexForPcode */

// Exact-match English for text the ECU sends at runtime, plus fault-code
// helpers. Untranslated text shows as sent; script captions are not handled here.
/**
 * Exact German to English pairs for runtime fault texts.
 * @type {Array<[string, string]>}
 */
const FAULT_PHRASES = [
  // empty fault memory
  ['Kein Fehler im Fehlerspeicher', 'No fault in the fault memory'],
  ['Keine Fehler im Fehlerspeicher', 'No faults in the fault memory'],
  ['Kein Fehler gefunden', 'No fault found'],
  ['Keine Fehlereinträge', 'No fault entries'],
  ['Fehler im Fehlerspeicher', 'Faults in the fault memory'],
  // symptom (F_SYMPTOM_TEXT)
  ['kein Signal oder Wert', 'No signal or value'],
  // fault type (the part of F_PCODE_TEXT after " - ")
  ['kein Signal', 'no signal'],
  ['System zu fett', 'system too rich'],
  ['System zu mager', 'system too lean'],
  ['Unterbrechung', 'open circuit'],
  ['Signal unplausibel', 'signal implausible'],
  ['Signal zu hoch', 'signal too high'],
  ['Signal zu niedrig', 'signal too low'],
  ['Signal oder Wert unterhalb Schwelle', 'Signal or value below threshold'],
  ['Signal oder Wert oberhalb Schwelle', 'Signal or value above threshold'],
  ['Signal oder Wert unplausibel', 'Signal or value implausible'],
  ['Kurzschluss nach Masse', 'Short circuit to ground'],
  ['Kurzschluss nach Plus', 'Short circuit to positive'],
  ['Kurzschluss nach Batterie', 'Short circuit to battery'],
  ['Leitungsunterbrechung', 'Open circuit'],
  ['mechanischer Fehler', 'Mechanical fault'],
  ['elektrischer Fehler', 'Electrical fault'],
  // presence (F_VORHANDEN_TEXT)
  [
    'Fehler momentan nicht vorhanden, OBD-entprellt',
    'Not currently present (OBD-confirmed)',
  ],
  [
    'Fehler momentan nicht vorhanden, nicht OBD-entprellt',
    'Not currently present (not OBD-confirmed)',
  ],
  [
    'Fehler momentan vorhanden, noch nicht OBD-entprellt',
    'Currently present (not yet OBD-confirmed)',
  ],
  [
    'Fehler momentan vorhanden, nicht OBD-entprellt',
    'Currently present (not OBD-confirmed)',
  ],
  [
    'Fehler momentan vorhanden, OBD-entprellt',
    'Currently present (OBD-confirmed)',
  ],
  ['Fehler momentan nicht vorhanden', 'Not currently present'],
  ['Fehler momentan vorhanden', 'Currently present'],
  // warning lamp (F_WARNUNG_TEXT)
  ['Fehler verursacht kein Aufleuchten der Warnlampe (MIL)', 'No MIL'],
  [
    'Fehler wuerde das Aufleuchten der Warnlampe (MIL) verursachen',
    'Would trigger MIL',
  ],
  ['Fehler verursacht das Aufleuchten der Warnlampe (MIL)', 'Triggers MIL'],
  // readiness (F_READY_TEXT)
  ['Testbedingungen noch nicht erfüllt', 'Test conditions not yet met'],
  ['Testbedingungen erfüllt', 'Test conditions met'],
  ['Testbedingungen nicht erfüllt', 'Test conditions not met'],
];
/** Job-argument comment -> English, keyed on the trimmed German. @type {Object<string, string>} */
const ARG_PHRASES = {
  'Als Argument wird ein vorgefuellter Binaerbuffer uebergeben':
    'Pass a pre-built binary buffer as the argument',
  '"ja"   -> Funktionale Adresse 0xEF wird benutzt':
    '"yes" -> use functional address 0xEF',
  '0x????: Angabe eines einzelnen Fehlers': '0x????: a single fault',
  'Zu übertragende Blocknummer (Zähler) bei langen Datenstreams':
    'block number (counter) to transfer for long data streams',
  "Wenn 'JA' wird der Messwertblock im SG gelöscht":
    "'YES' clears the measurement block in the ECU",
  'Abgleichdaten in folgendem Format':
    'adjustment data in the following format',
  'Auswahl eines Stellers (Pflicht)': 'select an actuator (required)',
  'Auswahl eines Tests (Pflicht)': 'select a test (required)',
  'Auswahl eines Tests': 'select a test',
  'Nummer der auszulesenden Stützstellenkombination':
    'number of the reference-point combination to read',
  'Länge der folgenden Information wie die Antwort erhalten wird.':
    'length of the following info on how the response is received.',
  'ASCII-codiert Information wie die Antwort erhalten wird:':
    'ASCII-coded info on how the response is received:',
  'wird die Nummer des zu lesenden Fehlers im Fehlerspeicher uebergeben':
    'pass the number of the fault to read from the fault memory',
  'wird die Nummer des zu lesenden Fehlers uebergeben':
    'pass the number of the fault to read',
  'kleines x muss Charakter sein 0-9 oder A-Z':
    'lowercase x must be a character 0-9 or A-Z',
  'Dieser Job ist mit Passwort geschützt': 'This job is password protected',
  'Wird nur bei Motoren mit 2 Bänken benötigt (M67TÜ)':
    'only needed on engines with 2 banks (M67TU)',
  'gibt einen absoluten Verstellwinkel an (0..180 Grd)':
    'specifies an absolute adjustment angle (0..180 deg)',
  'Dient nur zur Sicherheit, wird nicht': 'for safety only, is not',
  'Länge des Individualisierungs Datenstream oder -streamstücks':
    'length of the individualization data stream or stream piece',
  'Individualdaten können via CAN oder MOST oder XY erreicht werden':
    'individual data can be reached via CAN or MOST or XY',
  'Individualdaten können via CAN oder MOST oder XY geschrieben werden':
    'individual data can be written via CAN or MOST or XY',
  'Übergabe im Format Messagenummern zB.: 00C0000D für N und V':
    'pass as message numbers, e.g. 00C0000D for N and V',
  'Einzelkerze rücksetzen: GLU1 ... GLU6 (... GLU8)':
    'reset single glow plug: GLU1 ... GLU6 (... GLU8)',
  'Wert der vorzugebenden Soll-Foerdermenge':
    'value of the target delivery quantity to set',
};

/**
 * Exact-match English for runtime ECU text; unchanged when unknown or in Original mode.
 * @param {string|number|null|undefined} text - Text from the ECU.
 * @returns {string|number|null|undefined}
 */
function phraseText(text) {
  if (!text) return text;
  if (typeof lang === 'function' && lang() === 'orig') return text;
  // Results can be numbers.
  const trimmed = String(text).trim();
  if (Object.prototype.hasOwnProperty.call(ARG_PHRASES, trimmed))
    return ARG_PHRASES[trimmed];
  // Fault-location texts from every ECU.
  if (typeof window !== 'undefined' && window.BMW_FAULT_PHRASES) {
    const map = window.BMW_FAULT_PHRASES;
    if (Object.prototype.hasOwnProperty.call(map, trimmed) && map[trimmed])
      return map[trimmed];
  }
  for (const [de, en] of FAULT_PHRASES) if (trimmed === de) return en;
  return text;
}

/**
 * English for a freeze-frame field label or value; unchanged when unknown or in Original mode.
 * @param {string|null|undefined} text - The exact German string.
 * @returns {string|null|undefined}
 */
function envLabel(text) {
  if (lang() === 'orig' || !text) return text;
  const s = String(text).trim();
  const map = (typeof window !== 'undefined' && window.BMW_ENV_TEXT) || null;
  if (map && Object.prototype.hasOwnProperty.call(map, s)) return map[s];
  return text;
}

/** Fallback BMW hex code to SAE P-code. @type {Object<string, string>} */
const PCODE_MAP = {
  2761: 'P0410', // secondary air system
  '27C3': 'P2563', // oil level sensor (thermal)
  '27DA': 'P1734', // BSD bus / alternator comms (BMW-specific)
  '27C2': 'P2562',
  '27C4': 'P2564',
};
/**
 * A result value as text: bytes as dashed hex ("27-DA"), numbers as 4-digit hex.
 * @param {any} v - string, number or byte array
 * @returns {string} '' for empty or zero
 */
function hexText(v) {
  if (v == null || v === '') return '';
  if (typeof v === 'string') return v;
  // Not instanceof: typed arrays from another realm fail it.
  if (Array.isArray(v) || ArrayBuffer.isView(v))
    return Array.from(v, (b) =>
      (b & 0xff).toString(16).toUpperCase().padStart(2, '0')
    ).join('-');
  if (typeof v === 'number')
    return Number.isFinite(v) && v !== 0
      ? (v >>> 0).toString(16).toUpperCase().padStart(4, '0')
      : '';
  return String(v);
}

/**
 * F_ORT_NR (fault location) as a number, from decimal or hex text.
 * @param {string|number|null|undefined} nr
 * @returns {number|null}
 */
function ortNrValue(nr) {
  if (nr == null) return null;
  const s = String(nr).trim();
  if (!s) return null;
  const m =
    s.match(/^0x([0-9A-Fa-f]+)$/) ||
    s.match(/^([0-9A-Fa-f]*[A-Fa-f][0-9A-Fa-f]*)$/);
  const val = m ? parseInt(m[1], 16) : /^\d+$/.test(s) ? parseInt(s, 10) : NaN;
  return Number.isNaN(val) ? null : val;
}

/**
 * The BMW fault number: the hex token the text leads with when it is the
 * fault's own number, else the first two bytes of F_HEX_CODE.
 * @param {string|null|undefined} loc - F_ORT_TEXT.
 * @param {any} hex - F_HEX_CODE (string, number, or bytes).
 * @param {string|number|null} [nr] - F_ORT_NR.
 * @returns {string|null} uppercase code
 */
function bmwCode(loc, hex, nr) {
  const h = hexText(hex);
  const fromHex = h ? h.replace(/-/g, '').slice(0, 4).toUpperCase() : null;
  return bmwTextCode(loc, hex, nr) || fromHex;
}

/**
 * The hex code a fault's text leads with, only when it matches F_ORT_NR or
 * the fault word (texts can start with look-alikes such as "FFFF" or "ADC").
 * @param {string|null|undefined} loc - F_ORT_TEXT.
 * @param {any} hex - F_HEX_CODE.
 * @param {string|number|null} [nr] - F_ORT_NR.
 * @returns {string|null}
 */
function bmwTextCode(loc, hex, nr) {
  const m = (loc == null ? '' : String(loc)).match(/^([0-9A-F]{3,5})\b/i);
  if (!m) return null;
  const lead = m[1].toUpperCase();
  const own = ortNrValue(nr);
  const word = hexText(hex).replace(/-/g, '').slice(0, 4);
  // Nothing to check against: trust the text.
  if (own == null && !word) return lead;
  const n = parseInt(lead, 16);
  return n === own || (word && n === parseInt(word, 16)) ? lead : null;
}

/**
 * The fault-location byte of F_ORT_NR as two hex digits (the high byte of a 16-bit value).
 * @param {string|number|null|undefined} nr - F_ORT_NR
 * @returns {string|null} the input as-is when unparseable
 */
function ortNrCode(nr) {
  if (nr == null) return null;
  const s = String(nr).trim();
  if (!s) return null;
  const val = ortNrValue(nr);
  if (val == null) return s;
  const loc = val > 0xff ? (val >> 8) & 0xff : val;
  return loc.toString(16).toUpperCase().padStart(2, '0');
}
/**
 * The full 16-bit F_ORT_NR as four hex digits, or null for a single byte.
 * @param {string|number|null|undefined} nr
 * @returns {string|null}
 */
function ortNrFull(nr) {
  const val = ortNrValue(nr);
  if (val == null || val <= 0xff) return null;
  return val.toString(16).toUpperCase().padStart(4, '0');
}

/** The in-flight pcodes.js load. @type {Promise<void>|null} */
let _pcodesPromise = null;
/**
 * Load data/pcodes.js (sets window.BMW_PCODES) once; resolves even on failure.
 * @returns {Promise<void>}
 */
function loadPcodes() {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.BMW_PCODES) return Promise.resolve();
  if (_pcodesPromise) return _pcodesPromise;
  _pcodesPromise = new Promise((resolve) => {
    const s = document.createElement('script');
    s.src = 'data/pcodes.js';
    s.onload = () => resolve();
    s.onerror = () => {
      _pcodesPromise = null;
      resolve();
    };
    document.head.appendChild(s);
  });
  return _pcodesPromise;
}

// Fault data scripts load lazily, a local data/ copy first. The data
// is not in the repo (BMW's copyrighted text); it is hosted on the Hugging
// Face dataset.

/**
 * Whether a same-origin data file exists, via HEAD so a 404 logs no error.
 * @param {string} url
 * @returns {Promise<boolean>}
 */
function webDataFileExists(url) {
  if (typeof fetch !== 'function') return Promise.resolve(true);
  return fetch(url, { method: 'HEAD', cache: 'no-store' })
    .then((r) => r.ok)
    .catch(() => false);
}

/**
 * Inject the first of `urls` that loads as a <script>; local ones are probed first.
 * @param {string[]} urls - in order of preference
 * @returns {Promise<boolean>} false when all failed
 */
async function webInjectFirst(urls) {
  for (const url of urls) {
    const origin = typeof location !== 'undefined' ? location.origin : '';
    const local =
      !/^https?:\/\//i.test(url) || (origin && url.startsWith(origin));
    if (local && !(await webDataFileExists(url))) continue;
    const loaded = await new Promise((resolve) => {
      const s = document.createElement('script');
      s.src = url;
      s.onload = () => resolve(true);
      s.onerror = () => {
        s.remove();
        resolve(false);
      };
      document.head.appendChild(s);
    });
    if (loaded) return true;
  }
  return false;
}

/**
 * Shared state of one lazy-loaded data script.
 * @typedef {Object} LazyScriptHolder
 * @property {Promise<void>|null} [p] - The in-flight load, if any.
 */

/**
 * Make a loader for a data script that sets a window global.
 * @param {string} src - Relative path (e.g. 'data/faultmeta.js').
 * @param {string} ready - The window global the script sets.
 * @param {LazyScriptHolder} holder
 * @returns {() => Promise<void>}
 */
function _lazyScript(src, ready, holder) {
  return function () {
    if (typeof window === 'undefined') return Promise.resolve();
    if (window[ready]) return Promise.resolve();
    if (holder.p) return holder.p;
    // The hosted copy sits under faults/.
    const file = src.split('/').pop();
    const urls = hfUrls(`faults/${file}`, src);
    holder.p = webInjectFirst(urls).then((loaded) => {
      if (!loaded) holder.p = null; // allow a retry
    });
    return holder.p;
  };
}
/** @type {LazyScriptHolder} */
const _metaHolder = {},
  _infoHolder = {},
  _codingHolder = {},
  _datenHolder = {};
/** Load the ISTA fault metadata (window.BMW_FAULT_META, 14 MB). @type {() => Promise<void>} */
const loadFaultMeta = _lazyScript(
  'data/faultmeta.js',
  'BMW_FAULT_META',
  _metaHolder
);
/** Load the service-info documents (window.BMW_FAULT_INFO, 60 MB). @type {() => Promise<void>} */
const loadFaultInfo = _lazyScript(
  'data/faultinfo.js',
  'BMW_FAULT_INFO',
  _infoHolder
);
/**
 * Load the coding-value meanings (window.BMW_CODING_MAP).
 * @type {() => Promise<void>}
 */
const loadCodingMap = _lazyScript(
  'data/codingmap.js',
  'BMW_CODING_MAP',
  _codingHolder
);
/**
 * Load the DATEN coding map (window.BMW_DATEN_MAP).
 * @type {() => Promise<void>}
 */
const loadDatenMap = _lazyScript(
  'data/datenmap.js',
  'BMW_DATEN_MAP',
  _datenHolder
);
/** @type {LazyScriptHolder} */
const _sgetHolder = {};
/** Load which ECUs each car has (window.BMW_SGET). @type {() => Promise<void>} */
const loadSget = _lazyScript('data/sget.js', 'BMW_SGET', _sgetHolder);
/** @type {LazyScriptHolder} */
const _cvtHolder = {};
/** Load the CVT, each coding function's value per car (window.BMW_CVT). @type {() => Promise<void>} */
const loadCvt = _lazyScript('data/cvt.js', 'BMW_CVT', _cvtHolder);
/** @type {LazyScriptHolder} */
const _tablesHolder = {};
/** Load the SGFAM / AT / ZST tables (window.BMW_TABLES). @type {() => Promise<void>} */
const loadTables = _lazyScript('data/tables.js', 'BMW_TABLES', _tablesHolder);
/** @type {LazyScriptHolder} */
const _saNamesHolder = {};
/** Load the dated SA option names (window.BMW_SA_NAMES). @type {() => Promise<void>} */
const loadSaNames = _lazyScript(
  'data/sanames.js',
  'BMW_SA_NAMES',
  _saNamesHolder
);

/**
 * The per-ECU-variant records for a BMW hex code.
 * @param {string|null|undefined} code - with or without 0x
 * @returns {Array<{sgbd: string, name: string, info?: number}>} `info` indexes BMW_FAULT_INFO[hex]
 */
function variantsForHex(code) {
  if (!code) return [];
  const c = String(code).replace(/^0x/i, '').toUpperCase();
  const m = (typeof window !== 'undefined' && window.BMW_FAULT_META) || null;
  return (m && m[c] && m[c].variants) || [];
}

/**
 * The service-info document for a hex code and a variant's info index.
 * @param {string|null|undefined} code
 * @param {number|string|null|undefined} infoIdx
 * @returns {any|null}
 */
function faultInfoFor(code, infoIdx) {
  if (code == null || infoIdx == null) return null;
  const c = String(code).replace(/^0x/i, '').toUpperCase();
  const db = (typeof window !== 'undefined' && window.BMW_FAULT_INFO) || null;
  const bucket = db && db[c];
  return (bucket && bucket[String(infoIdx)]) || null;
}

/**
 * Every SAE P-code for a BMW hex code, primary first.
 * @param {string|null|undefined} code
 * @returns {string[]}
 */
function pcodesForHex(code) {
  if (!code) return [];
  const c = String(code).replace(/^0x/i, '').toUpperCase();
  const m = (typeof window !== 'undefined' && window.BMW_FAULT_META) || null;
  if (m && m[c] && m[c].pcodes) return m[c].pcodes;
  const db = (typeof window !== 'undefined' && window.BMW_PCODES) || null;
  if (db && db[c]) return db[c];
  if (PCODE_MAP[c]) return [PCODE_MAP[c]];
  return [];
}

/**
 * The primary P-code for a BMW hex code.
 * @param {string|null|undefined} code
 * @returns {string|null}
 */
function pcodeForHex(code) {
  const list = pcodesForHex(code);
  return list.length ? list[0] : null;
}

/** P-code -> hex reverse map, and the source object it was built from. */
let _PCODE_REV = null,
  _PCODE_REV_SRC = null;
/**
 * The BMW hex code that carries an SAE P-code.
 * @param {string} p - any case
 * @returns {string|null}
 */
function hexForPcode(p) {
  const meta = (typeof window !== 'undefined' && window.BMW_FAULT_META) || null;
  const db = (typeof window !== 'undefined' && window.BMW_PCODES) || null;
  const src = meta || db || PCODE_MAP;
  if (_PCODE_REV_SRC !== src) {
    _PCODE_REV = {};
    _PCODE_REV_SRC = src;
    for (const [h, v] of Object.entries(src)) {
      const list = meta ? v.pcodes || [] : Array.isArray(v) ? v : [v];
      for (const pc of list) {
        const k = String(pc).toUpperCase();
        if (!(k in _PCODE_REV)) _PCODE_REV[k] = h;
      }
    }
  }
  return _PCODE_REV[String(p).toUpperCase()] || null;
}
