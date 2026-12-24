/**
 * @file Static scans over a proc's tokens (jump index, state-segment jump
 * fixes, keypress flags, ...), cached per proc.
 */

/**
 * One decoded token of a proc; fields depend on `op`.
 * @typedef {object} IpoToken
 * @property {string} op - frame | const | var | store | call | jump | ...
 * @property {number} [at] - byte offset in the .IPO
 * @property {string} [t] - const type: 's', 'i', 'd' or 'b'
 * @property {*} [v]
 * @property {number} [sc] - scope (absent = GLOBAL)
 * @property {number} [n] - slot, id or builtin number
 * @property {boolean} [ref] - store through a by-reference parameter
 * @property {number} [kind] - procref kind (IPO_REF_*)
 * @property {string} [name] - operator or builtin name
 * @property {number} [to] - jump target byte offset
 * @property {number} [nr] - F-key number
 * @property {string} [label]
 * @property {string} [keys] - a line's component keys
 */

/** Cached scans, by proc token array. */
const IPO_TAPE_SCANS = new WeakMap();

/** Tokens that push one value. */
const IPO_PUSHES = new Set(['const', 'var', 'procref']);

/** Tokens that end a statement by popping one value. */
const IPO_POPS_ONE = new Set(['store', 'jz']);

/**
 * Run a scan once per proc and cache it; callers must not change the result.
 * @template T
 * @param {IpoToken[]} toks
 * @param {string} name
 * @param {(toks: IpoToken[]) => T} scan
 * @returns {T}
 */
function ipoTapeScan(toks, name, scan) {
  let scans = IPO_TAPE_SCANS.get(toks);
  if (!scans) {
    scans = {};
    IPO_TAPE_SCANS.set(toks, scans);
  }
  if (!(name in scans)) scans[name] = scan(toks);
  return scans[name];
}

/**
 * Byte offset -> token index, for resolving jumps.
 * @param {IpoToken[]} toks
 * @returns {Map<number, number>}
 */
function ipoByteIndex(toks) {
  return ipoTapeScan(toks, 'byteIndex', () => {
    const index = new Map();
    for (let i = 0; i < toks.length; i++) {
      if (toks[i].at != null) index.set(toks[i].at, i);
    }
    return index;
  });
}

/**
 * Where a proc's decoded tokens end: the first `unk` token.
 * @param {IpoToken[]} toks
 * @returns {number}
 */
function ipoProcEnd(toks) {
  return ipoTapeScan(toks, 'procEnd', () => {
    for (let j = 0; j < toks.length; j++) {
      if (toks[j].op === 'unk') return j;
    }
    return toks.length;
  });
}

/**
 * Corrected jump targets inside state segments, which the decoder counts from
 * the wrong block. Live runs only.
 * @param {IpoToken[]} toks
 * @returns {Map<number, number>} jump token index -> target byte offset
 */
function ipoSegRemap(toks) {
  return ipoTapeScan(toks, 'segRemap', () => {
    const remap = new Map();
    if (!toks.length || toks[0].at == null) return remap;
    const at = (i) => toks[i].at;
    let walker = at(0) + 4; // dword 0 of the proc's own block
    let seg = walker;
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t.op === 'ITEM' || t.op === 'LINE') {
        const nxt = i + 1 < toks.length ? at(i + 1) : at(i) + 4;
        walker = nxt;
        seg = nxt;
      } else if (t.op === 'state') {
        let j = i + 1;
        if (j < toks.length && toks[j].op === 'jump') j += 1; // exit edge
        seg = j < toks.length ? at(j) : at(i);
      } else if (t.to != null) {
        const u16 = t.to - walker;
        if (u16 >= 0 && u16 % 4 === 0 && seg !== walker) {
          remap.set(i, seg + u16);
        }
      }
    }
    return remap;
  });
}

/**
 * The `var` tokens passed to a structure builtin, which a live run passes by
 * reference.
 * @param {IpoToken[]} toks
 * @returns {Set<number>} token indices
 */
