/**
 * @file Coding write by running BMW's own per-CABD coding script (A_<cabd>)
 * on a small token interpreter, with the callbacks in dispatch-host.js.
 * Published as `codingDispatch`; entry point `runCodingDispatch`.
 *
 * - A write needs opts.confirmed from the UI; reads run with writes gated off.
 * - The caller verifies by re-read and keeps the pre-write backup (write.js).
 *
 * Browser global, no imports; also exported for require() so a headless
 * test can drive it.
 */

/**
 * A derived coding script as data/coding-dispatch ships it.
 * @typedef {Object} DispatcherProgram
 * @property {Record<string, DispatchToken[]>} procs - token streams by proc name.
 * @property {Record<string, string>} byid - `type:id` -> name.
 * @property {boolean} coding - required.
 * @property {DataOrg} [dataOrg]
 */

/**
 * One interpreter token.
 * @typedef {Object} DispatchToken
 * @property {string} op
 * @property {number} [at] - byte offset, the target of jumps.
 * @property {unknown} [v] - `const` value.
 * @property {number} [sc] - scope: 0 global, else local.
 * @property {number} [n] - slot / proc / func index.
 * @property {number} [kind] - `procref` kind: 2 = local.
 * @property {string} [name] - operator or call target.
 * @property {number} [to] - jump target.
 */

/**
 * Options for runCodingDispatch.
 * @typedef {Object} DispatchOptions
 * @property {boolean} [confirmed] - required for a write.
 * @property {CdhRunJob} runJob
 * @property {string} [sgbd]
 * @property {ArrayLike<number>} [netto] - the full coding image.
 * @property {CabdLayout} [cabd]
 * @property {Record<string, string>} [systemData]
 * @property {'write'|'read'} [mode]
 * @property {ArrayLike<number>} [changed] - write: addresses it may send.
 * @property {ArrayLike<number>} [held] - write: the image as the module holds it.
 * @property {ArrayLike<number>} [readAddrs] - read: addresses wanted.
 * @property {string} [jobname] - default SG_CODIEREN.
 * @property {DataOrg} [dataOrg] - overrides the program's.
 */

/**
 * What runCodingDispatch returns.
 * @typedef {Object} DispatchResult
 * @property {boolean} ok
 * @property {number} err
 * @property {number} ret
 * @property {WireLogEntry[]} log
 * @property {NettoSlot[]} slots
 * @property {string} info - error text, '' when none.
 * @property {number[]} netto - the image after the run.
 * @property {number[]} written - byte addresses a write carried.
 * @property {number} writesTried - write telegrams started, failed ones included.
 * @property {number[]} read - byte addresses a read filled in.
 */

