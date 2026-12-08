/**
 * @file Helpers every builtin shares: picking arguments off the call stack
 * by type, and writing the answer through the out-parameter.
 */

/**
 * A builtin; `item` is the menu item being run, or null.
 * @typedef {(vm: IpoVm, stack: IpoValue[], item: (IpoItem|null)) => void} IpoBuiltin
 */

/**
 * Names for builtins the disassembler leaves numbered.
 * @type {Object<string, string>}
 */
const IPO_BUILTIN_CANON = {
  builtin_07: 'callstatemachine',
  builtin_08: 'returnstatemachine',
  builtin_0b: 'setjobstatus',
  builtin_1b: 'delay',
  builtin_39: 'inputnum',
  builtin_3a: 'inputtext',
  builtin_4f: 'ftextclear',
  builtin_50: 'clearrect',
  builtin_92: 'SPSInit',
  builtin_94: 'SPSLeseVonSPS',
  builtin_95: 'SPSSendeAnSPS',
  builtin_97: 'ApiJobFsLesenFAB',
  builtin_98: 'ApiResultFsLesenFAB',
  builtin_99: 'ELDIOpenStartDialog',
  builtin_a1: 'setitemrepeat',
};

/**
 * The builtin name a `call` token dispatches on.
 * @param {IpoToken} t
 * @returns {string}
 */
function ipoBuiltinName(t) {
  const raw = t.name || `builtin_${t.n.toString(16).padStart(2, '0')}`;
  return IPO_BUILTIN_CANON[raw] || raw;
}

/**
 * The result key of the first argument that carries one.
 * @param {IpoValue[]} stack
 * @returns {string|null}
 */
function keyed(stack) {
  for (const x of stack) if (isBound(x) && x.key) return x.key;
  return null;
}

/**
 * The destination a builtin writes through: the first procref, or null.
 * @param {IpoValue[]} stack
 * @returns {IpoRef|null}
 */
function outRef(stack) {
  for (const x of stack) if (isRef(x)) return x;
  return null;
}

/**
 * Write a builtin's answer through its out-parameter, bound to `key` when
 * given. An empty answer never overwrites a global preset to `true`.
 * @param {IpoVm} vm
 * @param {IpoValue[]} stack
 * @param {IpoValue} val
 * @param {string|null} [key] - result key the answer came from
 * @returns {number|null} destination slot
 */
function storeOut(vm, stack, val, key) {
  const dest = outRef(stack);
  if (dest == null) return null;
  const { dsc: sc, n, map } = vm._refTarget(dest, vm.frame);
  if (key != null) {
    const amap = isBound(val) ? val.amap : null;
    val = mkBound(mkSlot(sc, n), val == null ? '' : asStr(val), key);
    val.amap = amap;
    vm.setBind(sc, n, key);
  }
  if (sc === GLOBAL) {
    const empty = val === '' || val == null || (isBound(val) && val.s === '');
    if (!empty || vm.globals.get(n) !== true) vm.globals.set(n, val);
  } else {
    map.set(n, val);
  }
  return n;
}

/**
 * The first plain string argument, or null.
 * @param {IpoValue[]} stack
 * @returns {string|null}
 */
function firstStr(stack) {
  for (const x of stack) if (isPlainStr(x)) return x;
  return null;
}

/**
 * Every argument that isn't an out-reference, in order.
 * @param {IpoValue[]} stack
 * @returns {IpoValue[]}
 */
function valueArgs(stack) {
  return stack.filter((x) => !isRef(x));
}

/**
 * Every plain string argument, in order.
 * @param {IpoValue[]} stack
 * @returns {string[]}
 */
function allStrs(stack) {
  return stack.filter(isPlainStr);
}

/**
 * Every plain integer argument, in order (booleans excluded).
 * @param {IpoValue[]} stack
 * @returns {number[]}
 */
function allInts(stack) {
  return stack.filter((x) => isPlainInt(x) && typeof x !== 'boolean');
}

/**
 * The first string-like argument (plain or bound), or undefined.
 * @param {IpoValue[]} stack
 * @returns {string|IpoBound|undefined}
 */
function firstText(stack) {
  return stack.find((x) => isPlainStr(x) || isBound(x));
}

/**
 * The first numeric argument, else the first text argument parsed (0 if not a number).
 * @param {IpoValue[]} stack
 * @returns {number}
 */
function firstNumberArg(stack) {
  const n = stack.find((x) => typeof x === 'number' || isFloat(x));
  if (n != null) return num(n);
  const parsed = parseFloat(asStr(firstText(stack)));
  return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * A result key without its display suffix (STAT_X_WERT -> STAT_X).
 * @param {string} key
 * @returns {string}
 */
function baseKey(key) {
  const u = String(key).toUpperCase();
  for (const suf of ['_WERT', '_EINH', '_TEXT', '_EINHEIT']) {
    if (u.endsWith(suf)) return key.slice(0, -suf.length);
  }
  return key;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ipoBuiltinName,
    keyed,
    outRef,
    storeOut,
    firstStr,
    valueArgs,
    allStrs,
    allInts,
    firstText,
    firstNumberArg,
    baseKey,
  };
}
