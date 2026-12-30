// GS20 programming log (AIF) clear: a routine added to the read-patch
// program, and the session that triggers it. Built on gs20.js and
// gs20-program.js; the routine comes from tools/flash/gs20_log_clear.py.
//
// - The module erases and rewrites its own boot sector. Power lost in those
//   seconds leaves it dead until it is recovered on the bench.
// - Only with the engine off, the car standing and a steady supply.
// - The UI confirms first.
/* exported gs20LogClear, gs20ProbeLogClear, gs20ClearLog, gs20ReadProgramTail, GS20_LOG_ADDRESS, GS20_LOG_SECTOR_ADDRESS, GS20_LOG_SECTOR_LENGTH */

/** The log's 14 entries, and the room after them the routine also clears. */
const GS20_LOG_ADDRESS = 0x08f000;
const GS20_LOG_CLEARED_END = 0x08ff00;
/** The flash sector the log shares with boot code. */
const GS20_LOG_SECTOR_ADDRESS = 0x088000;
const GS20_LOG_SECTOR_LENGTH = 0x8000;

/** The program's last 512 bytes, which stock firmware lets a tester read. */
const GS20_PROGRAM_TAIL_ADDRESS = 0x0dfe00;
const GS20_PROGRAM_TAIL_LENGTH = 0x200;
/** What the read patch replaced in the stock 7552700 program. */
const GS20_READ_PATCH_STUB = [0x0ad34c, 178];
const GS20_READ_PATCH_BRANCH_AT = 0x0c9d72;
const GS20_READ_PATCH_BRANCH_WAS = [0x7c, 0x9e];

const GS20_LOG_CLEAR_AT = 0x0ad400;
/** The read patch's jump, which the routine takes over. */
const GS20_LOG_CLEAR_HOOK_AT = 0x0cfffc;
const GS20_LOG_CLEAR_HOOK_WAS = [0xfa, 0x0a, 0x4c, 0xd3];
const GS20_LOG_CLEAR_HOOK = [0xfa, 0x0a, 0x00, 0xd4];
/** Service 06, sub 9, then the key. */
const GS20_LOG_CLEAR_REQUEST = [0x06, 0x09, 0x41, 0x49, 0x46, 0x43];
const GS20_LOG_CLEAR_MIN_VOLTS = 12;
const GS20_LOG_CLEAR_RESTART_MS = 6000;
const GS20_LOG_CLEAR_IDENT_TRIES = 20;

const GS20_LOG_CLEAR_CODE = _gs20LogClearBytes(
  '47f609002d04fa0a4cd3fa0c7c9ef2f100da46f141493df9f2f102da46f14643' +
    '3df4e6f60002e001e082dc02a8360013086246f600163df946f1de0a3de6da0c' +
    'c6a148402de2da08ca14e09cda08c61149803d1ce6f60080e087e008e0e9e6fa' +
    '0070da0a1ad548403d11e6f600ffe087e6f8007fe0e9e6fa0001da0a1ad54840' +
    '3d05da0a76d548403d010d02b748b7b7f2f484f6f2f586f602f44af612f54cf6' +
    '88508840da08c20eda08ca14e03ca840d4500200da0808020804e006e0e7e6f8' +
    '0080e089e6fa0001da0a1ad5e6f68001e0e7e6f88081e089e6fa806eda0a1ad5' +
    'e6f6007fe0e7e6f800ffe089e6fa0001da0a1ad5e6f60001e0e7e6f80081e089' +
    'e6fa8000da0a1ad5da0a76d548403dc0e09cda08c611b748b7b7e6f104daf026' +
    'e6f34000dc07a842b8410812082228313df9886088708880889088a088908880' +
    'e6fc8000e00de6fe04dae00fda08b20f080498a0989098809870986049803d09' +
    '06f6800006f8800026fa80003dd6e004db00e014db00e006e0e7e08846f60070' +
    '3d02e6f6007ff02606f20080dc08a812dc07a83640133d10886088708880da08' +
    'a412da08a012988098709860086246f600803de4e004db00e014db00'
);

function _gs20LogClearBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++)
    out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

