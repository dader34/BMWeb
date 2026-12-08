/**
 * @file The central coding key (ZCS): validate, parse and build its three
 * keys, GM (model), SA (equipment bits) and VN (version), each a hex body
 * plus a Mod-36 check char, packed into a 20-byte region. Published as `CodingZcs`.
 */

/**
 * One parsed key.
 * @typedef {Object} ZcsKey
 * @property {string} value - body + check char.
 * @property {string} body - uppercase hex.
 * @property {string} check
 * @property {boolean} valid - check char matches.
 */

/**
 * The three keys of a ZCS region.
 * @typedef {Object} ZcsRegion
 * @property {ZcsKey} gm
 * @property {ZcsKey} sa
 * @property {ZcsKey} vn
 * @property {number} [offset] - region offset in the image.
 */

(function (root) {
  'use strict';

  const CodingEncode =
    typeof window !== 'undefined' && window.CodingEncode
      ? window.CodingEncode
      : require('./encode.js');

  const { mod36 } = CodingEncode;

  /** Body lengths in hex chars. */
  const GM_LEN = 8;
  const SA_LEN = 16;
  const VN_LEN = 10;
  const REGION_LEN = 20;

  // ---- validation ----

  /**
   * Hex string of exactly `len` chars?
   * @param {unknown} s
   * @param {number} len
   * @returns {boolean}
   */
  function isValidHex(s, len) {
    return typeof s === 'string' && s.length === len && /^[0-9A-F]+$/i.test(s);
  }

  /**
   * @param {string} body
   * @returns {string|null} an error, or null when valid.
   */
  function validateGm(body) {
    if (!isValidHex(body, GM_LEN)) return 'GM must be 8 hex chars';
    return null;
  }

  /**
   * @param {string} body
   * @returns {string|null} an error, or null when valid.
   */
  function validateSa(body) {
    if (!isValidHex(body, SA_LEN)) return 'SA must be 16 hex chars';
    return null;
  }

  /**
   * @param {string} body
   * @returns {string|null} an error, or null when valid.
   */
  function validateVn(body) {
    if (!isValidHex(body, VN_LEN)) return 'VN must be 10 hex chars';
    return null;
  }

  // ---- add check char ----

  /**
   * GM body plus check char.
   * @param {string} body - 8 hex chars.
   * @returns {string}
   * @throws {Error} when the body is not valid.
   */
  function formatGm(body) {
    const err = validateGm(body);
    if (err) throw new Error(err);
    return body.toUpperCase() + mod36('C1', body.toUpperCase());
  }

  /**
   * SA body plus check char.
   * @param {string} body - 16 hex chars.
   * @returns {string}
   * @throws {Error} when the body is not valid.
   */
  function formatSa(body) {
    const err = validateSa(body);
    if (err) throw new Error(err);
    return body.toUpperCase() + mod36('C2', body.toUpperCase());
  }

  /**
   * VN body plus check char.
   * @param {string} body - 10 hex chars.
   * @returns {string}
   * @throws {Error} when the body is not valid.
   */
  function formatVn(body) {
    const err = validateVn(body);
    if (err) throw new Error(err);
    return body.toUpperCase() + mod36('C3', body.toUpperCase());
  }

  // ---- drop check char ----

  /**
   * @param {string} value - 8 or 9 chars.
   * @returns {string} 8 uppercase chars.
   */
  function stripGmCheck(value) {
    return String(value).slice(0, GM_LEN).toUpperCase();
  }

  /**
   * @param {string} value - 16 or 17 chars.
   * @returns {string} 16 uppercase chars.
   */
  function stripSaCheck(value) {
    return String(value).slice(0, SA_LEN).toUpperCase();
  }

  /**
   * VN body; a short value is zero-padded.
   * @param {string} value
   * @returns {string} 10 uppercase chars.
   */
  function stripVnCheck(value) {
    const s = String(value).toUpperCase();
    return s.length >= VN_LEN ? s.slice(0, VN_LEN) : s.padEnd(VN_LEN, '0');
  }

  // ---- verify check char ----

  /**
   * @param {string} value - body + check.
   * @returns {boolean}
   */
  function verifyGm(value) {
    if (value.length !== GM_LEN + 1) return false;
    const body = value.slice(0, GM_LEN);
    const check = value[GM_LEN];
    return check === mod36('C1', body);
  }

  /**
   * @param {string} value - body + check.
   * @returns {boolean}
   */
  function verifySa(value) {
    if (value.length !== SA_LEN + 1) return false;
    const body = value.slice(0, SA_LEN);
    const check = value[SA_LEN];
    return check === mod36('C2', body);
  }

  /**
   * @param {string} value - body + check.
   * @returns {boolean}
   */
  function verifyVn(value) {
    if (value.length !== VN_LEN + 1) return false;
    const body = value.slice(0, VN_LEN);
    const check = value[VN_LEN];
    return check === mod36('C3', body);
  }

  // ---- blank keys ----
  /**
   * Is the body blank (all F, all 0, or empty)? Never decode a blank SA as options.
   * @param {string} body - without check char.
   * @returns {boolean}
   */
  function isBlankKeyBody(body) {
    const h = String(body || '')
      .replace(/[^0-9A-Fa-f]/g, '')
      .toUpperCase();
    if (!h.length) return true;
    return /^F+$/.test(h) || /^0+$/.test(h);
  }

  /**
   * Is the SA key blank? Accepts a bare body, body+check, or "C2...-S" form.
   * @param {string} value
   * @returns {boolean}
   */
  function isBlankSaKey(value) {
    let v = String(value || '')
      .trim()
      .toUpperCase();
    v = v.replace(/^C[123]/, '');
    // Non-hex check chars and separators drop out.
    const hex = v.replace(/[^0-9A-F]/g, '');
    const body = hex.length >= SA_LEN ? hex.slice(0, SA_LEN) : hex;

    return isBlankKeyBody(body);
  }

  // ---- region ----

  /**
   * Uppercase hex of a byte range.
   * @param {number[]|Uint8Array} bytes
   * @param {number} from
   * @param {number} to - exclusive.
   * @returns {string}
   */
  function hexOf(bytes, from, to) {
    return Array.from(bytes.slice(from, to), (b) =>
      ('0' + (b & 0xff).toString(16)).slice(-2)
    )
      .join('')
      .toUpperCase();
  }

  /**
   * Parse the three keys of a 20-byte ZCS region.
   * @param {number[]|Uint8Array} bytes
   * @returns {ZcsRegion}
   * @throws {Error} when fewer than 20 bytes are given.
   */
  function parseZcsRegion(bytes) {
    if (bytes.length < REGION_LEN) {
      throw new Error('ZCS region must be at least 20 bytes');
    }

    const gmHex = hexOf(bytes, 0, 4);
    const gmCheck = String.fromCharCode(bytes[4] & 0xff);
    const gm = gmHex + gmCheck;

    const saHex = hexOf(bytes, 5, 13);
    const saCheck = String.fromCharCode(bytes[13] & 0xff);
    const sa = saHex + saCheck;

    const vnHex = hexOf(bytes, 14, 19);
    const vnCheck = String.fromCharCode(bytes[19] & 0xff);
    const vn = vnHex + vnCheck;

    return {
      gm: { value: gm, body: gmHex, check: gmCheck, valid: verifyGm(gm) },
      sa: { value: sa, body: saHex, check: saCheck, valid: verifySa(sa) },
      vn: { value: vn, body: vnHex, check: vnCheck, valid: verifyVn(vn) },
    };
  }

  /**
   * Build a new 20-byte ZCS region from three validated bodies.
   * @param {string} gmBody
   * @param {string} saBody
   * @param {string} vnBody
   * @returns {Uint8Array}
   * @throws {Error} when any body is not valid.
   */
  function buildZcsRegion(gmBody, saBody, vnBody) {
    const err = validateGm(gmBody) || validateSa(saBody) || validateVn(vnBody);
    if (err) throw new Error(err);
    return CodingEncode.buildZcsRegion(
      gmBody.toUpperCase(),
      saBody.toUpperCase(),
      vnBody.toUpperCase(),
      0,
      new Uint8Array(REGION_LEN)
    );
  }

  // ---- equipment filter ----

  /**
   * The bit indices (0..63, not option numbers) set in an SA body.
   * @param {string} saBody - 16 hex chars.
   * @returns {string[]} e.g. `['003', '017']`; empty when malformed.
   */
  function extractSaCodes(saBody) {
    const codes = [];
    const hex = String(saBody).replace(/[^0-9A-F]/gi, '');
    if (hex.length !== SA_LEN) return codes;

    for (let i = 0; i < SA_LEN; i += 2) {
      const byte = parseInt(hex.substr(i, 2), 16);
      for (let bit = 0; bit < 8; bit++) {
        if (byte & (1 << bit)) {
          // Byte index * 8 + bit, low bit first.
          const bitIdx = (i / 2) * 8 + bit;
          codes.push(String(bitIdx).padStart(3, '0'));
        }
      }
    }
    return codes;
  }

  /**
   * Show a field for these SA codes? Any one of `field.asw` (space-separated)
   * is enough; no list means always.
   * @param {{asw?: string}|null|undefined} field
   * @param {string[]|null|undefined} saCodes
   * @returns {boolean}
   */
  function matchesAsw(field, saCodes) {
    if (!field || !field.asw) return true;
    const required = String(field.asw).split(/\s+/).filter(Boolean);
    if (!required.length) return true;
    if (!saCodes || !saCodes.length) return false;
    return required.some((sa) => saCodes.includes(sa));
  }

  const api = {
    validateGm,
    validateSa,
    validateVn,
    verifyGm,
    verifySa,
    verifyVn,

    formatGm,
    formatSa,
    formatVn,
    stripGmCheck,
    stripSaCheck,
    stripVnCheck,

    parseZcsRegion,
    buildZcsRegion,

    extractSaCodes,
    matchesAsw,

    isBlankKeyBody,
    isBlankSaKey,
  };

  root.CodingZcs = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
