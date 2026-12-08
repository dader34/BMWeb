// WebKFP storage: Ini Options, last choice and ERROR.LOG, kept between visits.

/* exported wkfpIni, wkfpSaveIni, wkfpSaveChoice, wkfpLoadChoice, wkfpSaveLog, wkfpLoadLog */

const WKFP_INI_STORE = 'bmweb.webkfp.ini';
/** Bump when a default changes. */
const WKFP_INI_VERSION = 2;
/** Ini Options defaults, by WinKFP's key names. */
const WKFP_INI_DEFAULTS = {
  U_PROG: true,
  ANZEIGE_U_PROG: true,
  SCHNELLE_BAUDRATE: true,
  TEST_CHECKSUMME: true,
  PROGRAMM_ERZWINGEN: false,
  BSU_ZULASSEN: false,
  AIF_SCHREIBEN_NACH_DATEN: true,
  AIF_SCHREIBEN_NACH_PROGRAMM: true,
  EXPERT_MIT_AIF: false,
  KOMFORT_MIT_AIF: true,
  // warn before programming when the cable reads the ignition off
  UBATT_PRUEFEN: true,
};
function wkfpIni() {
  try {
    const saved =
      JSON.parse(localStorage.getItem(WKFP_INI_STORE) || '{}') || {};
    // older saves take the current fast-baud default
    if (saved.v !== WKFP_INI_VERSION) delete saved.SCHNELLE_BAUDRATE;
    return { ...WKFP_INI_DEFAULTS, ...saved };
  } catch (e) {
    return { ...WKFP_INI_DEFAULTS };
  }
}
function wkfpSaveIni(ini) {
  try {
    localStorage.setItem(
      WKFP_INI_STORE,
      JSON.stringify({ ...ini, v: WKFP_INI_VERSION })
    );
  } catch (e) {
    /* storage unavailable */
  }
}
const WKFP_CHOICE_STORE = 'bmweb.webkfp.choice';
/**
 * Save the chosen ZB, VIN and expert files (names only).
 * @param {object} st - WebKFP state.
 * @returns {void}
 */
function wkfpSaveChoice(st) {
  const f = (x) => (x ? { mod: x.mod.id, name: x.name } : null);
  const e = st.exp;
  const choice = {
    v: 1,
    source: st.source,
    folderName: st.folderName,
    vin: st.vin,
    mod: st.mod ? st.mod.id : null,
    zb: st.row ? st.row.zb : null,
    exp: e
      ? {
          pabd: e.pabd ? e.pabd.id : null,
          sgbd: e.sgbd,
          address: e.address,
          data: f(e.data),
          program: f(e.program),
          naab: f(e.naab),
        }
      : null,
  };
  try {
    localStorage.setItem(WKFP_CHOICE_STORE, JSON.stringify(choice));
  } catch (err) {
    /* storage unavailable */
  }
}
/** @returns {object|null} The saved choice. */
function wkfpLoadChoice() {
  try {
    const c = JSON.parse(localStorage.getItem(WKFP_CHOICE_STORE) || 'null');
    return c && c.v === 1 ? c : null;
  } catch (err) {
    return null;
  }
}
const WKFP_LOG_STORE = 'bmweb.webkfp.errorlog';
/** Newest lines kept. */
const WKFP_LOG_KEEP = 5000;
/**
 * Save ERROR.LOG.
 * @param {string[]} lines
 * @returns {void}
 */
function wkfpSaveLog(lines) {
  try {
    localStorage.setItem(
      WKFP_LOG_STORE,
      JSON.stringify(lines.slice(-WKFP_LOG_KEEP))
    );
  } catch (e) {
    /* storage unavailable or full */
  }
}
/** @returns {string[]} The saved ERROR.LOG. */
function wkfpLoadLog() {
  try {
    const lines = JSON.parse(localStorage.getItem(WKFP_LOG_STORE) || '[]');
    return Array.isArray(lines) ? lines.map(String) : [];
  } catch (e) {
    return [];
  }
}
