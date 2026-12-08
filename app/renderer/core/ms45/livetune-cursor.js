/**
 * @file Live cursor math: which RAM variables locate the DME's current cell
 * in a table, how to read them in few requests, and the axis search.
 * Variable map: core/generated/ms45-cursor-map.js.
 */
/* exported LT_PROGRAM_AT, LT_CURSOR_CANARY, ltCursorInputs, ltCursorReads, ltCursorValue, ltAxisPosition, ltCursorCell */

/** Program reference in external flash (12 ASCII bytes). */
const LT_PROGRAM_AT = 0x6031c;
/** Variables this close together are fetched in one request. */
const LT_CURSOR_JOIN = 48;

/** Magic at the start of our cursor packet; any other packet isn't ours. */
const LT_CURSOR_CANARY = {
  address: 0x3f9e74,
  size: 4,
  bytes: [0x4c, 0x54, 0x55, 0x4e],
};

/**
 * @typedef {Object} CursorInput
 * @property {number} address - The RAM variable.
 * @property {1|2} size
 * @property {boolean} signed
 * @property {string} name
 * @property {boolean} guessed - Borrowed from other tables on the same axis.
 */

/**
 * The variable behind each of a table's axes.
 * @param {{vars:Array, tables:Object, axes:Object}} map - MS45_CURSOR_MAP.
 * @param {number} table - Calibration offset of the first cell.
 * @param {Array<number|null>} axes - Calibration offset of each axis; null if unknown.
 * @returns {Array<CursorInput|null>} One per axis.
 */
function ltCursorInputs(map, table, axes) {
  const traced = map.tables[table];
  return axes.map((first) => {
    if (first == null) return null;
    let index;
    let guessed = false;
    if (traced) {
      // traced table: trust only the traced pairs
      const hit = traced.find((pair) => pair[0] === first);
      if (hit) index = hit[1];
    } else if (map.axes[first] != null) {
      index = map.axes[first];
      guessed = true;
    }
    if (index == null) return null;
    const v = map.vars[index];
    return {
      address: v[0],
      size: v[1],
      signed: !!v[2],
      name: v[3] || '',
      guessed,
    };
  });
}

/**
 * The fewest reads that cover a set of variables.
 * @param {Array<CursorInput|null>} inputs
 * @returns {Array<{address:number, length:number}>} Ascending, not overlapping.
 */
function ltCursorReads(inputs) {
  const spans = inputs
    .filter(Boolean)
    .map((v) => ({ address: v.address, length: v.size }))
    .sort((a, b) => a.address - b.address);
  const out = [];
  for (const s of spans) {
    const last = out[out.length - 1];
    if (last && s.address <= last.address + last.length + LT_CURSOR_JOIN)
      last.length = Math.max(last.length, s.address + s.length - last.address);
    else out.push(s);
  }
  return out;
}

/**
 * One variable's value out of what the reads returned.
 * @param {CursorInput} input
 * @param {Array<{address:number, bytes:Uint8Array}>} blocks
 * @returns {number|null} null when no block holds it.
 */
function ltCursorValue(input, blocks) {
  for (const b of blocks) {
    const at = input.address - b.address;
    if (at < 0 || at + input.size > b.bytes.length) continue;
    let v = 0;
    for (let i = 0; i < input.size; i++) v = v * 256 + b.bytes[at + i];
    const top = 2 ** (8 * input.size);
    return input.signed && v >= top / 2 ? v - top : v;
  }
  return null;
}

/**
 * Fractional position of a value on an axis, clamped at the ends, as the DME's lookup finds it.
 * @param {number} value
 * @param {number[]} points - Break points, rising.
 * @returns {{index:number, edge:-1|0|1}|null} `edge` is -1/1 when off the low/high end.
 */
function ltAxisPosition(value, points) {
  const n = points.length;
  if (!n || !Number.isFinite(value) || points.some((p) => !Number.isFinite(p)))
    return null;
  if (n === 1) return { index: 0, edge: 0 };
  if (value >= points[n - 1])
    return { index: n - 1, edge: value > points[n - 1] ? 1 : 0 };
  if (value <= points[0]) return { index: 0, edge: value < points[0] ? -1 : 0 };
  // from the top down, as the library walks it
  for (let i = n - 2; i >= 0; i--) {
    if (points[i] <= value) {
      const span = points[i + 1] - points[i];
      return { index: span > 0 ? i + (value - points[i]) / span : i, edge: 0 };
    }
  }
  return null; // break points that do not rise
}

/**
 * Table value at a fractional position, interpolated.
 * @param {Array<Array<number|null>>} cells - Rows of columns.
 * @param {number} row
 * @param {number} col
 * @returns {number|null}
 */
function ltCursorCell(cells, row, col) {
  const r0 = Math.floor(row);
  const c0 = Math.floor(col);
  const r1 = Math.min(cells.length - 1, r0 + 1);
  const c1 = Math.min(cells[0].length - 1, c0 + 1);
  const at = (r, c) => (cells[r] ? cells[r][c] : null);
  const q = [at(r0, c0), at(r0, c1), at(r1, c0), at(r1, c1)];
  if (q.some((v) => v == null || !Number.isFinite(v))) return null;
  const fr = row - r0;
  const fc = col - c0;
  const top = q[0] + (q[1] - q[0]) * fc;
  const bottom = q[2] + (q[3] - q[2]) * fc;
  return top + (bottom - top) * fr;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    LT_PROGRAM_AT,
    LT_CURSOR_JOIN,
    LT_CURSOR_CANARY,
    ltCursorInputs,
    ltCursorReads,
    ltCursorValue,
    ltAxisPosition,
    ltCursorCell,
  };
}
