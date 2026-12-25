/**
 * @file Builtins for diagnostic jobs and results, string arrays, input
 * dialogs, files, timers and state machines.
 */

/* exported bStrArraySize, bViewopen, bCallStatemachine, bReturnStatemachine, bUnavailable */

/** getinputstate's "confirmed" answer. */
const IPO_INPUT_CONFIRMED = 0;

/** What an offline input stores; never sent live. */
const IPO_INPUT_PLACEHOLDER = '0';

/**
 * INPAapiJob(sgbd, job, arg): record the job and run it on the host.
 * @type {IpoBuiltin}
 */
function bJob(vm, stack, item) {
  const strv = (x) => (isPlainStr(x) ? x : isBound(x) ? x.s : null);
  const sgbd = stack.length > 0 ? strv(stack[0]) : null;
  const job = stack.length > 1 ? strv(stack[1]) : null;
  const arg = stack.length > 2 ? strv(stack[2]) : null;
  if (job == null) return;
  /** @type {IpoJobRecord} */
  const rec = { job, sgbd: sgbd == null ? null : sgbd };
  if (arg && !vm.inputFed) rec.arg = arg;
  vm.out.jobs.push(rec);
  if (item && !('job' in item)) {
    item.job = job;
    if (rec.arg) item.jobArg = rec.arg;
  }
  // Start a new line when the job argument changes.
  if (rec.arg) {
    let last = vm.out.lines.length
      ? vm.out.lines[vm.out.lines.length - 1]
      : null;
    const drawn = !!(last && last.elements && last.elements.length);
    if (drawn && last.jobArg != null && last.jobArg !== rec.arg) {
      vm.out.lines.push({ label: null, elements: [] });
      last = vm.out.lines[vm.out.lines.length - 1];
    }
    if (last && !('jobArg' in last)) last.jobArg = rec.arg;
  }
  vm.host.job(sgbd, job, arg, null);
}

/**
 * INPAapiFsMode: the item switches the fault-read mode.
 * @type {IpoBuiltin}
 */
function bFsmode(vm, stack, item) {
  if (item) item.faultRead = true;
}

/**
 * INPAapiCheckJobStatus: no-op.
 * @type {IpoBuiltin}
 */
function bCheckStatus() {}

/** EDIABAS result types (APIFORMAT_*) a format treats specially. */
const IPO_API_REAL = 8;

/** A result format: "[-][width][.digits][e]<type>", whitespace ignored. */
const IPO_RESULT_FMT_RE = /^(-)?(\d*)(?:\.(\d*))?([Ee])?([CBIWLDRTX])$/;

/** Integer result formats: [bits, signed]. */
const IPO_RESULT_INT = {
  C: [8, true],
  B: [8, false],
  I: [16, true],
  W: [16, false],
  L: [32, true],
  D: [32, false],
  X: [32, false],
};

/**
 * A real in exponent form with a three-digit exponent (1.234500E+001).
 * @param {number} v
 * @param {number} decimals
 * @param {string} e - 'E' or 'e'
 * @returns {string}
 */
function ipoExponentText(v, decimals, e) {
  if (!Number.isFinite(v)) return String(v);
  const [mant, exp] = v.toExponential(decimals).split('e');
  const n = Number(exp);
  return `${mant}${e}${n < 0 ? '-' : '+'}${String(Math.abs(n)).padStart(3, '0')}`;
}

/**
 * An integer wrapped to a width.
 * @param {number} v
 * @param {number} bits
 * @param {boolean} signed
 * @returns {number}
 */
function ipoWrapInt(v, bits, signed) {
  const span = 2 ** bits;
  const low = ((Math.trunc(v) % span) + span) % span;
  return signed && low >= span / 2 ? low - span : low;
}

/**
 * Text as an integer the way EDIABAS reads it (0x hex, 0y binary, decimal
 * up to a point or comma).
 * @param {string} text
 * @returns {boolean} whether it is one
 */
function ipoIsIntegerText(text) {
  const t = text.trimEnd().toLowerCase();
  if (t.startsWith('0x')) return /^0x[0-9a-f]+$/.test(t);
  if (t.startsWith('0y')) return /^0y[01]+$/.test(t);
  return /^[+-]?\d+$/.test(t.trimStart().split(/[.,]/)[0]);
}

