/**
 * @file The IPO VM: runs a decoded .IPO proc.
 * - Offline (run, runItem): stops at the first state; keep identical to ipo_vm.py.
 * - Live (stepStart*, resume): pauses for jobs, prompts and picks.
 * The public API is
 * exported at the end; this file loads last in core/ipovm/.
 */

/** Step budget per run. */
const IPO_DEFAULT_BUDGET = 200000;

/** Most reference hops _refTarget follows. */
const IPO_REF_MAX_HOPS = 8;

/** How many tokens before a result call _harvestReads looks for its key. */
const IPO_HARVEST_LOOKBACK = 10;

/**
 * An unwritten local in a live compare: '' beside a string, else 0.
 * @param {IpoValue} other - the other operand
 * @returns {IpoValue}
 */
function ipoSlotDefault(other) {
  return isPlainStr(other) || isBound(other) ? '' : 0;
}

/**
 * A run in progress.
 * @typedef {object} IpoRun
 * @property {IpoToken[]} toks
 * @property {Map<number, IpoValue>} frame
 * @property {number} i - next token index
 * @property {IpoValue[]} stack
 * @property {Map<number, number>} index - byte offset -> token index
 * @property {number} end
 * @property {Map<number, number>|null} remap - corrected jump targets (live)
 * @property {boolean} offline
 * @property {IpoItem|null} [curItem]
 * @property {IpoCallRecord[]} [callers] - live call stack
 * @property {string|null} [pending] - action kind it is paused on
 * @property {IpoValue[]|null} [pendingStack] - the paused call's arguments
 */

/**
 * A live caller, saved while its callee runs.
 * @typedef {object} IpoCallRecord
 * @property {IpoToken[]} toks
 * @property {number} i - the calluser token's index
 * @property {number} end
 * @property {Map<number, number>} index
 * @property {Map<number, number>|null} remap
 * @property {Map<number, IpoValue>} frame
 * @property {string|null} inKey - result key passed in
 * @property {IpoRef[]} outs - out-refs the callee may leave unfilled
 */

/**
 * The picker's answer: a bare component string or {ort, ein}.
 * @typedef {string|{ort?: string, ein?: number}} IpoPick
 */

/** Runs a decoded script. */
class IpoVm {
  /**
   * @param {{procs?: Record<string, IpoToken[]>, byid?: Record<string, string>, pool?: *[]}} exec
   * @param {object} [opts]
   * @param {IpoHost} [opts.host] - default OkHost
   * @param {boolean} [opts.wireJobs] - live: pause on every job
   * @param {(text: string) => void} [opts.onText] - sees every printed string
   * @param {number} [opts.budget] - step budget per run
   */
  constructor(exec, opts = {}) {
    this.procs = exec.procs || {};
    this.byidRaw = exec.byid || {};
    this.pool = exec.pool || [];
    /** @type {IpoHost} */
    this.host = opts.host || new OkHost();
    this.wireJobs = !!opts.wireJobs;
    this.onText = typeof opts.onText === 'function' ? opts.onText : null;
    this.budget = opts.budget || IPO_DEFAULT_BUDGET;

    /** @type {Map<number, IpoValue>} global slot -> value */
    this.globals = new Map();
    /** @type {Emissions} */
    this.out = new Emissions();
    this.steps = 0;
    /** @type {Set<string>} state machines already run offline */
    this.entered = new Set();
    /** @type {Map<string, string>} "sc:n" -> result key */
    this.binds = new Map();
    /** @type {Map<string, string[]>} */
    this.files = new Map();
    /** @type {{path: string, mode: string, line: number}|null} */
    this.fh = null;
    /** @type {Map<number, Map<number, string>>} StrArray handle -> entries */
    this.strArrays = new Map();
    this._arrN = 0;
    /** @type {Map<number, IpoValue>|null} */
    this.frame = null;
    /** @type {IpoItem|null} */
    this._itemTarget = null;
    /** @type {boolean} an input dialog ran */
    this.inputFed = false;
    /** @type {IpoRun|null} */
    this._susp = null;
    /** @type {string|null} picked component */
    this._pickInput = null;
    /** @type {number|null} for getinputstate */
    this._driveInput = null;
    /** @type {Map<number, IpoStructure>|null} */
    this.structs = null;
    /** @type {number|null} */
    this._structMode = null;
    /** @type {Map<number, number>|null} timer deadlines */
    this.timers = null;
    /** @type {object|null} */
    this._lastJobSets = null;
    /** @type {string|null} binary result key awaiting use */
    this._pendingBinary = null;
    /** @type {number|null} */
    this._pendingBinarySet = null;
    /** @type {Map<string, Set<number>>} by-reference parameters per function */
    this._refParamsMemo = new Map();

    // the highest global slot used, so runItem can preset presence flags
    this._maxglobal = 0;
    for (const toks of Object.values(this.procs)) {
      for (const t of toks) {
        if (
          (t.op === 'var' || t.op === 'store') &&
          ipoScope(t) === GLOBAL &&
          t.n > this._maxglobal
        ) {
          this._maxglobal = t.n;
        }
      }
    }
  }

