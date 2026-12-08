/**
 * @file Maps raw error messages to a title, detail and fix for the user.
 *
 * - Match exact forms, most specific first; never a loose word.
 * - An unrecognised message is shown as is, with no guessed cause.
 */

/* exported errorBlock */

/**
 * @typedef {Object} ErrorExplanation
 * @property {string} title
 * @property {string} detail - what happened.
 * @property {string} fix - what to do.
 */

/**
 * Interface errors by IFH code; null `detail` shows the message itself.
 * @type {Object<string, {title: string, detail: ?string, fix: string}>}
 */
const IFH_EXPLAINED = {
  // Bad or missing echo.
  '0003': {
    title: 'The cable is not hearing itself (IFH-0003)',
    detail:
      'The K line echoes everything sent; that echo did not come back correctly.',
    fix: 'Reseat the cable at both ends. If it persists, another device may be driving the bus, or the FTDI latency timer needs raising to 2 ms -- on macOS a 1 ms latency corrupts K-line reads (short-tail responses).',
  },
  // ADS-only module.
  '0006': {
    title: 'This module needs a different cable (IFH-0006)',
    detail: null,
    fix: 'Nothing is wrong with the car or the cable. The module is on the ADS interface, which a K+DCAN cable does not drive; the other modules are not affected.',
  },
  // No answer.
  '0009': {
    title: 'No response from the ECU (IFH-0009)',
    detail: 'The request went out and nothing came back.',
    fix: 'Ignition on (engine off), cable seated at both ends. If other modules answer, this one may not be fitted to the car.',
  },
  // Protocol unusable from this cable or browser.
  '0018': {
    title: 'This module cannot be reached from here (IFH-0018)',
    detail: null,
    fix: 'The cable or the browser cannot speak this module’s protocol, so nothing was sent to it. The other modules are not affected.',
  },
  // Truncated or bad checksum.
  '0019': {
    title: 'Damaged answer from the ECU (IFH-0019)',
    detail: 'The telegram arrived truncated or with a bad checksum.',
    fix: 'Usually electrical: check power and the cable, and keep the engine off. Retrying often succeeds.',
  },
};

/**
 * The app's own interpreter failing before the wire (IFH-0056 is a script fault).
 * @type {RegExp}
 */
const APP_ERROR_RE =
  /vm ?error|unimplemented opcode|refusing to (run|transmit)|step limit at op|unknown register|operand mode|unresolved (jump|etag)|no telegram sink|no test for |raised error via eerr|IFH-0056/i;

/**
 * Explain a raw error message.
 * @param {any} raw
 * @returns {ErrorExplanation}
 */
