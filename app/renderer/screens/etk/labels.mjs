/**
 * @file Readable labels for the parts catalogue's codes, variant captions
 * and part numbers.
 */

const ETK_BODY_LABELS = {
  Lim: 'Sedan',
  Tou: 'Touring',
  Cou: 'Coupé',
  Cab: 'Convertible',
  com: 'Compact',
  Cabrio: 'Convertible',
};

const ETK_STEER_ABBREV = { L: 'LHD', R: 'RHD' };

const ETK_STEER_LABELS = { L: 'Left-hand drive', R: 'Right-hand drive' };

// N: the catalogue is not split by transmission.
const ETK_GEAR_LABELS = { A: 'Automatic', M: 'Manual', N: 'Neutral' };

/** '' = omit. */
const ETK_GEAR_ABBREV = { A: 'auto', M: 'man.', N: '' };

const ETK_DATE_LEN = 8;

/**
 * Readable body style; unknown codes pass through.
 * @param {string|undefined} b
 * @returns {string}
 */
export function bodyLabel(b) {
  return ETK_BODY_LABELS[b] || b || '';
}

/**
 * LHD / RHD, else ''.
 * @param {string|undefined} steer
 * @returns {string}
 */
export function etkSteerAbbrev(steer) {
  return ETK_STEER_ABBREV[steer] || '';
}

/**
 * Long steering caption.
 * @param {string} steer
 * @returns {string}
 */
export function etkSteerLabel(steer) {
  return ETK_STEER_LABELS[steer] || steer;
}

/**
 * Long gearbox caption; blank reads "Neutral".
 * @param {string|undefined} gear
 * @returns {string}
 */
export function etkGearLabel(gear) {
  return ETK_GEAR_LABELS[gear] || gear || 'Neutral';
}

/**
 * "MM/YYYY" from a YYYYMMDD date.
 * @param {string} d
 * @returns {string}
 */
export function etkYearMonth(d) {
  return `${d.slice(4, 6)}/${d.slice(0, 4)}`;
}

/**
 * Variant caption, e.g. "325i · Lim · M54 · LHD · man. · 09/2001".
 * @param {EtkVariant} v
 * @returns {string}
 */
export function etkVariantLabel(v) {
  const parts = [];
  if (v.model) parts.push(v.model);
  if (v.body) parts.push(v.body);
  if (v.motor) parts.push(v.motor);
  if (v.steer) parts.push(ETK_STEER_ABBREV[v.steer] || v.steer);
  if (v.gear) {
    const g = ETK_GEAR_ABBREV[v.gear];
    if (g) parts.push(g);
  }
  if (v.date) {
    const d = String(v.date);
    if (d.length === ETK_DATE_LEN) parts.push(etkYearMonth(d));
  }
  return parts.join(' · ');
}

/**
 * Variant caption ending in the car's build month, when known.
 * @param {EtkVariant} v
 * @param {{prod?: string|number}|null} [hit] - decoded VIN
 * @returns {string}
 */
export function etkCarLabel(v, hit) {
  const prod = String((hit && hit.prod) || '').slice(0, 6);
  if (!/^\d{6}$/.test(prod)) return etkVariantLabel(v);
  const parts = [];
  if (v.model) parts.push(v.model);
  if (v.body) parts.push(v.body);
  if (v.motor) parts.push(v.motor);
  if (v.steer) parts.push(ETK_STEER_ABBREV[v.steer] || v.steer);
  if (v.gear) {
    const g = ETK_GEAR_ABBREV[v.gear];
    if (g) parts.push(g);
  }
  parts.push(`built ${etkYearMonth(prod)}`);
  return parts.join(' · ');
}

/**
 * Grouped part number, e.g. "11 13 7 791 531".
 * @param {string|number} s - 7-digit number
 * @param {string|number} [prefix] - 4-digit group prefix
 * @returns {string|number} input unchanged when not 7 digits
 */
export function fmtSachnr(s, prefix) {
  const d = String(s).replace(/\D/g, '');
  if (prefix && d.length === 7) {
    const p = String(prefix).replace(/\D/g, '');
    if (p.length === 4) {
      // HG(2) UG(2) X(1) XXX(3) XXX(3)
      return `${p.slice(0, 2)} ${p.slice(2, 4)} ${d.slice(0, 1)} ${d.slice(1, 4)} ${d.slice(4)}`;
    }
  }
  if (d.length === 7) return `${d.slice(0, 2)} ${d.slice(2, 4)} ${d.slice(4)}`;
  return s;
}