  /**
   * The name of a proc by type and id.
   * @param {string} type - func | menu | screen | state
   * @param {number} id
   * @returns {string|undefined}
   */
  byid(type, id) {
    return this.byidRaw[`${type}:${id}`];
  }

  /**
   * Resolve a procref on the stack to a proc name.
   * @param {IpoValue} ref
   * @param {string} kindName - proc type
   * @returns {string|null}
   */
  target(ref, kindName) {
    if (isRef(ref)) return this.byid(kindName, refId(ref));
    return null;
  }

  /**
   * The result key bound to a slot.
   * @param {number} sc - scope
   * @param {number} n - slot
   * @returns {string|undefined}
   */
  bindKey(sc, n) {
    return this.binds.get(`${sc}:${n}`);
  }

  /**
   * Bind a slot to a result key.
   * @param {number} sc - scope
   * @param {number} n - slot
   * @param {string} key - result key
   * @returns {void}
   */
  setBind(sc, n, key) {
    this.binds.set(`${sc}:${n}`, key);
  }

  /**
   * Forget a slot's binding.
   * @param {number} sc - scope
   * @param {number} n - slot
   * @returns {void}
   */
  delBind(sc, n) {
    this.binds.delete(`${sc}:${n}`);
  }

  // ---- run ----

  /**
   * Run a proc offline to its end or first yield.
   * @param {string} proc - proc name
   * @param {IpoValue[]} [args] - initial frame slots
   * @returns {Emissions}
   * @throws {IpoError} when the proc does not exist
   */
  run(proc, args) {
    const toks = this.procs[proc];
    if (!toks) throw new IpoError(`no proc ${proc}`);
    const frame = new Map();
    if (args) args.forEach((v, i) => frame.set(i, v));
    try {
      this._exec(toks, this._initLocals(toks, frame));
    } catch (e) {
      if (!(e instanceof Halt)) throw e;
    }
    return this.out;
  }

  /**
   * Run one menu item's body offline as if its key were pressed.
   * @param {IpoToken[]} menuToks
   * @param {number} start - first token of the body
   * @param {number} end
   * @param {IpoItem} item
   * @param {boolean} [presence] - preset unset globals and keypress flags to true
   * @returns {IpoItem}
   */
  runItem(menuToks, start, end, item, presence = true) {
    if (presence) {
      const guards = keypressGuards(menuToks, start, end);
      for (let g = 0; g <= this._maxglobal; g++) {
        if (!this.globals.has(g)) {
          this.globals.set(g, true);
        } else if (guards.has(g)) {
          const cur = this.globals.get(g);
          if (cur === 0 || cur === false || cur == null) {
            this.globals.set(g, true);
          }
        }
      }
    }
    this._itemTarget = item;
    try {
      this._exec(menuToks, this._initLocals(menuToks, new Map()), start, end);
    } catch (e) {
      if (!(e instanceof Halt)) throw e;
    } finally {
      this._itemTarget = null;
    }
    return item;
  }

  /**
   * Run tokens offline in a frame.
   * @param {IpoToken[]} toks
   * @param {Map<number, IpoValue>} frame
   * @param {number} [startAt]
   * @param {number|null} [stopAt] - exclusive
   * @returns {void}
   */
  _exec(toks, frame, startAt = 0, stopAt = null) {
    const prev = this.frame;
    this.frame = frame;
    try {
      return this._execIn(toks, frame, startAt, stopAt);
    } finally {
      this.frame = prev;
    }
  }

