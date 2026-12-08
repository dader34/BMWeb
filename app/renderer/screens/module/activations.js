/* exported registerMenuLeave, markEnergized, runMenuLeave, endActivationSession, keepActivationsDuring, activationsHeld */

// Actuator release as the INPA script does it: only the leaving menu's Back
// job and, on ECU exit, the script's session-end job. No made-up stop telegram.

// ---- menu leave job ----
/** @type {{sgbd: string}|null} */
let leaveEcu = null;
/** The current menu's Back job. @type {string|null} */
let leaveJob = null;
/** @type {string|null} */
let leaveArg = null;
/** "sgbd:menu", so a repaint of the same menu sends nothing. @type {string|null} */
let leaveKey = null;
/** Whether this menu drove an actuator. @type {boolean} */
let _leftEnergized = false;

/**
 * Register the Back job of the menu being drawn, first sending what the
 * previous menu owed.
 * @param {{sgbd: string}|null} ecu
 * @param {string|null} menuKey - "sgbd:menu"
 * @param {string|null} job - null when Back only navigates
 * @param {string|number|null} [arg]
 * @returns {void}
 */
function registerMenuLeave(ecu, menuKey, job, arg) {
  if (leaveKey && leaveKey !== menuKey) {
    if (compEcu?.sgbd && compJob) {
      try {
        api(
          `/api/ecu/${compEcu.sgbd}/run/${compJob}` +
            `?arg=${encodeURIComponent(compArg)}`,
          { method: 'POST' }
        ).catch(() => {});
      } catch (e) {
        /* leaving */
      }
      _clearComposite();
    }
    if (leaveJob && leaveEcu) _sendLeave(leaveEcu, leaveJob, leaveArg);
  }
  leaveEcu = ecu || null;
  leaveJob = job || null;
  leaveArg = arg != null && arg !== '' ? String(arg) : null;
  leaveKey = menuKey || null;
  _leftEnergized = false;
}

/**
 * Mark that the current menu drove an actuator, so a tab close releases it.
 * @returns {void}
 */
function markEnergized() {
  _leftEnergized = true;
}

// A multi-output actuator job is released by sending it again at neutral.
/** The ECU, job and neutral argument of that job. */
let compEcu = null,
  compJob = null,
  compArg = null;

/**
 * Forget the registered neutral job.
 * @returns {void}
 */
function _clearComposite() {
  compEcu = compJob = compArg = null;
}

/**
 * Send a leave or end job, ignoring errors.
 * @param {{sgbd: string}|null} ecu
 * @param {string|null} job
 * @param {string|null} [arg]
 * @returns {void}
 */
function _sendLeave(ecu, job, arg) {
  if (!ecu?.sgbd || !job) return;
  try {
    const q = arg != null ? `?arg=${encodeURIComponent(arg)}` : '';
    api(`/api/ecu/${ecu.sgbd}/run/${job}${q}`, { method: 'POST' }).catch(
      () => {}
    );
  } catch (e) {
    /* leaving anyway */
  }
}

/**
 * Send the leaving menu's neutral job, then its Back job, and forget both.
 * @returns {void}
 */
function runMenuLeave() {
  if (compEcu?.sgbd && compJob) {
    try {
      api(
        `/api/ecu/${compEcu.sgbd}/run/${compJob}` +
          `?arg=${encodeURIComponent(compArg)}`,
        { method: 'POST' }
      ).catch(() => {});
    } catch (e) {
      /* leaving */
    }
    _clearComposite();
  }
  if (leaveJob && leaveEcu) {
    const ecu = leaveEcu,
      job = leaveJob,
      arg = leaveArg;
    _sendLeave(ecu, job, arg);
  }
  leaveEcu = leaveJob = leaveArg = leaveKey = null;
}

// ---- ECU session end ----
/** @type {{sgbd: string}|null} */
let sessionEndEcu = null;
/** The script's session-end job. @type {string|null} */
let sessionEndJob = null;
/** @type {{ecu: {sgbd: string}, job: string}|null} */
let _pendingEnd = null;

/**
 * Send the session-end job after a microtask, unless the same ECU was
 * registered again meanwhile.
 * @returns {void}
 */
function endActivationSession() {
  const ecu = sessionEndEcu;
  const job = sessionEndJob;
  sessionEndEcu = null;
  sessionEndJob = null;
  if (!ecu?.sgbd || !job) return;
  _pendingEnd = { ecu, job };
  queueMicrotask(() => {
    const p = _pendingEnd;
    _pendingEnd = null;
    if (!p || (sessionEndJob === p.job && sessionEndEcu?.sgbd === p.ecu.sgbd)) {
      return;
    }
    _sendLeave(p.ecu, p.job);
  });
}

// ---- repaint hold ----
/** @type {boolean} */
let _activationsHeld = false;

/**
 * Run a same-menu repaint without firing the leave jobs.
 * @param {() => void} fn
 * @returns {void}
 */
function keepActivationsDuring(fn) {
  _activationsHeld = true;
  try {
    fn();
  } finally {
    _activationsHeld = false;
  }
}

/**
 * Whether a repaint hold is active.
 * @returns {boolean}
 */
const activationsHeld = () => _activationsHeld;

// ---- page teardown ----
// On tab close, release a driven actuator and end the session synchronously.
window.addEventListener('pagehide', () => {
  if (_leftEnergized) {
    if (compEcu?.sgbd && compJob) {
      _sendLeave(compEcu, compJob);
    }
    if (leaveEcu && leaveJob) _sendLeave(leaveEcu, leaveJob, leaveArg);
  }
  const ecu = sessionEndEcu,
    job = sessionEndJob;
  sessionEndEcu = sessionEndJob = _pendingEnd = null;
  _sendLeave(ecu, job);
});

// Warn before closing the tab while an actuator is driven.
window.addEventListener('beforeunload', (e) => {
  if (!_leftEnergized) return;
  e.preventDefault();
  e.returnValue = '';
});
