/**
 * @file Which SGBD a script's job goes to, and which jobs need confirming.
 *
 * - Confirm any key whose body can send a write; reads never prompt.
 * - Opening a module asks before a write its startup proc sends.
 * - Release on leave runs the script's Back key, plus inpaexit on exit.
 * - Jobs go to the SGBD the car identified.
 */

/**
 * Session jobs sent without asking, though the write classifier flags them.
 * @type {RegExp}
 */
const IPO_PLUMBING =
  /^(INITIALISIERUNG|IDENT|INFO|DIAGNOSE_(AUFRECHT|ENDE|MODE)|ENDE)$/i;

/** A group SGBD name, such as D_0044 or D_MOTOR. */
const IPO_GROUP_SGBD_RE = /^d_[a-z0-9_]+$/;

/**
 * The SGBD a script's job goes to: the identified one, or another named module or group.
 * @param {object} ecu - the module ({sgbd, _sgbdBase, _ipoKnownSgbds})
 * @param {string|null} sgbd - the SGBD the script named
 * @returns {string} the SGBD to send to, lower-case
 */
function ipoWireTarget(ecu, sgbd) {
  const mine = String((ecu && ecu.sgbd) || '').toLowerCase();
  const s = String(sgbd || '')
    .toLowerCase()
    .trim();
  if (!s || s.includes(',') || s === mine) return mine;
  const base = String((ecu && ecu._sgbdBase) || '').toLowerCase();
  if (s === base) return mine;
  const known = ecu && ecu._ipoKnownSgbds;
  if (known && known.has(s)) return s;
  // A group SGBD stays the target; the API resolves its variant.
  if (IPO_GROUP_SGBD_RE.test(s)) return s;
  return mine;
}

/**
 * Whether a job needs confirming: a write that is not a session job.
 * @param {string|null|undefined} job - job name
 * @returns {boolean}
 */
function ipoNeedsConfirm(job) {
  const n = String(job || '').trim();
  if (!n) return false;
  if (typeof isWriteJob === 'function' && !isWriteJob(n)) return false;
  if (IPO_PLUMBING.test(n)) return false;
  return true;
}

/**
 * Login jobs a startup proc sends without asking; a key that sends one asks.
 * @type {RegExp}
 */
const IPO_ENTRY_LOGIN = /^(START_DIAGNOSTICS|START_BUS_COMMUNICATION)$/i;

/**
 * Whether a job the startup proc sends needs confirming: one a write verb
 * names. Other unrecognised names there are the script's session jobs.
 * @param {string|null|undefined} job - job name
 * @returns {boolean}
 */
function ipoEntryNeedsConfirm(job) {
  const n = String(job || '').trim();
  if (!ipoNeedsConfirm(n)) return false;
  if (IPO_ENTRY_LOGIN.test(n)) return false;
  return typeof isNamedWriteJob === 'function' ? isNamedWriteJob(n) : true;
}

/**
 * Permanent writes, which always ask; actuator drives are not among them.
 * @type {RegExp}
 */
const IPO_PERMANENT_WRITE_RE = new RegExp(
  '(SCHREIB|LOESCH|FLASH|PROGRAMMIER|RESET|CODIER|WRITE|DOWNLOAD|UPLOAD' +
    '|ABGLEICH|ADAPTION|ANLERN|TEACH|CLEAR|SETZEN|(?:\\b|_)SET(?:\\b|_)|EINSTELL|TILGUNG' +
    '|AUTHENTIS|SLEEP|WAKEUP|POWER_?DOWN)',
  'i'
);

/**
 * Whether a write still asks; 'confirmActuators' off skips only actuator drives.
 * @param {string} job - job name
 * @returns {boolean}
 */
function ipoConfirmWanted(job) {
  const n = String(job || '').trim();
  if (IPO_PERMANENT_WRITE_RE.test(n)) return true;
  if (typeof Settings === 'undefined' || !Settings || !Settings.get)
    return true;
  return Settings.get('confirmActuators', 'on') !== 'off';
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    IPO_PLUMBING,
    IPO_ENTRY_LOGIN,
    IPO_PERMANENT_WRITE_RE,
    ipoWireTarget,
    ipoNeedsConfirm,
    ipoEntryNeedsConfirm,
    ipoConfirmWanted,
  };
}