  /**
   * The offline loop: runs to the end, a `ret`, or a state.
   * @param {IpoToken[]} toks
   * @param {Map<number, IpoValue>} frame
   * @param {number} [startAt]
   * @param {number|null} [stopAt] - exclusive
   * @returns {void}
   * @throws {Halt} at a yield or when the step budget runs out
   */
  _execIn(toks, frame, startAt = 0, stopAt = null) {
    /** @type {IpoRun} */
    const run = {
      toks,
      frame,
      i: startAt,
      stack: [],
      index: ipoByteIndex(toks),
      end: Math.min(stopAt == null ? toks.length : stopAt, ipoProcEnd(toks)),
      remap: null,
      offline: true,
      curItem: this._itemTarget,
    };
    while (run.i < run.end) {
      this._tick();
      const t = toks[run.i];
      if (t.op === 'state') {
        this.out.states.push(t.name);
        throw new Halt(`yield at ${t.name}`);
      }
      const sig = this._step(run, t);
      if (sig === 'ret') return;
      if (sig !== 'jumped') run.i += 1;
    }
  }

  /**
   * Count a step against the budget.
   * @returns {void}
   * @throws {Halt} when the budget runs out
   */
  _tick() {
    this.steps += 1;
    if (this.steps > this.budget) throw new Halt('step budget');
  }

  /**
   * Run one token other than `state`.
   * @param {IpoRun} run - changed in place
   * @param {IpoToken} t
   * @returns {'ret'|'jumped'|'called'|'stop'|IpoStep|undefined} undefined: go on
   */
  _step(run, t) {
    const op = t.op;
    const stack = run.stack;
    if (op === 'frame') {
      run.stack = [];
    } else if (op === 'const') {
      stack.push(t.t === 'd' ? mkFloat(t.v) : t.v);
    } else if (op === 'var') {
      stack.push(this._readVar(run, t));
    } else if (op === 'procref') {
      stack.push(
        mkRef(t.kind, t.n, t.kind === IPO_REF_LOCAL ? run.frame : null)
      );
    } else if (op === 'store') {
      this._store(run, t, stack.length ? stack.pop() : null);
    } else if (op === 'binop') {
      stack.push(this._binop(run, t, stack));
    } else if (op === 'jfalse' || op === 'jump') {
      if (op === 'jfalse' && truthy(stack.length ? stack.pop() : false))
        return undefined;
      const nxt = this._jumpIndex(run);
      if (run.offline && op === 'jfalse')
        this._harvestReads(run.toks, run.i + 1, nxt);
      if (nxt >= run.end) return 'ret';
      run.i = nxt;
      return 'jumped';
    } else if (op === 'ITEM') {
      if (run.offline) {
        run.curItem = { nr: t.nr, label: t.label };
        this.out.items.push(run.curItem);
        this.inputFed = false;
      }
      run.stack = [];
    } else if (op === 'LINE') {
      this.out.lines.push({ label: t.label, elements: [] });
      run.stack = [];
    } else if (op === 'call') {
      if (run.offline) {
        this._builtin(t, stack, run.curItem);
        run.stack = [];
      } else {
        const sig = ipoDriveBuiltin(this, t, stack);
        run.stack = [];
        if (sig) return sig;
      }
    } else if (op === 'dllcall') {
      // live runs only
      if (!run.offline) {
        const sig = this.wireJobs ? ipoDllCall(this, stack) : null;
        run.stack = [];
        if (sig) return sig;
      }
    } else if (op === 'calluser') {
      if (run.offline) {
        this._callUser(t, stack);
        run.stack = [];
      } else {
        const entered = this._pushCall(run, t, stack);
        run.stack = [];
        if (entered) return 'called';
      }
    } else if (op === 'ret') {
      return 'ret';
    }
    return undefined;
  }

