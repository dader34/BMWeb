// DME and transmission flash/read operations without screen code; progress
// goes through callbacks. Also run on the owner's side of a shared car (core/remote.js).
/* exported flashOps, flashOperations, flashOperationsLoad */

/** Operation route names. */
const FLASH_OPS = [
  'dme-tune',
  'dme-program',
  'dme-read',
  'dme-maps-read',
  'tcu-cal',
  'tcu-program',
  'tcu-cal-read',
  'tcu-full-read',
  'tcu-log-clear',
  'gs8604-cal',
  'gs8604-cal-read',
  'gs8604-full-read',
  'gs8604-program',
  'gs8604-writes-left',
];
const FLASH_LABELS = {
  'dme-tune': 'Flash Tune (DME calibration)',
  'dme-program': 'Flash Program (DME)',
  'dme-read': 'Read DME',
  'dme-maps-read': 'Read Installed Maps (DME)',
  'tcu-cal': 'Write Calibration (transmission)',
  'tcu-program': 'Write Program (transmission)',
  'tcu-cal-read': 'Read Calibration (transmission)',
  'tcu-full-read': 'Read Full (transmission)',
  'tcu-log-clear': 'Clear Programming Log (transmission)',
  'gs8604-cal': 'Write Calibration (GS8.60.4 transmission)',
  'gs8604-cal-read': 'Read Calibration (GS8.60.4 transmission)',
  'gs8604-full-read': 'Read Full (GS8.60.4 transmission)',
  'gs8604-program': 'Write Program (GS8.60.4 transmission)',
  'gs8604-writes-left': 'Read the writes left (GS8.60.4 transmission)',
};
/** Operations that write to the car. */
const FLASH_WRITES = [
  'dme-tune',
  'dme-program',
  'tcu-cal',
  'tcu-program',
  'tcu-log-clear',
  'gs8604-cal',
  'gs8604-program',
];
/**
 * Target module per operation.
 * @type {Object<string, 'DME'|'GS20'|'GS8.60.4'>}
 */
const FLASH_MODULES = {
  'dme-tune': 'DME',
  'dme-program': 'DME',
  'dme-read': 'DME',
  'dme-maps-read': 'DME',
  'tcu-cal': 'GS20',
  'tcu-program': 'GS20',
  'tcu-cal-read': 'GS20',
  'tcu-full-read': 'GS20',
  'tcu-log-clear': 'GS20',
  'gs8604-cal': 'GS8.60.4',
  'gs8604-cal-read': 'GS8.60.4',
  'gs8604-full-read': 'GS8.60.4',
  'gs8604-program': 'GS8.60.4',
  'gs8604-writes-left': 'GS8.60.4',
};
/** Transmission region sizes. */
const FLASH_TCU_CAL_LENGTH = 0x10000;
const FLASH_TCU_PROGRAM_LENGTH = 0x40000;
/** Largest payload accepted from a remote helper. */
const FLASH_PAYLOAD_MAX = 4 * 1024 * 1024;

/**
 * @typedef {Object} FlashCallbacks
 * @property {(text: string) => void} [stage] - Status line.
 * @property {(pct: number, what: string) => void} [progress]
 * @property {(text: string) => void} [note] - Session log line.
 * @property {(name: string, bytes: Uint8Array) => void} [attach] - Session log file.
 * @property {(text: string) => void} [trace] - Wire trace line.
 */

/**
 * @typedef {Object} FlashResult
 * @property {boolean} ok
 * @property {string} status - Message for the user.
 * @property {boolean} [eraseStarted] - TCU: an erase had been sent when it failed.
 * @property {number} [erasedSectors] - TCU program: sectors erased when it failed.
 * @property {boolean} [programWritten] - TCU program: program written, calibration failed.
 * @property {boolean} [calibrationEraseStarted]
 */

