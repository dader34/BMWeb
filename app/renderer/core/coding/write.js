/**
 * @file Runs a module's coding write on the BEST2 VM over the live bus and
 * proves it by reading back. Published as `codingWrite`.
 *
 * Telegrams come from the module's coding script (dispatch.js) when one
 * ships, else from its family's job sequence (write-strategy.js).
 * - Refuse unless opts.confirmed; the VM itself allows writes.
 * - Read steps run with writes off.
 * - A write is done only when the read-back matches, else ERROR_VERIFY.
 */

/**
 * The bus session carried across one write sequence.
 * @typedef {Object} WriteSession
 * @property {Map<string, unknown>} shared - VM shared memory.
 * @property {boolean} inited - INITIALISIERUNG has run.
 * @property {unknown} comm - comm parameters after the last job.
 */

/**
 * Options for writeCoding.
 * @typedef {Object} WriteOptions
 * @property {boolean} confirmed - required.
 * @property {(out: number[], comm: unknown) => Promise<number[]>} exchange -
 *   request bytes in, answer bytes out.
 * @property {{jobs?: Record<string, unknown>, tables?: Record<string, unknown>}} [code]
 *   - the SGBD program.
 * @property {(sgbd: string) => Promise<{code: object|null, tables?: object}|null>} [codeFor]
 *   - loads another SGBD a script addresses.
 * @property {Record<string, unknown>} [tables]
 * @property {JobList} [jobs]
 * @property {WriteSession} [session]
 * @property {Function} [Best2Vm] - for tests.
 * @property {Date} [now] - fixed clock.
 * @property {DispatcherProgram|null} [dispatch] - the coding script, when shipped.
 * @property {DataOrg|null} [dataOrg]
 * @property {CabdLayout} [cabd] - needed by the script path.
 * @property {string|ArrayLike<number>} [base] - the image the edits were made
 *   on; differences from it are written.
 * @property {(text: string) => void} [onStage] - progress.
 * @property {string} [fa] - vehicle order as text.
 * @property {string} [vin] - 17-character VIN.
 * @property {Record<string, string>} [systemData] - extras or overrides.
 * @property {string} [jobname] - default SG_CODIEREN.
 */

/**
 * The runner context for one sequence.
 * @typedef {Object} WriteContext
 * @property {Function} Best2Vm
 * @property {unknown} code
 * @property {Record<string, unknown>} tables
 * @property {(out: number[], comm: unknown) => Promise<number[]>} exchange
 * @property {WriteSession} session
 * @property {Date|null} now - null for wall time.
 * @property {boolean} [allowWrites] - the write permission for this call.
 */

/**
 * What writeCoding returns.
 * @typedef {Object} WriteResult
 * @property {boolean} ok - always true; failures throw.
 * @property {number[]|null} before
 * @property {number[]|null} after - read back after the write.
 * @property {Array<[string, string]>} [sequence] - `[job, JOB_STATUS]` per step.
 * @property {WriteStrategy|'dispatch'} strategy
 * @property {WireLogEntry[]} [log]
 * @property {string} [note] - why nothing was sent.
 * @property {number[]} [addrs] - script path: addresses written.
 * @property {number[]} [edited] - script path: addresses being changed.
 * @property {number[]} [moved] - script path: unedited addresses that read
 *   back differently.
 */

