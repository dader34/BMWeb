/**
 * @file The scanner's scan loop, no DOM: identify each unit, read its fault
 * counts, and optionally its fault lists or a clear. Cable access goes
 * through `io`.
 */

/* exported scannerScanUnits, scannerFaultListWanted */

/**
 * What a scan learned about one unit that answered.
 * @typedef {object} ScannerUnitResult
 * @property {ScannerModule} module
 * @property {ScannerIdent} id
 * @property {number[]} raw - ident answer
 * @property {number} [addr] - address that answered, when not the unit's usual one
 * @property {number|null} [alg] - the unit's algorithm, 0 for none
 * @property {'found'} state
 * @property {number|null} errors - fault count
 * @property {number|null} shadow - shadow-memory count
 * @property {{errors: ScannerFault[]|null, shadow: ScannerFault[]|null}} [faults] -
 *   fault lists, when asked for and not known empty
 * @property {string[]|null} [trace] - telegrams of a clearing scan
 * @property {number|null} [after] - fault count after a clear
 */

/**
 * The cable, as the scan uses it.
 * @typedef {object} ScannerScanIo
 * @property {() => boolean} [connected] - false once the cable is gone
 * @property {(m: ScannerModule) => Promise<{id: ScannerIdent, raw: number[], addr?: number}|null>} identify -
 *   `addr` is the address that answered
 * @property {(m: ScannerModule, how: object) => Promise<number>} [algorithm]
 * @property {(m: ScannerModule, how: object, rec: string[]|null) => Promise<{errors: number|null, shadow: number|null}>} counts
 * @property {(m: ScannerModule, how: object) => Promise<{errors: ScannerFault[]|null, shadow: ScannerFault[]|null}>} faultList
 * @property {(m: ScannerModule, how: object, rec: string[]|null) => Promise<{ok: boolean, left: number|null, error?: string}>} clearFaults
 */

/**
 * A unit's progress through the scan; 'failed' ends the scan.
 * @typedef {'ask'|'silent'|'failed'|'found'|'counted'|'clearing'|'cleared'|'done'} ScannerScanPhase
 */

/**
 * Whether to read a unit's fault list: not when every count is zero or the
 * unit keeps none. The light module is always read; its count misses faults.
 * @param {ScannerModule} m
 * @param {{errors: number|null, shadow: number|null, none?: boolean}} counts
 * @returns {boolean}
 */
function scannerFaultListWanted(m, counts) {
  const how = SCANNER_FAULT_READ[m.name] || {};
  if (how.lcm) return true;
  if (counts.none) return false;
  if (counts.errors !== 0) return true;
  if (counts.shadow == null) return SCANNER_SHADOW.includes(m.name);
  return counts.shadow !== 0;
}

/**
 * Scan the units. Fault lists are read before any clear. Never throws: a
 * cable failure ends the scan and comes back as `error`, with `lost` set
 * when the cable is gone.
 * @param {object} opts
 * @param {ScannerModule[]} opts.units - in asking order
 * @param {() => boolean} opts.alive - false once stopped
 * @param {ScannerScanIo} opts.io
 * @param {boolean} [opts.clear] - clear units that have faults
 * @param {boolean} [opts.faults] - read fault lists
 * @param {(phase: ScannerScanPhase, m: ScannerModule, r: ScannerUnitResult|null, index: number) => void} [opts.on]
 * @returns {Promise<{answered: ScannerUnitResult[], cleared: number, error: (Error & {lost?: boolean})|null}>}
 */
async function scannerScanUnits(opts) {
  const { units, alive, io } = opts;
  const clear = !!opts.clear;
  const on = opts.on || (() => {});
  const gone = () => !!io.connected && !io.connected();
  /** Without a cable every unit would look silent: end the scan instead. */
  const check = () => {
    if (gone()) throw new Error('the cable is not connected');
  };
  /** @type {ScannerUnitResult[]} */
  const answered = [];
  let cleared = 0;
  let error = null;
  try {
    for (let i = 0; i < units.length && alive(); i++) {
      const m = units[i];
      on('ask', m, null, i);
      let found;
      try {
        found = await io.identify(m);
        if (!found) check();
      } catch (e) {
        on('failed', m, null, i);
        throw e;
      }
      // Stopped meanwhile: drop the answer.
      if (!alive()) break;
      if (!found) {
        on('silent', m, null, i);
        continue;
      }
      const how = { kwp: !!found.id.kwp, raw: found.raw, addr: found.addr };
      how.alg = io.algorithm ? await io.algorithm(m, how) : null;
      /** @type {ScannerUnitResult} */
      const r = {
        module: m,
        id: found.id,
        raw: found.raw,
        addr: found.addr,
        alg: how.alg,
        state: 'found',
        errors: null,
        shadow: null,
        trace: clear ? [] : null,
      };
      answered.push(r);
      on('found', m, r, i);
      const counts = await io.counts(m, how, r.trace);
      r.errors = counts.errors;
      r.shadow = counts.shadow;
      how.shadow = counts.shadow;
      on('counted', m, r, i);
      check();
      if (opts.faults && alive() && scannerFaultListWanted(m, counts)) {
        r.faults = await io.faultList(m, how);
        check();
      }
      // Clear a unit with stored or shadow-memory faults.
      if (clear && (r.errors || r.shadow) && alive()) {
        on('clearing', m, r, i);
        const out = await io.clearFaults(m, how, r.trace);
        if (out.error) r.trace.push('clear: ' + out.error);
        r.after = out.left;
        if (out.ok) cleared++;
        on('cleared', m, r, i);
        check();
      }
      on('done', m, r, i);
    }
  } catch (e) {
    error = e && e.message != null ? e : new Error(String(e));
    // a USB cable's own error can come before it reads as disconnected
    error.lost = gone() || error.name === 'NetworkError';
  }
  return { answered, cleared, error };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { scannerScanUnits, scannerFaultListWanted };
}
