// Byte helpers for the flashing code: big-endian words, hex, two CRC-32s.
//
// scripts/build/bundle-modules.mjs bundles this into
// core/generated/bytes.js, a classic script defining the global `bytes`,
// for the page; node tests import this file directly.

/**
 * Big-endian 32-bit word at `at`.
 * @param {ArrayLike<number>} b
 * @param {number} at
 * @returns {number} Unsigned.
 */
export function be32(b, at) {
  return (
    ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0
  );
}

/**
 * Store `v` as a big-endian 32-bit word at `at`.
 * @param {Uint8Array} b
 * @param {number} at
 * @param {number} v
 */
export function putBe32(b, at, v) {
  b[at] = (v >>> 24) & 0xff;
  b[at + 1] = (v >>> 16) & 0xff;
  b[at + 2] = (v >>> 8) & 0xff;
  b[at + 3] = v & 0xff;
}

/**
 * Hex string to bytes.
 * @param {string} hex - Even number of digits.
 * @returns {Uint8Array}
 */
export function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++)
    out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

/**
 * Bytes to lower-case hex.
 * @param {ArrayLike<number>} b
 * @returns {string}
 */
export function bytesToHex(b) {
  let s = '';
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, '0');
  return s;
}

// CRC-32/MPEG-2 table (used by the DME and the flasher).
const MPEG2_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n << 24;
    for (let k = 0; k < 8; k++)
      c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/**
 * CRC-32/MPEG-2, continuing from `initial`.
 * @param {ArrayLike<number>} bytes
 * @param {number} [initial] - Running value.
 * @returns {number} Unsigned.
 */
export function crc32Mpeg2(bytes, initial = 0xffffffff) {
  let crc = initial >>> 0;
  for (let i = 0; i < bytes.length; i++)
    crc = ((crc << 8) ^ MPEG2_TABLE[((crc >>> 24) ^ bytes[i]) & 0xff]) >>> 0;
  return crc >>> 0;
}

/**
 * zlib CRC-32 over one span or several in sequence.
 * @param {ArrayLike<number>|ArrayLike<number>[]} spans
 * @returns {number} Unsigned.
 */
export function crc32Zlib(spans) {
  const list = spans.length && typeof spans[0] !== 'number' ? spans : [spans];
  let crc = 0xffffffff;
  for (const b of list)
    for (let i = 0; i < b.length; i++) {
      crc ^= b[i];
      for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  return (crc ^ 0xffffffff) >>> 0;
}
