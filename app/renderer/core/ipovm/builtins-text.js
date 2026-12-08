/**
 * @file Builtins for strings and number conversions.
 */

/**
 * The first text argument as a decimal (comma allowed), else 0.
 * @param {IpoValue[]} stack
 * @returns {number}
 */
function parseDecimalArg(stack) {
  const v = parseFloat(String(asStr(firstText(stack)) || '').replace(',', '.'));
  return Number.isFinite(v) ? v : 0;
}

/**
 * strlen(->n, s).
 * @type {IpoBuiltin}
 */
function bStrlen(vm, stack) {
  const x = firstText(stack);
  storeOut(vm, stack, x == null ? 0 : asStr(x).length);
}

/**
 * midstr(->dst, src, start, len): 0-based substring of the last text argument.
 * @type {IpoBuiltin}
 */
function bMidstr(vm, stack) {
  const strs = stack.filter((x) => isPlainStr(x) || isBound(x)).map(asStr);
  const ints = allInts(stack);
  const src = strs.length ? strs[strs.length - 1] : '';
  const a = ints.length ? ints[0] : 0;
  const n = ints.length > 1 ? ints[1] : src.length;
  storeOut(
    vm,
    stack,
    src.slice(Math.max(0, a), Math.max(0, a) + Math.max(0, n)),
    keyed(stack)
  );
}

/**
 * inttostring / realtostring / formatnum(src, ->dst): the number as integer text.
 * @type {IpoBuiltin}
 */
function bInttostring(vm, stack) {
  const n = firstNumberArg(stack);
  storeOut(vm, stack, String(Math.trunc(n)), keyed(stack));
}

/**
 * inttolong / bytetoint.
 * @type {IpoBuiltin}
 */
function bIntwiden(vm, stack) {
  const n = firstNumberArg(stack);
  storeOut(vm, stack, Math.trunc(n), keyed(stack));
}

/**
 * stringtoreal(src, ->dst).
 * @type {IpoBuiltin}
 */
function bStringtoreal(vm, stack) {
  storeOut(vm, stack, parseDecimalArg(stack), keyed(stack));
}

/**
 * stringtoint(src, ->dst).
 * @type {IpoBuiltin}
 */
function bStringtoint(vm, stack) {
  storeOut(vm, stack, Math.trunc(parseDecimalArg(stack)), keyed(stack));
}

/**
 * hexconvert(src, ->b2, ->b1, ->b0, ->b3): a hex string split into bytes.
 * @type {IpoBuiltin}
 */
function bHexconvert(vm, stack) {
  let v = parseInt(String(asStr(firstText(stack)) || '').trim() || '0', 16);
  if (!Number.isFinite(v)) v = 0;
  const refs = stack.filter(isRef);
  const parts = [(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff, (v >> 24) & 0xff];
  refs.forEach((r, k) => {
    if (k < 4) storeOut(vm, [r], parts[k]);
  });
}

/**
 * strcat(->dst, a, b, ...).
 * @type {IpoBuiltin}
 */
function bStrcat(vm, stack) {
  const ins = stack.filter((x) => isPlainStr(x) || isBound(x)).map(asStr);
  storeOut(vm, stack, ins.join(''), keyed(stack));
}

/**
 * inttoreal / realtoint / longtoreal: the number unchanged.
 * @type {IpoBuiltin}
 */
function bNumconvert(vm, stack) {
  storeOut(vm, stack, firstNumberArg(stack), keyed(stack));
}

/**
 * getdate(->s): a fixed date.
 * @type {IpoBuiltin}
 */
function bGetdate(vm, stack) {
  storeOut(vm, stack, '01.01.2000');
}

/**
 * gettime(->s): a fixed time.
 * @type {IpoBuiltin}
 */
function bGettime(vm, stack) {
  storeOut(vm, stack, '00:00:00');
}

/**
 * getapistring(->s): empty.
 * @type {IpoBuiltin}
 */
function bGetapistring(vm, stack) {
  storeOut(vm, stack, '');
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    bStrlen,
    bMidstr,
    bInttostring,
    bIntwiden,
    bStringtoreal,
    bStringtoint,
    bHexconvert,
    bStrcat,
    bNumconvert,
    bGetdate,
    bGettime,
    bGetapistring,
  };
}