/**
 * A result in an EDIABAS result format.
 * @param {*} raw - the result as the job gave it
 * @param {string} fmt - the format argument; '' is plain text
 * @param {number} [type] - its APIFORMAT_* type, when known
 * @returns {string|null} null when the format does not apply to the value
 */
function ipoResultFormat(raw, fmt, type) {
  const m = IPO_RESULT_FMT_RE.exec(String(fmt).replace(/\s+/g, '') || 'T');
  if (!m || (m[4] && m[5] !== 'R')) return null;
  const left = !!m[1];
  const width = m[2] ? Number(m[2]) : -1;
  const digits = m[3] ? Number(m[3]) : -1;
  const conv = m[5];
  const isText = typeof raw === 'string';
  if (!isText && typeof raw !== 'number') return null;
  const pad = (t) =>
    width > t.length ? (left ? t.padEnd(width) : t.padStart(width)) : t;
  if (conv === 'T' && isText) {
    return pad(digits >= 0 && digits < raw.length ? raw.slice(0, digits) : raw);
  }
  const real = isText || type === IPO_API_REAL || !Number.isInteger(raw);
  const value = isText ? parseFloat(raw.replace(',', '.')) || 0 : raw;
  if (conv === 'R' || (conv === 'T' && real)) {
    // plain text of a real is exponent form; only a known real takes it
    if (conv === 'T' && type !== IPO_API_REAL) return null;
    const decimals =
      digits > 0
        ? digits
        : digits === 0 || width >= 0
          ? 0
          : IPO_PRINTF_DECIMALS;
    const e = conv === 'T' ? 'E' : m[4];
    return pad(
      e
        ? ipoExponentText(value, decimals, e)
        : value.toFixed(Math.min(IPO_MAX_DECIMALS, decimals))
    );
  }
  if (isText && !ipoIsIntegerText(raw)) return null;
  const whole =
    conv === 'T'
      ? Math.trunc(value)
      : ipoWrapInt(value, ...IPO_RESULT_INT[conv]);
  if (conv === 'X') {
    const hex = whole.toString(16).toUpperCase();
    return pad(m[2] && m[2][0] === '0' ? hex.padStart(width, '0') : hex);
  }
  const mag = String(Math.abs(whole)).padStart(Math.max(digits, 1), '0');
  return pad(whole < 0 ? `-${mag}` : mag);
}

/**
 * A read result in its format argument's form.
 * @param {IpoHost} host
 * @param {string} key
 * @param {number|undefined} set
 * @param {string} fmt
 * @param {string|number} text - the result unformatted
 * @returns {string|number} `text` when it is missing or the format does not apply
 */
function ipoFormattedResult(host, key, set, fmt, text) {
  if (typeof host.raw !== 'function') return text;
  const raw = host.raw(key, { set });
  if (raw == null) return text;
  const type =
    typeof host.type === 'function' ? host.type(key, { set }) : undefined;
  const out = ipoResultFormat(raw, fmt, type);
  return out == null ? text : out;
}

/**
 * INPAapiResult*(->dest, KEY, set): read a result into the last out-ref.
 * Live, KEY, set and format are the first values after the out-refs.
 * @param {IpoVm} vm
 * @param {IpoValue[]} stack
 * @param {IpoItem|null} item
 * @param {boolean} [integer] - read as a number
 * @param {boolean} [formatted] - live, apply the format argument after the set
 * @returns {void}
 */
function bResult(vm, stack, item, integer, formatted) {
  const args = valueArgs(stack);
  let key, set;
  if (vm.wireJobs) {
    key = (args.length && asStr(args[0])) || null;
    set = args.length > 1 ? Math.trunc(argNum(args[1])) : undefined;
  } else {
    key = stack.find(isPlainStr) || null;
    const setArg = stack.find((x) => !isRef(x) && !isPlainStr(x));
    set = setArg != null ? Math.trunc(num(setArg)) : undefined;
  }
  let val = key ? vm.host.result(key, { integer, set }) : '';
  if (formatted && vm.wireJobs && key && args.length > 2)
    val = ipoFormattedResult(vm.host, key, set, asStr(args[2]), val);
  const refs = stack.filter(isRef);
  if (refs.length >= 2) storeOut(vm, [refs[0]], 1);
  const dest = refs.length ? refs[refs.length - 1] : null;
  if (dest != null) {
    const { dsc: sc, n, map } = vm._refTarget(dest, vm.frame);
    if (key) {
      val = mkBound(mkSlot(sc, n), val == null ? '' : asStr(val), key);
      vm.setBind(sc, n, key);
    }
    map.set(n, val);
  }
  if (key) vm.out.reads.push(key);
}