function flashCallbacks(cb) {
  const c = cb || {};
  return {
    stage: c.stage || (() => {}),
    progress: c.progress || (() => {}),
    note: c.note || (() => {}),
    attach: c.attach || (() => {}),
    trace: c.trace || (() => {}),
  };
}

// ---- DME ----
/**
 * Status for an image refused before anything was sent.
 * @param {'calibration'|'program'} what
 * @param {string} why
 * @returns {string}
 */
function flashRefused(what, why) {
  return `Flash failed, nothing was sent: this is not a ${what} the DME would accept (${why})`;
}

/** Switch the session for a flash on BMW-FAST; no-op otherwise. */
async function flashDmeEnterFast(diagProtocol) {
  if (diagProtocol !== 'BMW-FAST') return true;
  if (!(await ms45Job('normaler_datenverkehr', 'nein;nein;ja')).ok)
    return false;
  return (await ms45Job('normaler_datenverkehr', 'ja;nein;nein')).ok;
}

/**
 * Flash Tune: erase, write and verify the calibration.
 * @param {{cal: Uint8Array, diagProtocol: string}} p - `cal` is checksummed and signed here.
 * @param {FlashCallbacks} c
 * @returns {Promise<FlashResult>}
 */
async function flashDmeTune(p, c) {
  if (!p.cal || p.cal.length !== MS45_CAL_LENGTH)
    return { ok: false, status: 'The tune is not a 0x1D000-byte calibration' };
  // Validate and sign before touching the DME.
  const bad = ms45Checksums.parameterProblem(p.cal);
  if (bad) return { ok: false, status: flashRefused('calibration', bad) };
  const toFlash = ms45Checksums.signParameters(
    ms45Checksums.correctParameterChecksums(p.cal)
  );
  if (!(await ms45SecurityAccess(p.diagProtocol, c.stage)))
    return { ok: false, status: 'Security Access Denied' };
  if (!(await flashDmeEnterFast(p.diagProtocol)))
    return { ok: false, status: 'The DME refused the programming session' };
  c.stage('Erasing Flash');
  if (!(await ms45Erase(0x2040000, 0x20000, c.stage)))
    return { ok: false, status: 'Erase failed' };
  c.attach('tune_0x40000.bin', toFlash);
  c.stage('Flashing ECU');
  const written = await ms45FlashBlock(toFlash, 0x2040000, 0x205cfff, {
    onStage: c.stage,
    onNote: c.note,
    onProgress: (pct) => c.progress(pct, 'Flashing'),
  });
  if (!written) return { ok: false, status: 'Flash failed' };
  const ok = await ms45FinishFlash('Daten', true, p.diagProtocol, c.stage);
  return { ok, status: ok ? 'Flash successful' : 'Flash failed' };
}

/**
 * Flash Program: write the external program, the MPC, then any calibration.
 * @param {{flash: Uint8Array, mpc: Uint8Array, hasCal: boolean, diagProtocol: string}} p -
 *   `flash` (1 MB) is checksummed and signed here.
 * @param {FlashCallbacks} c
 * @returns {Promise<FlashResult>}
 */
