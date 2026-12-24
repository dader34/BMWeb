/**
 * @file BEST2 virtual machine: runs EDIABAS ECU jobs in the browser. This
 * file holds the class, run loop and result publishing; the other bestvm
 * files extend its prototype. Telegram I/O is a callback.
 */

// Under node the pieces are separate modules and read each other's names as
// globals, as the browser's shared script scope gives them.
if (typeof require === 'function' && typeof module !== 'undefined') {
  Object.assign(globalThis, require('./codec.js'), require('./write-guard.js'));
}

/** Register file size; B/I/L/A registers are overlapping views of it. */
const REG_BYTES = 32;

/** Default string register capacity. */
const DEFAULT_ARRAY_SIZE = 1024;

/** Step budget per job. */
const DEFAULT_MAX_STEPS = 2_000_000;

/** Trap register values tested by `jt`/`jnt`. */
const TRAP_CLEAN = -1;
const TRAP_UNMAPPED = 0;
const TRAP_FLOAT = 8;
const TRAP_TABLE = 10;
const TRAP_USER = 0x40000000;

/** Returned by `step` at `eoj`. */
const STOP = Symbol('eoj');

/** An error raised by the VM itself. */
class VmError extends Error {}

/**
 * A parsed SGBD program.
 * @typedef {Object} JobCode
 * @property {Object<string, number>} jobs - Job name to first op index.
 * @property {Array<[string, Operand[]]>} ops
 * @property {Array<string|number[]>} strings - Constant pool; byte arrays
 *   for exact literals.
 */

/**
 * An operand, `[mode, ...payload]` (see OpMode in operands.js).
 * @typedef {Array<*>} Operand
 */

/**
 * The ECU exchange: request bytes out, answer bytes back.
 * @callback TelegramSink
 * @param {number[]} request
 * @param {?import('./codec.js').CommParams} comm - null before any `xsetpar`.
 * @returns {Uint8Array|number[]|undefined} The answer; `elapsedMs` on it
 *   moves the job's clock.
 * @throws {Error} With `ifh` set (e.g. 'IFH-0009'): an interface error,
 *   which the job may have masked.
 */

/**
 * @typedef {Object<string, string>} TableRow
 */

/**
 * A result set, keyed by uppercased result name.
 * @typedef {Object<string, number|string|number[]>} ResultSet
 */

/**
 * @typedef {Object} VmFlags
 * @property {boolean} zero
 * @property {boolean} sign
 * @property {boolean} carry
 * @property {boolean} overflow
 * @property {boolean} tested
 */

/**
 * The table cursor.
 * @typedef {Object} TableCursor
 * @property {string} name
 * @property {TableRow[]} rows
 * @property {?TableRow} row - null before any seek.
 */

/**
 * A fixed-capacity string register.
 * @typedef {Object} StringRegister
 * @property {Uint8Array} buf - `arraySize` bytes.
 * @property {number} len - Logical length.
 */

/**
 * Construction options.
 * @typedef {Object} VmOptions
 * @property {TelegramSink} [send]
 * @property {Object<string, TableRow[]>} [tables] - The SGBD's own tables.
 * @property {Object<string, Object<string, TableRow[]>>} [extTables] -
 *   Other SGBD files' tables, by file name (for `tabsetex`).
 * @property {string} [args] - ';' separated.
 * @property {number} [maxSteps]
 * @property {number} [arraySize]
 * @property {Map<string, Uint8Array>} [shared] - Shared data across jobs.
 * @property {boolean} [inited] - INITIALISIERUNG already ran this session.
 * @property {boolean} [allowWrites] - Permit a write job to transmit.
 * @property {?import('./codec.js').CommParams} [comm] - From the session's
 *   INITIALISIERUNG.
 * @property {?Date} [now] - Start of the job's own clock for `date`/`time`/`ticks`.
 * @property {string} [interfaceType] - What `xtype` reports: 'OBD'
 *   (default) or 'EDIC'.
 */