/**
 * INPAapiResultText(->dest, KEY, set, format): bResult with the format applied.
 * @type {IpoBuiltin}
 */
function bResultText(vm, stack, item) {
  bResult(vm, stack, item, false, true);
}

/**
 * INPAapiResultInt: bResult reading a number.
 * @type {IpoBuiltin}
 */
function bResultInt(vm, stack, item) {
  bResult(vm, stack, item, true);
}

/**
 * INP1apiErrorCode: no error.
 * @type {IpoBuiltin}
 */
function bErrorCode(vm, stack) {
  storeOut(vm, stack, 0);
}

/**
 * INP1apiErrorText: no error text.
 * @type {IpoBuiltin}
 */
function bErrorText(vm, stack) {
  storeOut(vm, stack, '');
}

/**
 * INPAapiResultSets(->n): how many result sets the job produced.
 * @type {IpoBuiltin}
 */
function bResultSets(vm, stack) {
  const refs = stack.filter(isRef);
  if (refs.length >= 2) storeOut(vm, [refs[0]], 1);
  const n =
    vm.host && typeof vm.host.count === 'function' ? vm.host.count() : 1;
  storeOut(vm, refs.length ? [refs[refs.length - 1]] : [], n);
}

/**
 * StrArrayCreate(->rc, ->handle): a fresh string array.
 * @type {IpoBuiltin}
 */
function bStrArrayCreate(vm, stack) {
  const refs = stack.filter(isRef);
  vm._arrN += 1;
  vm.strArrays.set(vm._arrN, new Map());
  if (refs.length >= 2) storeOut(vm, [refs[0]], 1);
  storeOut(vm, refs.length ? [refs[refs.length - 1]] : [], vm._arrN);
}

/**
 * StrArrayWrite(handle, index, text).
 * @type {IpoBuiltin}
 */
function bStrArrayWrite(vm, stack) {
  const args = valueArgs(stack);
  if (args.length < 3) return;
  const id = Math.trunc(num(args[0]));
  const idx = Math.trunc(num(args[1]));
  const txt = asStr(args[2]);
  if (vm.strArrays.has(id)) vm.strArrays.get(id).set(idx, txt);
}

/**
 * StrArrayRead(handle, index, ->text): the entry, with the whole array as a
 * lookup map.
 * @type {IpoBuiltin}
 */
function bStrArrayRead(vm, stack) {
  const vals = valueArgs(stack);
  const arr = vals.length
    ? vm.strArrays.get(Math.trunc(num(vals[0]))) || new Map()
    : new Map();
  const text = vals.length > 1 ? arr.get(Math.trunc(num(vals[1]))) || '' : '';
  const out = mkBound(null, text, keyed(stack));
  const amap = {};
  for (const [k, v] of arr) amap[String(k)] = v;
  out.amap = Object.keys(amap).length ? amap : null;
  storeOut(vm, stack, out, out.key);
}

/**
 * builtin_90(array, &n): how many entries a string array holds.
 * @type {IpoBuiltin}
 */
function bStrArraySize(vm, stack) {
  const vals = valueArgs(stack);
  const arr = vals.length
    ? vm.strArrays.get(Math.trunc(num(vals[0]))) || new Map()
    : new Map();
  storeOut(vm, stack, arr.size);
}

/**
 * INPAapiResultBinary(&rc, key, set): mark a binary result for
 * GetBinaryDataString.
 * @type {IpoBuiltin}
 */
function bResultBinary(vm, stack) {
  let key = null;
  let set = null;
  for (const a of stack) {
    if (isRef(a)) continue;
    const s = asStr(a);
    if (key == null && /^[A-Za-z_]/.test(s)) key = s;
    else if (set == null && s !== '' && Number.isFinite(Number(s)))
      set = Math.trunc(Number(s));
  }
  if (key) {
    vm._pendingBinary = key;
    vm._pendingBinarySet = set;
    vm.out.reads.push(key);
  }
  // rc 0 when a live read lacks the result
  const refs = stack.filter(isRef);
  if (refs.length) {
    const have =
      !vm.wireJobs ||
      (key &&
        vm.host &&
        typeof vm.host.raw === 'function' &&
        vm.host.raw(key, { set: set == null ? undefined : set }) != null);
    storeOut(vm, [refs[0]], have ? 1 : 0);
  }
}