async function flashDmeProgram(p, c) {
  if (!p.flash || p.flash.length !== MS45_FULL_FLASH_LENGTH)
    return { ok: false, status: 'The external image is not 1 MB' };
  if (!p.mpc || p.mpc.length !== MS45_MPC_LENGTH)
    return { ok: false, status: 'The MPC image is not 448 KB' };
  // Validate and prepare before touching the DME.
  const bad = ms45Checksums.programProblem(p.flash, p.mpc);
  if (bad) return { ok: false, status: flashRefused('program', bad) };
  let calFlash = null;
  if (p.hasCal) {
    calFlash = Uint8Array.from(
      p.flash.subarray(MS45_CAL_START, MS45_CAL_START + MS45_CAL_LENGTH)
    );
    const badCal = ms45Checksums.parameterProblem(calFlash);
    if (badCal)
      return { ok: false, status: flashRefused('calibration', badCal) };
    calFlash = ms45Checksums.signParameters(
      ms45Checksums.correctParameterChecksums(calFlash)
    );
  }
  if (!(await ms45SecurityAccess(p.diagProtocol, c.stage)))
    return { ok: false, status: 'Security Access Denied' };
  if (!(await flashDmeEnterFast(p.diagProtocol)))
    return { ok: false, status: 'The DME refused the programming session' };
  let toFlash = ms45Checksums.correctProgramChecksums(p.flash, p.mpc);
  const signedFlash = ms45Checksums.signProgram(toFlash, p.mpc);
  c.attach('external_flash.bin', signedFlash);
  c.attach('mpc_flash.bin', p.mpc);
  toFlash = signedFlash.subarray(
    MS45_PROGRAM_START,
    MS45_PROGRAM_START + 0x9ff40
  );
  const progress = (what) => (pct) => c.progress(pct, what);
  c.note('PHASE: erase program region 0x2060000 block 0xA0000');
  c.stage('Erasing Flash');
  if (!(await ms45Erase(0x2060000, 0xa0000, c.stage)))
    return { ok: false, status: 'Flash failed' };
  c.note('PHASE: write external program 0x2060000..0x20FFF3F');
  c.stage('Flashing External Program');
  if (
    !(await ms45FlashBlock(toFlash, 0x2060000, 0x20fff3f, {
      onStage: c.stage,
      onNote: c.note,
      onProgress: progress('Flashing external'),
    }))
  )
    return { ok: false, status: 'Flash failed' };
  // Always write the MPC too: the signature spans external and MPC.
  c.note('PHASE: write internal MPC 0x0..0x6FFFF (brick-capable step)');
  c.stage('Flashing Internal Program');
  let ok = await ms45FlashBlock(p.mpc, 0, 0x6ffff, {
    onStage: c.stage,
    onNote: c.note,
    onProgress: progress('Flashing MPC'),
  });
  if (ok && p.hasCal) {
    c.note('PHASE: erase calibration 0x2040000 block 0x20000');
    c.stage('Erasing Calibration');
    ok = await ms45Erase(0x2040000, 0x20000, c.stage);
    if (ok) {
      c.note('PHASE: write calibration 0x2040000..0x205CFFF');
      c.stage('Flashing Calibration');
      ok = await ms45FlashBlock(calFlash, 0x2040000, 0x205cfff, {
        onStage: c.stage,
        onNote: c.note,
        onProgress: progress('Flashing calibration'),
      });
    }
  }
  if (!ok) return { ok: false, status: 'Flash failed' };
  // Always run this check: it rewrites the program's valid marks.
  ok = await ms45FinishFlash('Programm', !p.hasCal, p.diagProtocol, c.stage);
  if (ok && p.hasCal)
    ok = await ms45FinishFlash('Daten', true, p.diagProtocol, c.stage);
  if (ok) return { ok, status: 'Flash successful' };
  return { ok, status: 'Flash failed' };
}

// ---- transmission ----
// Turns gs20 write errors into results a data channel can carry.

/**
 * @param {{calibration: Uint8Array, fast: boolean}} p
 * @param {FlashCallbacks} c
 * @param {TcuUnit} [unit] - Default: the GS20.
 * @returns {Promise<FlashResult>}
 */
async function flashTcuCal(p, c, unit) {
  if (!p.calibration || p.calibration.length !== FLASH_TCU_CAL_LENGTH)
    return { ok: false, status: 'The calibration is not 64 KB' };
  try {
    const r = await gs20WriteCalibration(p.calibration, {
      confirmed: true,
      unit,
      fast: !!p.fast,
      onStage: c.stage,
      onNote: c.note,
      onTrace: c.trace,
      onProgress: c.progress,
    });
    return {
      ok: true,
      status: 'Flash successful',
      eraseStarted: !!r.eraseStarted,
    };
  } catch (e) {
    return {
      ok: false,
      status: (e && e.message) || String(e),
      eraseStarted: !!(e && e.eraseStarted),
    };
  }
}

