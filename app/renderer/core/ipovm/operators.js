/**
 * @file The IPO VM's operators. A result keeps its operand's slot and result
 * key.
 */

/** Text that `+` and unary minus treat as a number. @type {RegExp} */
const IPO_NUMERIC_TEXT_RE = /^-?\d+(\.\d+)?$/;

/** @type {Set<string>} */
const IPO_COMPARE_OPS = new Set(['eq', 'ne', 'lt', 'gt', 'le', 'ge']);

/**
 * INPA truthiness: '' and '0' are false.
 * @param {IpoValue} v
 * @returns {boolean}
 */
function truthy(v) {
  if (isFloat(v)) return !!v.v;
  if (isBound(v)) v = v.s;
  if (typeof v === 'string') return v !== '' && v !== '0';
  return !!v;
}

/**
 * Numeric value; unparseable text is 0.
 * @param {IpoValue} v
 * @returns {number}
 */
function num(v) {
  if (isFloat(v)) return v.v;
  if (isBound(v)) v = v.s;
  if (typeof v === 'number') return v;
  const f = parseFloat(String(v));
  return Number.isNaN(f) ? 0 : f;
}

/**
 * Whether x reads as a number.
 * @param {IpoValue} x
 * @returns {boolean}
 */
function looksNumeric(x) {
  return (
    typeof x === 'number' ||
    isFloat(x) ||
    (isBound(x) && IPO_NUMERIC_TEXT_RE.test(String(x.s).trim()))
  );
}

/**
 * The slot and key an arithmetic result keeps from its operands.
 * @param {IpoValue} a
 * @param {IpoValue} b
 * @returns {[IpoSlot|null, string|null]}
 */
function carry(a, b) {
  for (const x of [a, b]) {
    if (isBound(x) && (x.key || x.slot)) return [x.slot, x.key];
    if (isSlot(x)) return [x, null];
  }
  return [null, null];
}

/**
 * A numeric result, keeping an operand's slot and key.
 * @param {number} value
 * @param {IpoValue} a
 * @param {IpoValue} b - null for unary minus
 * @returns {IpoValue}
 */
function boundNum(value, a, b) {
  const [slot, key] = carry(a, b);
  const real = isFloat(a) || isFloat(b) || !Number.isInteger(value);
  if (slot == null && key == null) return real ? mkFloat(value) : value;
  return mkBound(slot, String(value), key);
}

/**
 * INPA equality: text as text, floats as numbers, true == 1.
 * @param {IpoValue} a
 * @param {IpoValue} b
 * @returns {boolean}
 */
function cmpEq(a, b) {
  if (isPlainStr(a) || isPlainStr(b) || isBound(a) || isBound(b)) {
    return asStr(a) === asStr(b);
  }
  if (isFloat(a) || isFloat(b)) return num(a) === num(b);
  if (typeof a === 'boolean' || typeof b === 'boolean') {
    const na = typeof a === 'boolean' ? (a ? 1 : 0) : a;
    const nb = typeof b === 'boolean' ? (b ? 1 : 0) : b;
    return na === nb;
  }
  return a === b;
}

/**
 * `+` as concatenation that keeps the slot and collects the other keys.
 * @param {IpoValue} a
 * @param {IpoValue} b
 * @param {IpoSlot} slot
 * @returns {IpoBound}
 */
function concatBound(a, b, slot) {
  const [, key] = carry(a, b);
  const out = mkBound(slot, asStr(a) + asStr(b), key);
  const folded = [];
  for (const x of [a, b]) {
    if (isBound(x)) {
      if (x.key && x.key !== key) folded.push(x.key);
      for (const k of x.extra) if (k !== key) folded.push(k);
    }
  }
  if (folded.length) out.extra = [...new Set(folded)];
  return out;
}

/**
 * `+`: addition when both sides are numeric, else concatenation.
 * @param {IpoValue} a
 * @param {IpoValue} b
 * @returns {IpoValue}
 */
function addOp(a, b) {
  const numish = (x) => looksNumeric(x) || isSlot(x);
  if (numish(a) && numish(b)) return boundNum(num(a) + num(b), a, b);
  let slot = null;
  for (const x of [a, b]) {
    if (isSlot(x)) slot = x;
    else if (isBound(x)) slot = x.slot;
    if (slot != null) break;
  }
  if (slot != null) return concatBound(a, b, slot);
  if (isPlainStr(a) || isPlainStr(b)) return asStr(a) + asStr(b);
  return boundNum(num(a) + num(b), a, b);
}

/**
 * `neg`: unary minus on a number, logical not otherwise.
 * @param {IpoValue} a - operand, or null
 * @param {IpoValue} b - operand when `a` is null
 * @returns {IpoValue}
 */
function negOp(a, b) {
  const x = a == null ? b : a;
  if (looksNumeric(x)) return boundNum(-num(x), x, null);
  return !truthy(x);
}

/**
 * An operand as a 32-bit integer.
 * @param {IpoValue} v
 * @returns {number}
 */
function int32(v) {
  return Math.trunc(num(v)) | 0;
}

/**
 * Apply a `binop` token; unknown names yield null.
 * @param {string} name
 * @param {IpoValue} a - null for neg and not
 * @param {IpoValue} b
 * @returns {IpoValue}
 */
function binop(name, a, b) {
  switch (name) {
    case 'add':
      return addOp(a, b);
    case 'sub':
      return boundNum(num(a) - num(b), a, b);
    case 'mul':
      return boundNum(num(a) * num(b), a, b);
    case 'div':
      return boundNum(num(b) ? num(a) / num(b) : 0, a, b);
    case 'eq':
      return cmpEq(a, b);
    case 'ne':
      return !cmpEq(a, b);
    case 'lt':
      return num(a) < num(b);
    case 'gt':
      return num(a) > num(b);
    case 'le':
      return num(a) <= num(b);
    case 'ge':
      return num(a) >= num(b);
    case 'and':
      return truthy(a) && truthy(b);
    case 'or':
      return truthy(a) || truthy(b);
    case 'neg':
      return negOp(a, b);
    case 'not':
      return !truthy(b);
    case 'band':
      return boundNum(int32(a) & int32(b), a, b);
    case 'bor':
      return boundNum(int32(a) | int32(b), a, b);
    case 'bxor':
      return boundNum(int32(a) ^ int32(b), a, b);
    case 'xor':
      return truthy(a) !== truthy(b);
    default:
      return null;
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    IPO_COMPARE_OPS,
    truthy,
    num,
    carry,
    boundNum,
    cmpEq,
    binop,
  };
}