/**
 * A binary result as hex text ("27C3").
 * @param {*} v
 * @returns {string}
 */
function ipoBinaryHex(v) {
  if (v == null || v === '') return '';
  const byte = (b) =>
    (Number(b) & 0xff).toString(16).toUpperCase().padStart(2, '0');
  if (Array.isArray(v) || ArrayBuffer.isView(v))
    return Array.from(v, byte).join('');
  if (typeof v === 'number')
    return Number.isFinite(v)
      ? (v >>> 0).toString(16).toUpperCase().padStart(4, '0')
      : '';
  if (typeof v === 'object') {
    const keys = Object.keys(v).filter((k) => /^\d+$/.test(k));
    if (keys.length)
      return keys
        .sort((a, b) => a - b)
        .map((k) => byte(v[k]))
        .join('');
  }
  return String(v)
    .replace(/^0x/i, '')
    .replace(/[^0-9a-fA-F]/g, '')
    .toUpperCase();
}

/**
 * GetBinaryDataString(->dst, ->src): live, the last binary result as hex and
 * its length; offline, dst takes src's result key.
 * @type {IpoBuiltin}
 */
function bGetBinaryDataString(vm, stack) {
  const refs = stack.filter(isRef);
  if (refs.length < 2) return;
  const dst = refs[0],
    src = refs[1];
  if (vm.wireJobs) {
    const key = vm._pendingBinary;
    const set = vm._pendingBinarySet;
    if (key && vm.host && typeof vm.host.raw === 'function') {
      const hex = ipoBinaryHex(
        vm.host.raw(key, { set: set == null ? undefined : set })
      );
      vm._pendingBinary = null;
      vm._pendingBinarySet = null;
      storeOut(vm, [dst], mkBound(null, hex, key), key);
      storeOut(vm, [src], hex.length);
      return;
    }
  }
  const dsc =
    refKind(dst) === IPO_REF_LOCAL && vm.frame != null ? LOCAL : GLOBAL;
  const ssc =
    refKind(src) === IPO_REF_LOCAL && vm.frame != null ? LOCAL : GLOBAL;
  let key = vm.bindKey(ssc, refId(src));
  if (!key) {
    key = vm._pendingBinary;
    vm._pendingBinary = null;
  }
  if (!key) return;
  const n = refId(dst);
  const val = mkBound(mkSlot(dsc, n), '0', key);
  vm.setBind(dsc, n, key);
  if (dsc === GLOBAL) vm.globals.set(n, val);
  else if (vm.frame) vm.frame.set(n, val);
}

/**
 * getinputstate(->state): the user's answer when given, else the host's.
 * @type {IpoBuiltin}
 */
function bGetInputState(vm, stack) {
  const iv = vm._driveInput;
  storeOut(vm, stack, iv != null ? iv : vm.host.inputstate());
}

/**
 * togglelist: store the picked component in a live run.
 * @type {IpoBuiltin}
 */
function bToggleList(vm, stack) {
  if (vm._pickInput == null) return;
  storeOut(vm, stack, vm._pickInput);
}

/**
 * bmweb_pick(what, arg, ->choice): the app's own picker; stores the choice in
 * a live run.
 * @type {IpoBuiltin}
 */
function bBmwebPick(vm, stack) {
  if (vm._pickInput == null) return;
  storeOut(vm, stack, asStr(vm._pickInput));
}

/**
 * bmweb_status(->text): the host's status line for the home screen.
 * @type {IpoBuiltin}
 */
function bBmwebStatus(vm, stack) {
  const table = typeof IPO_HOME_HOST !== 'undefined' ? IPO_HOME_HOST : null;
  const fn = (table && table.status) || (vm.host && vm.host.homeStatus);
  let text;
  try {
    text = typeof fn === 'function' ? String(fn() || '') : '';
  } catch (e) {
    text = '';
  }
  storeOut(vm, stack, text);
}

/**
 * @typedef {{start: (what: string) => void, read: (what: string) => string}} IpoRecoveryHost
 */

/** @type {IpoRecoveryHost|null} */
let _ipoRecoveryHost = null;

/**
 * Set the recovery script's host.
 * @param {IpoRecoveryHost|null} host
 */