/**
 * @param {{program: Uint8Array, calibration: Uint8Array|null, fast: boolean}} p
 * @param {FlashCallbacks} c
 * @param {number} [length] - Default: the GS20's.
 * @param {typeof gs20WriteProgram} [writeProgram] - Default: the GS20's.
 * @returns {Promise<FlashResult>}
 */
async function flashTcuProgram(
  p,
  c,
  length = FLASH_TCU_PROGRAM_LENGTH,
  writeProgram = gs20WriteProgram
) {
  if (!p.program || p.program.length !== length)
    return { ok: false, status: `The program is not ${length / 1024} KB` };
  if (p.calibration && p.calibration.length !== FLASH_TCU_CAL_LENGTH)
    return { ok: false, status: 'The calibration is not 64 KB' };
  try {
    await writeProgram(p.program, {
      confirmed: true,
      fast: !!p.fast,
      calibration: p.calibration || null,
      onStage: c.stage,
      onNote: c.note,
      onTrace: c.trace,
      onProgress: c.progress,
    });
    return {
      ok: true,
      status: 'Flash successful',
    };
  } catch (e) {
    return {
      ok: false,
      status: (e && e.message) || String(e),
      erasedSectors: (e && e.erasedSectors) || 0,
      eraseStarted: !!(e && e.eraseStarted),
      programWritten: !!(e && e.programWritten),
      calibrationEraseStarted: !!(e && e.calibrationEraseStarted),
    };
  }
}

// ---- reads ----
/**
 * Read DME: the tune, or the full external flash and MPC.
 * @param {{diagProtocol: string, full: boolean}} p
 * @param {FlashCallbacks} c
 * @returns {Promise<FlashResult & {flash?: Uint8Array, mpc?: Uint8Array|null}>}
 */
async function flashDmeRead(p, c) {
  if (
    p.diagProtocol !== 'BMW-FAST' &&
    !(await ms45SecurityAccess(p.diagProtocol, c.stage))
  )
    return { ok: false, status: 'Security Access Denied' };
  const progress = (pct) => c.progress(pct, '');
  let flash;
  let mpc = null;
  if (!p.full) {
    c.stage('Reading parameters');
    flash = await ms45ReadMemory(0x40000, 0x5cfff, 'ROMX', {
      onProgress: progress,
    });
  } else {
    c.stage('Reading External Flash');
    flash = await ms45ReadMemory(0x00000, 0xfffff, 'ROMX', {
      onProgress: progress,
    });
    c.stage('Reading Internal Flash');
    mpc = await ms45ReadMemory(0x00000, 0x6ffff, 'LAR', {
      onProgress: progress,
    });
  }
  await ms45LeaveProgrammingMode(p.diagProtocol);
  const wanted = p.full ? MS45_FULL_FLASH_LENGTH : MS45_CAL_LENGTH;
  if (flash.length !== wanted || (mpc && mpc.length !== MS45_MPC_LENGTH))
    return {
      ok: false,
      status: `Read failed: the DME returned ${flash.length} of ${wanted} bytes`,
    };
  return {
    ok: true,
    status: `Read ${p.full ? 'the full flash and MPC' : 'the tune'} (${flash.length} bytes)`,
    flash,
    mpc,
  };
}

/**
 * Read map 1 and every map-switch map, as calibrations.
 * @param {{diagProtocol: string, layout: 'blocks'|'copy'}} p
 * @param {FlashCallbacks} c
 * @returns {Promise<FlashResult & {map1?: Uint8Array, maps?: Uint8Array[]}>}
 */
