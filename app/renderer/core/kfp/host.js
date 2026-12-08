/**
 * @file The host that flash programming scripts (PABDs) call while they
 * program a module: the coding host plus the data pump, timers and seed/key.
 * Published as `KfpHostApi`.
 *
 * - A wire failure becomes the job's JOB_STATUS; the run goes on.
 * - Every job goes through the caller's runJob; this host never decides to write.
 *
 * Browser global, no imports; also exported for require() so a headless
 * test can drive it.
 */

/**
 * Makes the key for the module's seed.
 * @callback KfpAuthenticate
 * @param {{family: string, type: string, level: string, userId: Uint8Array,
 *   seed: Uint8Array, serialAnswer: Uint8Array}} req - serialAnswer is the
 *   last SERIENNUMMER_LESEN telegram
 * @returns {Promise<Uint8Array|null>|Uint8Array|null} the key, or null
 */

/**
 * One job the script ran, for the session log.
 * @typedef {Object} KfpJobEntry
 * @property {string} job
 * @property {string} arg - '<n bytes>' for a buffer
 * @property {string} status - JOB_STATUS
 * @property {string} [error] - wire error
 */

/**
 * One error the script recorded with CDHSetError.
 * @typedef {Object} KfpError
 * @property {number} code - COAPI error number
 * @property {string} file - script part
 * @property {string} proc
 * @property {number} line
 * @property {string} info
 */