(function (root) {
  'use strict';

  const Strategy =
    typeof root !== 'undefined' && root.CodingWriteStrategy
      ? root.CodingWriteStrategy
      : require('./write-strategy.js');
  const Backup =
    typeof root !== 'undefined' && root.CodingBackup
      ? root.CodingBackup
      : require('./backup.js');
  const { codingWriteStrategy, readJobFor, writeSteps, toHex } = Strategy;
  const { saveCodingBackup, listCodingBackups } = Backup;

  /** Most bus exchanges one job may need. */
  const MAX_EXCHANGES = 128;
  const JOB_OK = 'OKAY';
  const DEFAULT_JOBNAME = 'SG_CODIEREN';

  /**
   * The VM class.
   * @param {WriteOptions} [opts] - may carry `Best2Vm`.
   * @returns {Function}
   * @throws {Error} when no VM is reachable.
   */
  function getVm(opts) {
    if (opts && opts.Best2Vm) return opts.Best2Vm;
    if (typeof root.Best2Vm !== 'undefined') return root.Best2Vm;
    if (typeof require !== 'undefined')
      return require('../bestvm/index.js').Best2Vm;
    throw new Error('coding-write: Best2Vm not available');
  }

  // ---- bytes ----

  /**
   * A hex string or byte array as bytes.
   * @param {string|ArrayLike<number>|null|undefined} netto
   * @returns {number[]}
   */
  function toBytes(netto) {
    if (netto == null) return [];
    if (typeof netto === 'string') {
      const hex = netto.replace(/[^0-9a-fA-F]/g, '');
      const out = [];
      for (let i = 0; i + 1 < hex.length; i += 2) {
        out.push(parseInt(hex.slice(i, i + 2), 16));
      }
      return out;
    }
    return Array.from(netto, (b) => b & 0xff);
  }

  /**
   * Byte-wise equality.
   * @param {ArrayLike<number>} a
   * @param {ArrayLike<number>} b
   * @returns {boolean}
   */
  function bytesEqual(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  /**
   * Bytes to an argument string whose char codes are the bytes.
   * @param {ArrayLike<number>} bytes
   * @returns {string}
   */
  function bytesToArgString(bytes) {
    let s = '';
    for (const b of bytes) s += String.fromCharCode(b & 0xff);
    return s;
  }

  // ---- VM job runner ----

  /**
   * Runs a job addressed to another SGBD on that SGBD's code, in its own session.
   * @param {string} sgbd - the coding SGBD.
   * @param {{codeFor?: (sgbd: string) => Promise<{code: object|null,
   *   tables?: object}|null>}} opts
   * @returns {(ctx: WriteContext, jobSgbd: string|undefined) =>
   *   Promise<WriteContext>}
   */
  function foreignJobs(sgbd, opts) {
    const own = String(sgbd).toLowerCase();
    /** @type {Map<string, {shared: Map<string, any>, inited: boolean, comm: any}>} */
    const sessions = new Map();
    return async (ctx, jobSgbd) => {
      const key = String(jobSgbd || '').toLowerCase();
      if (!key || key === own || typeof opts.codeFor !== 'function') return ctx;
      const got = await opts.codeFor(key);
      if (!got || !got.code) return ctx;
      if (!sessions.has(key))
        sessions.set(key, { shared: new Map(), inited: false, comm: null });
      return {
        ...ctx,
        code: got.code,
        tables: got.tables || {},
        session: sessions.get(key),
      };
    };
  }

  /**
   * Run one SGBD job over the bus with the context's write permission,
   * replaying it from the top after each bus answer.
   * @param {WriteContext} ctx
   * @param {string} sgbd
   * @param {string} job
   * @param {string|null|undefined} arg
   * @returns {Promise<Array<Record<string, string>>>}
   * @throws {Error} when the VM throws or the job does not settle.
   */
  async function runJobOverBus(ctx, sgbd, job, arg) {
    const Vm = ctx.Best2Vm;
    const code = ctx.code;
    const tables = ctx.tables || {};
    const answers = new Map();
    const jobNow = ctx.now || new Date();
    const argText = arg == null ? '' : String(arg);

    for (let attempt = 0; attempt < MAX_EXCHANGES; attempt++) {
      let missing = null;
      let sendSeq = 0;
      // Each replay starts from the session's shared data; the last one is kept.
      const passShared = new Map(ctx.session.shared);
      const vm = new Vm(code, {
        tables,
        args: argText,
        // True only for confirmed write steps.
        allowWrites: !!ctx.allowWrites,
        shared: passShared,
        inited: ctx.session.inited,
        comm: ctx.session.comm,
        now: jobNow,
        send: (out, comm) => {
          const key = `${sendSeq++}:${Array.from(out)}`;
          if (answers.has(key)) return answers.get(key);
          missing = { key, out: Array.from(out), comm };
          const need = new Error('__need_answer__');
          need.needAnswer = true;
          throw need;
        },
      });
      try {
        const sets = vm.run(job, argText);
        for (const [key, value] of passShared)
          ctx.session.shared.set(key, value);
        ctx.session.inited = true;
        ctx.session.comm = vm.comm || ctx.session.comm;
        return sets;
      } catch (e) {
        if (!missing || !e.needAnswer) throw e;
        answers.set(missing.key, await ctx.exchange(missing.out, missing.comm));
      }
    }
    throw new Error(
      `coding job ${job} did not settle after ${MAX_EXCHANGES} exchanges`
    );
  }

  /**
   * The last non-empty JOB_STATUS; only OKAY is success.
   * @param {Array<Record<string, string>>|null|undefined} sets
   * @returns {string|null}
   */
  function jobStatusOf(sets) {
    for (let i = (sets || []).length - 1; i >= 0; i--) {
      const st = sets[i] && sets[i].JOB_STATUS;
      if (st != null && st !== '') return String(st);
    }
    return null;
  }

  /**
   * Read the current coding with writes off.
   * @param {WriteContext} ctx
   * @param {string} sgbd
   * @param {string|null} readJob
   * @returns {Promise<number[]|null>} null with no read job.
   * @throws {Error} ERROR_VERIFY on a non-OKAY status.
   */
  async function readNetto(ctx, sgbd, readJob) {
    if (!readJob) return null;
    const sets = await runJobOverBus(
      { ...ctx, allowWrites: false },
      sgbd,
      readJob,
      ''
    );
    const st = jobStatusOf(sets);
    if (st && st !== JOB_OK) {
      throw errVerify(`re-read job ${readJob} returned JOB_STATUS ${st}`);
    }
    return extractNetto(sets);
  }

  /** Result names that carry the coding bytes, in preference order. */
  const NETTO_RESULT_NAMES = [
    'CODIERDATEN',
    'CODIERDATENSATZ',
    'CODIERUNG',
    'CODIERSTRING',
    'NETTODATEN',
    'DATEN',
  ];

  /**
   * The coding bytes from a read job's results: a named field first, else
   * the first hex-looking one.
   * @param {Array<Record<string, string>>|null|undefined} sets
   * @returns {number[]|null}
   */
  function extractNetto(sets) {
    for (const set of sets || []) {
      if (!set || typeof set !== 'object') continue;
      for (const key of NETTO_RESULT_NAMES) {
        if (typeof set[key] === 'string' && set[key]) {
          const b = decodeHexField(set[key]);
          if (b) return b;
        }
      }
    }
    for (const set of sets || []) {
      if (!set || typeof set !== 'object') continue;
      for (const [k, v] of Object.entries(set)) {
        if (k.startsWith('_') || k === 'JOB_STATUS') continue;
        if (typeof v === 'string') {
          const b = decodeHexField(v);
          if (b && b.length) return b;
        }
      }
    }
    return null;
  }

  /**
   * Packed, dash- or space-separated hex to bytes.
   * @param {string} v
   * @returns {number[]|null} null if not hex.
   */
  function decodeHexField(v) {
    const clean = v.trim();
    if (!/^[0-9a-fA-F]([\s-]?[0-9a-fA-F]{2})*[0-9a-fA-F]?$/.test(clean)) {
      if (!/^[0-9a-fA-F]+$/.test(clean)) return null;
    }
    const hex = clean.replace(/[^0-9a-fA-F]/g, '');
    if (hex.length < 2 || hex.length % 2 !== 0) return null;
    const out = [];
    for (let i = 0; i < hex.length; i += 2)
      out.push(parseInt(hex.slice(i, i + 2), 16));
    return out;
  }

  /**
   * An ERROR_VERIFY error.
   * @param {string} msg
   * @returns {Error & {code: 'ERROR_VERIFY'}}
   */
  function errVerify(msg) {
    const e = /** @type {Error & {code: 'ERROR_VERIFY'}} */ (
      new Error(`ERROR_VERIFY: ${msg}`)
    );
    e.code = 'ERROR_VERIFY';
    return e;
  }

  // ---- entry point ----

  /**
   * Write a module's full coding image and prove it by read-back.
   * @param {string} sgbd
   * @param {string|ArrayLike<number>} nettoBytes - the full image, hex or bytes.
   * @param {WriteOptions} opts
   * @returns {Promise<WriteResult>}
   * @throws {Error} when unconfirmed, empty, no exchange or no write path;
   *   ERROR_VERIFY when a step fails or the read-back differs.
   */
  async function writeCoding(sgbd, nettoBytes, opts = /** @type {any} */ ({})) {
    // No update reload while the module is being written.
    const release =
      typeof root.navHoldReload === 'function' ? root.navHoldReload() : null;
    try {
      return await writeCodingHeld(sgbd, nettoBytes, opts);
    } finally {
      if (release) release();
    }
  }

  /**
   * The write itself; see writeCoding.
   * @param {string} sgbd
   * @param {string|ArrayLike<number>} nettoBytes
   * @param {WriteOptions} opts
   * @returns {Promise<WriteResult>}
   */
  async function writeCodingHeld(sgbd, nettoBytes, opts) {
    if (!opts.confirmed) {
      throw new Error(
        'coding write refused: opts.confirmed must be set ' +
          '(the UI must confirm this actuation before it can transmit)'
      );
    }
    const Best2Vm = getVm(opts);
    const want = toBytes(nettoBytes);
    if (!want.length) throw new Error('coding write refused: empty netto');
    if (typeof opts.exchange !== 'function') {
      throw new Error('coding write refused: no bus exchange provided');
    }

    const session = opts.session || {
      shared: new Map(),
      inited: false,
      comm: null,
    };
    /** @type {WriteContext} */
    const baseCtx = {
      Best2Vm,
      code: opts.code,
      tables: opts.tables || (opts.code && opts.code.tables) || {},
      exchange: opts.exchange,
      session,
      now: opts.now || null,
    };

    // Use the module's coding script when one ships.
    if (opts.dispatch && typeof root.runCodingDispatch === 'function') {
      return writeViaDispatch(sgbd, want, baseCtx, opts);
    }

    const jobs = opts.jobs || (opts.code && opts.code.jobs) || {};
    const strategy = codingWriteStrategy(sgbd, jobs);
    // Only a coding script can build C_S_AUFTRAG requests.
    if (strategy === 'cfg-chunked') {
      throw new Error(
        `coding write refused: ${sgbd} is coded through its dispatcher ` +
          '(C_S_AUFTRAG takes request buffers, not an image) and none is shipped for it'
      );
    }
    if (!strategy) {
      throw new Error(
        `coding write refused: ${sgbd} exposes no known coding ` +
          'write job (CODIERDATEN_SCHREIBEN / CODIERUNG_SCHREIBEN / C_S_AUFTRAG)'
      );
    }

    const readJob = readJobFor(strategy, jobs);
    /** @type {Array<[string, string]>} */
    const sequence = [];

    const before = await readNetto(baseCtx, sgbd, readJob);
    if (readJob) sequence.push([readJob, JOB_OK]);

    // Already equal: send nothing.
    if (before && bytesEqual(before, want)) {
      return {
        ok: true,
        before,
        after: before,
        sequence,
        strategy,
        note: 'netto already matches; no write transmitted',
      };
    }

    // Writes are allowed only here.
    const steps = writeSteps(strategy, want, jobs);
    if (!steps || !steps.length) {
      throw new Error(
        `coding write refused: strategy ${strategy} produced ` +
          'no runnable steps for this SGBD'
      );
    }
    const writeCtx = { ...baseCtx, allowWrites: true };
    for (const step of steps) {
      const sets = await runJobOverBus(writeCtx, sgbd, step.job, step.arg);
      const st = jobStatusOf(sets);
      sequence.push([step.job, st == null ? JOB_OK : st]);
      // Stop at the first rejected step.
      if (st != null && st !== JOB_OK) {
        throw errVerify(`step ${step.job} returned JOB_STATUS ${st}`);
      }
    }

    const after = await readNetto(baseCtx, sgbd, readJob);
    if (readJob) sequence.push([readJob, JOB_OK]);
    if (after == null) {
      throw errVerify(
        'cannot prove the write: SGBD exposes no coding read job ' +
          'to re-read and verify against'
      );
    }
    if (!bytesEqual(after, want)) {
      throw errVerify(
        `re-read does not match written netto ` +
          `(wanted ${toHex(want)}, read back ${toHex(after)})`
      );
    }

    return { ok: true, before, after, sequence, strategy };
  }

  // ---- coding-script write ----
  // Read the region through the script (refuse if unreadable), write it all
  // back with the edits laid on, then read again to prove every edited byte.
  /** Without a base image, more differing bytes than this means a wrong layout. */
  const MAX_UNBASED_EDITS = 64;
  const READ_JOBNAME = 'CODIERDATEN_LESEN';

  // A block-addressed description is laid into one flat image, block N at
  // N * 256; a request is always one whole block.
  const BLOCK_STRIDE = 256;

  /**
   * Do this SGBD's coding jobs send different telegrams per block? Checked in
   * the VM with nothing sent. Never write blocks that land in the same place.
   * @param {object} code
   * @param {object} tables
   * @param {Function} Vm
   * @param {number[]} blocks
   * @returns {boolean}
   */
  function blockOnTheWire(code, tables, Vm, blocks) {
    const jobs = (code && code.jobs) || {};
    const has = (j) =>
      Array.isArray(jobs) ? jobs.some((x) => (x.name || x) === j) : j in jobs;
    const pair = [
      ['C_C_LESEN', 'C_C_AUFTRAG'],
      ['C_S_LESEN', 'C_S_AUFTRAG'],
    ].find(([r, w]) => has(r) && has(w));
    if (!pair || !Vm) return false;
    const N = 8;
    const telegram = (job, addr) => {
      const p = new Array(21 + N + 1).fill(0);
      p[0] = 1;
      p[1] = 1;
      p[9] = 0xff;
      p[13] = N;
      p[15] = N;
      p[17] = addr & 0xff;
      p[18] = (addr >> 8) & 0xff;
      p[19] = (addr >> 16) & 0xff;
      p[20] = (addr >> 24) & 0xff;
      p[p.length - 1] = 3;
      const args = String.fromCharCode(...p);
      let first = null;
      const vm = new Vm(code, {
        tables: tables || {},
        args,
        allowWrites: true,
        shared: new Map(),
        inited: false,
        comm: null,
        now: new Date(0),
        send: (out) => {
          first = Array.from(out);
          throw new Error('probe');
        },
      });
      try {
        vm.run(job, args);
      } catch {
        /* stopped at the first telegram */
      }
      return first ? first.join(',') : null;
    };
    const probe = [...new Set((blocks || []).map((b) => b | 0))]
      .sort((a, b) => a - b)
      .slice(0, 8);
    if (probe.length < 2) return true;
    return pair.every((job) => {
      const t = probe.map((b) => telegram(job, b * BLOCK_STRIDE));
      return t.every((x) => x) && new Set(t).size === t.length;
    });
  }

  /**
   * A description's block numbers, ascending; [0] when flat.
   * @param {CabdLayout|null|undefined} cabd
   * @returns {number[]}
   */
  function codingBlocks(cabd) {
    const out = new Set([0]);
    for (const g of (cabd && cabd.groups) || []) out.add(g.block | 0);
    for (const f of (cabd && cabd.fields) || []) out.add(f.block | 0);
    return [...out].sort((a, b) => a - b);
  }

  /**
   * Is the description block-addressed?
   * @param {CabdLayout} cabd
   * @returns {boolean}
   */
  function isBlocked(cabd) {
    return !!(
      cabd &&
      (cabd.typ === 'BLOCK' ||
        (cabd.fields || []).some((f) => (f.block | 0) > 0) ||
        (cabd.groups || []).some((g) => (g.block | 0) > 0))
    );
  }

  /**
   * Lay a block-addressed description flat; others come back unchanged.
   * @param {CabdLayout} cabd
   * @returns {CabdLayout & {blockStride?: number}}
   */
  function flattenBlocked(cabd) {
    if (!cabd || cabd.blockStride || !isBlocked(cabd)) return cabd;
    const at = (block, word) => (block | 0) * BLOCK_STRIDE + (word | 0);
    return {
      ...cabd,
      fields: (cabd.fields || []).map((f) => ({
        ...f,
        word: at(f.block, f.word),
        block: 0,
      })),
      groups: (cabd.groups || []).map((g) => ({
        ...g,
        start: at(g.block, g.start),
        block: 0,
      })),
      ...(cabd.fill
        ? {
            fill: cabd.fill.map((r) => ({
              ...r,
              start: at(r.block, r.start),
              block: 0,
            })),
          }
        : {}),
      ...(cabd.own
        ? {
            own: cabd.own.map((r) => ({
              ...r,
              start: at(r.block, r.start),
              block: 0,
            })),
          }
        : {}),
      blockStride: BLOCK_STRIDE,
    };
  }

  /**
   * One function addressed in the flat image.
   * @param {object} f
   * @returns {object}
   */
  function flatRule(f) {
    if (!f || !(f.block | 0)) return f;
    return {
      ...f,
      word: (f.block | 0) * BLOCK_STRIDE + (f.word | 0),
      block: 0,
    };
  }

  /**
   * Every byte address the description's functions cover, optionally with
   * its named blocks.
   * @param {CabdLayout} cabd
   * @param {number} size
   * @param {boolean} [blocks] - include named blocks.
   * @returns {number[]} ascending.
   */
  function codedAddrs(cabd, size, blocks) {
    const map = new Uint8Array(size);
    for (const f of cabd.fields || []) {
      const start = f.word | 0;
      const end = start + Math.max(1, f.byte | 0);
      for (let a = Math.max(0, start); a < end && a < size; a++) map[a] = 1;
    }
    for (const g of (blocks && cabd.groups) || []) {
      const start = g.start | 0;
      const end = start + Math.max(0, g.length | 0);
      for (let a = Math.max(0, start); a < end && a < size; a++) map[a] = 1;
    }
    const out = [];
    for (let a = 0; a < size; a++) if (map[a]) out.push(a);
    return out;
  }

  /**
   * Per byte, the bits a whole-module code writes: function bits plus the
   * unused bits and their fixed value. Bytes with neither are never sent.
   * @param {CabdLayout & {fill?: Array<{start: number, length: number,
   *   masks: number[], values: number[]}>}} cabd - laid flat.
   * @param {number} size
   * @returns {{mask: Uint8Array, fillMask: Uint8Array, fillBits: Uint8Array}|null}
   *   null without unused-bit rows.
   */
  function factoryCoverage(cabd, size) {
    if (!cabd || !Array.isArray(cabd.fill)) return null;
    const mask = new Uint8Array(size);
    const fillMask = new Uint8Array(size);
    const fillBits = new Uint8Array(size);
    // All function rows, named or not, else the caller's fields.
    const rows = cabd.own
      ? cabd.own
      : (cabd.fields || []).map((f) => ({
          start: f.word | 0,
          length: f.byte,
          masks:
            f.masks && f.masks.length
              ? f.masks
              : [f.mask == null ? 0xff : f.mask],
        }));
    for (const r of rows) {
      const n = Math.max(1, r.length | 0);
      for (let k = 0; k < n; k++) {
        const a = (r.start | 0) + k;
        if (a >= 0 && a < size) mask[a] |= r.masks[k % r.masks.length] & 0xff;
      }
    }
    for (const r of cabd.fill) {
      const w = r.masks.length;
      if (!w) continue;
      let m = 0n;
      let v = 0n;
      for (let k = 0; k < w; k++) {
        m = (m << 8n) | BigInt(r.masks[k] & 0xff);
        v =
          (v << 8n) | BigInt((r.values[k - (w - r.values.length)] ?? 0) & 0xff);
      }
      let shift = 0n;
      if (m) while (!((m >> shift) & 1n)) shift++;
      const bits = (v << shift) & m;
      for (let k = 0; k < Math.max(1, r.length | 0); k++) {
        const a = (r.start | 0) + k;
        if (a < 0 || a >= size) continue;
        const j = BigInt(w - 1 - (k % w)) * 8n;
        const bm = Number((m >> j) & 0xffn);
        mask[a] |= bm;
        fillMask[a] |= bm;
        fillBits[a] = (fillBits[a] & ~bm) | Number((bits >> j) & 0xffn);
      }
    }
    return { mask, fillMask, fillBits };
  }

  /**
   * Coding image size: to the end of the last function or block, in whole words.
   * @param {CabdLayout} cabd
   * @param {number} wb - word width.
   * @returns {number} bytes.
   */
  function imageSize(cabd, wb) {
    let end = 0;
    for (const f of cabd.fields || [])
      end = Math.max(end, (f.word | 0) + Math.max(1, f.byte | 0));
    for (const g of cabd.groups || [])
      end = Math.max(end, (g.start | 0) + Math.max(0, g.length | 0));
    return Math.ceil(end / wb) * wb;
  }

  /**
   * Read a module's coding image through its coding script, writes off.
   * @param {string} sgbd
   * @param {WriteOptions} opts
   * @returns {Promise<{netto: number[], read: number[], size: number,
   *   log: WireLogEntry[]}>} `read` lists the addresses that mean something.
   * @throws {Error} when there is no script or description, or the read fails.
   */
  async function readCoding(sgbd, opts = /** @type {any} */ ({})) {
    if (typeof opts.exchange !== 'function')
      throw new Error('coding read refused: no bus exchange provided');
    if (!opts.dispatch || typeof root.runCodingDispatch !== 'function')
      throw new Error(`coding read refused: no coding script for ${sgbd}`);
    const cabd = flattenBlocked(opts.cabd);
    if (!cabd || !Array.isArray(cabd.fields) || !cabd.fields.length)
      throw new Error('coding read refused: no coding description');
    const org = opts.dataOrg || opts.dispatch.dataOrg || {};
    const wb = org.wortBreite === 2 ? 2 : 1;
    const size = imageSize(cabd, wb);
    const baseCtx = {
      Best2Vm: getVm(opts),
      code: opts.code,
      tables: opts.tables || (opts.code && opts.code.tables) || {},
      exchange: opts.exchange,
      session: opts.session || { shared: new Map(), inited: false, comm: null },
      now: opts.now || null,
    };
    const ctxFor = foreignJobs(sgbd, opts);
    const r = await root.runCodingDispatch(opts.dispatch, {
      sgbd,
      fa: opts.fa || undefined,
      cabd,
      dataOrg: {
        wortBreite: wb,
        byteFolge: org.byteFolge === 1 ? 1 : 0,
        adrMode: 0,
      },
      mode: 'read',
      jobname: READ_JOBNAME,
      netto: new Array(size).fill(0),
      readAddrs: codedAddrs(cabd, size, true),
      // Read-only, whatever the script asks for.
      runJob: async (jobSgbd, job, argText) =>
        runJobOverBus(
          await ctxFor({ ...baseCtx, allowWrites: false }, jobSgbd),
          jobSgbd || sgbd,
          job,
          argText
        ),
    });
    if (!r.ok) {
      throw new Error(
        `coding read failed (${r.info || `error ${r.err}, return ${r.ret}`})`
      );
    }
    return { netto: r.netto, read: r.read, size, log: r.log };
  }

  /**
   * Does a vehicle order have a non-empty element with this marker?
   * @param {string} fa
   * @param {string} mark
   * @returns {boolean}
   */
  function faHasElement(fa, mark) {
    const m = String(mark).charAt(0);
    for (let i = 0; i < fa.length; i++)
      if (fa[i] === m && i + 1 < fa.length && !'*$#%&-+|'.includes(fa[i + 1]))
        return true;
    return false;
  }

  /**
   * A vehicle-order marker in words.
   * @param {string} mark
   * @returns {string}
   */
  function faMarkName(mark) {
    return (
      {
        '&': 'upholstery code',
        '%': 'paint code',
        '#': 'build date',
        '*': 'type key',
        $: 'option codes',
      }[String(mark).charAt(0)] || `"${mark}" element`
    );
  }

  /** A VIN ending in BMW's "not known" marker. */
  const NO_VIN = '0000000000ZZ00000';

  /**
   * Does the coding script use this text constant?
   * @param {object|null|undefined} dispatch
   * @param {string} text
   * @returns {boolean}
   */
  function scriptAsks(dispatch, text) {
    if (!dispatch || !dispatch.procs) return false;
    for (const ops of Object.values(dispatch.procs))
      for (const o of ops || [])
        if (o && o.op === 'const' && o.v === text) return true;
    return false;
  }

  /**
   * Does the script treat ZZ00000 as "no VIN"?
   * @param {object|null|undefined} dispatch
   * @returns {boolean}
   */
  function scriptKnowsNoVin(dispatch) {
    return scriptAsks(dispatch, 'ZZ00000');
  }

  /**
   * Run one of a coding script's read jobs (ZCS_LESEN, FA_READ, ...) with
   * writes off and return the values it hands back.
   * @param {string} sgbd
   * @param {WriteOptions & {jobname: string}} opts
   * @returns {Promise<{ok: boolean, pars: Record<string, string|number>,
   *   info: string, log: WireLogEntry[]}>}
   */
  async function runCodingReadJob(sgbd, opts = /** @type {any} */ ({})) {
    if (typeof opts.exchange !== 'function')
      throw new Error('coding read refused: no bus exchange provided');
    if (!opts.dispatch || typeof root.runCodingDispatch !== 'function')
      throw new Error(`coding read refused: no coding script for ${sgbd}`);
    if (/SCHREIBEN|CODIEREN|LOESCHEN|WRITE/i.test(String(opts.jobname)))
      throw new Error(`coding read refused: ${opts.jobname} is not a read`);
    const org = opts.dataOrg || opts.dispatch.dataOrg || {};
    const baseCtx = {
      Best2Vm: getVm(opts),
      code: opts.code,
      tables: opts.tables || (opts.code && opts.code.tables) || {},
      exchange: opts.exchange,
      session: opts.session || { shared: new Map(), inited: false, comm: null },
      now: opts.now || null,
    };
    const ctxFor = foreignJobs(sgbd, opts);
    const r = await root.runCodingDispatch(opts.dispatch, {
      sgbd,
      fa: opts.fa || undefined,
      cabd: flattenBlocked(opts.cabd) || { fields: [] },
      dataOrg: {
        wortBreite: org.wortBreite === 2 ? 2 : 1,
        byteFolge: org.byteFolge === 1 ? 1 : 0,
        adrMode: 0,
      },
      mode: 'read',
      jobname: opts.jobname,
      netto: [],
      readAddrs: [],
      systemData: systemDataFor(opts),
      runJob: async (jobSgbd, job, argText) =>
        runJobOverBus(
          await ctxFor({ ...baseCtx, allowWrites: false }, jobSgbd),
          jobSgbd || sgbd,
          job,
          argText
        ),
    });
    return { ok: r.ok, pars: r.pars || {}, info: r.info, log: r.log };
  }

  /**
   * The system data a coding script may ask for.
   * @param {WriteOptions} opts - `vin` and/or `systemData`.
   * @returns {Record<string, string>}
   */
  function systemDataFor(opts) {
    // Plant 0000 = not on the line, so service counters are not reset.
    const data = { WERK_NR: '0000' };
    // FAHRGESTELL_NR is the VIN plus its check character, 18 chars.
    const vin = String(opts.vin || '')
      .trim()
      .toUpperCase();
    const Encode =
      typeof root !== 'undefined' && root.CodingEncode
        ? root.CodingEncode
        : typeof require !== 'undefined'
          ? require('./encode.js')
          : null;
    if (/^[A-HJ-NPR-Z0-9]{17}$/.test(vin) && Encode)
      data.FAHRGESTELL_NR = Encode.formatFahrgestellNr(vin);
    else if (scriptKnowsNoVin(opts.dispatch))
      // No VIN: send the "leave the VIN alone" marker only to scripts that know it.
      data.FAHRGESTELL_NR = NO_VIN;
    return { ...data, ...(opts.systemData || {}) };
  }

  /**
   * The central coding key (GM/SA/VN_SCHLUESSEL) from the image's ZCS group.
   * Always pass it, or some scripts write a blank key.
   * @param {object|null} cabd - flattened.
   * @param {ArrayLike<number>} image
   * @returns {Record<string, string>} {} without a single 20-byte ZCS group.
   */
  function zcsKeyOf(cabd, image) {
    const groups = ((cabd && cabd.groups) || []).filter(
      (g) => String(g.name).toUpperCase() === 'ZCS'
    );
    if (groups.length !== 1) return {};
    const start = groups[0].start | 0;
    if ((groups[0].length | 0) !== 20 || !image || start + 20 > image.length)
      return {};
    const hex = (from, n) =>
      Array.from({ length: n }, (_, i) =>
        (image[start + from + i] & 0xff)
          .toString(16)
          .toUpperCase()
          .padStart(2, '0')
      ).join('');
    const check = (at) => String.fromCharCode(image[start + at] & 0xff);
    return {
      GM_SCHLUESSEL: hex(0, 4) + check(4),
      SA_SCHLUESSEL: hex(5, 8) + check(13),
      VN_SCHLUESSEL: hex(14, 5) + check(19),
    };
  }

  /**
   * Write through the coding script, then prove by re-read.
   * @param {string} sgbd
   * @param {number[]} want - the full image.
   * @param {WriteContext} baseCtx - writes off.
   * @param {WriteOptions} opts
   * @returns {Promise<WriteResult>}
   * @throws {Error} a refusal before anything is sent; ERROR_VERIFY when the
   *   script fails or the re-read differs.
   */
  async function writeViaDispatch(sgbd, want, baseCtx, opts) {
    // `want` and `base` are already in the flat layout.
    const cabd = flattenBlocked(opts.cabd);
    if (!cabd || !Array.isArray(cabd.fields) || !cabd.fields.length) {
      throw new Error(
        'coding write refused: the dispatcher needs the coding description ' +
          'of the module (its functions and their addresses) to select from'
      );
    }
    if (
      cabd.blockStride &&
      !blockOnTheWire(
        baseCtx.code,
        baseCtx.tables,
        baseCtx.Best2Vm,
        codingBlocks(opts.cabd)
      )
    ) {
      throw new Error(
        `coding write refused: ${sgbd} numbers its coding blocks, but its ` +
          'own read and write jobs cannot tell them all apart on the wire'
      );
    }
    // A script that writes the VIN needs one before anything is sent.
    if (
      !systemDataFor(opts).FAHRGESTELL_NR &&
      scriptAsks(opts.dispatch, 'FAHRGESTELL_NR')
    ) {
      throw new Error(
        `coding write refused: ${sgbd}'s coding script writes the car's VIN ` +
          'into the module, and no VIN is known. Enter it or read it from ' +
          'the car (VIN/ZCS/FA) first.'
      );
    }
    // Refuse now if the script will need data we lack, rather than stop mid-write.
    const D = root.codingDispatch || {};
    if (typeof D.scriptCalls === 'function') {
      const calls = D.scriptCalls(opts.dispatch);
      if (calls.includes('CDHGetFaElement')) {
        const fa = String(opts.fa || '').trim();
        if (!fa) {
          throw new Error(
            `coding write refused: ${sgbd}'s coding script reads the car's ` +
              'vehicle order (FA), and none was read. Read the car (VIN/ZCS/FA) first.'
          );
        }
        const lacking = [
          ...new Set(D.scriptCallArgs(opts.dispatch, 'CDHGetFaElement', 3)),
        ].filter((m) => m && !faHasElement(fa, m));
        if (lacking.length) {
          throw new Error(
            `coding write refused: ${sgbd}'s coding script writes the car's ` +
              `${lacking.map(faMarkName).join(' and ')} from its vehicle order, ` +
              'and the order read from the car has none'
          );
        }
      }
      if (calls.includes('CDHGetInfo')) {
        const sys = systemDataFor(opts);
        const lacking = [
          ...new Set(D.scriptCallArgs(opts.dispatch, 'CDHGetInfo', 5)),
        ].filter((k) => !sys[String(k).toUpperCase()]);
        if (lacking.length) {
          throw new Error(
            `coding write refused: ${sgbd}'s coding script asks for the ` +
              `module's ${lacking.join(', ')}, which this app does not read`
          );
        }
      }
    }
    const org = opts.dataOrg || opts.dispatch.dataOrg || {};
    const wb = org.wortBreite === 2 ? 2 : 1;
    const dataOrg = {
      wortBreite: wb,
      byteFolge: org.byteFolge === 1 ? 1 : 0,
      adrMode: 0,
    };
    if (want.length % wb) {
      throw new Error(
        `coding write refused: a ${want.length}-byte image for a module that stores ${wb}-byte words`
      );
    }
    const coded = codedAddrs(cabd, want.length);
    const kinds = (cabd.groups || []).filter((g) => g.kind);
    const isCoded = new Uint8Array(want.length);
    for (const a of coded) isCoded[a] = 1;
    // Only ZCS_SCHREIBEN and ZCS_LOESCHEN may edit the central coding key.
    const zcsJob = /^ZCS_(SCHREIBEN|LOESCHEN)$/i.test(
      String(opts.jobname || '')
    );
    if (zcsJob) {
      const g = (cabd.groups || []).find(
        (x) => String(x.name).toUpperCase() === 'ZCS'
      );
      if (!g) {
        throw new Error(
          'coding write refused: this coding description has no ZCS block'
        );
      }
      for (let a = g.start | 0; a < (g.start | 0) + (g.length | 0); a++)
        if (a < isCoded.length) {
          if (!isCoded[a]) coded.push(a);
          isCoded[a] = 1;
        }
    }

    // Edits are where `want` differs from the base, or else from the module.
    const base = opts.base ? toBytes(opts.base) : null;
    if (base && base.length !== want.length) {
      throw new Error(
        `coding write refused: the base image is ${base.length} bytes, the wanted one ${want.length}`
      );
    }

    const ctxFor = foreignJobs(sgbd, opts);
    /** @type {CdhRunJob} */
    const runJob = async (jobSgbd, job, argText, o) => {
      const ctx = await ctxFor(
        { ...baseCtx, allowWrites: !!(o && o.allowWrites) },
        jobSgbd
      );
      return runJobOverBus(ctx, jobSgbd || sgbd, job, argText);
    };
    const common = {
      sgbd,
      cabd,
      dataOrg,
      confirmed: true,
      runJob,
      fa: opts.fa || undefined,
    };

    /**
     * Read byte addresses through the script.
     * @param {number[]} addrs
     * @param {string} what - for the message.
     * @param {(msg: string) => Error} fail
     * @returns {Promise<number[]>} the image, filled at those addresses.
     */
    const readBack = async (addrs, what, fail) => {
      const r = await root.runCodingDispatch(opts.dispatch, {
        ...common,
        mode: 'read',
        jobname: READ_JOBNAME,
        netto: new Array(want.length).fill(0),
        readAddrs: addrs,
      });
      if (!r.ok) {
        throw fail(
          `the module could not be read ${what} (${r.info || `error ${r.err}, return ${r.ret}`})`
        );
      }
      const got = new Set(r.read);
      const missed = addrs.filter((a) => !got.has(a));
      if (missed.length) {
        throw fail(
          `the read ${what} left ${missed.length} of ${addrs.length} bytes unanswered`
        );
      }
      return r.netto;
    };
    const refuse = (msg) => new Error(`coding write refused: ${msg}`);

    let edits;
    if (base) {
      edits = [];
      for (let a = 0; a < want.length; a++)
        if (want[a] !== base[a]) edits.push(a);
    } else {
      const now = await readBack(coded, 'to find what changes', refuse);
      edits = coded.filter((a) => now[a] !== want[a]);
      if (edits.length > MAX_UNBASED_EDITS) {
        throw refuse(
          `${edits.length} bytes differ from the module; that is not an edit ` +
            '(a wrong coding index or image?)'
        );
      }
    }
    const stray = edits.filter((a) => !isCoded[a]);
    if (stray.length) {
      throw refuse(
        `an edit at 0x${stray[0].toString(16)} is outside what the coding description covers`
      );
    }
    if (!edits.length) {
      return {
        ok: true,
        before: null,
        after: null,
        strategy: 'dispatch',
        log: [],
        note: 'netto already matches; no write transmitted',
      };
    }
    // Edit only whole words of coding blocks, never manufacturer or reserved data.
    if (kinds.length) {
      const codingData = new Uint8Array(want.length);
      for (const g of kinds) {
        if (g.kind !== 'coding') continue;
        const end = (g.start | 0) + Math.max(0, g.length | 0);
        for (let a = Math.max(0, g.start | 0); a < end && a < want.length; a++)
          codingData[a] = 1;
      }
      const outside = edits.find((a) => {
        const w = a - (a % wb);
        for (let k = 0; k < wb; k++) if (!codingData[w + k]) return true;
        return false;
      });
      if (outside != null) {
        const block = kinds.find(
          (g) => outside >= g.start && outside < g.start + g.length
        );
        throw refuse(
          `the edit at 0x${outside.toString(16)} is not coding data` +
            (block && block.kind !== 'coding'
              ? ` (it is in the ${block.kind} block ${block.name})`
              : ' (no coding block holds its whole word)')
        );
      }
    }

    // Send every whole word of the coding region that a function or unused-bit
    // row owns; leave the rest (VIN, key, odometer) untouched.
    const cover = factoryCoverage(cabd, want.length);
    const inRegion = new Uint8Array(want.length);
    if (kinds.length) {
      for (const g of kinds) {
        if (g.kind !== 'coding') continue;
        const end = (g.start | 0) + Math.max(0, g.length | 0);
        for (let a = Math.max(0, g.start | 0); a < end && a < want.length; a++)
          inRegion[a] = 1;
      }
    } else {
      for (const a of coded) inRegion[a] = 1;
    }
    const zcsGroup = zcsJob
      ? (cabd.groups || []).find((x) => String(x.name).toUpperCase() === 'ZCS')
      : null;
    const owned = (a) =>
      !cover ||
      cover.mask[a] !== 0 ||
      (zcsGroup && a >= zcsGroup.start && a < zcsGroup.start + zcsGroup.length);
    const region = [];
    for (let w = 0; w + wb <= want.length; w += wb) {
      let whole = true;
      let any = false;
      for (let k = 0; k < wb; k++) {
        if (!inRegion[w + k]) whole = false;
        if (owned(w + k)) any = true;
      }
      if (whole && any) for (let k = 0; k < wb; k++) region.push(w + k);
    }
    const regionSet = new Set(region);
    const lost = edits.find((a) => !regionSet.has(a));
    if (lost != null) {
      throw refuse(
        `the edit at 0x${lost.toString(16)} is not in a whole word of the coding region`
      );
    }

    const stage = (text) => {
      if (typeof opts.onStage === 'function') opts.onStage(text);
    };

    stage('Reading the module');
    const before = await readBack(region, 'before the write', refuse);

    // Write what was just read with the edits laid on.
    const image = want.slice();
    for (const a of region) image[a] = before[a];
    for (const a of edits) image[a] = want[a];
    // Unused bits get the description's fill value.
    if (cover)
      for (const a of region)
        if (cover.fillMask[a])
          image[a] = (image[a] & ~cover.fillMask[a]) | cover.fillBits[a];
    stage('Writing: do not disconnect or switch the ignition off');
    const result = await root.runCodingDispatch(opts.dispatch, {
      ...common,
      mode: 'write',
      jobname: opts.jobname || DEFAULT_JOBNAME,
      netto: image,
      changed: region,
      held: before,
      // The module's own key, overridden by the caller's values.
      systemData: { ...zcsKeyOf(cabd, image), ...systemDataFor(opts) },
      sget: opts.sget,
    });
    const sent = new Set(result.written);
    const unsent = edits.filter((a) => !sent.has(a));
    if (!result.ok) {
      const tried = result.writesTried | 0;
      throw errVerify(
        `the coding run failed (${result.info || `error ${result.err}, return ${result.ret}`})` +
          (tried
            ? `; ${tried} write telegram${tried === 1 ? '' : 's'} had gone out` +
              ` (${sent.size} bytes confirmed), so the module may hold part of ` +
              'the new coding: read it again and run the coding again. What it ' +
              'held before is saved in this browser, but nothing here writes ' +
              'a saved coding back'
            : '; nothing was written')
      );
    }
    if (unsent.length) {
      // The script switched the function off, or sent no write job.
      throw errVerify(
        `the coding run ended without sending ${unsent.length} of ${edits.length} edited bytes ` +
          `(first at 0x${unsent[0].toString(16)})`
      );
    }

    // Edited bytes must read back as written; other changes are only reported.
    const carried = result.written;
    stage('Written. Reading it back to verify');
    const after = await readBack(carried, 'back after the write', errVerify);
    const edited = new Set(edits);
    const wrong = carried.filter((a) => edited.has(a) && after[a] !== image[a]);
    if (wrong.length) {
      const a = wrong[0];
      throw errVerify(
        `re-read does not match at ${wrong.length} edited bytes (first at 0x${a.toString(16)}: ` +
          `wrote ${toHex([image[a]])}, read back ${toHex([after[a]])})`
      );
    }
    const moved = carried.filter(
      (a) => !edited.has(a) && after[a] !== image[a]
    );
    return {
      ok: true,
      before: carried.map((a) => before[a] ?? null),
      after: carried.map((a) => after[a]),
      addrs: carried,
      edited: edits,
      moved,
      strategy: 'dispatch',
      log: result.log,
      ...(moved.length
        ? {
            note: `${moved.length} bytes outside the edit read back differently than written (first at 0x${moved[0].toString(16)}): the module changed them itself`,
          }
        : {}),
    };
  }

  const api = {
    codingWriteStrategy,
    writeCoding,
    readCoding,
    saveCodingBackup,
    listCodingBackups,
    writeSteps,
    readJobFor,
    _toBytes: toBytes,
    _toHex: toHex,
    _bytesToArgString: bytesToArgString,
    _extractNetto: extractNetto,
    _systemDataFor: systemDataFor,
    _zcsKeyOf: zcsKeyOf,
    _runJobOverBus: runJobOverBus,
    runCodingReadJob,
    blockOnTheWire,
    codingBlocks,
    flattenBlocked,
    flatRule,
    factoryCoverage,
    BLOCK_STRIDE,
  };

  if (typeof root !== 'undefined') {
    root.codingWriteStrategy = codingWriteStrategy;
    root.writeCoding = writeCoding;
    root.readCoding = readCoding;
    root.runCodingReadJob = runCodingReadJob;
    root.codingWrite = api;
    root.codingFlatRule = flatRule;
    root.codingBlockOnTheWire = blockOnTheWire;
    root.codingBlocks = codingBlocks;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