function ipoRecoverySetHost(host) {
  _ipoRecoveryHost = host || null;
}

/**
 * The recovery script's host: the app's, or one hung on the VM.
 * @param {IpoVm} vm
 * @returns {IpoRecoveryHost|null}
 */
function ipoRecoveryHost(vm) {
  return _ipoRecoveryHost || (vm.host && vm.host.recovery) || null;
}

/**
 * bmweb_recovery(what): start a DME recovery step on the host.
 * Only a live run may start anything.
 * @type {IpoBuiltin}
 */
function bBmwebRecovery(vm, stack) {
  if (!vm.wireJobs) return;
  const host = ipoRecoveryHost(vm);
  const what = valueArgs(stack).map((x) => asStr(x))[0] || '';
  if (!host || typeof host.start !== 'function') return;
  try {
    host.start(what);
  } catch (e) {
    // the host reports its own failures
  }
}

/**
 * bmweb_recovery_read(what, ->text): one field of the recovery state.
 * @type {IpoBuiltin}
 */
function bBmwebRecoveryRead(vm, stack) {
  const host = ipoRecoveryHost(vm);
  const what = valueArgs(stack).map((x) => asStr(x))[0] || '';
  let text = '';
  try {
    if (host && typeof host.read === 'function')
      text = String(host.read(what) || '');
  } catch (e) {
    text = '';
  }
  storeOut(vm, stack, text);
}

/**
 * inputint, inputhex, ...: record the prompts and store placeholders.
 * @type {IpoBuiltin}
 */
function bInput(vm, stack, item) {
  const prompts = stack.filter((x) => isPlainStr(x) && x.trim());
  if (item && prompts.length) {
    const have = item.prompt || (item.prompt = []);
    for (const p of prompts) if (!have.includes(p)) have.push(p);
  }
  for (const ref of stack.filter(isRef))
    storeOut(vm, [ref], IPO_INPUT_PLACEHOLDER);
  vm.inputFed = true;
}

/**
 * inputdigital: as bInput, with the confirming answer as the placeholder.
 * @type {IpoBuiltin}
 */
function bInputDigital(vm, stack, item) {
  bInput(vm, stack, item);
  for (const ref of stack.filter(isRef)) storeOut(vm, [ref], 1);
}

/**
 * fileopen(path..., mode): open an in-memory file.
 * @type {IpoBuiltin}
 */
function bFileopen(vm, stack) {
  const args = valueArgs(stack);
  let mode = 'r';
  const last = args.length > 1 ? asStr(args[args.length - 1]) : '';
  if (['r', 'w', 'a'].includes(last)) {
    mode = last;
    args.pop();
  }
  const path = args.map(asStr).join('');
  if (mode === 'w') vm.files.set(path, []);
  else if (mode === 'a' && !vm.files.has(path)) vm.files.set(path, []);
  if (mode !== 'r') vm.lastWritten = path;
  vm.fh = { path, mode, line: 0 };
}

/**
 * fileclose()
 * @type {IpoBuiltin}
 */
function bFileclose(vm) {
  vm.fh = null;
}

/**
 * viewopen(path, title): show the file the script just wrote.
 * @type {IpoBuiltin}
 */
function bViewopen(vm, stack) {
  const args = valueArgs(stack).map(asStr);
  let path = args[0] || '';
  if (!vm.files.has(path) && vm.lastWritten && vm.files.has(vm.lastWritten))
    path = vm.lastWritten;
  vm.out.view = {
    path,
    title: args.length > 1 ? args[args.length - 1] : '',
    lines: [...(vm.files.get(path) || [])],
  };
}

/**
 * printfile(->ErrorCode, FileName): error code 0; printing happens elsewhere.
 * @type {IpoBuiltin}
 */
function bPrintfile(vm, stack) {
  storeOut(vm, stack, 0);
}

/**
 * filewrite(text): append a line to the open file.
 * @type {IpoBuiltin}
 */
function bFilewrite(vm, stack) {
  if (!vm.fh || vm.fh.mode === 'r') return;
  const args = valueArgs(stack);
  const txt = args.length ? asStr(args[0]) : '';
  if (!vm.files.has(vm.fh.path)) vm.files.set(vm.fh.path, []);
  vm.files.get(vm.fh.path).push(txt);
}

/**
 * fileread(->line, ->status): the next line; status 0 while lines remain.
 * @type {IpoBuiltin}
 */