async function flashDmeMapsRead(p, c) {
  if (
    p.diagProtocol !== 'BMW-FAST' &&
    !(await ms45SecurityAccess(p.diagProtocol, c.stage))
  )
    return { ok: false, status: 'Security Access Denied' };
  const read = async (start, end) => {
    const data = await ms45ReadMemory(start, end, 'ROMX', {
      onProgress: (pct) => c.progress(pct, ''),
    });
    return data.length === end - start + 1 ? data : null;
  };
  const leave = () => ms45LeaveProgrammingMode(p.diagProtocol);
  c.stage('Reading map 1');
  const map1 = await read(
    mapSwitch.CALIBRATION_START,
    mapSwitch.CALIBRATION_START + mapSwitch.CALIBRATION_LENGTH - 1
  );
  if (!map1) {
    await leave();
    return { ok: false, status: 'Read failed. The DME did not return map 1.' };
  }
  const maps = [];
  let failed = false;
  if (p.layout === 'blocks') {
    // The header tells the layout; chunk-layout tables are larger.
    let area = await read(
      mapSwitch.TABLES_OFFSET,
      mapSwitch.TABLES_OFFSET + mapSwitch.TABLES_LENGTH - 1
    );
    if (area && mapSwitch.isChunksLayout(area))
      area = await read(
        mapSwitch.TABLES_OFFSET,
        mapSwitch.TABLES_OFFSET + mapSwitch.tablesLength('chunks') - 1
      );
    // Missing tables are a failed read, not a car with no other map.
    if (!area) failed = true;
    const count = area ? mapSwitch.mapCountFrom(area) : null;
    for (let index = 1; count && index < count && !failed; index++) {
      c.stage(`Reading map ${index + 1}`);
      const chunks = [];
      for (const range of mapSwitch.blockRangesFrom(area, index)) {
        const data = await read(range.start, range.end - 1);
        if (!data) {
          failed = true;
          break;
        }
        chunks.push({ start: range.start, data });
      }
      if (!failed) {
        const cal = mapSwitch.mapFromChunks(map1, area, index, chunks);
        if (cal) maps.push(cal);
        else failed = true;
      }
    }
  } else {
    c.stage('Reading map 2');
    const map2Area = await read(
      mapSwitch.MAP2_START,
      mapSwitch.MAP2_START + mapSwitch.MAP2_LENGTH - 1
    );
    if (!map2Area) failed = true;
    else {
      const map2 = mapSwitch.map2AsCalibration(map2Area);
      if (map2) maps.push(map2);
    }
  }
  await leave();
  if (failed)
    return {
      ok: false,
      status: 'Read failed. The DME did not return every map.',
    };
  return { ok: true, status: `Read map 1 and ${maps.length} more`, map1, maps };
}

/**
 * @param {{fast: boolean}} p
 * @param {FlashCallbacks} c
 * @param {TcuUnit} [unit] - Default: the GS20.
 * @returns {Promise<FlashResult & {image?: Uint8Array}>}
 */
async function flashTcuCalRead(p, c, unit) {
  try {
    const image = await gs20ReadCalibration({
      unit,
      fast: !!p.fast,
      onStage: c.stage,
      onNote: c.note,
      onTrace: c.trace,
      onProgress: (pct) => c.progress(pct, ''),
    });
    return {
      ok: true,
      status: `Read TCU calibration (0x${image.length.toString(16).toUpperCase()} bytes)`,
      image,
    };
  } catch (e) {
    return { ok: false, status: (e && e.message) || String(e) };
  }
}

/**
 * @param {{fast: boolean}} p
 * @param {FlashCallbacks} c
 * @param {typeof gs20ReadFull} [readFull] - Default: the GS20's.
 * @returns {Promise<FlashResult & {image?: Uint8Array}>}
 */
