/* exported humanizeKey, normUnit */

// Measurement units and captions for the live values. No DOM.

/**
 * A parsed measurement string.
 * @typedef {Object} Measurement
 * @property {number|null} num
 * @property {string} unit - '' when none
 * @property {string} raw - trimmed input
 */

/**
 * German result-name words to English; '' drops the word.
 * @type {Object<string, string>}
 */
const KEY_TOKENS = {
  MOTOR: 'engine',
  MOTORDREHZAHL: 'engine RPM',
  DREHZAHL: 'RPM',
  ABTRIEBSDREHZAHL: 'output speed',
  STEGDREHZAHL: 'planetary speed',
  RADDREHZAHL: 'wheel speed',
  GETRIEBE: 'gearbox',
  GETRIEBETEMPERATUR: 'gearbox temp',
  MOTORTEMPERATUR: 'engine temp',
  TEMPERATUR: 'temperature',
  TEMP: 'temp',
  LAST: 'load',
  DKG: 'clutch',
  UBAT: 'battery voltage',
  SPANNUNG: 'voltage',
  DRUCK: 'pressure',
  LADEDRUCK: 'boost',
  GANG: 'gear',
  FAHRSTUFE: 'gear position',
  KUPPLUNG: 'clutch',
  BREMSE: 'brake',
  LAMBDA: 'lambda',
  GEMISCH: 'mixture',
  ZUENDUNG: 'ignition',
  EINSPRITZ: 'injection',
  OEL: 'oil',
  KUEHL: 'coolant',
  GESCHWINDIGKEIT: 'speed',
  POSITION: 'position',
  SOLL: 'target',
  IST: 'actual',
  VL: 'front-left',
  VR: 'front-right',
  HL: 'rear-left',
  HR: 'rear-right',
  EIN: '',
  AUS: '',
  STATUS: 'status',
  WERT: '',
  ABGL: 'calibration',
  LRW: 'steering wheel',
  LWS: 'LWS',
  ID: 'ID',
  FGSTNR: 'chassis no. (VIN)',
};
/**
 * Normalize an EDIABAS unit to a short symbol ("Grad C" -> "°C").
 * @param {any} u
 * @returns {string}
 */
function normUnit(u) {
  const s = String(u || '').trim();
  if (/^grad\s*c$/i.test(s) || /^°?\s*c$/i.test(s)) return '°C';
  if (/^grad$/i.test(s)) return '°';
  if (/^1\/min$/i.test(s) || /^u\/min$/i.test(s)) return '1/min';
  if (/^volt$/i.test(s)) return 'V';
  // Crank angle (KW = crankshaft).
  if (/^(°|deg(ree)?)[\s_]*(crk|kw)$/i.test(s)) return '°KW';
  if (/^grad[\s_]*kw$/i.test(s)) return '°KW';
  // Before the "per" rule, which would split "percent".
  if (/^percent$/i.test(s)) return '%';
  if (/^ampere$/i.test(s)) return 'A';
  // "kgperh" -> "kg/h"; both sides must be known units.
  const per =
    /^(|1|[munkcdhKMG]?(?:g|m|l|s|A|V|W|J|N|Pa|bar|Hz|U|km|mg|kg))per([a-z]+?)_?$/i.exec(
      s
    );
  if (per) {
    const DENOM = {
      h: 'h',
      s: 's',
      min: 'min',
      minute: 'min',
      stk: 'stk',
      stroke: 'stroke',
      hub: 'hub',
    };
    const d = DENOM[per[2].toLowerCase()];
    if (d) return per[1] ? `${per[1]}/${d}` : `1/${d}`;
  }
  return s;
}
/**
 * A result key as a caption: STAT_MOTORTEMPERATUR_WERT -> "Engine temp".
 * @param {string} key
 * @returns {string}
 */
function humanizeKey(key) {
  let k = String(key)
    .replace(/^STAT_/, '')
    .replace(/_WERT$|_EINH$/i, '');
  const words = k
    .split('_')
    .map((tok) => {
      const up = tok.toUpperCase();
      if (up in KEY_TOKENS) return KEY_TOKENS[up];
      return tok.charAt(0) + tok.slice(1).toLowerCase();
    })
    .filter(Boolean);
  const label = words.join(' ').replace(/\s+/g, ' ').trim();
  return label ? label.charAt(0).toUpperCase() + label.slice(1) : key;
}

/**
 * A display row built from the merged result values.
 * @typedef {Object} MeasurementRow
 * @property {string} key
 * @property {string} label
 * @property {any} value
 * @property {string} unit - '' when none
 */
