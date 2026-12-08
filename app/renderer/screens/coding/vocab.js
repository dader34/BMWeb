/**
 * @file English labels for DATEN keywords, shared by the coding screens.
 * Exact lookups only.
 */

/**
 * Hand translations for keywords the shipped list lacks; lower-case, whole match.
 * @type {Record<string, string>}
 */
const COD_KEYWORDS = {
  typ: 'Type',
  zustand: 'State',
  gong: 'Chime',
  kompressoraustaktung: 'Compressor cut-out',
  hinterachsuebersetzung: 'Rear axle ratio',
  wegstreckenzaehler: 'Odometer',
};

/**
 * Translate a DATEN keyword; '' in original (EDIABAS) mode or when unknown.
 * @param {string|null|undefined} name
 * @returns {string}
 */
function datI18n(name) {
  if (typeof lang === 'function' && lang() === 'orig') return '';
  if (!name) return '';
  const key = String(name).toLowerCase();
  // own keys only (a keyword may be "constructor")
  const own = (map) =>
    map && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : '';
  const t = (typeof window !== 'undefined' && window.BMW_DATEN_I18N) || null;
  return own(t) || own(COD_KEYWORDS) || '';
}

/**
 * Label for a DATEN keyword: its translation, else the keyword capitalised.
 * @param {string} name
 * @returns {string}
 */
function datLabel(name) {
  const own = datI18n(name);
  if (own) return own;
  const raw = String(name == null ? '' : name).trim();
  if (typeof lang === 'function' && lang() === 'orig') return raw;
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

// Shared with the other coding screens.
if (typeof window !== 'undefined') {
  window.datI18n = datI18n;
  window.datLabel = datLabel;
}
