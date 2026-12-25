/**
 * @file Classifies an SGBD job as a write (changes the ECU) or a read, by
 * its name. The VM's write guard and the UI's confirm prompts use it.
 *
 * Rules in order: a write verb or a listed name means write; else a read
 * token means read; else a write token means write; else INFO means read;
 * else treat it as a write.
 * When in doubt, add a write verb or token, not a read one.
 */

/**
 * Verbs that act on the ECU; any one makes the job a write, whatever else
 * the name holds.
 * @type {RegExp}
 */
const WRITE_VERB = new RegExp(
  '(SCHREIB|STEUERN|SETZEN|LOESCH|WRITE|CLEAR|TEACH|ANLERN|VORGEB' +
    '|^_?(?:SET|START|STOP)(?:_|$))',
  'i'
);

/**
 * Jobs that write though their names read like reads.
 * @type {RegExp}
 */
const WRITE_NAME = new RegExp(
  '^(CBS_ZUSTAND_NEUFAHRZEUG|STATUS_AUTOINIT|STATUS_ECU_CONNECTIONS' +
    '|STATUS_IDR_L_SUPPL_EXP_NO_01|STATUS_LVDS_CID_FRONT_(?:KWP|UDS)' +
    '|STATUS_VERDAMPF_MIN_ANHEBUNG)$',
  'i'
);

/**
 * Read tokens; one makes the job a read when no write verb is in the name.
 * @type {RegExp}
 */
const READ_TOKEN = new RegExp(
  '(LESEN|_LES\\b|\\bLES_|READ|STATUS|IDENT|ANZEIGE|ABFRAG' +
    '|ANZAHL|ZUSTAND|GET_)',
  'i'
);

/**
 * CONFIG as the last word (or before BLOCKn) means read, when no write token
 * is in the name.
 * @type {RegExp}
 */
const CONFIG_READ_TOKEN = new RegExp('(?:\\b|_)CONFIG(?:_BLOCK\\d+)?$', 'i');

/**
 * Write verbs, and nouns that mean a write unless a read token is present.
 * @type {RegExp}
 */
const WRITE_TOKEN = new RegExp(
  '(SCHREIB|STEUERN|_SETZEN|SETZEN|LOESCH|FLASH|PROGRAMMIER|(?:\\b|_)START' +
    '|(?:\\b|_)STOP|RESET|CODIER|WRITE|\\bSET\\b|DOWNLOAD|UPLOAD|ABGLEICH' +
    '|ADAPTION|SLEEP|WAKEUP|POWER_?DOWN|AUTHENTIS|INITIALISIER|EINSTELL' +
    '|AKTIVIER|DEAKTIVIER|TILGUNG|ANLERN|TEACH|CLEAR)',
  'i'
);

/**
 * Weak read token, checked after the write tokens.
 * @type {RegExp}
 */
const INFO_READ_TOKEN = new RegExp('(?:\\b|_)INFO(?:RMATION)?(?:\\b|_)', 'i');

/**
 * True when a job must be treated as a write (including unrecognised names).
 * @param {string} name
 * @returns {boolean}
 */
function isWriteJob(name) {
  const n = String(name || '');
  if (WRITE_VERB.test(n) || WRITE_NAME.test(n)) return true;
  if (READ_TOKEN.test(n)) return false;
  if (CONFIG_READ_TOKEN.test(n) && !WRITE_TOKEN.test(n)) return false;
  if (WRITE_TOKEN.test(n)) return true;
  if (INFO_READ_TOKEN.test(n)) return false;
  return true; // unknown: treat as a write
}

/**
 * True when a write verb names the job (not merely unrecognised).
 * @param {string} name
 * @returns {boolean}
 */
function isNamedWriteJob(name) {
  const n = String(name || '');
  if (WRITE_VERB.test(n) || WRITE_NAME.test(n)) return true;
  if (READ_TOKEN.test(n)) return false;
  if (CONFIG_READ_TOKEN.test(n) && !WRITE_TOKEN.test(n)) return false;
  return WRITE_TOKEN.test(n);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    isWriteJob,
    isNamedWriteJob,
    WRITE_VERB,
    WRITE_NAME,
    READ_TOKEN,
    CONFIG_READ_TOKEN,
    WRITE_TOKEN,
    INFO_READ_TOKEN,
  };
}
