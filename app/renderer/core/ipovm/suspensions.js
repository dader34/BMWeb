/**
 * @file Builtins a live run hands to the renderer (jobs, prompts, pickers,
 * waits); the renderer does the async part and calls resume().
 */

/**
 * What a live run hands back when it cannot go on by itself.
 * @typedef {object} IpoStep
 * @property {'done'|'yield'|'job'|'wait'|'input'|'message'|'toggle'|'pick'|'file'|'fsread'|'print'|'printfile'|'select'|'exit'} kind
 * @property {Emissions} [out] - emissions so far
 * @property {string} [file]
 * @property {string} [name] - state label
 * @property {string} [job]
 * @property {string|null} [sgbd]
 * @property {string|null} [arg]
 * @property {number} [ms]
 * @property {string[]} [prompts] - title first
 * @property {number} [refs] - how many fields the input fills
 * @property {number|null} [lo]
 * @property {number|null} [hi]
 * @property {IpoValue[]} [stack] - the call's arguments, for resume
 * @property {string} [title]
 * @property {string|null} [body]
 * @property {boolean} [multiple]
 * @property {boolean} [argnum] - line numbers instead of keys
 */

/** The step kinds that pause a live run until resume(). @type {Set<string>} */
const IPO_SUSPEND_KINDS = new Set([
  'file',
  'job',
  'wait',
  'input',
  'message',
  'toggle',
  'pick',
  'fsread',
  'print',
  'printfile',
  'select',
  'exit',
]);

const IPO_JOB_BUILTINS = new Set([
  'INPAapiJob',
  'INP1apiJob',
  'INPAapiJobData',
]);

const IPO_WAIT_BUILTIN = 'delay';

const IPO_TOGGLELIST_BUILTIN = 'builtin_16';

/** Input builtins the table does not list. */
const IPO_INPUT_NAME_RE = /^input(int|real|hex|string)?$/;

/** INPA's `stop` keyword. @type {string} */
const IPO_STOP_BUILTIN = 'builtin_14';

/**
 * A job argument as text, or null.
 * @param {IpoValue} x
 * @returns {string|null}
 */
function jobArgText(x) {
  if (isPlainStr(x)) return x;
  if (isBound(x)) return x.s;
  if (typeof x === 'number') return String(x);
  if (isFloat(x)) return String(x.v);
  return null;
}

/**
 * An argument as a flag.
 * @param {IpoValue} v
 * @returns {boolean}
 */
function flagArg(v) {
  return !!(isFloat(v) ? v.v : isBound(v) ? Number(v.s) : Number(v));
}

/**
 * Run a builtin in a live VM, or hand it to the renderer.
 * A job that may write to the car always goes to the renderer.
 * @param {IpoVm} vm
 * @param {IpoToken} t
 * @param {IpoValue[]} stack
 * @returns {IpoStep|'stop'|null} null when the builtin ran
 */
function ipoDriveBuiltin(vm, t, stack) {
  const name = ipoBuiltinName(t);
  if (IPO_JOB_BUILTINS.has(name)) {
    const job = stack.length > 1 ? jobArgText(stack[1]) : null;
    const isWrite = typeof isWriteJob === 'function' ? isWriteJob(job) : true;
    if (job && (vm.wireJobs || isWrite)) {
      const sgbd = stack.length > 0 ? jobArgText(stack[0]) : null;
      const arg = stack.length > 2 ? jobArgText(stack[2]) : null;
      return {
        kind: 'job',
        job,
        sgbd: sgbd || null,
        arg: arg || null,
        out: vm.out,
      };
    }
  }
  if (!vm.wireJobs) {
    vm._builtin(t, stack, null, name);
    return null;
  }
  const fn = BUILTINS[name];
  // ask the user; never store the offline placeholder in a live run
  if (fn === bInput || fn === bInputDigital || IPO_INPUT_NAME_RE.test(name)) {
    const prompts = stack.filter((x) => isPlainStr(x) && x.trim());
    // the bounds are the last two numbers
    const nums = stack
      .map((x) => (isPlainInt(x) ? x : isFloat(x) ? x.v : null))
      .filter((x) => x != null && Number.isFinite(x));
    return {
      kind: 'input',
      name,
      prompts,
      refs: stack.filter(isRef).length,
      lo: nums.length > 1 ? nums[nums.length - 2] : null,
      hi: nums.length > 1 ? nums[nums.length - 1] : null,
      stack,
      out: vm.out,
    };
  }
  // a messagebox blocks the script until OK
  if (fn === bMessage) {
    vm._builtin(t, stack, null, name);
    const M = vm.out.messages;
    const m = M.length ? M[M.length - 1] : { title: '', body: null };
    return { kind: 'message', title: m.title, body: m.body, out: vm.out };
  }
  // select: pick which lines to show
  if (name === 'select') {
    const flag = stack.length ? stack[0] : 0;
    return {
      kind: 'select',
      multiple: !!(isFloat(flag) ? flag.v : Number(flag)),
      out: vm.out,
    };
  }
  if (name === 'printscreen') return { kind: 'print', out: vm.out };
  if (name === 'printfile') {
    vm._builtin(t, stack, null, name);
    const strs = valueArgs(stack).map((x) => asStr(x));
    return { kind: 'printfile', file: strs[0] || '', out: vm.out };
  }
  // togglelist: resume runs the builtin again with the pick
  if (name === IPO_TOGGLELIST_BUILTIN && vm._pickInput == null) {
    return {
      kind: 'toggle',
      stack,
      multiple: stack.length > 0 && flagArg(stack[0]),
      argnum: stack.length > 1 && flagArg(stack[1]),
      out: vm.out,
    };
  }
  // INPAapiFsLesen(sgbd, file): the renderer writes the fault memory to the file
  if (name === 'INPAapiFsLesen' || name === 'INPAapiFsLesen2') {
    const strs = valueArgs(stack).map((x) => asStr(x));
    return {
      kind: 'fsread',
      sgbd: strs[0] || '',
      file: strs[1] || 'na_fs.tmp',
      out: vm.out,
    };
  }
  if (name === 'bmweb_pick' && vm._pickInput == null) {
    const strs = valueArgs(stack).map((x) => asStr(x));
    return {
      kind: 'pick',
      stack,
      what: strs[0] || '',
      arg: strs[1] || '',
      out: vm.out,
    };
  }
  if (fn === bExit) {
    vm._builtin(t, stack, null, name);
    return { kind: 'exit', out: vm.out };
  }
  if (IPO_STRUCT_FNS.has(name)) {
    ipoStructureCall(vm, name, stack);
    return null;
  }
  if (name === IPO_WAIT_BUILTIN) {
    const ms = stack.find((x) => isPlainInt(x));
    return { kind: 'wait', ms: ms != null ? ms : 0, out: vm.out };
  }
  // `stop`: end the body being run
  if (name === IPO_STOP_BUILTIN) return 'stop';
  vm._builtin(t, stack, null, name);
  return null;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { IPO_SUSPEND_KINDS, ipoDriveBuiltin };
}