function _gs20LogClearSame(a, b, from, to) {
  for (let i = from; i < to; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** The log-clear routine in a program image. */
const gs20LogClear = {
  ADDRESS: GS20_LOG_CLEAR_AT,
  CODE: GS20_LOG_CLEAR_CODE,
  /**
   * Whether a program image carries the routine.
   * @param {Uint8Array} program
   * @returns {boolean}
   */
  has(program) {
    const at = GS20_LOG_CLEAR_AT - GS20_PROGRAM_ADDRESS;
    if (!program || program.length < at + GS20_LOG_CLEAR_CODE.length)
      return false;
    for (let i = 0; i < GS20_LOG_CLEAR_CODE.length; i++)
      if (program[at + i] !== GS20_LOG_CLEAR_CODE[i]) return false;
    return true;
  },
  /**
   * Add the routine to a read-patch program and correct its checksum.
   * @param {Uint8Array} program - The 7552700 read-patch program.
   * @returns {Uint8Array}
   * @throws {Error} When the image is not the read-patch program.
   */
  patch(program) {
    if (gs20LogClear.has(program)) return Uint8Array.from(program);
    if (
      !program ||
      program.length !== GS20_PROGRAM_LENGTH ||
      !gs20ProgramHasReadPatch(program)
    ) {
      throw new Error('the log clear goes on the read-patch program only');
    }
    const at = GS20_LOG_CLEAR_AT - GS20_PROGRAM_ADDRESS;
    const hook = GS20_LOG_CLEAR_HOOK_AT - GS20_PROGRAM_ADDRESS;
    for (let i = 0; i < GS20_LOG_CLEAR_CODE.length; i++) {
      if (program[at + i] !== 0xf8)
        throw new Error('the place for the log clear is not free');
    }
    for (let i = 0; i < 4; i++) {
      if (program[hook + i] !== GS20_LOG_CLEAR_HOOK_WAS[i])
        throw new Error('the read patch in this program is not the known one');
    }
    const image = Uint8Array.from(program);
    image.set(GS20_LOG_CLEAR_CODE, at);
    image.set(GS20_LOG_CLEAR_HOOK, hook);
    return gs20ProgramChecksum.corrected(image).image;
  },
  /**
   * The stock 7552700 program, from the built-in read-patch program.
   * @param {Uint8Array} program - The read-patch program without the log clear.
   * @returns {Uint8Array}
   * @throws {Error} When the image is not that program.
   */
  stock(program) {
    const hook = GS20_LOG_CLEAR_HOOK_AT - GS20_PROGRAM_ADDRESS;
    if (
      !program ||
      program.length !== GS20_PROGRAM_LENGTH ||
      !gs20ProgramHasReadPatch(program) ||
      gs20LogClear.has(program) ||
      GS20_LOG_CLEAR_HOOK_WAS.some((b, i) => program[hook + i] !== b)
    ) {
      throw new Error('not the built-in read-patch program');
    }
    const image = Uint8Array.from(program);
    const stub = GS20_READ_PATCH_STUB[0] - GS20_PROGRAM_ADDRESS;
    image.fill(0xf8, stub, stub + GS20_READ_PATCH_STUB[1]);
    image.fill(0xf8, hook, hook + 4);
    image.set(
      GS20_READ_PATCH_BRANCH_WAS,
      GS20_READ_PATCH_BRANCH_AT - GS20_PROGRAM_ADDRESS
    );
    return gs20ProgramChecksum.corrected(image).image;
  },
  /**
   * Whether a program image ends in the tail read from a module.
   * @param {Uint8Array} program
   * @param {Uint8Array} tail - From gs20ReadProgramTail.
   * @returns {boolean}
   */
  tailMatches(program, tail) {
    if (!program || program.length !== GS20_PROGRAM_LENGTH) return false;
    const at = GS20_PROGRAM_TAIL_ADDRESS - GS20_PROGRAM_ADDRESS;
    for (let i = 0; i < GS20_PROGRAM_TAIL_LENGTH; i++)
      if (program[at + i] !== tail[i]) return false;
    return true;
  },
  /**
   * Entries used in a copy of the log's sector.
   * @param {Uint8Array} sector - From GS20_LOG_SECTOR_ADDRESS.
   * @returns {number}
   */
  used(sector) {
    const base = GS20_LOG_ADDRESS - GS20_LOG_SECTOR_ADDRESS;
    let n = 0;
    for (let i = 0; i < gs20Aif.SLOTS; i++)
      if (sector[base + i * gs20Aif.RECORD_LENGTH] !== 0xff) n++;
    return n;
  },
};

/** An error for a clear that left the module as it was. */
function _gs20LogClearUnchanged(message) {
  const e = new Error(message);
  e.unchanged = true;
  return e;
}

/**
 * Why the module cannot clear its log, or null when it can.
 * @param {Gs20FullReader} reader
 * @param {AbortSignal} [abort]
 * @returns {Promise<string|null>}
 */
async function _gs20LogClearProblem(reader, abort) {
  const problem = await reader.probe(abort);
  if (problem) return problem;
  const head = await reader.read(GS20_LOG_CLEAR_AT, 32, { abort });
  for (let i = 0; i < head.length; i++) {
    if (head[i] !== GS20_LOG_CLEAR_CODE[i])
      return 'the read patch on this transmission has no log clear; install the read patch again';
  }
  return null;
}

/**
 * Whether the module carries the log-clear routine.
 * @param {{onTrace?: (t: string) => void}} [opts]
 * @returns {Promise<string|null>} null when it does, else why not.
 */
function gs20ProbeLogClear(opts = {}) {
  return ds2WireSession(
    (wire) => _gs20LogClearProblem(new Gs20FullReader(wire)),
    { trace: opts.onTrace }
  );
}

/**
 * Read the program's last 512 bytes; any program answers this.
 * @param {{onTrace?: (t: string) => void}} [opts]
 * @returns {Promise<Uint8Array>}
 */
function gs20ReadProgramTail(opts = {}) {
  return ds2WireSession(
    async (wire) => {
      const tail = new Uint8Array(GS20_PROGRAM_TAIL_LENGTH);
      const step = 0x40;
      for (let off = 0; off < tail.length; off += step) {
        const at = GS20_PROGRAM_TAIL_ADDRESS + off;
        const reply = await _gs20Exchange(
          wire,
          DS2_ADDRESS.tcu,
          [0x06, 0x00, (at >> 16) & 0xff, (at >> 8) & 0xff, at & 0xff, step],
          GS20_READ_TIMEOUT_MS,
          'program tail'
        );
        if (reply.length < step + 4)
          throw new Error('the transmission returned a short program tail');
        tail.set(reply.slice(3, 3 + step), off);
      }
      return tail;
    },
    { trace: opts.onTrace }
  );
}

/**
 * Clear the programming log in one bus lock.
 * - Refuses unless the UI confirmed.
 * - Keep the supply steady until it returns.
 * @param {{confirmed: boolean, fast?: boolean, onStage?: (t: string) => void, onProgress?: (p: number) => void, onSector?: (bytes: Uint8Array) => void, abort?: AbortSignal, onTrace?: (t: string) => void}} [opts]
 *   `onSector`: the boot sector as read before the clear, to keep.
 * @returns {Promise<{cleared: boolean, entriesBefore: number, volts: number|null}>}
 * @throws {Error} With `unchanged` set when nothing was sent or the module refused.
 */
function gs20ClearLog(opts = {}) {
  if (!opts.confirmed)
    throw new Error(
      'a log clear requires an explicit confirmation from the UI'
    );
  const stage = opts.onStage || (() => {});
  const note = opts.onNote || (() => {});
  return ds2WireSession(
    async (wire) => {
      const reader = new Gs20FullReader(wire, { note });
      const readSector = async () => {
        if (opts.fast !== false) await _gs20TryFast(wire, note);
        try {
          return await reader.read(
            GS20_LOG_SECTOR_ADDRESS,
            GS20_LOG_SECTOR_LENGTH,
            { onProgress: opts.onProgress, abort: opts.abort }
          );
        } finally {
          await _gs20BackToDefault(wire);
        }
      };
      const problem = await _gs20LogClearProblem(reader, opts.abort);
      if (problem) throw _gs20LogClearUnchanged(problem);

      let volts = null;
      try {
        volts = await new Gs20CalWriter(wire, {
          note,
        }).readBatteryVolts();
        note(`battery ${volts.toFixed(1)} V`);
      } catch (e) {
        note(`battery reading unavailable: ${(e && e.message) || e}`);
      }
      if (!volts || volts < GS20_LOG_CLEAR_MIN_VOLTS) {
        throw _gs20LogClearUnchanged(
          (volts
            ? `supply is ${volts.toFixed(1)} V`
            : 'the supply voltage could not be read') +
            `; the log clear needs a steady supply of ${GS20_LOG_CLEAR_MIN_VOLTS} V or more. Nothing was changed.`
        );
      }

      stage('Reading boot sector');
      const before = await readSector();
      opts.onSector && opts.onSector(before);
      const entriesBefore = gs20LogClear.used(before);
      note(`${entriesBefore} of ${gs20Aif.SLOTS} log entries used`);
      _gs20Check(opts.abort);

      // Sent once. The module answers only when it refuses.
      stage('Clearing log, do not switch off');
      const reply = await wire
        .transfer(
          DS2_ADDRESS.tcu,
          GS20_LOG_CLEAR_REQUEST,
          GS20_NORMAL_TIMEOUT_MS
        )
        .catch(() => null);
      if (reply) {
        throw _gs20LogClearUnchanged(
          'the transmission refused the log clear ' +
            `(${busTrace.hex(reply.slice(0, 4))}). It needs the engine off and the car standing, ` +
            'and a boot block of the known version. Nothing was changed.'
        );
      }

      await bmwSleep(GS20_LOG_CLEAR_RESTART_MS);
      let back = false;
      for (let i = 0; i < GS20_LOG_CLEAR_IDENT_TRIES && !back; i++) {
        try {
          back =
            ds2Status(await wire.transfer(DS2_ADDRESS.tcu, [0x00], 1500)) ===
            DS2_STATUS.ok;
        } catch (e) {
          await bmwSleep(1000);
        }
      }
      if (!back) {
        throw new Error(
          'the transmission did not answer after the log clear. Leave the ignition on and the supply connected, ' +
            'and identify again; the boot sector read before the clear is in the session log.'
        );
      }

      stage('Checking boot sector');
      const after = await readSector();
      const logFrom = GS20_LOG_ADDRESS - GS20_LOG_SECTOR_ADDRESS;
      const logTo = GS20_LOG_CLEARED_END - GS20_LOG_SECTOR_ADDRESS;
      if (
        !_gs20LogClearSame(before, after, 0, logFrom) ||
        !_gs20LogClearSame(before, after, logTo, GS20_LOG_SECTOR_LENGTH)
      ) {
        throw new Error(
          'the boot sector reads differently after the log clear. Do not switch off; ' +
            'the copy read before the clear is in the session log.'
        );
      }
      let cleared = true;
      for (let i = logFrom; i < logTo; i++)
        if (after[i] !== 0xff) cleared = false;
      if (!cleared && !_gs20LogClearSame(before, after, logFrom, logTo)) {
        throw new Error(
          'the log reads neither cleared nor as it was. Do not switch off; ' +
            'the copy read before the clear is in the session log.'
        );
      }
      return { cleared, entriesBefore, volts };
    },
    { trace: opts.onTrace }
  );
}

if (typeof window !== 'undefined') {
  window.gs20LogClear = gs20LogClear;
  window.gs20ProbeLogClear = gs20ProbeLogClear;
  window.gs20ClearLog = gs20ClearLog;
  window.gs20ReadProgramTail = gs20ReadProgramTail;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    GS20_LOG_ADDRESS,
    GS20_LOG_SECTOR_ADDRESS,
    GS20_LOG_SECTOR_LENGTH,
    GS20_LOG_CLEAR_REQUEST,
    gs20LogClear,
    gs20ProbeLogClear,
    gs20ClearLog,
    gs20ReadProgramTail,
  };
}