(function (root) {
  'use strict';

  const Host =
    typeof root !== 'undefined' && root.CodingDispatchHost
      ? root.CodingDispatchHost
      : require('./dispatch-host.js');
  const {
    CdhHost,
    isRef,
    mkRef,
    procrefToSlot,
    truthy,
    asInt,
    asStr,
    OUT_MULTI,
    OUT_FIRST,
    CDH_SIG,
  } = Host;

  /** A runaway script stops after this many steps. */
  const STEP_BUDGET = 200000;

  /** Thrown to end the whole run: the script's `exit`, or an unserved call. */
  class DispatchAbort extends Error {
    /**
     * @param {string} why
     * @param {boolean} unsupported - a host call is not implemented.
     */
    constructor(why, unsupported) {
      super(why);
      this.dispatchAbort = true;
      this.unsupported = !!unsupported;
    }
  }

  /** Error number for an unserved host call. */
  const ERR_UNSUPPORTED_CALL = 9001;

  /**
   * Callbacks the IR knows only by number, under their real names.
   * @type {Record<string, string>}
   */
  const CALL_ALIASES = {
    // (src, dst, srcPos, dstPos, len, ->ret)
    builtin_64: 'CDHBinBufCopy',
    // (src, dst, srcPos, len, ->ret)
    builtin_63: 'CDHBinBufAppend',
    // A PC text file kept across a programming run.
    builtin_21: 'fileopen',
    builtin_22: 'fileclose',
    builtin_23: 'filewrite',
    builtin_65: 'fileread',
  };

  // Library calls; each takes its destination as the first (out) argument.
  /** @type {Record<string, {sig: Array<'in'|'out'>, fn: (this: any, ...a: any[]) => unknown}>} */
  const BUILTINS = {
    strcat: { sig: ['out', 'in', 'in'], fn: (a, b) => asStr(a) + asStr(b) },
    strlen: { sig: ['out', 'in'], fn: (a) => asStr(a).length },
    // midstr(dest, source, start, count), start from 0
    midstr: {
      sig: ['out', 'in', 'in', 'in'],
      fn: (src, start, count) =>
        asStr(src).substr(Math.max(0, asInt(start)), Math.max(0, asInt(count))),
    },
    inttostring: { sig: ['in', 'out'], fn: (n) => String(asInt(n)) },
  };
  /** The jobname that means "code the module". */
  const DEFAULT_JOBNAME = 'SG_CODIEREN';

  /**
   * Every call a script makes, by name, each once.
   * @param {DispatcherProgram} exec
   * @returns {string[]}
   */
  function scriptCalls(exec) {
    const out = new Set();
    for (const ops of Object.values((exec && exec.procs) || {}))
      for (const o of ops || [])
        if (o && o.op === 'call' && o.name)
          out.add(CALL_ALIASES[o.name] || o.name);
    return [...out];
  }

  /**
   * The constant first arguments a script passes to a call, at every call site.
   * @param {DispatcherProgram} exec
   * @param {string} name
   * @param {number} argc
   * @returns {string[]} non-constant arguments left out.
   */
  function scriptCallArgs(exec, name, argc) {
    const out = [];
    for (const ops of Object.values((exec && exec.procs) || {}))
      (ops || []).forEach((o, i) => {
        if (!o || o.op !== 'call' || o.name !== name) return;
        const a = ops[i - argc];
        if (a && a.op === 'const') out.push(String(a.v));
      });
    return out;
  }

  // ---- interpreter ----
  /** Runs the script's tokens, routing calls to the host; unknown opcodes are no-ops. */
  class Interp {
    /**
     * @param {DispatcherProgram} exec
     * @param {CdhHost} host
     */
    constructor(exec, host) {
      /** @type {Record<string, DispatchToken[]>} */
      this.procs = exec.procs || {};
      this.byidRaw = exec.byid || {};
      this.host = host;
      /** @type {Map<number, unknown>} */
      this.globals = new Map();
      this.budget = STEP_BUDGET;
      this.steps = 0;
    }
    /**
     * Look up a name by type and id.
     * @param {string} type - e.g. `func`.
     * @param {number} id
     * @returns {string|undefined}
     */
    byid(type, id) {
      return this.byidRaw[`${type}:${id}`];
    }

    /**
     * Run one proc in a fresh frame.
     * @param {string} proc
     * @returns {Promise<void>}
     * @throws {Error} when the proc is missing or the step budget is hit.
     */
    async run(proc) {
      const toks = this.procs[proc];
      if (!toks) throw new Error(`coding-dispatch: no proc ${proc}`);
      await this._exec(toks, this._locals(toks, new Map()));
    }

    /**
     * Initialise a proc's locals from its leading declarations (`decl`, or
     * `const` with an initial value), closed by the first terminator.
     * @param {DispatchToken[]} toks
     * @param {Map<number, unknown>} frame - holds the parameters.
     * @returns {Map<number, unknown>} the same frame.
     */
    _locals(toks, frame) {
      let i = toks.length && toks[0].op === 'block' ? 1 : 0;
      const header = [];
      for (; i < toks.length; i++) {
        const op = toks[i].op;
        if (op === 'decl' || op === 'const') header.push(toks[i]);
        else if (
          // `const n; neg` is one negative initial value.
          op === 'binop' &&
          toks[i].name === 'neg' &&
          header.length &&
          header[header.length - 1].op === 'const'
        ) {
          const last = header[header.length - 1];
          header[header.length - 1] = { ...last, v: -asInt(last.v) };
        } else break;
      }
      // A header must end in a terminator; otherwise there are no locals.
      if (i >= toks.length || toks[i].op !== 'ret') return frame;
      if (!header.some((t) => t.op === 'decl' || t.op === 'const'))
        return frame;
      let slot = frame.size;
      for (const t of header) {
        if (t.op === 'const') frame.set(slot, t.v);
        slot++;
      }
      return frame;
    }

    /**
     * Read a variable; an unset one yields a slot ref.
     * @param {DispatchToken} t
     * @param {Map<number, unknown>} frame
     * @returns {unknown}
     */
    _read(t, frame) {
      const sc = t.sc == null ? 0 : t.sc;
      const v = sc === 0 ? this.globals.get(t.n) : frame.get(t.n);
      return v == null ? mkRef(sc, t.n) : v;
    }
    /**
     * Write a variable.
     * @param {number} sc - 0 global, else local.
     * @param {number} n
     * @param {Map<number, unknown>} frame
     * @param {unknown} val
     * @returns {void}
     */
    _write(sc, n, frame, val) {
      if (sc === 0) this.globals.set(n, val);
      else frame.set(n, val);
    }
    /**
     * Write through a slot ref; no-op for a non-ref.
     * @param {unknown} ref
     * @param {Map<number, unknown>} frame
     * @param {unknown} val
     * @returns {void}
     */
    _writeRef(ref, frame, val) {
      if (!isRef(ref)) return;
      this._write(ref[1] === 0 ? 0 : ref[1], ref[2], frame, val);
    }

    /**
     * Execute a token stream.
     * @param {DispatchToken[]} toks
     * @param {Map<number, unknown>} frame
     * @param {number} [startAt]
     * @param {number|null} [stopAt] - exclusive.
     * @returns {Promise<void>}
     * @throws {Error} when the step budget is exhausted.
     */
    async _exec(toks, frame, startAt = 0, stopAt = null) {
      const index = new Map();
      for (let i = 0; i < toks.length; i++)
        if (toks[i].at != null) index.set(toks[i].at, i);
      let end = stopAt == null ? toks.length : stopAt;
      for (let j = 0; j < toks.length && j < end; j++) {
        if (toks[j].op === 'unk') {
          end = j;
          break;
        }
      }
      let stack = [];
      let i = startAt;
      while (i < end) {
        if (++this.steps > this.budget)
          throw new Error('coding-dispatch: step budget');
        const t = toks[i];
        const op = t.op;
        if (op === 'frame') {
          stack = [];
        } else if (op === 'const') {
          stack.push(t.v);
        } else if (op === 'var') {
          stack.push(this._read(t, frame));
        } else if (op === 'procref') {
          // A procref is a call's out-parameter slot.
          stack.push(procrefToSlot(t.kind, t.n));
        } else if (op === 'store') {
          const val = stack.length ? stack.pop() : '';
          this._write(t.sc == null ? 0 : t.sc, t.n, frame, val);
        } else if (op === 'binop') {
          if (t.name === 'not') {
            stack.push(truthy(stack.pop()) ? 0 : 1); // the one unary operator
          } else {
            const b = stack.pop(),
              a = stack.pop();
            stack.push(binop(t.name, a, b));
          }
        } else if (op === 'jfalse') {
          const cond = stack.length ? stack.pop() : false;
          if (!truthy(cond)) {
            const nxt = index.has(t.to) ? index.get(t.to) : end;
            if (nxt >= end) return;
            i = nxt;
            continue;
          }
        } else if (op === 'jump') {
          const nxt = index.has(t.to) ? index.get(t.to) : end;
          if (nxt >= end) return;
          i = nxt;
          continue;
        } else if (op === 'call') {
          await this._call(t, stack, frame);
          stack = [];
        } else if (op === 'calluser') {
          await this._callUser(t, stack, frame);
          stack = [];
        } else if (op === 'ret') {
          // Here `ret` only ends a statement; a proc ends at `endproc`.
          stack = [];
        } else if (op === 'endproc') {
          return;
        }
        i += 1;
      }
    }

    /**
     * Call a user proc with the stack as its parameters; by-reference
     * parameters are written back to the caller.
     * @param {DispatchToken} t
     * @param {unknown[]} stack
     * @param {Map<number, unknown>} caller
     * @returns {Promise<void>}
     */
    async _callUser(t, stack, caller) {
      const name = this.byid('func', t.n);
      if (!name || !this.procs[name]) return;
      const frame = new Map();
      const refs = new Map();
      stack.forEach((v, i) => {
        if (isRef(v)) {
          refs.set(i, v);
          const cur = v[1] === 0 ? this.globals.get(v[2]) : caller.get(v[2]);
          if (cur != null) frame.set(i, cur);
        } else frame.set(i, v);
      });
      await this._exec(this.procs[name], this._locals(this.procs[name], frame));
      for (const [i, ref] of refs)
        if (frame.has(i) && !isRef(frame.get(i)))
          this._writeRef(ref, caller, frame.get(i));
    }

    /**
     * Call a library or host callback, routing ins and out-refs by its signature.
     * @param {DispatchToken} t
     * @param {unknown[]} stack
     * @param {Map<number, unknown>} frame
     * @returns {Promise<void>}
     */
    async _call(t, stack, frame) {
      const name = CALL_ALIASES[t.name] || t.name;
      const host = this.host;
      // `exit` ends the whole run, so nothing after a failed job is sent.
      if (name === 'exit') throw new DispatchAbort('exit', false);
      const builtin = BUILTINS[name];
      if (builtin) {
        const bsig = builtin.sig;
        const bargs = stack.slice(-bsig.length);
        const bins = [];
        let dest = null;
        bsig.forEach((dir, k) => {
          if (dir === 'in') bins.push(bargs[k]);
          else dest = bargs[k];
        });
        let value = builtin.fn.apply(this, bins);
        if (value && typeof value.then === 'function') value = await value;
        if (dest != null) this._writeRef(dest, frame, value);
        return;
      }
      const fn = host[name];
      if (typeof fn !== 'function') {
        // Never skip an unserved call: stop the run.
        host.err = ERR_UNSUPPORTED_CALL;
        host.errInfo = `host call ${name} is not supported`;
        throw new DispatchAbort(host.errInfo, true);
      }
      const sig = CDH_SIG[name] || [];
      const args = sig.length ? stack.slice(-sig.length) : [];
      const ins = [];
      const outRefs = [];
      sig.forEach((dir, k) => {
        const a = args[k];
        if (dir === 'in') ins.push(a);
        else outRefs.push(a);
      });
      let result = fn.apply(host, ins);
      if (result && typeof result.then === 'function') result = await result;
      // A callback that could not serve the script ends the run.
      if (host.hostFault) throw new DispatchAbort(host.hostFault, true);
      const multi = OUT_MULTI[name];
      if (multi && result && typeof result === 'object') {
        multi.forEach((key, k) => {
          if (outRefs[k] != null)
            this._writeRef(outRefs[k], frame, result[key]);
        });
      } else if (outRefs.length === 1 || OUT_FIRST.has(name)) {
        if (outRefs[0] != null) this._writeRef(outRefs[0], frame, result);
      }
      // Remaining out-refs are return codes: 0 = success.
      const written = multi
        ? multi.length
        : outRefs.length === 1 || OUT_FIRST.has(name)
          ? 1
          : 0;
      for (let k = written; k < outRefs.length; k++) {
        if (outRefs[k] != null) this._writeRef(outRefs[k], frame, 0);
      }
    }
  }

  // ---- binop ----
  /**
   * A non-numeric string, which makes + concatenate.
   * @param {unknown} x
   * @returns {boolean}
   */
  function isText(x) {
    return typeof x === 'string' && x !== '' && !/^\s*-?\d+\s*$/.test(x);
  }

  /**
   * Evaluate a binary operator.
   * @param {string} name
   * @param {unknown} a
   * @param {unknown} b
   * @returns {number} 0 for an unknown operator.
   */
  function binop(name, a, b) {
    switch (name) {
      case 'add':
        // Two strings, or any non-numeric text, concatenate; otherwise add.
        if (
          (typeof a === 'string' && typeof b === 'string') ||
          isText(a) ||
          isText(b)
        )
          return String(a ?? '') + String(b ?? '');
        return asInt(a) + asInt(b);
      case 'sub':
        return asInt(a) - asInt(b);
      case 'mul':
        return asInt(a) * asInt(b);
      case 'div':
        return asInt(b) ? (asInt(a) / asInt(b)) | 0 : 0;
      case 'eq':
        return eqv(a, b) ? 1 : 0;
      case 'ne':
        return eqv(a, b) ? 0 : 1;
      case 'lt':
        return asInt(a) < asInt(b) ? 1 : 0;
      case 'gt':
        return asInt(a) > asInt(b) ? 1 : 0;
      case 'le':
        return asInt(a) <= asInt(b) ? 1 : 0;
      case 'ge':
        return asInt(a) >= asInt(b) ? 1 : 0;
      case 'and':
        return truthy(a) && truthy(b) ? 1 : 0;
      case 'or':
        return truthy(a) || truthy(b) ? 1 : 0;
      case 'not':
        return truthy(a) ? 0 : 1;
      case 'bitand':
        return asInt(a) & asInt(b);
      case 'bitor':
        return asInt(a) | asInt(b);
      case 'bitxor':
        return asInt(a) ^ asInt(b);
      default:
        return 0;
    }
  }
  /**
   * String compare if either side is a string, else integer compare.
   * @param {unknown} a
   * @param {unknown} b
   * @returns {boolean}
   */
  function eqv(a, b) {
    if (typeof a === 'string' || typeof b === 'string')
      return asStr(a) === asStr(b);
    return asInt(a) === asInt(b);
  }

  // ---- entry point ----
  /**
   * Run a coding script against the bus.
   * @param {DispatcherProgram} exec
   * @param {DispatchOptions} opts
   * @returns {Promise<DispatchResult>}
   * @throws {Error} when unconfirmed, no runJob, not a coding script, or no entry proc.
   */
  async function runCodingDispatch(exec, opts = /** @type {any} */ ({})) {
    // Only a write needs confirmation; a read run has writes gated off.
    if (opts.mode !== 'read' && !opts.confirmed) {
      throw new Error('coding dispatch refused: opts.confirmed must be set');
    }
    if (typeof opts.runJob !== 'function') {
      throw new Error('coding dispatch refused: no runJob provided');
    }
    if (!exec || !exec.coding) {
      throw new Error(
        'coding dispatch refused: not a coding-dispatcher program'
      );
    }
    // Never run a block-addressed description here unless write.js has flattened it.
    const cabd = opts.cabd || null;
    const blocked =
      cabd &&
      !cabd.blockStride &&
      (cabd.typ === 'BLOCK' ||
        (cabd.fields || []).some((f) => (f.block | 0) > 0) ||
        (cabd.groups || []).some((g) => (g.block | 0) > 0));
    if (blocked) {
      throw new Error(
        'coding dispatch refused: this module addresses its coding by block, ' +
          'which the dispatcher path does not do yet'
      );
    }
    const mode = opts.mode === 'read' ? 'read' : 'write';
    // Refuse a write up front if the script makes any call the host can't serve.
    if (mode === 'write') {
      const missing = scriptCalls(exec).filter(
        (n) =>
          n !== 'exit' &&
          !BUILTINS[n] &&
          (typeof CdhHost.prototype[n] !== 'function' || n === 'CDHSetSgName')
      );
      if (missing.length) {
        throw new Error(
          `coding dispatch refused: the coding script calls ${missing.join(', ')}, ` +
            'which a coding run here cannot serve, so nothing is sent'
        );
      }
    }
    const host = new CdhHost({
      sgbd: opts.sgbd,
      netto: opts.netto,
      cabd: cabd || undefined,
      changed: opts.changed,
      held: opts.held,
      readAddrs: opts.readAddrs,
      systemData: opts.systemData,
      sget: opts.sget,
      fa: opts.fa,
      mode,
      runJob: opts.runJob,
    });
    host.allowWrites = mode === 'write';
    // Seed the data org before the script runs; it may override it.
    const org = opts.dataOrg || exec.dataOrg;
    if (org)
      host.CDHSetDataOrg(org.wortBreite, org.byteFolge, org.adrMode || 0);
    const interp = new Interp(exec, host);
    // cabimain routes by JOBNAME.
    const jobname = opts.jobname || DEFAULT_JOBNAME;
    host.CDHSetCabdPar('JOBNAME', jobname);
    host.sys.set('JOBNAME', jobname);
    // The file's own startup proc sets its globals (the error numbers and the
    // module name) and then calls cabimain itself, so start there.
    const entry = interp.procs.__inpa_startup__
      ? '__inpa_startup__'
      : interp.procs.cabimain
        ? 'cabimain'
        : interp.procs.Cod
          ? 'Cod'
          : null;
    if (!entry) throw new Error('coding dispatch: no cabimain/Cod proc');
    let aborted = null;
    try {
      await interp.run(entry);
    } catch (e) {
      if (e && e.dispatchAbort) aborted = e;
      else {
        // Any other error fails the run; the log still shows what was sent.
        aborted = new DispatchAbort(String((e && e.message) || e), true);
        if (!host.err) host.err = -1;
        host.errInfo = `the run stopped: ${aborted.message}`;
      }
    }
    // `exit` alone is not a failure; an error, a non-zero return or an unserved call is.
    const failed =
      host.err !== 0 || host.ret !== 0 || !!(aborted && aborted.unsupported);
    return {
      ok: !failed,
      err: host.err,
      ret: host.ret,
      info: host.errInfo || '',
      log: host.log,
      slots: host.slots,
      netto: Array.from(host.netto),
      written: host.writtenAddrs(),
      writesTried: host.writesTried,
      read: host.readAddrs(),
      // Values the script handed back (keys, VIN, vehicle order).
      pars: Object.fromEntries(host.cabdPar),
    };
  }

  const api = {
    runCodingDispatch,
    CdhHost,
    Interp,
    DispatchAbort,
    ERR_UNSUPPORTED_CALL,
    scriptCalls,
    scriptCallArgs,
    _makeBinBuf: Host.makeBinBuf,
    _bytesToArgString: Host.bytesToArgString,
    _binWriteWord: Host.binWriteWord,
    _binReadWord: Host.binReadWord,
  };
  if (typeof root !== 'undefined') {
    root.runCodingDispatch = runCodingDispatch;
    root.codingDispatch = api;
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