  /**
   * A `var` token's value; a by-reference parameter handed on, or (live)
   * passed to a structure builtin, stays a reference.
   * @param {IpoRun} run
   * @param {IpoToken} t
   * @returns {IpoValue}
   */
  _readVar(run, t) {
    let val = this._read(t, run.frame);
    if (
      this._forwardedRefArgs(run.toks).has(run.i) ||
      (this.wireJobs && ipoStructReadArgs(run.toks).has(run.i))
    ) {
      const raw = this._rawSlot(t, run.frame);
      if (isRef(raw)) val = raw;
    }
    return val == null ? mkSlot(ipoScope(t), t.n) : val;
  }

  /**
   * The `var` tokens of a proc that pass a by-reference parameter on.
   * @param {IpoToken[]} toks
   * @returns {Set<number>} token indices
   */
  _forwardedRefArgs(toks) {
    return ipoForwardedRefArgs(toks, (id) => this._refParams(id));
  }

  /**
   * The parameters a user function takes by reference: those it reads or
   * writes through, or passes on by reference.
   * @param {number} id - the function's `byid` id
   * @returns {Set<number>|null} parameter positions; null for an unknown function
   */
  _refParams(id) {
    const name = this.byid('func', id);
    const toks = name ? this.procs[name] : null;
    if (!toks) return null;
    if (this._refParamsMemo.has(name)) return this._refParamsMemo.get(name);
    const params = new Set();
    for (const t of toks) {
      if ((t.op === 'var' || t.op === 'store') && t.ref) {
        if (ipoScope(t) !== GLOBAL) params.add(t.n);
      }
    }
    // set before the scan below, which may come back here
    this._refParamsMemo.set(name, params);
    for (const i of this._forwardedRefArgs(toks)) params.add(toks[i].n);
    return params;
  }

  /**
   * A `store` token. Offline, a constant stored to a global inside an item is
   * the record index that item selects.
   * @param {IpoRun} run
   * @param {IpoToken} t
   * @param {IpoValue} val
   * @returns {void}
   */
  _store(run, t, val) {
    const sc = ipoScope(t);
    const item = run.curItem;
    if (
      item != null &&
      sc === GLOBAL &&
      !('_sel' in item) &&
      (isPlainInt(val) || isPlainStr(val))
    ) {
      item._sel = [t.n, val];
    }
    this._write(t, run.frame, this._bindPendingBinary(sc, t.n, val));
  }

  /**
   * A `binop` token on the stack's top values.
   * @param {IpoRun} run
   * @param {IpoToken} t
   * @param {IpoValue[]} stack
   * @returns {IpoValue}
   */
  _binop(run, t, stack) {
    const unary = t.name === 'neg' || t.name === 'not';
    let b = stack.length ? stack.pop() : null;
    let a = unary ? null : stack.length ? stack.pop() : null;
    if (IPO_COMPARE_OPS.has(t.name)) {
      if (run.offline) {
        for (const x of [a, b]) {
          if (isBound(x) && x.key) this.out.predicateReads.add(x.key);
        }
      } else if (this.wireJobs) {
        if (isSlot(a)) a = ipoSlotDefault(b);
        if (isSlot(b)) b = ipoSlotDefault(a);
      }
    }
    return binop(t.name, a, b);
  }

  /**
   * Where the jump at run.i lands; `end` when unresolved.
   * @param {IpoRun} run
   * @returns {number} token index
   */
  _jumpIndex(run) {
    const t = run.toks[run.i];
    const ct = run.remap ? run.remap.get(run.i) : undefined;
    if (ct !== undefined && run.index.has(ct)) return run.index.get(ct);
    return run.index.has(t.to) ? run.index.get(t.to) : run.end;
  }

  /**
   * After INPAapiResultBinary, the first string stored takes its key.
   * @param {number} sc
   * @param {number} n
   * @param {IpoValue} val
   * @returns {IpoValue}
   */
  _bindPendingBinary(sc, n, val) {
    const pend = this._pendingBinary;
    if (pend && isPlainStr(val)) {
      val = mkBound(mkSlot(sc, n), val, pend);
      this.setBind(sc, n, pend);
      this._pendingBinary = null;
    }
    return val;
  }