/** The BEST2 job interpreter for one SGBD. */
class Best2Vm {
  /**
   * @param {JobCode} code
   * @param {VmOptions} [opts]
   */
  constructor(code, opts = {}) {
    this.code = code;
    this.send =
      opts.send ||
      (() => {
        throw new VmError('no telegram sink');
      });
    this.tables = opts.tables || {};
    this.extTables = opts.extTables || {};
    this.argText = opts.args || '';
    this.maxSteps = opts.maxSteps || DEFAULT_MAX_STEPS;
    this.arraySize = opts.arraySize || DEFAULT_ARRAY_SIZE;
    this.shared = opts.shared || new Map();
    // INITIALISIERUNG runs once per session, not per job.
    this._inited = !!opts.inited;
    // On by default; a caller that must not write to the ECU passes false.
    this.allowWrites = opts.allowWrites !== false;
    // Wire parameters, carried from the session's INITIALISIERUNG.
    this.comm = opts.comm || null;
    this.interfaceType = opts.interfaceType || null;
    /**
     * flt2a precision; kept across jobs.
     * @type {number}
     */
    this.floatPrecision = FLOAT_PRECISION;
    // The job's own clock, so replayed runs send identical telegrams: it
    // starts at `now` and moves only with waits, answers and `ticks` reads.
    this.now = opts.now || null;
    this.elapsedMs = 0;
  }

  /**
   * The time `date`, `time` and `ticks` read.
   * @returns {Date}
   */
  clock() {
    return this.now
      ? new Date(this.now.getTime() + this.elapsedMs)
      : new Date();
  }

  /**
   * Move the job's clock on to when an answer came in.
   * @param {number|undefined} elapsedMs - Since the job started.
   * @returns {void}
   */
  passTime(elapsedMs) {
    if (elapsedMs > this.elapsedMs) this.elapsedMs = elapsedMs;
  }

  /**
   * Reset job-start state; byte registers and shared data stay.
   * @returns {void}
   */
  reset() {
    this.regBuf = this.regBuf || new Uint8Array(REG_BYTES);
    /** @type {Map<string, StringRegister>} */
    this.sregs = new Map();
    /** @type {Map<string, number>} */
    this.fregs = new Map();
    /** @type {number[]} byte stack */
    this.stack = [];
    /** @type {VmFlags} */
    this.flags = {
      zero: false,
      sign: false,
      carry: false,
      overflow: false,
      tested: false,
    };
    /** @type {ResultSet[]} */
    this.results = [];
    /** @type {Map<string, number|string|number[]>} set being built */
    this.cur = new Map();
    /** EDIABAS result format of each value in `cur` (APIFORMAT_*) */
    this.curTypes = {};
    /** @type {?Set<string>} etag filter, null = everything */
    this.wanted = null;
    /** @type {?TableCursor} */
    this.table = null;
    this.trapBit = TRAP_CLEAN;
    this.trapMask = 0;
    this.answer = new Uint8Array(0);
    this.tokenSep = '';
    this.tokenIdx = 0; // 1-based, 0 = unset
    // comm lasts for the session; don't clear it
    this.steps = 0;
  }

  // ---- the loop ----

  /**
   * Run a job, first running INITIALISIERUNG once per session.
   * @param {string} jobName
   * @param {string} [args] - ';'-separated; defaults to the constructor's.
   * @returns {ResultSet[]}
   * @throws {VmError}
   */
  run(jobName, args) {
    // Refuse a write job before anything is sent, init included.
    const unrecognised =
      !this.allowWrites && isWriteJob(jobName) && !isNamedWriteJob(jobName);
    if (isNamedWriteJob(jobName) && !this.allowWrites) {
      throw new VmError(
        `refusing to run write job ${jobName}: ` +
          'construct the VM with {allowWrites: true} to permit it'
      );
    }
    const init = this.code.jobs.INITIALISIERUNG;
    if (
      init !== undefined &&
      !unrecognised &&
      !this._inited &&
      String(jobName).toUpperCase() !== 'INITIALISIERUNG'
    ) {
      this._inited = true;
      // init runs without arguments; keep the real job's
      const jobArgs = args !== undefined ? args : this.argText;
      let initSets;
      try {
        initSets = this.runOne(init, '');
      } catch (e) {
        // a failed init fails the job and reruns next time
        this._inited = false;
        throw e;
      }
      // init must report DONE=1
      const done =
        initSets && initSets.length && Number(initSets[0].DONE) === 1;
      if (!done) {
        this._inited = false;
        throw new VmError(
          'INITIALISIERUNG did not report DONE=1 (EDIABAS_SYS_0010)'
        );
      }
      this.argText = jobArgs;
    }
    return this.runOne(undefined, args, jobName);
  }

