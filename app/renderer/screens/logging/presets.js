/**
 * @file Data logging's saved selections, kept in Settings per chassis.
 */

/* exported LOG_PRESET_KEY, logPresetsGet, logPresetSave, logPresetDelete,
   LOG_LAST_KEY, logLastGet, logLastSet */

/** Settings key for presets. @type {string} */
const LOG_PRESET_KEY = 'loggingPresets';

/**
 * Every saved preset, by chassis.
 * @returns {Object<string, Object<string, Array<object>>>} chassis -> name -> rows
 */
function logPresetsAll() {
  const v = Settings.get(LOG_PRESET_KEY, {});
  return v && typeof v === 'object' ? v : {};
}

/**
 * The presets saved for one chassis.
 * @param {string} chassis
 * @returns {Object<string, Array<object>>} name -> selection rows
 */
function logPresetsGet(chassis) {
  const all = logPresetsAll();
  const forCar = all[String(chassis).toUpperCase()];
  return forCar && typeof forCar === 'object' ? forCar : {};
}

/**
 * Save a selection under a name, replacing one of the same name.
 * @param {string} chassis
 * @param {string} name
 * @param {Array<object>} rows - LogSelection#toJSON
 * @returns {void}
 */
function logPresetSave(chassis, name, rows) {
  const all = logPresetsAll();
  const car = String(chassis).toUpperCase();
  if (!all[car]) all[car] = {};
  all[car][name] = rows;
  Settings.set(LOG_PRESET_KEY, all);
}

/**
 * Delete a preset.
 * @param {string} chassis
 * @param {string} name
 * @returns {void}
 */
function logPresetDelete(chassis, name) {
  const all = logPresetsAll();
  const car = String(chassis).toUpperCase();
  if (all[car]) {
    delete all[car][name];
    if (!Object.keys(all[car]).length) delete all[car];
  }
  Settings.set(LOG_PRESET_KEY, all);
}

// ---- last selection ----

/** Settings key for the last selection per chassis. */
const LOG_LAST_KEY = 'loggingLast';

/**
 * The selection and chart window last left on a chassis's logging page.
 * @param {string} chassis
 * @returns {{rows: Array<object>, windowMs: number}|null}
 */
function logLastGet(chassis) {
  const all = Settings.get(LOG_LAST_KEY, {});
  const v =
    all && typeof all === 'object' ? all[String(chassis).toUpperCase()] : null;
  if (!v || typeof v !== 'object' || !Array.isArray(v.rows)) return null;
  return { rows: v.rows, windowMs: Number(v.windowMs) || 0 };
}

/**
 * Keep the page's state for the chassis; an empty selection forgets it.
 * @param {string} chassis
 * @param {{rows: Array<object>, windowMs: number}} state
 * @returns {void}
 */
function logLastSet(chassis, state) {
  const prev = Settings.get(LOG_LAST_KEY, {});
  const all = prev && typeof prev === 'object' ? prev : {};
  const car = String(chassis).toUpperCase();
  if (state && state.rows && state.rows.length)
    all[car] = { rows: state.rows, windowMs: state.windowMs || 0 };
  else delete all[car];
  Settings.set(LOG_LAST_KEY, all);
}

// for node tests
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    LOG_PRESET_KEY,
    logPresetsGet,
    logPresetSave,
    logPresetDelete,
    LOG_LAST_KEY,
    logLastGet,
    logLastSet,
  };
}