function ipoStructReadArgs(toks) {
  return ipoTapeScan(toks, 'structReadArgs', () => {
    const args = new Set();
    const fns = typeof IPO_STRUCT_FNS !== 'undefined' ? IPO_STRUCT_FNS : null;
    if (!fns) return args;
    for (let i = 0; i < toks.length; i++) {
      if (toks[i].op !== 'var') continue;
      for (let j = i + 1; j < toks.length; j++) {
        const op = toks[j].op;
        if (op === 'var' || op === 'const' || op === 'procref') continue;
        if (op === 'call' && fns.has(toks[j].name)) args.add(i);
        break;
      }
    }
    return args;
  });
}

/**
 * Where each builtin takes a reference to write its answer through.
 * @type {Record<string, number[]>} builtin name -> argument positions
 */
const IPO_BUILTIN_OUT_ARGS = {
  INPAapiResultText: [0],
  INPAapiResultInt: [0],
  INPAapiResultAnalog: [0],
  INPAapiResultDigital: [0],
  INPAapiResultSets: [0],
  INP1apiResultText: [0, 1],
  INP1apiResultInt: [0, 1],
  INP1apiResultSets: [0, 1],
  INP1apiResultBinary: [0],
  builtin_74: [0, 1],
  INP1apiErrorCode: [0],
  INP1apiErrorText: [0],
  GetBinaryDataString: [0, 1],
  StrArrayCreate: [0, 1],
  StrArrayRead: [2],
  builtin_90: [1],
  strlen: [0],
  midstr: [0],
  inttostring: [1],
  realtostring: [2],
  formatnum: [1],
  stringtoreal: [1],
  builtin_21: [1],
  builtin_22: [1, 2, 3, 4],
  builtin_23: [0],
  builtin_26: [1],
  bytetoint: [1],
  inttolong: [1],
  longtoreal: [1],
  getdate: [0],
  gettime: [0],
  getinputstate: [0],
  fileread: [0, 1],
  printfile: [0],
  builtin_15: [2],
  builtin_16: [2],
  builtin_0a: [1],
};

/**
 * The tokens that are each a whole argument of the call at `i`.
 * @param {IpoToken[]} toks
 * @param {number} i - index of a `call` or `calluser` token
 * @returns {number[]|null} token index per argument (-1 for an expression),
 *   or null when the arguments cannot be told apart
 */
function ipoCallArgTokens(toks, i) {
  let j = i - 1;
  while (j >= 0 && toks[j].op !== 'frame') j--;
  if (j < 0) return null;
  const args = [];
  for (let k = j + 1; k < i; k++) {
    const op = toks[k].op;
    if (op === 'var' || op === 'const' || op === 'procref') {
      args.push(k);
    } else if (op === 'binop') {
      if (toks[k].name !== 'neg' && toks[k].name !== 'not') args.pop();
      args.pop();
      args.push(-1);
    } else {
      return null;
    }
  }
  return args;
}

/**
 * The `var` tokens that hand a by-reference parameter on to a callee that
 * writes through it. A live run passes these by reference.
 * @param {IpoToken[]} toks
 * @param {(funcId: number) => Set<number>|null} refParams - a user function's
 *   by-reference parameter positions
 * @returns {Set<number>} token indices
 */
function ipoForwardedRefArgs(toks, refParams) {
  return ipoTapeScan(toks, 'forwardedRefArgs', () => {
    const out = new Set();
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t.op !== 'call' && t.op !== 'calluser') continue;
      const positions =
        t.op === 'call'
          ? IPO_BUILTIN_OUT_ARGS[t.name || ipoBuiltinName(t)]
          : refParams(t.n);
      if (!positions) continue;
      const args = ipoCallArgTokens(toks, i);
      if (!args) continue;
      for (const pos of positions) {
        const a = pos < args.length && args[pos] >= 0 ? toks[args[pos]] : null;
        if (a && a.op === 'var' && !a.ref && ipoScope(a) !== GLOBAL)
          out.add(args[pos]);
      }
    }
    return out;
  });
}

/**
 * The global flags an item body gates its action on: a global compared with
 * a constant before the body stores it. Pressing the key sets them.
 * @param {IpoToken[]} toks
 * @param {number} start - first token index of the body
 * @param {number} end - exclusive
 * @param {{numericOnly?: boolean}} [opts] - numericOnly: skip flags compared with text
 * @returns {Set<number>} the flags' global slot numbers
 */
