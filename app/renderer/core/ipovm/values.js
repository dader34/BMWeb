/**
 * @file The IPO VM's value boxes, their type tests, and its errors.
 *
 * - Keep in step with tools/decompile/ipo_vm.py.
 * - Values tied to a result key are boxed so the key survives arithmetic.
 */

/**
 * Scope of a global variable (`var`/`store` tokens). Scopes 2 and 3 are the
 * current frame's own slots (see LOCAL).
 * @type {number}
 */
const GLOBAL = 0;
/**
 * Scope of a frame-local slot (scope 3 counts as local too).
 * @type {number}
 */
const LOCAL = 2;

/** What a procref names. */
const IPO_REF_LOCAL = 2;
const IPO_REF_SCREEN = 64;
const IPO_REF_MENU = 65;
const IPO_REF_STATE = 66;
const IPO_REF_STATE_ALT = 67;

/**
 * An unset slot: reads as '' but still names its slot.
 * @typedef {object} IpoSlot
 * @property {true} __slot
 * @property {number} sc - scope, GLOBAL or LOCAL
 * @property {number} n
 */

/**
 * Text that remembers its slot and result key.
 * @typedef {object} IpoBound
 * @property {true} __bound
 * @property {string} s
 * @property {IpoSlot|null} slot
 * @property {string|null} key
 * @property {string[]} extra - other keys joined in
 * @property {Record<string, string>|null} amap - lookup table it came from
 */

/**
 * A float boxed so 120.0 is not taken for an int.
 * @typedef {object} IpoFloat
 * @property {true} __float
 * @property {number} v
 */

/**
 * A procref; a local ref keeps the frame it was taken in.
 * @typedef {['ref', number, number, (Map<number, IpoValue>|null)]} IpoRef
 */

/**
 * Anything a VM slot or stack cell can hold.
 * @typedef {string|number|boolean|null|IpoSlot|IpoBound|IpoFloat|IpoRef} IpoValue
 */

/** A malformed program or missing proc. */
class IpoError extends Error {}

/** Stops the offline executor at a state or the step budget. */
class Halt extends Error {}

// ---- boxes ----

/**
 * Box an unset slot.
 * @param {number} sc
 * @param {number} n
 * @returns {IpoSlot}
 */
function mkSlot(sc, n) {
  return { __slot: true, sc: sc === LOCAL ? LOCAL : GLOBAL, n };
}

/**
 * Is x an unset slot?
 * @param {IpoValue} x
 * @returns {x is IpoSlot}
 */
function isSlot(x) {
  return x != null && x.__slot === true;
}

/**
 * Box text with its slot and result key.
 * @param {IpoSlot|null|undefined} slot
 * @param {*} text
 * @param {string|null|undefined} key
 * @returns {IpoBound}
 */
function mkBound(slot, text, key) {
  return {
    __bound: true,
    s: text == null ? '' : String(text),
    slot: slot || null,
    key: key || null,
    extra: [],
    amap: null,
  };
}

/**
 * Is x bound text?
 * @param {IpoValue} x
 * @returns {x is IpoBound}
 */
function isBound(x) {
  return x != null && x.__bound === true;
}

/**
 * The display text of any value.
 * @param {IpoValue} x
 * @returns {string}
 */
function asStr(x) {
  if (x == null) return '';
  if (isBound(x)) return x.s;
  if (isSlot(x)) return '';
  if (isFloat(x)) return String(x.v);
  return String(x);
}

/**
 * Is x a plain string?
 * @param {IpoValue} x
 * @returns {x is string}
 */
function isPlainStr(x) {
  return typeof x === 'string';
}

/**
 * Is x an unboxed integer?
 * @param {IpoValue} x
 * @returns {x is number}
 */
function isPlainInt(x) {
  return typeof x === 'number' && Number.isInteger(x);
}

/**
 * Is x a procref?
 * @param {IpoValue} x
 * @returns {x is IpoRef}
 */
function isRef(x) {
  return Array.isArray(x) && x.length >= 3 && x[0] === 'ref';
}

/**
 * A procref value.
 * @param {number} kind - IPO_REF_*
 * @param {number} id - slot or `byid` id
 * @param {Map<number, IpoValue>|null} frame - a local ref's frame
 * @returns {IpoRef}
 */
function mkRef(kind, id, frame) {
  return ['ref', kind, id, frame];
}

/** @param {IpoRef} r @returns {number} IPO_REF_* */
function refKind(r) {
  return r[1];
}

/** @param {IpoRef} r @returns {number} slot or `byid` id */
function refId(r) {
  return r[2];
}

/** @param {IpoRef} r @returns {Map<number, IpoValue>|null} a local ref's frame */
function refFrame(r) {
  return r[3];
}

/**
 * A `var`/`store` token's scope (absent means global).
 * @param {IpoToken} t
 * @returns {number}
 */
function ipoScope(t) {
  return t.sc == null ? GLOBAL : t.sc;
}

/**
 * Box a float.
 * @param {number} v
 * @returns {IpoFloat}
 */
function mkFloat(v) {
  return { __float: true, v };
}

/**
 * Is x a boxed float?
 * @param {IpoValue} x
 * @returns {x is IpoFloat}
 */
function isFloat(x) {
  return x != null && x.__float === true;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    GLOBAL,
    LOCAL,
    IPO_REF_LOCAL,
    IPO_REF_SCREEN,
    IPO_REF_MENU,
    IPO_REF_STATE,
    IPO_REF_STATE_ALT,
    IpoError,
    Halt,
    mkSlot,
    isSlot,
    mkBound,
    isBound,
    asStr,
    isPlainStr,
    isPlainInt,
    isRef,
    mkRef,
    refKind,
    refId,
    refFrame,
    ipoScope,
    mkFloat,
    isFloat,
  };
}
