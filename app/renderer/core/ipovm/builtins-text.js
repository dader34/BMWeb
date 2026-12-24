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
  const first = liveInt(vm, stack, 2);
  const count = liveInt(vm, stack, 3);
  const byPosition = first != null && count != null;
  const ints = byPosition ? [first, count] : allInts(stack);
  const src = byPosition
    ? asStr(stack[1])
    : strs.length
      ? strs[strs.length - 1]
      : '';
  const a = ints.length ? ints[0] : 0;
  const n = ints.length > 1 ? ints[1] : src.length;
  storeOut(
    vm,
    stack,
    src.slice(Math.max(0, a), Math.max(0, a) + Math.max(0, n)),
    keyed(stack)
  );
}

/** A real-number format, "<width>.<decimals>", read as scanf "%d.%d" does. */
const IPO_REAL_FMT_RE = /^\s*([+-]?\d+)\.\s*([+-]?\d+)/;

/** Most decimals toFixed() accepts. */
const IPO_MAX_DECIMALS = 20;

/** Decimals printf prints when a format names none. */
const IPO_PRINTF_DECIMALS = 6;

/**
 * The width and decimals a real-number format names.
 * @param {string} fmt - realtostring's or analogout's format argument
 * @returns {{width: number, decimals: number}|null} null: the default format
 */
function ipoRealFormat(fmt) {
  const m = IPO_REAL_FMT_RE.exec(String(fmt));
  if (!m || Number(m[1]) < 0 || Number(m[2]) < 0) return null;
  return {
    width: Number(m[1]),
    decimals: Math.min(IPO_MAX_DECIMALS, Number(m[2])),
  };
}

/**
 * A real as realtostring prints it: printf "%<width>.<decimals>lf", or
 * "%lf" for any format that is not "<width>.<decimals>".
 * @param {number} v
 * @param {string} fmt
 * @returns {string}
 */
function ipoRealText(v, fmt) {
  const spec = ipoRealFormat(fmt);
  if (!spec) return v.toFixed(IPO_PRINTF_DECIMALS);
  return v.toFixed(spec.decimals).padStart(spec.width, ' ');
}

/**
 * A real as printf "%lg" prints it: six significant digits, no trailing zeros.
 * @param {number} v
 * @returns {string}
 */
function ipoPrintfG(v) {
  if (!Number.isFinite(v)) return String(v);
  if (v === 0) return '0';
  const [mant, expText] = v.toExponential(IPO_PRINTF_DECIMALS - 1).split('e');
  const exp = Number(expText);
  const trim = (t) => (t.includes('.') ? t.replace(/\.?0+$/, '') : t);
  if (exp < -4 || exp >= IPO_PRINTF_DECIMALS) {
    const digits = String(Math.abs(exp)).padStart(3, '0');
    return `${trim(mant)}e${exp < 0 ? '-' : '+'}${digits}`;
  }
  return trim(v.toFixed(IPO_PRINTF_DECIMALS - 1 - exp));
}

/**
 * realtostring(r, fmt, ->s): live, the real in fmt; integer text offline.
 * @type {IpoBuiltin}
 */
function bRealtostring(vm, stack) {
  if (!vm.wireJobs || stack.length < 3) {
    bInttostring(vm, stack);
    return;
  }
  const text = ipoRealText(argNum(stack[0]), asStr(stack[1]));
  storeOut(vm, stack, text, keyed(stack));
}

/**
 * inttostring / formatnum(src, ->dst): the number as integer text.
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
    ipoRealFormat,
    ipoRealText,
    ipoPrintfG,
    bRealtostring,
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
