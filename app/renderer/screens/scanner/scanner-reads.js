/**
 * @file Scanner's read-only unit functions: steering wheel angle and the
 * airbag crash data buffer. PA Soft cable only.
 */

/* exported SCANNER_READ_WORD, scannerWordLink, scannerSteeringAngle, scannerCrashData */

/** PA Soft command words of the read-only functions. */
const SCANNER_READ_WORD = {
  steeringAngle: 0xa651,
  crashData: 0xa3a8,
};

/** Crash data buffer blocks. */
const SCANNER_CRASH_BLOCKS = [1, 2, 3, 4, 5, 6, 7, 8];

/**
 * The error for a function the connected cable cannot run.
 * @param {string} what - button name
 * @returns {Error & {unsupported: boolean}}
 */
function scannerNeedsReferenceCable(what) {
  return Object.assign(
    new Error(
      `${what} is asked with a command only the BMW Scanner (PA Soft) cable knows; its telegram on the bus has not been captured yet.`
    ),
    { unsupported: true }
  );
}

/**
 * The link's command-word sender; throws when it has none.
 * @param {ScannerEepromLink} link
 * @param {string} what - button name
 * @returns {(word: number, addr: number, payload: number[]) => Promise<number[]|null>}
 */
function scannerWordLink(link, what) {
  if (!link.word) throw scannerNeedsReferenceCable(what);
  return link.word;
}

/**
 * The error when a unit gives no answer.
 * @param {ScannerModule} m
 * @returns {Error}
 */
const scannerConnectionError = (m) =>
  new Error(`Connection error with ${m.name}`);

/**
 * One reading of the steering-angle sensor's four values.
 * @param {ScannerEepromLink} link
 * @param {ScannerModule} m - the LEW
 * @returns {Promise<{relative: number, absolute: number, constant1: number,
 *   constant2: number}|null>} null when refused
 */
async function scannerSteeringAngle(link, m) {
  const word = scannerWordLink(link, 'Steering wheel angle');
  let r = null;
  try {
    r = await link.ds2(m.address, [0x00]);
  } catch (e) {
    if (e && e.unsupported) throw e;
  }
  if (!r || !r.length) throw scannerConnectionError(m);
  r = await word(SCANNER_READ_WORD.steeringAngle, m.address, []);
  if (!r || !r.length) throw scannerConnectionError(m);
  if (r[2] !== 0xa0) return null;
  return {
    relative: r[3] & 0xff,
    absolute: r[4] & 0xff,
    constant1: r[5] & 0xff,
    constant2: r[6] & 0xff,
  };
}

/**
 * The airbag crash data buffer as text, one hex line per block.
 * @param {ScannerEepromLink} link
 * @param {ScannerModule} m - the SRS
 * @returns {Promise<string>}
 */
async function scannerCrashData(link, m) {
  const word = scannerWordLink(link, 'Crash data');
  const hex = (b) => (b & 0xff).toString(16).toUpperCase().padStart(2, '0');
  let text = 'Crash data buffer:\r\n';
  for (const block of SCANNER_CRASH_BLOCKS) {
    const r = await word(SCANNER_READ_WORD.crashData, m.address, [block]);
    if (!r || !r.length) throw scannerConnectionError(m);
    if (r[2] !== 0xa0 || r[1] < 6) continue;
    // Data bytes, without the checksum.
    for (const b of r.slice(4, r[1] - 1)) text += hex(b) + ' ';
    text += '\r\n';
  }
  return text;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    SCANNER_READ_WORD,
    scannerWordLink,
    scannerSteeringAngle,
    scannerCrashData,
  };
}