  /**
   * Give a new frame the start values of the proc's locals.
   * @param {IpoToken[]} toks - the proc
   * @param {Map<number, IpoValue>} frame - holding the arguments only
   * @returns {Map<number, IpoValue>} the frame
   */
  _initLocals(toks, frame) {
    const first = frame.size;
    for (const { at, t } of ipoInitLocals(toks))
      frame.set(first + at, t.t === 'd' ? mkFloat(t.v) : t.v);
    return frame;
  }

  /**
   * A call's frame, the result key its arguments carry, and its out-refs.
   * @param {IpoValue[]} stack
   * @returns {{inKey: string|null, outs: IpoRef[], frame: Map<number, IpoValue>}}
   */
  _callArgs(stack) {
    const outs = stack.filter(isRef);
    // an in-out argument's own key counts as carried in
    const held = outs.map((ref) => {
      const { n, map } = this._refTarget(ref, this.frame);
      return map.get(n);
    });
    const inKey = keyed(stack) || keyed(held);
    const frame = new Map();
    stack.forEach((v, i) => frame.set(i, v));
    return { inKey, outs, frame };
  }

  /**
   * Bind the callee's unfilled out-refs to the key its arguments carried.
   * @param {string|null} inKey
   * @param {IpoRef[]} outs
   * @returns {void}
   */
  _carryKeyToOuts(inKey, outs) {
    if (!inKey) return;
    for (const ref of outs) {
      const { dsc, n, map } = this._refTarget(ref, this.frame);
      const cur = map.get(n);
      if (isBound(cur) && cur.key) continue;
      // offline only the key matters; a live run keeps the computed value
      const keep = this.wireJobs && cur != null && cur !== '';
      const val = mkBound(mkSlot(dsc, n), keep ? asStr(cur) : '0', inKey);
      this.setBind(dsc, n, inKey);
      map.set(n, val);
    }
  }

  /**
   * Call a user function offline in a new frame.
   * @param {IpoToken} t
   * @param {IpoValue[]} stack
   * @returns {void}
   */
  _callUser(t, stack) {
    const name = this.byid('func', t.n);
    if (!name || !this.procs[name]) return;
    const { inKey, outs, frame } = this._callArgs(stack);
    this._exec(this.procs[name], this._initLocals(this.procs[name], frame));
    this._carryKeyToOuts(inKey, outs);
  }

  // ---- live ----

  /**
   * Reset the step budget and fetch a proc's tokens.
   * @param {string} name
   * @returns {IpoToken[]}
   * @throws {IpoError} when the proc does not exist
   */
  _beginRun(name) {
    this.steps = 0;
    const toks = this.procs[name];
    if (!toks) throw new IpoError(`no proc ${name}`);
    return toks;
  }

  /**
   * Start a live run of a proc.
   * @param {string} name
   * @returns {IpoStep}
   * @throws {IpoError} when the proc does not exist
   */
  stepStart(name) {
    const toks = this._beginRun(name);
    return this._beginRange(toks, 0, ipoProcEnd(toks));
  }

  /**
   * Press a key: run one item's body live, with its keypress flags set.
   * @param {string} procName - menu proc
   * @param {number} nr - F-key number
   * @returns {IpoStep}
   * @throws {IpoError} when the proc or the item does not exist
   */
  stepStartItem(procName, nr) {
    const toks = this._beginRun(procName);
    const idx = toks.findIndex((t) => t.op === 'ITEM' && t.nr === nr);
    if (idx < 0) throw new IpoError(`no item ${nr} in ${procName}`);
    let end = ipoProcEnd(toks);
    for (let j = idx + 1; j < end; j++) {
      if (toks[j].op === 'ITEM') {
        end = j;
        break;
      }
    }
    for (const g of keypressGuards(toks, idx + 1, end, { numericOnly: true }))
      this.globals.set(g, 1);
    return this._beginRange(toks, idx + 1, end);
  }

  /**
   * Run a slice of a proc live.
   * @param {string} procName
   * @param {number} i0
   * @param {number} end - exclusive
   * @returns {IpoStep}
   * @throws {IpoError} when the proc does not exist
   */
  stepStartRange(procName, i0, end) {
    const toks = this._beginRun(procName);
    return this._beginRange(toks, i0, Math.min(end, ipoProcEnd(toks)));
  }