function bFileread(vm, stack) {
  let line = '';
  let status = 1;
  if (vm.fh && vm.fh.mode === 'r') {
    const lines = vm.files.get(vm.fh.path) || [];
    if (vm.fh.line < lines.length) {
      line = lines[vm.fh.line];
      vm.fh.line += 1;
      status = 0;
    }
  }
  const refs = stack.filter(isRef);
  if (refs.length) storeOut(vm, [refs[0]], line);
  if (refs.length > 1) storeOut(vm, [refs[1]], status);
}

/**
 * settimer(n, ms): arm one of the script's timers.
 * @type {IpoBuiltin}
 */
function bSettimer(vm, stack) {
  const ints = intArgs(vm, stack, [0, 1]);
  if (ints.length < 2) return;
  if (!vm.timers) vm.timers = new Map();
  const now = typeof vm.now === 'function' ? vm.now() : Date.now();
  vm.timers.set(ints[0], now + Math.max(0, ints[1]));
}

/**
 * testtimer(n, ->expired): 1 once the timer's deadline has passed.
 * @type {IpoBuiltin}
 */
function bTesttimer(vm, stack) {
  const ints = intArgs(vm, stack, [0]);
  const n = ints.length ? ints[0] : 0;
  const now = typeof vm.now === 'function' ? vm.now() : Date.now();
  const due = vm.timers && vm.timers.has(n) ? vm.timers.get(n) : null;
  const expired = due != null && now >= due ? 1 : 0;
  storeOut(vm, stack, expired);
}

/**
 * callstatemachine(sm): run another state machine and come back when it
 * calls returnstatemachine().
 * @type {IpoBuiltin}
 */
function bCallStatemachine(vm, stack, item) {
  if (!vm.machineReturn) vm.machineReturn = [];
  vm.machineReturn.push(vm.currentMachine || null);
  bSetstate(vm, stack, item);
}

/**
 * returnstatemachine(): back to the calling machine, or end.
 * @type {IpoBuiltin}
 */
function bReturnStatemachine(vm) {
  const back = vm.machineReturn ? vm.machineReturn.pop() : null;
  if (back && vm.procs[back] && vm.wireJobs) vm.out.stateEnter = back;
}

/**
 * An interface the browser lacks (factory PLC, order systems): every
 * out-parameter reads 0.
 * @type {IpoBuiltin}
 */
function bUnavailable(vm, stack) {
  for (const r of stack.filter(isRef)) storeOut(vm, [r], 0);
}

/**
 * setstate/start(&sm): enter a state machine.
 * @type {IpoBuiltin}
 */
function bSetstate(vm, stack, item) {
  const ref = stack.find(
    (x) =>
      isRef(x) &&
      (refKind(x) === IPO_REF_STATE || refKind(x) === IPO_REF_STATE_ALT)
  );
  if (ref == null) return;
  const name = vm.byid('state', refId(ref));
  if (!name || !vm.procs[name]) return;
  if (item) item.stateEnter = name;
  if (vm.wireJobs) {
    vm.out.stateEnter = name;
    return;
  }
  if (vm.entered.has(name)) return;
  vm.entered.add(name);
  const before = vm.out.jobs.length;
  try {
    vm._exec(vm.procs[name], new Map());
  } catch (e) {
    if (!(e instanceof Halt)) throw e;
  }
  if (item && !('job' in item) && vm.out.jobs.length > before) {
    const j = vm.out.jobs[before];
    item.job = j.job;
    item.stateJob = true;
    if (j.arg && !item.jobArg) item.jobArg = j.arg;
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    IPO_INPUT_CONFIRMED,
    bBmwebPick,
    bBmwebStatus,
    ipoRecoverySetHost,
    bBmwebRecovery,
    bBmwebRecoveryRead,
    bJob,
    bFsmode,
    bCheckStatus,
    ipoResultFormat,
    bResult,
    bResultText,
    bResultInt,
    bErrorCode,
    bErrorText,
    bResultSets,
    bStrArrayCreate,
    bStrArrayWrite,
    bStrArrayRead,
    bResultBinary,
    bGetBinaryDataString,
    bGetInputState,
    bToggleList,
    bInput,
    bInputDigital,
    bFileopen,
    bFileclose,
    bPrintfile,
    bFilewrite,
    bFileread,
    bSettimer,
    bTesttimer,
    bSetstate,
  };
}
