/**
 * @file Classifies an SGBD job as a write (changes the ECU) or a read, by
 * its name. The VM's write guard and the UI's confirm prompts use it.
 *
 * Rules in order: a read token means read; else a write token means write;
 * else INFO means read; else treat it as a write.
 * When in doubt, add a write token, not a read one.
 */

/**
 * Strong read tokens; any one makes the job a read.
 * @type {RegExp}
 */
const READ_TOKEN = new RegExp(
  '(LESEN|_LES\\b|\\bLES_|READ|STATUS|IDENT|ANZEIGE|ABFRAG' +
    '|ANZAHL|ZUSTAND|GET_)',
  'i'
);

/**
 * CONFIG means read only when no write token is in the name.
 * @type {RegExp}
 */
const CONFIG_READ_TOKEN = new RegExp('CONFIG', 'i');

/**
 * Write verbs.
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
const INFO_READ_TOKEN = new RegExp('(?:\\b|_)INFO', 'i');

/**
 * True when a job must be treated as a write (including unrecognised names).
 * @param {string} name
 * @returns {boolean}
 */
function isWriteJob(name) {
  const n = String(name || '');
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
  if (READ_TOKEN.test(n)) return false;
  if (CONFIG_READ_TOKEN.test(n) && !WRITE_TOKEN.test(n)) return false;
  return WRITE_TOKEN.test(n);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    isWriteJob,
    isNamedWriteJob,
    READ_TOKEN,
    CONFIG_READ_TOKEN,
    WRITE_TOKEN,
    INFO_READ_TOKEN,
  };
}