  /**
   * Start a live run on a token range.
   * @param {IpoToken[]} toks
   * @param {number} i0
   * @param {number} end - exclusive
   * @returns {IpoStep}
   */
  _beginRange(toks, i0, end) {
    this._susp = {
      toks,
      frame: this._initLocals(toks, new Map()),
      i: i0,
      stack: [],
      callers: [],
      index: ipoByteIndex(toks),
      end,
      remap: ipoSegRemap(toks),
      offline: false,
    };
    return this._drive();
  }

  /**
   * Take the picker's answer.
   * @param {IpoPick} value
   * @returns {void}
   */
  _takePick(value) {
    if (typeof value === 'object' && !Array.isArray(value)) {
      this._pickInput = value.ort != null ? value.ort : null;
      this._driveInput = value.ein != null ? value.ein : IPO_INPUT_CONFIRMED;
    } else {
      this._pickInput = value;
      this._driveInput = IPO_INPUT_CONFIRMED;
    }
  }

  /**
   * Store an input dialog's answer through the paused call's out-refs.
   * @param {IpoRun} s - the paused run
   * @param {string|number|Array<string|number>} value - an array fills one ref each
   * @returns {void}
   */
  _storeInputAnswer(s, value) {
    const prevFrame = this.frame;
    this.frame = s.frame;
    const store1 = (ref, v) => {
      if (typeof v === 'string') {
        storeOut(this, [ref], v, null);
        return;
      }
      const n = Math.trunc(Number(v));
      storeOut(this, [ref], Number.isFinite(n) ? n : 0, null);
    };
    const refs = s.pendingStack.filter(isRef);
    if (Array.isArray(value)) {
      refs.forEach((r, k) => {
        if (k < value.length) store1(r, value[k]);
      });
    } else if (refs.length) {
      refs.forEach((r) => store1(r, value));
    }
    this.frame = prevFrame;
  }

  /**
   * Resume a paused run with its answer (a pick, input, file name or job results).
   * @param {*} [value]
   * @returns {IpoStep}
   */
  resume(value) {
    if (!this._susp) return { kind: 'done' };
    const s = this._susp;
    const wasYield = s.pending === 'yield';
    if (wasYield && value != null) {
      this._takePick(value);
    } else if (s.pending === 'input') {
      if (s.pendingStack) {
        this._storeInputAnswer(s, value);
        s.pendingStack = null;
      }
    } else if (s.pending === 'file') {
      if (s.pendingStack) {
        const prevFrame = this.frame;
        this.frame = s.frame;
        try {
          ipoDllFileAnswer(this, s.pendingStack, value);
        } finally {
          this.frame = prevFrame;
        }
        s.pendingStack = null;
      }
    } else if (s.pending === 'toggle' || s.pending === 'pick') {
      // rerun the paused picker builtin with the pick
      if (value != null) {
        this._takePick(value);
        const prevFrame = this.frame;
        this.frame = s.frame;
        try {
          this._builtin(s.toks[s.i], s.pendingStack || [], null);
        } finally {
          this.frame = prevFrame;
          this._pickInput = null; // one pick per call
        }
      }
      s.pendingStack = null;
    } else if (s.pending === 'exit') {
      this._susp = null;
      return { kind: 'done', out: this.out };
    } else if (s.pending === 'job') {
      this._lastJobSets = value || {};
      if (this.host && typeof this.host.feed === 'function') {
        this.host.feed(value);
      }
    }
    s.pending = null;
    s.i += 1; // past the token that paused
    // a resumed state goes on into its body: skip the jump out
    if (wasYield) {
      const jt = s.toks[s.i];
      if (jt && jt.op === 'jump') s.i += 1;
    }
    return this._drive();
  }

  /**
   * The keypress flags the current wait segment tests (Continue/Start keys).
   * @returns {Set<number>}
   */
  pendingGuards() {
    const s = this._susp;
    if (!s) return new Set();
    let end = s.end;
    for (let k = s.i + 1; k < s.end; k++) {
      if (s.toks[k].op === 'state') {
        end = k;
        break;
      }
    }
    return keypressGuards(s.toks, s.i + 1, end);
  }