async function flashTcuFullRead(p, c, readFull = gs20ReadFull) {
  try {
    const image = await readFull({
      fast: !!p.fast,
      onStage: c.stage,
      onNote: c.note,
      onTrace: c.trace,
      onProgress: (pct) => c.progress(pct, ''),
    });
    return {
      ok: true,
      status: `Read 0x${image.length.toString(16).toUpperCase()} bytes`,
      image,
    };
  } catch (e) {
    return { ok: false, status: (e && e.message) || String(e) };
  }
}

/**
 * How many more times a GS8.60.4 can be written.
 * @param {{fast: boolean}} p
 * @param {FlashCallbacks} c
 * @returns {Promise<FlashResult & {program?: number|null, calibration?: number|null}>}
 */
async function flashTcuWritesLeft(p, c) {
  try {
    const left = await gs8604ReadWritesLeft({
      fast: !!p.fast,
      onNote: c.note,
      onTrace: c.trace,
    });
    return { ok: true, status: 'Read the writes left', ...left };
  } catch (e) {
    return { ok: false, status: (e && e.message) || String(e) };
  }
}

/**
 * Clear the transmission's programming log.
 * @param {{fast?: boolean}} p
 * @param {FlashCallbacks} c
 * @returns {Promise<FlashResult>}
 */
async function flashTcuLogClear(p, c) {
  try {
    const r = await gs20ClearLog({
      confirmed: true,
      fast: !!p.fast,
      onStage: c.stage,
      onNote: c.note,
      onTrace: c.trace,
      onProgress: (pct) => c.progress(pct, ''),
      onSector: (bytes) => c.attach('tcu_boot_sector_0x088000.bin', bytes),
    });
    return {
      ok: r.cleared,
      status: r.cleared
        ? `Programming log cleared (${r.entriesBefore} entries were used)`
        : 'The log is unchanged: the transmission did not run the clear',
      entriesBefore: r.entriesBefore,
      unchanged: !r.cleared,
    };
  } catch (e) {
    return {
      ok: false,
      status: (e && e.message) || String(e),
      unchanged: !!(e && e.unchanged),
    };
  }
}

