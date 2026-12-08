/**
 * @file Range checks on a fault's freeze-frame values. Sources in order: the
 * module script's gauge band, a fixed physics table, then this car's history.
 * A value no rule covers is not flagged.
 */

/* exported
   GARAGE_PHYSICS, GARAGE_TREND_MIN, garageWarnFor, garageEnvChecks,
   garageBandFor, garageEnvValue, garageEnvKeys, garageScreensFor */

/** Past scans that must agree before a history note is shown. */
const GARAGE_TREND_MIN = 3;

/**
 * Values no working car reaches, matched on the field's exact label.
 * @type {{id: string, keys: string[], min: number, max: number, unit: string, why: string}[]}
 */
const GARAGE_PHYSICS = [
  {
    id: 'battery',
    // Terminal 30 is the permanent battery feed.
    keys: [
      'STAT_SPANNUNG_KL30_WERT',
      'STAT_KLEMME30_WERT',
      'STAT_UBATT_WERT',
      'STAT_SPANNUNG_WERT',
      'Batteriespannung',
      'Klemme 30',
      'Spannung Klemme 30',
    ],
    min: 11.5,
    max: 15.0,
    unit: 'V',
    why: 'a charging system holds 13.5-14.8 V running and a rested battery sits near 12.6 V; under 11.5 V will not crank and over 15.0 V is a regulator fault',
  },
  {
    id: 'coolant',
    keys: [
      'STAT_MOTORTEMPERATUR_WERT',
      'STAT_KUEHLMITTELTEMPERATUR_WERT',
      'Kuehlmitteltemperatur',
      'Motortemperatur',
      '(Motor) - Kuehlmitteltemperatur',
    ],
    min: -30,
    max: 110,
    unit: '°C',
    why: 'a pressurised cooling system boils past about 120 C, so a logged 110 C is already overheating; below -30 C is colder than the sensor is specified for',
  },
  {
    id: 'airtemp',
    keys: [
      'STAT_TAUSSEN_WERT',
      'STAT_ANSAUGLUFTTEMPERATUR_WERT',
      'Ansauglufttemperatur',
      'Aussentemperatur',
    ],
    min: -40,
    max: 60,
    unit: '°C',
    why: 'ambient and intake air outside -40 to 60 C is beyond the sensor range; a reading past it is normally an open or shorted circuit',
  },
  {
    id: 'rpm',
    keys: [
      'STAT_MOTORDREHZAHL_WERT',
      'STAT_DREHZAHL_WERT',
      'Motordrehzahl',
      'Drehzahl',
    ],
    min: 0,
    max: 7000,
    unit: '/min',
    why: 'past 7000 rpm is beyond the rev limiter of the engines these modules were built for',
  },
];

/**
 * A fault's freeze-frame fields as untranslated label/value/unit triples.
 * @param {object} code - An FS_LESEN entry with its detail merged in.
 * @returns {{i: number, label: string, value: string, unit: string}[]}
 */
function garageEnvKeys(code) {
  const out = [];
  const max = typeof ENV_FIELDS_MAX === 'number' ? ENV_FIELDS_MAX : 8;
  for (let i = 1; i <= max; i++) {
    const label = code[`F_UW${i}_TEXT`];
    const value = code[`F_UW${i}_WERT`];
    if (label == null || value == null) continue;
    out.push({
      i,
      label: String(label).trim(),
      value: String(value).trim(),
      unit: String(
        code[`F_UW${i}_EINH`] == null ? '' : code[`F_UW${i}_EINH`]
      ).trim(),
    });
  }
  return out;
}

/**
 * A freeze-frame reading as a number, or null for a state like "0 ES - Motor steht".
 * @param {string} raw
 * @returns {number|null}
 */