  /**
   * Press a machine key: set its flag so the wait segment opens.
   * @param {number} n - the flag's global slot
   * @returns {void}
   */
  pressKey(n) {
    this.globals.set(n, 1);
  }

  /**
   * The live loop: runs until it pauses or finishes.
   * @returns {IpoStep}
   * @throws {Halt} when the step budget runs out
   */
  _drive() {
    const s = this._susp;
    const prevFrame = this.frame;
    try {
      for (;;) {
        this.frame = s.frame;
        if (s.i >= s.end) {
          if (s.callers && s.callers.length) {
            this._popCall(s);
            continue;
          }
          break;
        }
        this._tick();
        const t = s.toks[s.i];
        if (t.op === 'state') {
          this.out.states.push(t.name);
          s.pending = 'yield';
          return { kind: 'yield', name: t.name, out: this.out };
        }
        const sig = this._step(s, t);
        if (sig === 'ret') {
          if (s.callers && s.callers.length) {
            this._popCall(s);
            continue;
          }
          break;
        }
        if (sig === 'jumped' || sig === 'called') continue;
        if (sig === 'stop') {
          // `stop` returns from a helper; at top level it skips to the next ITEM/LINE
          if (s.callers && s.callers.length) {
            this._popCall(s);
            continue;
          }
          const nxt = this._segmentEnd(s);
          if (nxt >= s.end) break;
          s.i = nxt;
          continue;
        }
        if (sig && IPO_SUSPEND_KINDS.has(sig.kind)) {
          s.pending = sig.kind;
          if (
            sig.kind === 'input' ||
            sig.kind === 'toggle' ||
            sig.kind === 'pick' ||
            sig.kind === 'file'
          )
            s.pendingStack = sig.stack;
          return sig;
        }
        s.i += 1;
      }
    } finally {
      this.frame = prevFrame;
    }
    this._susp = null;
    return { kind: 'done', out: this.out };
  }

  /**
   * The next ITEM or LINE token, or the run's end.
   * @param {IpoRun} s
   * @returns {number} token index
   */
  _segmentEnd(s) {
    for (let j = s.i + 1; j < s.end; j++) {
      const op = s.toks[j].op;
      if (op === 'ITEM' || op === 'LINE') return j;
    }
    return s.end;
  }

  /**
   * Enter a user function in a live run.
   * @param {IpoRun} s
   * @param {IpoToken} t
   * @param {IpoValue[]} stack
   * @returns {boolean} whether it entered the callee
   */
  _pushCall(s, t, stack) {
    const name = this.byid('func', t.n);
    if (!name || !this.procs[name]) return false;
    const { inKey, outs, frame } = this._callArgs(stack);
    if (!s.callers) s.callers = [];
    s.callers.push({
      toks: s.toks,
      i: s.i,
      end: s.end,
      index: s.index,
      remap: s.remap,
      frame: s.frame,
      inKey,
      outs,
    });
    const toks = this.procs[name];
    s.toks = toks;
    s.i = 0;
    s.end = ipoProcEnd(toks);
    s.index = ipoByteIndex(toks);
    s.remap = ipoSegRemap(toks);
    s.frame = this._initLocals(toks, frame);
    return true;
  }

  /**
   * Return from a live callee to its caller.
   * @param {IpoRun} s
   * @returns {void}
   */
  _popCall(s) {
    const c = s.callers.pop();
    this.frame = c.frame;
    this._carryKeyToOuts(c.inKey, c.outs);
    s.toks = c.toks;
    s.i = c.i + 1;
    s.end = c.end;
    s.index = c.index;
    s.remap = c.remap;
    s.frame = c.frame;
  }

  // ---- reads ----

  /**
   * Record the result keys a skipped branch would read.
   * @param {IpoToken[]} toks
   * @param {number} lo
   * @param {number} hi - exclusive
   * @param {Set<string>} [seen] - callees already visited
   * @returns {void}
   */
  _harvestReads(toks, lo, hi, seen) {
    if (!seen) seen = new Set();
    hi = Math.min(hi, toks.length);
    for (let k = lo; k < hi; k++) {
      const t = toks[k],
        op = t.op;
      if (op === 'calluser') {
        const name = this.byid('func', t.n);
        if (name && this.procs[name] && !seen.has(name)) {
          seen.add(name);
          const body = this.procs[name];
          this._harvestReads(body, 0, body.length, seen);
        }
        continue;
      }
      if (op !== 'call' || !(t.name || '').includes('Result')) continue;
      for (let b = k - 1; b >= Math.max(lo, k - IPO_HARVEST_LOOKBACK); b--) {
        const tb = toks[b];
        const v = tb.op === 'const' ? tb.v : null;
        if (typeof v === 'string' && v) {
          if (!this.out.reads.includes(v)) this.out.reads.push(v);
          break;
        }
      }
    }
  }