function explainError(raw) {
  const m = (raw || '').toString();
  const lower = m.toLowerCase();

  // First, so an app bug is not blamed on the hardware.
  if (APP_ERROR_RE.test(m))
    return {
      title: 'App error — not the car',
      detail: m || 'The job interpreter failed.',
      fix: `This is a bug in ${APP_NAME}, not the cable or the car — nothing needs checking on the vehicle. Please report this exact message.`,
    };

  // Before "no job X", which would read the SGBD name as a job.
  const nocode = m.match(
    /no (?:job code|coding script) shipped for ([A-Za-z0-9_-]+)/i
  );
  if (nocode)
    return {
      title: 'No data for this control unit',
      detail: `This build carries no job code for ${nocode[1]}, so nothing was sent to the car.`,
      fix: 'Nothing needs checking on the vehicle. In an offline copy the pack for this car may be missing; otherwise the module is one this build does not cover.',
    };

  // Before the wire cases: a job name may contain any word.
  const nojob = m.match(/\bno job ([A-Za-z0-9_]+)/i);
  if (nojob)
    return {
      title: 'Not available on this control unit',
      detail:
        `This variant does not implement ${nojob[1]}. The screen is part ` +
        `of the shared script, but the module the car identified as carries a ` +
        `different set of jobs.`,
      fix:
        'Nothing to fix -- the function simply is not offered by this ECU. ' +
        'INPA behaves the same against this variant.',
    };

  const ifh = /\bIFH[-_](\d{4})\b/i.exec(m);
  const known = ifh && IFH_EXPLAINED[ifh[1]];
  if (known)
    return {
      title: known.title,
      detail: known.detail || m,
      fix: known.fix,
    };

  // The other end of a shared session.
  if (/^remote\b|\bremote session\b/i.test(m))
    return {
      title: 'The shared session did not answer',
      detail: m,
      fix: 'The car is on the other person’s cable. Check that their session is still open and connected, then try again.',
    };

  if (/\bno (cable|adapter|interface|serial)\b/.test(lower))
    return {
      title: 'No adapter connected',
      detail: `${APP_NAME} could not find the K+DCAN cable.`,
      fix: 'Plug the cable into the computer (directly, not through a hub) and into the car OBD-II port. The status light turns green when detected.',
    };

  if (lower.includes('security access'))
    return {
      title: 'Security access denied',
      detail:
        'The DME rejected the seed/key authentication needed to read protected memory.',
      fix: 'Make sure the engine is OFF with ignition in position 2, the battery is healthy (or a charger is connected), and the cable is solid. Retry, the seed is random each attempt.',
    };

  if (lower.includes('read failed') || lower.includes('no data at'))
    return {
      title: 'Memory read failed',
      detail: `The DME stopped responding partway through the read (${m}).`,
      fix: 'Usually a connection drop or low battery. Check the cable seating, keep ignition on / engine off, and ensure steady power, then read again.',
    };

  // KWP negative answers.
  if (/conditions_not_correct|request_sequence_error/.test(lower))
    return {
      title: 'ECU rejected the request',
      detail:
        'The DME is not in a state that allows this, often the engine is running or ignition is not fully on.',
      fix: 'Set ignition to position 2 with the engine OFF and try again.',
    };

  if (lower.includes('error_f_code'))
    return {
      title: 'This function needs a fault code',
      detail: 'The detailed fault job requires a specific DTC as input.',
      fix: 'Read the fault codes first, then open the detail for a specific one.',
    };

  if (lower.includes('engine failed to start'))
    return {
      title: 'Engine failed to start',
      detail: 'The diagnostic engine did not come up.',
      fix: `Press Retry. If it keeps failing, reload ${APP_NAME}.`,
    };

  // The app's own data failed to load; not a car problem.
  if (
    /^failed to (load|fetch)\b|^load failed\b|\bnetworkerror\b|\bnot found\b|\b(ecu pack|ecu archive)\b|^missing \S+ in chassis\b/i.test(
      m
    )
  )
    return {
      title: 'Could not load the data',
      detail: m,
      fix: `Check the connection and reload ${APP_NAME}. Nothing needs checking on the car.`,
    };

  if (/\btime(d )?out\b/.test(lower))
    return {
      title: 'The ECU timed out',
      detail: 'No response within the expected time.',
      fix: 'Check the cable and ignition, then retry. A weak battery or loose connector is the usual cause.',
    };

  return {
    title: 'Something went wrong',
    detail: m || 'Unknown error.',
    fix: 'If this happened while talking to the car, check the cable and the ignition (key on, engine off), then try again.',
  };
}

/**
 * An explained error as an empty-state block.
 * @param {any} raw
 * @param {string} [accent='amber'] - 'amber' or 'red'.
 * @returns {string} HTML.
 */
function errorBlock(raw, accent = 'amber') {
  const e = explainError(raw);
  return `<div class="empty">
    <div class="empty-big" style="color:var(--${accent})">${e.title}</div>
    <div>${esc(e.detail)}</div>
    ${e.fix ? `<div style="font-size:12px;color:var(--ink-faint);max-width:48ch">${e.fix}</div>` : ''}
  </div>`;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { explainError, errorBlock };
}