  /**
   * Execute one job's bytecode to `eoj`, with no session handling.
   * @param {number|undefined} entryIdx - Start op, or undefined to look up
   *   `jobName`.
   * @param {string|undefined} args - undefined keeps `argText`.
   * @param {string} [jobName] - Also what the write guard classifies.
   * @returns {ResultSet[]}
   * @throws {VmError}
   */
  runOne(entryIdx, args, jobName) {
    const entry =
      entryIdx !== undefined
        ? entryIdx
        : (this.code.jobs[jobName] ?? this.code.jobs[jobName?.toUpperCase()]);
    if (entry === undefined) throw new VmError(`no job ${jobName}`);
    this.jobName = jobName || this.jobName;
    // the implicit init is never a write
    this.writeJob = entryIdx !== undefined ? false : isWriteJob(jobName);
    this.reset();
    if (args !== undefined) this.argText = args;
    this.argBytes = Best2Codec.strBytes(this.argText);
    this._args = undefined;
    let pc = entry;
    const ops = this.code.ops;
    while (pc >= 0 && pc < ops.length) {
      if (++this.steps > this.maxSteps) {
        throw new VmError(`step limit at op ${pc}`);
      }
      const [name, a] = ops[pc];
      const next = this.step(name, a, pc);
      if (next === STOP) break;
      pc = next === undefined ? pc + 1 : next;
    }
    this.flush();
    return this.results;
  }

  /**
   * Close the result set being built, if it holds anything.
   * @returns {void}
   */
  flush() {
    if (this.cur.size) {
      const set = Object.fromEntries(this.cur);
      // each result's EDIABAS format, for callers that ask (not enumerated)
      Object.defineProperty(set, '$types', { value: this.curTypes });
      this.results.push(set);
      this.cur = new Map();
      this.curTypes = {};
    }
  }

  /**
   * Publish a result (uppercased name) into the current set; `wanted`
   * filters all but JOB_* results.
   * @param {string} name
   * @param {number|string|number[]} value
   * @param {number} [format] - EDIABAS result format (APIFORMAT_*)
   * @returns {void}
   */
  emit(name, value, format) {
    const key = String(name).toUpperCase();
    if (this.wanted && !this.wanted.has(key) && !key.startsWith('JOB_')) {
      return;
    }
    this.cur.set(key, value);
    if (format !== undefined) this.curTypes[key] = format;
  }

  // ---- codecs (see Best2Codec) ----

  /**
   * @param {*} s
   * @returns {Uint8Array}
   */
  static strBytes(s) {
    return Best2Codec.strBytes(s);
  }

  /**
   * @param {string} str
   * @returns {Uint8Array}
   */
  static strBytesCp1252(str) {
    return Best2Codec.strBytesCp1252(str);
  }

  /**
   * @param {Uint8Array|number[]} b
   * @returns {string}
   */
  static bytesStr(b) {
    return Best2Codec.bytesStr(b);
  }

  /**
   * @param {Uint8Array|number[]} b
   * @returns {string}
   */
  static cstr(b) {
    return Best2Codec.cstr(b);
  }

  /**
   * @param {*} s
   * @returns {number}
   */
  static strToValue(s) {
    return Best2Codec.strToValue(s);
  }

  /**
   * @param {*} s
   * @returns {number}
   */
  static parseNum(s) {
    return Best2Codec.parseNum(s);
  }

  /**
   * @param {number} value
   * @returns {string}
   */
  static fltText(value, digits) {
    return Best2Codec.fltText(value, digits);
  }

  /**
   * @param {number[]} words
   * @returns {import('./codec.js').CommParams}
   */
  static decodeCommParams(words) {
    return Best2Codec.decodeCommParams(words);
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    Best2Vm,
    VmError,
    STOP,
    REG_BYTES,
    DEFAULT_ARRAY_SIZE,
    DEFAULT_MAX_STEPS,
    TRAP_CLEAN,
    TRAP_UNMAPPED,
    TRAP_FLOAT,
    TRAP_TABLE,
    TRAP_USER,
  };
}