  /**
   * A slot's raw content, a reference included.
   * @param {IpoToken} t
   * @param {Map<number, IpoValue>|null} frame
   * @returns {IpoValue}
   */
  _rawSlot(t, frame) {
    if (ipoScope(t) === GLOBAL)
      return this.globals.has(t.n) ? this.globals.get(t.n) : null;
    return frame && frame.has(t.n) ? frame.get(t.n) : null;
  }

  /**
   * A `var` token's value, following a reference.
   * @param {IpoToken} t
   * @param {Map<number, IpoValue>} frame
   * @returns {IpoValue|null}
   */
  _read(t, frame) {
    let v = this._rawSlot(t, frame);
    if (isRef(v)) {
      const tg = this._refTarget(v, frame);
      v = tg.map.has(tg.n) ? tg.map.get(tg.n) : null;
    }
    return v;
  }

  /**
   * Where a reference points, following chained references.
   * @param {IpoRef} ref
   * @param {Map<number, IpoValue>|null} frame
   * @returns {{dsc: number, n: number, map: Map<number, IpoValue>}}
   */
  _refTarget(ref, frame) {
    let cur = ref;
    let map = null,
      dsc = GLOBAL,
      n = 0;
    for (let hops = 0; hops < IPO_REF_MAX_HOPS && isRef(cur); hops++) {
      const owner =
        refKind(cur) === IPO_REF_LOCAL ? refFrame(cur) || frame : null;
      if (owner) {
        dsc = LOCAL;
        map = owner;
      } else {
        dsc = GLOBAL;
        map = this.globals;
      }
      n = refId(cur);
      const next = map.has(n) ? map.get(n) : null;
      if (!isRef(next)) break;
      cur = next;
    }
    return { dsc, n, map: map || this.globals };
  }

  /**
   * A `store` token's write, through an out-parameter when the slot holds one.
   * @param {IpoToken} t
   * @param {Map<number, IpoValue>|null} frame
   * @param {IpoValue} val
   * @returns {void}
   */
  _write(t, frame, val) {
    const sc = ipoScope(t);
    if (t.ref) {
      const src =
        sc !== GLOBAL ? (frame ? frame.get(t.n) : null) : this.globals.get(t.n);
      if (isRef(src)) {
        const { dsc, n, map } = this._refTarget(src, frame);
        const key = isBound(val) && val.key ? val.key : null;
        if (key) this.setBind(dsc, n, key);
        else this.delBind(dsc, n);
        map.set(n, val);
        return;
      }
    }
    if (sc === GLOBAL) this.globals.set(t.n, val);
    else frame.set(t.n, val);
  }

  // ---- builtins ----

  /**
   * Run a `call` token's builtin offline; unknown names are only recorded.
   * @param {IpoToken} t
   * @param {IpoValue[]} stack
   * @param {IpoItem|null} curItem
   * @param {string} [name]
   * @returns {void}
   */
  _builtin(t, stack, curItem, name = ipoBuiltinName(t)) {
    this.out.calls.push(name);
    const fn = BUILTINS[name];
    if (fn) fn(this, stack, curItem);
  }
}

// Browser globals in the app; module.exports for tests.
if (typeof window !== 'undefined') {
  window.IpoVm = IpoVm;
  window.IpoError = IpoError;
  window.OkHost = OkHost;
  window.FeedHost = FeedHost;
  window.scanQuitBox = scanQuitBox;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    IpoVm,
    IpoError,
    OkHost,
    FeedHost,
    scanQuitBox,
    Emissions,
    mkBound,
    mkSlot,
    isBound,
    isSlot,
    binop,
  };
}