(function (root) {
  'use strict';

  const Host =
    typeof module !== 'undefined' && module.exports
      ? require('../coding/dispatch-host.js')
      : root.CodingDispatchHost;
  const {
    CdhHost,
    asInt,
    asStr,
    makeBinBuf,
    binWriteByte,
    binToBytes,
    bytesToArgString,
  } = Host;

  /** Block buffer: data offset, and the byte after the data. */
  const BLOCK_DATA = 21;
  const BLOCK_END = 0x03;
  /** Block buffer: byte count and address offsets (32-bit LE). */
  const BLOCK_COUNT = 13;
  const BLOCK_ADDR = 17;
  /** Jobs that carry flash data. */
  const DATA_JOB = /^FLASH_SCHREIBEN$/i;

  /**
   * Write a 32-bit little-endian value into a buffer.
   * @param {object} buf
   * @param {number} at
   * @param {number} v
   * @returns {void}
   */
  function put32(buf, at, v) {
    for (let k = 0; k < 4; k++)
      binWriteByte(buf, at + k, (v >>> (8 * k)) & 0xff);
  }

  /** Script text files by upper-case name. */
  const PC_FILES = new Map();
  const PC_FILE_KEY = 'bmweb.kfp.file.';
  /**
   * @param {string} key
   * @returns {string[]}
   */
  function pcFileGet(key) {
    if (PC_FILES.has(key)) return PC_FILES.get(key);
    try {
      const v =
        typeof localStorage !== 'undefined'
          ? localStorage.getItem(PC_FILE_KEY + key)
          : null;
      if (v != null) return JSON.parse(v);
    } catch {
      /* no storage */
    }
    return [];
  }
  /**
   * @param {string} key
   * @param {string[]} lines
   * @returns {void}
   */
  function pcFileSet(key, lines) {
    PC_FILES.set(key, lines);
    try {
      if (typeof localStorage !== 'undefined')
        localStorage.setItem(PC_FILE_KEY + key, JSON.stringify(lines));
    } catch {
      /* no storage */
    }
  }

  /**
   * EDIABAS's number for a wire error: IFH-00nn is 10 + nn, else 10.
   * @param {unknown} e
   * @returns {number}
   */
  function ediabasErrorCode(e) {
    const ifh = /IFH-(\d{4})/.exec(
      String(
        (e && /** @type {any} */ (e).ifh) ||
          (e && /** @type {any} */ (e).message) ||
          ''
      )
    );
    return ifh ? 10 + parseInt(ifh[1], 10) : 10;
  }

  class KfpHost extends CdhHost {
    /**
     * @param {Object} opts
     * @param {string} opts.sgbd - programming SGBD
     * @param {Function} opts.runJob - (sgbd, job, argText, {binary}) -> sets
     * @param {string} [opts.address] - diagnostic address, hex
     * @param {{address: number, bytes: Uint8Array}[]} [opts.runs] - flash file runs
     * @param {Record<string, string|number>} [opts.params] - parameters set before the job
     * @param {KfpAuthenticate} [opts.authenticate]
     * @param {(ms: number) => Promise<void>} [opts.sleep]
     * @param {() => number} [opts.now] - ms clock for timers
     * @param {(e: KfpJobEntry) => void} [opts.onJob]
     * @param {(sent: number, total: number) => void} [opts.onProgress] - flash bytes sent
     * @param {(bytes: Uint8Array) => Uint8Array} [opts.random] - fills a user id
     */
    constructor(opts) {
      super({ sgbd: opts.sgbd, runJob: opts.runJob, mode: 'write' });
      this.allowWrites = true;
      for (const [k, v] of Object.entries(opts.params || {}))
        this.cabdPar.set(k, typeof v === 'number' ? v : String(v));
      /** @type {{address: number, bytes: Uint8Array}[]} */
      this.runs = opts.runs || [];
      this.dataTotal = this.runs.reduce((n, r) => n + r.bytes.length, 0);
      this.dataSent = 0;
      this._run = 0;
      this._offset = 0;
      this._authenticate = opts.authenticate || null;
      this._sleep =
        opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
      this._now = opts.now || (() => Date.now());
      this._onJob = opts.onJob || (() => {});
      this._onProgress = opts.onProgress || (() => {});
      this._random =
        opts.random ||
        ((b) =>
          (globalThis.crypto || require('crypto').webcrypto).getRandomValues(
            b
          ));
      /** @type {Map<number, number>} timer -> deadline */
      this._timers = new Map();
      this._userId = new Uint8Array(0);
      this._serialAnswer = new Uint8Array(0);
      this._apiError = '';
      this._apiErrorCode = 0;
      /** @type {{key: string, mode: string, pos: number}|null} */
      this._file = null;
      /** @type {KfpError[]} */
      this.errors = [];
    }

    /**
     * Record an error and keep it in the list.
     * @param {unknown} errNr
     * @param {unknown} [file]
     * @param {unknown} [proc]
     * @param {unknown} [line]
     * @param {unknown} [info]
     * @returns {void}
     */
    CDHSetError(errNr, file, proc, line, info) {
      super.CDHSetError(errNr, file, proc, line, info);
      this.errors.push({
        code: asInt(errNr),
        file: asStr(file),
        proc: asStr(proc),
        line: asInt(line),
        info: asStr(info),
      });
    }

    /** @returns {Record<string, string|number>} the parameter store */
    params() {
      return Object.fromEntries(this.cabdPar);
    }

    // ---- data pump ----
    /** Start the file over. @returns {void} */
    CDHResetApiJobData() {
      this._run = 0;
      this._offset = 0;
    }
    /**
     * Put the next flash block into a buffer.
     * @param {unknown} maxData
     * @param {unknown} bufHandle
     * @returns {{bufSize: number, nrOfData: number, retVal: number}} 0 and 0
     *   at the end of the file
     */
    CDHGetApiJobByteData(maxData, bufHandle) {
      const buf = this.bufs.get(asInt(bufHandle));
      if (!buf) return { bufSize: 0, nrOfData: 0, retVal: 1 };
      while (
        this._run < this.runs.length &&
        this._offset >= this.runs[this._run].bytes.length
      ) {
        this._run++;
        this._offset = 0;
      }
      if (this._run >= this.runs.length)
        return { bufSize: 0, nrOfData: 0, retVal: 0 };
      const run = this.runs[this._run];
      const n = Math.min(
        Math.max(1, asInt(maxData)),
        run.bytes.length - this._offset
      );
      const fresh = makeBinBuf();
      buf.bytes = fresh.bytes;
      buf.size = fresh.size;
      for (let k = 0; k < BLOCK_DATA; k++) binWriteByte(buf, k, 0);
      binWriteByte(buf, 0, 1);
      binWriteByte(buf, 1, this.wortBreite);
      binWriteByte(buf, 2, this.byteFolge);
      binWriteByte(buf, 3, this.adrMode);
      put32(buf, BLOCK_COUNT, n);
      put32(buf, BLOCK_ADDR, run.address + this._offset);
      for (let k = 0; k < n; k++)
        binWriteByte(buf, BLOCK_DATA + k, run.bytes[this._offset + k]);
      binWriteByte(buf, BLOCK_DATA + n, BLOCK_END);
      this._pumped = { handle: asInt(bufHandle), n };
      this._offset += n;
      return { bufSize: BLOCK_DATA + n + 1, nrOfData: n, retVal: 0 };
    }

    // ---- time ----
    /**
     * @param {unknown} ms
     * @returns {Promise<void>}
     */
    async CDHDelay(ms) {
      await this._sleep(Math.max(0, asInt(ms)));
    }
    /**
     * @param {unknown} n
     * @param {unknown} ms
     * @returns {void}
     */
    settimer(n, ms) {
      this._timers.set(asInt(n), this._now() + Math.max(0, asInt(ms)));
    }
    /**
     * @param {unknown} n
     * @returns {number} 1 once expired or never set
     */
    testtimer(n) {
      const at = this._timers.get(asInt(n));
      return at == null || this._now() >= at ? 1 : 0;
    }

    // ---- EDIABAS ----
    /**
     * Run a job; a failure on the wire becomes its JOB_STATUS.
     * @param {string} sg
     * @param {string} name
     * @param {string} argText
     * @param {boolean} binary
     * @returns {Promise<void>}
     */
    async _job(sg, name, argText, binary) {
      let error = '';
      try {
        this.lastSets =
          (await this.runJob(sg, name, argText, {
            allowWrites: true,
            binary,
          })) || [];
        this._apiError = '';
        this._apiErrorCode = 0;
      } catch (e) {
        error = (e && e.message) || String(e);
        this._apiError = error;
        this._apiErrorCode = ediabasErrorCode(e);
        this.lastSets = [{ JOB_STATUS: `ERROR: ${error}` }];
      }
      if (/^SERIENNUMMER_LESEN$/i.test(name)) {
        const tel = this._result('_TEL_ANTWORT', 1);
        this._serialAnswer = tel == null ? new Uint8Array(0) : toBytes(tel);
      }
      const status = asStr(this._result('JOB_STATUS', 1));
      this.log.push({ job: name, sgbd: sg, kind: binary ? 'data' : 'text' });
      this._onJob({
        job: name,
        arg: binary ? `<${argText.length} bytes>` : argText,
        status,
        ...(error ? { error } : {}),
      });
    }
    /**
     * @param {unknown} ecu - '' = the programming SGBD
     * @param {unknown} job
     * @param {unknown} para
     * @returns {Promise<number>} 0
     */
    async CDHapiJob(ecu, job, para) {
      await this._job(asStr(ecu) || this.sgbd, asStr(job), asStr(para), false);
      return 0;
    }
    /**
     * @param {unknown} ecu - '' = the programming SGBD
     * @param {unknown} job
     * @param {unknown} bufHandle
     * @param {unknown} _bufSize - ignored: the whole written buffer is sent,
     *   including the trailing 03 the SGBD needs
     * @returns {Promise<number>} 0
     */
    async CDHapiJobData(ecu, job, bufHandle, _bufSize) {
      const buf = this.bufs.get(asInt(bufHandle));
      const bytes = buf ? binToBytes(buf) : [];
      const name = asStr(job);
      // Restore the block's byte count when the script reused its buffer for
      // the erase; the SGBD refuses a count that does not match the length.
      const pumped = this._pumped;
      if (
        DATA_JOB.test(name) &&
        pumped &&
        pumped.handle === asInt(bufHandle) &&
        bytes.length === BLOCK_DATA + pumped.n + 1 &&
        bytes[BLOCK_DATA + pumped.n] === BLOCK_END &&
        (bytes[BLOCK_COUNT] | (bytes[BLOCK_COUNT + 1] << 8)) !== pumped.n
      ) {
        for (let k = 0; k < 4; k++)
          bytes[BLOCK_COUNT + k] = (pumped.n >>> (8 * k)) & 0xff;
        this._onJob({
          job: name,
          arg: `<${bytes.length} bytes>`,
          status: `byte count restored to ${pumped.n} (the erase had reused the block's buffer)`,
        });
      }
      await this._job(
        asStr(ecu) || this.sgbd,
        name,
        bytesToArgString(bytes),
        true
      );
      if (
        DATA_JOB.test(name) &&
        /^OKAY$/i.test(asStr(this._result('JOB_STATUS', 1)))
      ) {
        const n =
          bytes.length > BLOCK_COUNT + 3
            ? (bytes[BLOCK_COUNT] |
                (bytes[BLOCK_COUNT + 1] << 8) |
                (bytes[BLOCK_COUNT + 2] << 16)) >>>
              0
            : 0;
        this.dataSent = Math.min(this.dataTotal, this.dataSent + n);
        this._onProgress(this.dataSent, this.dataTotal);
      }
      return 0;
    }
    /**
     * The plain EDIABAS result call, without CDH error handling.
     * @param {unknown} res
     * @param {unknown} set - 1-based
     * @returns {{rc: number, text: string}}
     */
    apiResultText(res, set) {
      const v = this._result(res, set);
      return { rc: v == null ? 0 : 1, text: v == null ? '' : asStr(v) };
    }
    /** @returns {string} the last job's wire error, or '' */
    apiErrorText() {
      return this._apiError;
    }
    /**
     * EDIABAS's number for the last job's wire error, 0 when none.
     * @returns {number}
     */
    apiErrorCode() {
      return this._apiErrorCode | 0;
    }
    /**
     * The plain EDIABAS job call; same as CDHapiJob.
     * @param {unknown} ecu - '' = the programming SGBD
     * @param {unknown} job
     * @param {unknown} para
     * @returns {Promise<void>}
     */
    async apiJob(ecu, job, para) {
      await this._job(asStr(ecu) || this.sgbd, asStr(job), asStr(para), false);
    }
    /**
     * The plain EDIABAS result call, as an integer.
     * @param {unknown} res
     * @param {unknown} set - 1-based
     * @returns {{rc: number, value: number}}
     */
    apiResultInt(res, set) {
      const v = this._result(res, set);
      if (v == null) return { rc: 0, value: 0 };
      return { rc: 1, value: typeof v === 'number' ? v | 0 : asInt(asStr(v)) };
    }

    // ---- text files ----
    // Kept for the page and in browser storage, so a resumed run finds them.
    /**
     * @param {unknown} name
     * @param {unknown} mode - 'w', 'a' or 'r'
     * @returns {void}
     */
    fileopen(name, mode) {
      const key = asStr(name).toUpperCase();
      const m = asStr(mode).toLowerCase();
      if (m.startsWith('w')) pcFileSet(key, []);
      this._file = { key, mode: m, pos: 0 };
    }
    /** @returns {void} */
    fileclose() {
      this._file = null;
    }
    /**
     * @param {unknown} line
     * @returns {void}
     */
    filewrite(line) {
      const f = this._file;
      if (!f || f.mode.startsWith('r')) return;
      pcFileSet(f.key, [...pcFileGet(f.key), asStr(line)]);
    }
    /**
     * @returns {{line: string, eof: number}} eof 1 when none left
     */
    fileread() {
      const f = this._file;
      const lines = f ? pcFileGet(f.key) : [];
      if (!f || f.pos >= lines.length) return { line: '', eof: 1 };
      return { line: lines[f.pos++], eof: 0 };
    }

    // ---- authentication ----
    /** @returns {{rndBin: string, rndAsc: string}} a new user id */
    CDHAuthGetRandom() {
      this._userId = this._random(new Uint8Array(4));
      return {
        rndBin: bytesToArgString(Array.from(this._userId)),
        rndAsc:
          '0x' +
          Array.from(this._userId, (b) => b.toString(16).padStart(2, '0'))
            .join('')
            .toUpperCase(),
      };
    }
    /**
     * Write the key for the module's seed into the response buffer.
     * @param {unknown} family
     * @param {unknown} userId - unused; this host's own is used
     * @param {unknown} stgId - unused; the serial answer is used
     * @param {unknown} type - Asymetrisch, Symetrisch, Simple
     * @param {unknown} seedHandle
     * @param {unknown} level
     * @param {unknown} responseHandle
     * @returns {Promise<{responseLen: number, retVal: number}>}
     */
    async CDHCallAuthenticate(
      family,
      userId,
      stgId,
      type,
      seedHandle,
      level,
      responseHandle
    ) {
      const seedBuf = this.bufs.get(asInt(seedHandle));
      const out = this.bufs.get(asInt(responseHandle));
      if (!this._authenticate || !seedBuf || !out)
        return { responseLen: 0, retVal: 1 };
      let key;
      try {
        key = await this._authenticate({
          family: asStr(family),
          type: asStr(type),
          level: asStr(level),
          userId: this._userId,
          seed: Uint8Array.from(binToBytes(seedBuf)),
          serialAnswer: this._serialAnswer,
        });
      } catch (e) {
        this.errInfo = `no key: ${(e && e.message) || e}`;
        key = null;
      }
      if (!key || !key.length) return { responseLen: 0, retVal: 1 };
      const fresh = makeBinBuf();
      out.bytes = fresh.bytes;
      out.size = fresh.size;
      key.forEach((b, k) => binWriteByte(out, k, b));
      return { responseLen: key.length, retVal: 0 };
    }
  }

  /**
   * A result value (byte array or hex text) as bytes.
   * @param {unknown} v
   * @returns {Uint8Array}
   */
  function toBytes(v) {
    if (v && typeof v === 'object' && typeof v.length === 'number')
      return Uint8Array.from(
        /** @type {ArrayLike<number>} */ (v),
        (b) => b & 0xff
      );
    const hex = asStr(v).replace(/[^0-9a-fA-F]/g, '');
    const out = new Uint8Array(hex.length >> 1);
    for (let i = 0; i < out.length; i++)
      out[i] = parseInt(hex.substr(2 * i, 2), 16);
    return out;
  }

  const api = { KfpHost, BLOCK_DATA, BLOCK_COUNT, BLOCK_ADDR };
  if (typeof root !== 'undefined') root.KfpHostApi = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