function garageEnvValue(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return null;
  if (!/^[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?$/.test(s.replace(',', '.')))
    return null;
  const n = parseFloat(s.replace(',', '.'));
  return isFinite(n) ? n : null;
}

/**
 * The gauge band the module's script declares for a result key, or null.
 * @param {object|null} screens - The module's decoded screens.
 * @param {string} key
 * @returns {{min: number, max: number}|null}
 */
function garageBandFor(screens, key) {
  if (!screens || !key) return null;
  let found = null;
  /**
   * Finds a gauge drawing this key.
   * @param {*} node
   * @returns {void}
   */
  const walk = (node) => {
    if (found || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const v of node) walk(v);
      return;
    }
    if (node.t === 'gauge' && node.key === key) {
      const lo = Number(node.okMin);
      const hi = Number(node.okMax);
      if (isFinite(lo) && isFinite(hi) && lo !== hi)
        found = { min: lo, max: hi };
      // No band (both 0): keep looking on other screens.
    }
    for (const v of Object.values(node)) walk(v);
  };
  walk(screens);
  return found;
}

/**
 * Checks one freeze-frame reading against every source, most specific first.
 * @param {{label: string, value: string, unit: string}} field
 * @param {object} [ctx] - {screens}: the module's IR; {history}: past values.
 * @returns {{level: string, source: string, text: string}|null}
 */
function garageWarnFor(field, ctx) {
  const n = garageEnvValue(field.value);
  if (n == null) return null;
  const c = ctx || {};

  // 1. The script's band.
  const band = garageBandFor(c.screens, field.label);
  if (band && (n < band.min || n > band.max)) {
    return {
      level: 'warn',
      source: 'script',
      text:
        `outside the script's normal band (${band.min} to ${band.max}` +
        `${field.unit ? ' ' + field.unit : ''})`,
    };
  }

  // 2. The fixed physics table.
  for (const rule of GARAGE_PHYSICS) {
    if (!rule.keys.includes(field.label)) continue;
    if (n >= rule.min && n <= rule.max) break;
    return {
      level: 'warn',
      source: 'physics',
      text:
        `outside the physical range ${rule.min} to ${rule.max} ${rule.unit} ` +
        `(source: fixed table -- ${rule.why})`,
    };
  }

  // 3. This car's history.
  const past = (c.history || []).map(garageEnvValue).filter((v) => v != null);
  if (past.length >= GARAGE_TREND_MIN) {
    const rule = GARAGE_PHYSICS.find((r) => r.keys.includes(field.label));
    if (rule && past.every((v) => v < rule.min)) {
      return {
        level: 'note',
        source: 'history',
        text:
          `every one of the ${past.length} stored occurrences logged this ` +
          `under ${rule.min} ${rule.unit}`,
      };
    }
  }
  return null;
}

/**
 * Every freeze-frame reading of one fault with its flag, if any.
 * @param {object} code
 * @param {object} [ctx] - {screens}: the module's IR; {historyFor}: past-value lookup.
 * @returns {{label: string, value: string, unit: string, warn: object|null}[]}
 */
function garageEnvChecks(code, ctx) {
  const c = ctx || {};
  return garageEnvKeys(code).map((f) => ({
    ...f,
    warn: garageWarnFor(f, {
      screens: c.screens,
      history: c.historyFor ? c.historyFor(f.label) : null,
    }),
  }));
}

/**
 * Each module's decoded screens, cached for the session.
 * @type {Map<string, object|null>}
 */
const _garageScreens = new Map();

/**
 * Loads a module's decoded screens once per session.
 * @param {string} sgbd
 * @returns {Promise<object|null>} null when it has none.
 */
async function garageScreensFor(sgbd) {
  const key = String(sgbd || '').toLowerCase();
  if (!key) return null;
  if (_garageScreens.has(key)) return _garageScreens.get(key);
  let out = null;
  try {
    if (typeof api === 'function') out = await api(`/api/ecu/${key}/screens`);
  } catch (e) {
    out = null;
  }
  _garageScreens.set(key, out);
  return out;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    GARAGE_PHYSICS,
    GARAGE_TREND_MIN,
    garageScreensFor,
    garageWarnFor,
    garageEnvChecks,
    garageBandFor,
    garageEnvValue,
    garageEnvKeys,
  };
}
