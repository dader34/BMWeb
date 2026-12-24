/**
 * @file Tuning screen: pattern parsing and byte search for the hex find box.
 */

/* exported tnLowerBound, tnSearchAll, tnParseHexPattern, tnParseHexByte, tnParseTextPattern */

/**
 * Index of the first hit >= off, or hits.length.
 * @param {Int32Array|number[]} hits - sorted
 * @param {number} off
 * @returns {number}
 */
function tnLowerBound(hits, off) {
  let lo = 0;
  let hi = hits.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (hits[mid] < off) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Every offset where `pat` occurs in `bytes`.
 * @param {Uint8Array} bytes
 * @param {Uint8Array|null} pat
 * @returns {number[]}
 */
function tnSearchAll(bytes, pat) {
  const out = [];
  if (!pat || !pat.length || pat.length > bytes.length) return out;
  const last = bytes.length - pat.length;
  const p0 = pat[0];
  for (let i = 0; i <= last; i++) {
    if (bytes[i] !== p0) continue;
    let j = 1;
    while (j < pat.length && bytes[i + j] === pat[j]) j++;
    if (j === pat.length) out.push(i);
  }
  return out;
}

/**
 * Hex text to bytes, ignoring separators; null on an odd digit count.
 * @param {string} text
 * @returns {Uint8Array|null}
 */
function tnParseHexPattern(text) {
  const clean = text.replace(/(0x)|[^0-9a-fA-F]/g, '');
  if (!clean.length || clean.length % 2) return null;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++)
    out[i] = parseInt(clean.substr(i * 2, 2), 16);
  return out;
}

/**
 * One byte typed as hex, with or without 0x; null when it is not one.
 * @param {string} text
 * @returns {number|null}
 */
function tnParseHexByte(text) {
  const m = /^(?:0x)?([0-9a-f]{1,2})$/i.exec(text.trim());
  return m ? parseInt(m[1], 16) : null;
}

/**
 * Text as Latin-1 bytes (firmware strings are single-byte).
 * @param {string} text
 * @returns {Uint8Array|null}
 */
function tnParseTextPattern(text) {
  if (!text.length) return null;
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}
