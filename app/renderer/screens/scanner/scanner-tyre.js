/**
 * @file Scanner's tyre pressure set function of the ABS unit, reached from
 * its "Used module reprogramming" window. PA Soft cable only.
 *
 * - It asks first: the unit takes over the car's current odometer value.
 */

/* exported SCANNER_TYRE_WORD, SCANNER_TYRE_DI, scannerTyreSupported, scannerAbsOdometer, scannerTyrePressureSet, scannerReprogrammingWindow */

/** PA Soft command words (KWP2000) of the function. */
const SCANNER_TYRE_WORD = {
  begin: 0x41b8,
  set: 0x856b,
  end: 0x0df3,
  odometer: 0xc1a8,
};

/** Diagnostic indexes of the ABS units that have the function. */
const SCANNER_TYRE_DI = ['0020', '0021', '0023'];

/** The cable's mode for a KWP2000 command word. */
const SCANNER_TYRE_KWP = 3;

/** Waits after the set command and after the end command, ms. */
const SCANNER_TYRE_SET_MS = 1000;
const SCANNER_TYRE_END_MS = 3000;

/** The question asked before the function runs. */
const SCANNER_TYRE_QUESTION =
  'This function will reset odometer value in ABS to current vehicle odometer value.\r\n' +
  "Do you want to set tyre pressure and change last tyre puncture's message odometer value?";

/**
 * Whether this unit has the tyre pressure set function.
 * @param {ScannerModule} m
 * @param {{id?: ScannerIdent|null}|undefined} r - scan result
 * @returns {boolean}
 */
function scannerTyreSupported(m, r) {
  return !!(
    m.name === 'ABS' &&
    r &&
    r.id &&
    r.id.kwp &&
    SCANNER_TYRE_DI.includes(String(r.id.di).toUpperCase())
  );
}

/**
 * The odometer value the ABS unit holds: the highest of its three counters.
 * @param {ScannerEepromLink} link
 * @param {ScannerModule} m - the ABS
 * @returns {Promise<number|null>} km; null when not given
 */
async function scannerAbsOdometer(link, m) {
  const word = scannerWordLink(link, 'Write odometer');
  const r = await word(
    SCANNER_TYRE_WORD.odometer,
    scannerKwpAddress(m),
    [],
    SCANNER_TYRE_KWP
  );
  if (!r || r[4] !== 0x61 || r[3] < 0x14) return null;
  const at = (i) => ((r[i] << 8) | r[i + 1]) * 8;
  return Math.max(at(0x16), at(0x10), at(0x0a));
}

/**
 * Set tyre pressure: the unit also takes over the car's odometer value.
 * @param {ScannerEepromLink} link
 * @param {ScannerModule} m - the ABS
 * @returns {Promise<number|null>} the unit's odometer value afterwards, km
 */
async function scannerTyrePressureSet(link, m) {
  const word = scannerWordLink(link, 'Write odometer');
  const addr = scannerKwpAddress(m);
  const first = await word(SCANNER_TYRE_WORD.begin, addr, [], SCANNER_TYRE_KWP);
  // Stop before the set command if the unit is not there.
  if (!first || !first.length)
    throw new Error(`Connection error with ${m.name}`);
  await word(SCANNER_TYRE_WORD.set, addr, [6], SCANNER_TYRE_KWP);
  await link.sleep(SCANNER_TYRE_SET_MS);
  await word(SCANNER_TYRE_WORD.end, addr, [], SCANNER_TYRE_KWP);
  await link.sleep(SCANNER_TYRE_END_MS);
  return scannerAbsOdometer(link, m);
}

/**
 * The "Used module reprogramming" window; only the ABS unit's tyre pressure
 * set (its "Write odometer" button) works.
 * @param {HTMLElement} layer - Unit info window layer
 * @param {ScannerModule} m
 * @param {() => ScannerEepromLink|null} link
 * @returns {Promise<void>}
 */
function scannerReprogrammingWindow(layer, m, link) {
  const TITLE = 'Unit info';
  let busy = false;
  const run = async (where) => {
    if (busy) return;
    const go = await wkfpMessage(
      where,
      'question',
      SCANNER_TYRE_QUESTION,
      ['Yes', 'No'],
      TITLE
    );
    if (go !== 'Yes') return;
    busy = true;
    const wait = scannerPleaseWait(where, 'Please wait ...', () => {});
    let km = null;
    let failure = null;
    try {
      km = await scannerTyrePressureSet(
        scannerLitLink(scannerUnitLink(link), wait),
        m
      );
    } catch (e) {
      failure = e;
    } finally {
      wait.close();
      busy = false;
    }
    await wkfpMessage(
      where,
      failure ? 'error' : 'info',
      failure
        ? String(failure.message || failure)
        : `Odometer value: ${km == null ? '-' : km + ' km'}`,
      ['OK'],
      TITLE
    );
  };
  return scannerOpenForm(layer, 'TForm3R', (ctl, close, own) => {
    scannerWireButtons(ctl, { Button0: close, Button1: () => run(own) });
    return { canClose: () => !busy };
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    SCANNER_TYRE_WORD,
    SCANNER_TYRE_DI,
    scannerTyreSupported,
    scannerAbsOdometer,
    scannerTyrePressureSet,
  };
}