// ---- module ----
function flashToBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function flashFromBase64(text) {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

const flashOps = {
  OPS: FLASH_OPS,
  /** @param {string} op @returns {string} */
  label(op) {
    return FLASH_LABELS[op] || op;
  },
  /** Whether an operation writes to the car. @param {string} op @returns {boolean} */
  writes(op) {
    return FLASH_WRITES.includes(op);
  },
  /** Target module. @param {string} op @returns {'DME'|'GS20'|'GS8.60.4'|''} */
  module(op) {
    return Object.prototype.hasOwnProperty.call(FLASH_MODULES, op)
      ? FLASH_MODULES[op]
      : '';
  },

  /**
   * Run an operation on this machine's cable.
   * @param {string} op - One of OPS.
   * @param {object} p - The operation's payload.
   * @param {FlashCallbacks} [cb]
   * @returns {Promise<FlashResult>}
   */
  async run(op, p, cb) {
    // Hold Web and Wake Locks so a throttled tab can't stall a flash mid-block.
    const hold =
      typeof _runWithHold === 'function' ? _runWithHold : async (fn) => fn();
    return hold(() => flashOps._run(op, p, cb));
  },
  async _run(op, p, cb) {
    const c = flashCallbacks(cb);
    switch (op) {
      case 'dme-tune':
        return flashDmeTune(p, c);
      case 'dme-program':
        return flashDmeProgram(p, c);
      case 'tcu-cal':
        return flashTcuCal(p, c);
      case 'tcu-program':
        return flashTcuProgram(p, c);
      case 'dme-read':
        return flashDmeRead(p, c);
      case 'dme-maps-read':
        return flashDmeMapsRead(p, c);
      case 'tcu-cal-read':
        return flashTcuCalRead(p, c);
      case 'tcu-full-read':
        return flashTcuFullRead(p, c);
      case 'tcu-log-clear':
        return flashTcuLogClear(p, c);
      case 'gs8604-cal':
        return flashTcuCal(p, c, GS8604_UNIT);
      case 'gs8604-cal-read':
        return flashTcuCalRead(p, c, GS8604_UNIT);
      case 'gs8604-full-read':
        return flashTcuFullRead(p, c, gs8604ReadFull);
      case 'gs8604-program':
        return flashTcuProgram(p, c, GS8604_PROGRAM_LENGTH, gs8604WriteProgram);
      case 'gs8604-writes-left':
        return flashTcuWritesLeft(p, c);
      default:
        return { ok: false, status: `unknown flashing operation: ${op}` };
    }
  },

  /**
   * Payload to JSON for the data channel, bytes as base64.
   * @param {object} p
   * @returns {string}
   */
  encode(p) {
    const out = {};
    for (const [k, v] of Object.entries(p))
      out[k] = v instanceof Uint8Array ? flashToBase64(v) : v;
    return JSON.stringify(out);
  },

  /**
   * Result for the data channel; byte fields become base64, listed in `_bytes`.
   * @param {object} r
   * @returns {object}
   */
  encodeResult(r) {
    const out = { _bytes: [] };
    for (const [k, v] of Object.entries(r || {})) {
      if (v instanceof Uint8Array) {
        out[k] = flashToBase64(v);
        out._bytes.push(k);
      } else if (Array.isArray(v) && v.every((x) => x instanceof Uint8Array)) {
        out[k] = v.map(flashToBase64);
        out._bytes.push(k);
      } else out[k] = v;
    }
    return out;
  },
  /**
   * Decode a result from the channel, with size limits.
   * @param {object} b
   * @returns {object}
   */
  decodeResult(b) {
    const out = {};
    const marked = Array.isArray(b && b._bytes) ? b._bytes.map(String) : [];
    for (const [k, v] of Object.entries(b || {})) {
      if (k === '_bytes') continue;
      if (!marked.includes(k)) {
        out[k] = v;
        continue;
      }
      const one = (t) => {
        if (typeof t !== 'string' || t.length > FLASH_PAYLOAD_MAX)
          throw new Error(`${k}: not bytes the channel can carry`);
        return flashFromBase64(t);
      };
      out[k] = Array.isArray(v) ? v.slice(0, 8).map(one) : one(v);
    }
    return out;
  },

  /**
   * Decode and validate a helper's payload for the operation; refuse anything else.
   * @param {string} op
   * @param {string} text
   * @returns {object}
   */
  decode(op, text) {
    if (typeof text !== 'string' || text.length > FLASH_PAYLOAD_MAX)
      throw new Error('the flashing payload is missing or too large');
    const raw = JSON.parse(text);
    const str = (k, max = 200) =>
      raw[k] == null ? null : String(raw[k]).slice(0, max);
    const bytes = (k, length) => {
      const b = flashFromBase64(String(raw[k] || ''));
      if (b.length !== length)
        throw new Error(`${k}: expected ${length} bytes, got ${b.length}`);
      return b;
    };
    const common = {
      describe: str('describe', 160) || '',
      vin: str('vin', 17) || '',
      hwRef: str('hwRef', 12) || '',
    };
    switch (op) {
      case 'dme-tune':
        return {
          ...common,
          cal: bytes('cal', MS45_CAL_LENGTH),
          diagProtocol: str('diagProtocol', 20) || '',
        };
      case 'dme-program':
        return {
          ...common,
          flash: bytes('flash', MS45_FULL_FLASH_LENGTH),
          mpc: bytes('mpc', MS45_MPC_LENGTH),
          hasCal: !!raw.hasCal,
          diagProtocol: str('diagProtocol', 20) || '',
        };
      case 'tcu-cal':
      case 'gs8604-cal':
        return {
          ...common,
          calibration: bytes('calibration', FLASH_TCU_CAL_LENGTH),
          fast: !!raw.fast,
        };
      case 'tcu-program':
      case 'gs8604-program':
        return {
          ...common,
          program: bytes(
            'program',
            op === 'gs8604-program'
              ? GS8604_PROGRAM_LENGTH
              : FLASH_TCU_PROGRAM_LENGTH
          ),
          calibration:
            raw.calibration == null || raw.calibration === ''
              ? null
              : bytes('calibration', FLASH_TCU_CAL_LENGTH),
          fast: !!raw.fast,
        };
      case 'dme-read':
        return {
          ...common,
          diagProtocol: str('diagProtocol', 20) || '',
          full: !!raw.full,
        };
      case 'dme-maps-read':
        return {
          ...common,
          diagProtocol: str('diagProtocol', 20) || '',
          layout: raw.layout === 'copy' ? 'copy' : 'blocks',
        };
      case 'tcu-cal-read':
      case 'tcu-full-read':
      case 'tcu-log-clear':
      case 'gs8604-cal-read':
      case 'gs8604-full-read':
      case 'gs8604-writes-left':
        return { ...common, fast: !!raw.fast };
      default:
        throw new Error(`unknown flashing operation: ${op}`);
    }
  },
};

// ---- owner's side of a shared car ----
// Runs approved remote requests from core/remote.js, logged for the owner.
let flashRemoteBusy = false;

/**
 * @type {Object<string, {label: string, write: boolean, module: string, describe: (text: string) => string, run: (text: string, cb: FlashCallbacks) => Promise<object>}>}
 *   `run` resolves with an encoded result.
 */
const flashOperations = {};
for (const op of FLASH_OPS) {
  flashOperations[op] = {
    label: FLASH_LABELS[op],
    write: FLASH_WRITES.includes(op),
    module: FLASH_MODULES[op],
    /** Describe the request for the owner's prompt; throws on a bad payload. */
    describe(text) {
      const p = flashOps.decode(op, text);
      return p.describe || FLASH_LABELS[op];
    },
    async run(text, cb) {
      if (flashRemoteBusy)
        return { ok: false, status: 'another flashing operation is running' };
      // Decode before setting the busy flag so a bad payload can't leave it stuck.
      const p = flashOps.decode(op, text);
      flashRemoteBusy = true;
      const c = flashCallbacks(cb);
      const log = typeof flashLog !== 'undefined' ? flashLog : null;
      try {
        if (log) {
          await log.start(`remote-${op}`, {
            vin: p.vin,
            module:
              p.hwRef || (FLASH_MODULES[op] === 'DME' ? '' : FLASH_MODULES[op]),
          });
          log.note(
            `Run for a remote helper: ${p.describe || FLASH_LABELS[op]}`
          );
          ms45SetJobTrace((job, arg, status, tx, rx) =>
            log.job(job, arg, status, tx, rx)
          );
        }
        const r = await flashOps.run(op, p, {
          stage: c.stage,
          progress: c.progress,
          note: (t) => {
            if (log) log.note(t);
            c.note(t);
          },
          attach: (name, bytes) => {
            if (log) log.attach(name, bytes);
          },
          trace: (t) => {
            if (log) log.trace(t);
          },
        });
        if (log) {
          log.note(`Result: ${r.status}`);
          log.outcome(r.ok ? 'ok' : 'failed');
        }
        return flashOps.encodeResult(r);
      } catch (e) {
        if (log) log.outcome('failed');
        throw e;
      } finally {
        flashRemoteBusy = false;
        if (log) {
          ms45SetJobTrace(null);
          await log.stop();
        }
      }
    },
  };
}

/** Call before reading window.flashOperations: a build that loads this file late loads it now. */
function flashOperationsLoad() {}

if (typeof window !== 'undefined') {
  window.flashOps = flashOps;
  window.flashOperations = flashOperations;
}
if (typeof module !== 'undefined' && module.exports)
  module.exports = { flashOps, flashOperations };