function keypressGuards(toks, start, end, opts = {}) {
  const guards = new Set(),
    stored = new Set();
  const lim = Math.min(end, toks.length);
  for (let k = start; k < lim; k++) {
    const t = toks[k],
      op = t.op;
    if (op === 'store' && ipoScope(t) === GLOBAL) {
      stored.add(t.n);
    }
    if (op === 'var' && ipoScope(t) === GLOBAL && !stored.has(t.n)) {
      const b = k + 1 < end ? toks[k + 1] : {};
      const c = k + 2 < end ? toks[k + 2] : {};
      if (
        opts.numericOnly &&
        b.op === 'const' &&
        b.t === 's' &&
        !/^-?\d+$/.test(String(b.v).trim())
      )
        continue;
      if (b.op === 'const' && c.op === 'binop' && c.name === 'eq') {
        let gated = false;
        for (let j = k + 3; j < Math.min(k + 6, end); j++) {
          if (toks[j].op === 'jfalse') {
            gated = true;
            break;
          }
        }
        if (gated) guards.add(t.n);
      }
    }
  }
  return guards;
}

/**
 * The confirmation box a state machine shows in quit mode
 * (`if (slotN == 1) messagebox(title, prefix + ...)`).
 * @param {IpoToken[]} toks
 * @returns {{slot: number, title: string, prefix: string}|null}
 */
function scanQuitBox(toks) {
  if (!Array.isArray(toks)) return null;
  for (let i = 0; i + 4 < toks.length; i++) {
    const a = toks[i],
      b = toks[i + 1],
      c = toks[i + 2];
    if (a.op !== 'var' || b.op !== 'const' || b.v !== 1) continue;
    if (c.op !== 'binop' || c.name !== 'eq') continue;
    for (let j = i + 3; j < Math.min(i + 14, toks.length); j++) {
      const t = toks[j];
      if (t.op === 'call' && t.name === 'messagebox') {
        const strs = [];
        for (let k = i + 3; k < j; k++) {
          if (toks[k].op === 'const' && toks[k].t === 's') strs.push(toks[k].v);
        }
        if (strs.length >= 2) {
          return { slot: a.n, title: strs[0], prefix: strs[1] };
        }
        break;
      }
      if (t.op === 'state' || t.op === 'jump') break;
    }
  }
  return null;
}

/**
 * The locals a proc declares with a start value: each is a constant left on
 * the stack at proc entry, in declaration order with the unset ones.
 * @param {IpoToken[]} toks
 * @returns {{at: number, t: IpoToken}[]} `at` counts from the first local
 */
function ipoInitLocals(toks) {
  return ipoTapeScan(toks, 'initLocals', () => {
    let i = toks.length && toks[0].op === 'block' ? 1 : 0;
    const lead = [];
    for (; i < toks.length; i++) {
      if (toks[i].op !== 'decl' && toks[i].op !== 'const') break;
      lead.push(toks[i]);
    }
    // the first statement takes the constants it needs off the end
    let depth = 0;
    let taken = 0;
    for (; i < toks.length; i++) {
      const t = toks[i];
      const unary = t.name === 'neg' || t.name === 'not';
      const pops =
        t.op === 'binop' ? (unary ? 1 : 2) : IPO_POPS_ONE.has(t.op) ? 1 : 0;
      if (!pops && !IPO_PUSHES.has(t.op)) break;
      if (depth < pops) {
        taken += pops - depth;
        depth = 0;
      } else depth -= pops;
      if (t.op !== 'binop') {
        if (pops) break;
        depth += 1;
      } else depth += 1;
    }
    const out = [];
    const kept = lead.length - Math.min(taken, lead.length);
    for (let k = 0; k < kept; k++)
      if (lead[k].op === 'const') out.push({ at: k, t: lead[k] });
    return out;
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ipoInitLocals,
    ipoByteIndex,
    ipoProcEnd,
    ipoSegRemap,
    ipoStructReadArgs,
    ipoCallArgTokens,
    ipoForwardedRefArgs,
    keypressGuards,
    scanQuitBox,
  };
}
