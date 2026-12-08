/**
 * @file Text, number and byte codecs shared by the EDIABAS VM and its
 * callers. Pure functions.
 */

/**
 * Code points for CP1252 bytes 0x80..0x9F (index = byte - 0x80).
 * @type {number[]}
 */
const CP1252_HIGH = [
  0x20ac, 0x81, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030,
  0x0160, 0x2039, 0x0152, 0x8d, 0x017d, 0x8f, 0x90, 0x2018, 0x2019, 0x201c,
  0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x9d,
  0x017e, 0x0178,
];

/** Byte for a character outside CP1252: '?'. */
const CP1252_REPLACEMENT = 0x3f;

/** Default significant digits for `flt2a`. */
const FLOAT_PRECISION = 4;

/**
 * Wire parameters decoded from set_communication_pars.
 * @typedef {Object} CommParams
 * @property {number} concept - Protocol concept (1..6 K-line, 0x10B..0x10D
 *   KWP2000, 0x10F BMW-FAST, 0x110 D-CAN).
 * @property {number} baud
 * @property {?number} timeout - Time to first answer byte, ms.
 * @property {?number} regen - Gap between telegrams, ms.
 * @property {?number} telEnd - Telegram-end timeout, ms.
 * @property {?number} timeoutNr78 - Response-pending (0x78) timeout, ms.
 * @property {number[]} params - Raw words.
 * @property {number[]} [answerLen] - set_answer_length pairs.
 * @property {number} [waitMs] - Pause owed before the next exchange.
 */

/** Text and number codecs. */
const Best2Codec = {
  CP1252_HIGH,

  /**
   * Bytes to text, CP1252.
   * @param {Uint8Array|number[]} b
   * @returns {string}
   */
  bytesStr(b) {
    let s = '';
    for (const x of b) {
      s += String.fromCharCode(
        x >= 0x80 && x <= 0x9f ? CP1252_HIGH[x - 0x80] : x
      );
    }
    return s;
  },

  /**
   * Text to bytes, CP1252; unmapped characters become '?'.
   * @param {string} str
   * @returns {Uint8Array}
   */
  strBytesCp1252(str) {
    const out = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      if (c <= 0xff) {
        out[i] = c;
        continue;
      }
      const k = CP1252_HIGH.indexOf(c);
      out[i] = k >= 0 ? 0x80 + k : CP1252_REPLACEMENT;
    }
    return out;
  },

  /**
   * Any value to CP1252 bytes of its string form.
   * @param {*} s
   * @returns {Uint8Array}
   */
  strBytes(s) {
    return Best2Codec.strBytesCp1252(String(s ?? ''));
  },

  /**
   * Decode text up to the first NUL.
   * @param {Uint8Array|number[]} b
   * @returns {string}
   */
  cstr(b) {
    const z = b.indexOf(0);
    return Best2Codec.bytesStr(z < 0 ? b : b.slice(0, z));
  },

  /**
   * EDIABAS StringToValue: 0x hex, 0y binary, else decimal cut at '.' or ','.
   * Anything not wholly a number gives 0.
   * @param {*} s
   * @returns {number}
   */
  strToValue(s) {
    const t = String(s ?? '').replace(/\s+$/, '');
    if (!t) return 0;
    const low = t.toLowerCase();
    if (low.startsWith('0x')) {
      const body = t.slice(2);
      if (!/^[0-9a-fA-F]+$/.test(body)) return 0;
      const v = parseInt(body, 16);
      return Number.isFinite(v) ? v : 0;
    }
    if (low.startsWith('0y')) {
      const body = t.slice(2);
      if (!/^[01]+$/.test(body)) return 0;
      const v = parseInt(body, 2);
      return Number.isFinite(v) ? v : 0;
    }
    if (low === '-' || low === '--') return 0;
    if (/^[a-z]/i.test(low)) return 0;
    const cut = t.trimStart().split(/[.,]/)[0];
    if (!/^[+-]?[0-9]+$/.test(cut)) return 0;
    const v = parseInt(cut, 10);
    return Number.isFinite(v) ? v : 0;
  },

  /**
   * Parse a float with either decimal separator.
   * @param {*} s
   * @returns {number} 0 when it does not parse.
   */
  parseNum(s) {
    if (s === undefined || s === null) return 0;
    const v = parseFloat(String(s).replace(',', '.'));
    return Number.isFinite(v) ? v : 0;
  },

  /**
   * Float to text as EDIABAS flt2a does: round half-even to `digits`
   * significant digits, then cut after the last kept digit.
   * @param {number} value
   * @param {number} [digits] - Significant digits (setflt).
   * @returns {string}
   */
  fltText(value, digits = FLOAT_PRECISION) {
    let v = Number(value);
    if (Number.isFinite(v) && v !== 0) {
      const scale = 10 ** (Math.floor(Math.log10(Math.abs(v))) + 1);
      const x = (v / scale) * 10 ** digits;
      let r = Math.round(x);
      if (Math.abs(x % 1) === 0.5 && r % 2 !== 0) r -= 1; // half to even
      v = scale * (r / 10 ** digits);
    }
    // Format to 15 significant digits to hide binary rounding noise.
    let s = Number.isFinite(v) ? String(Number(v.toPrecision(15))) : String(v);
    const em = /^(-?[\d.]+)e([+-])(\d+)$/.exec(s);
    if (em) s = `${em[1]}E${em[2]}${em[3].padStart(2, '0')}`;
    let count = 0;
    for (let i = 0; i < s.length; i++) {
      if (s[i] >= '0' && s[i] <= '9') {
        count++;
        if (count >= digits) {
          s = s.slice(0, i + 1);
          break;
        }
      }
    }
    return s;
  },

  /**
   * Read `n` bytes at `offset` as an unsigned little-endian number.
   * @param {Uint8Array|number[]} buf
   * @param {number} offset
   * @param {number} n
   * @returns {number}
   */
  leValue(buf, offset, n) {
    let v = 0;
    for (let k = n - 1; k >= 0; k--) v = v * 256 + (buf[offset + k] || 0);
    return v;
  },

  /**
   * Write an unsigned number as `n` little-endian bytes.
   * @param {number} value - Non-negative.
   * @param {number} n
   * @returns {Uint8Array}
   */
  leBytes(value, n) {
    const out = new Uint8Array(n);
    let v = value;
    for (let k = 0; k < n; k++) {
      out[k] = v & 0xff;
      v = Math.floor(v / 256);
    }
    return out;
  },

  /**
   * Decode set_communication_pars; the timing words sit at a
   * concept-specific index.
   * @param {number[]} words - Concept first.
   * @returns {CommParams}
   */
  decodeCommParams(words) {
    const c = words[0];
    const at = (i) => (i < words.length && words[i] > 0 ? words[i] : null);
    let timeout = null,
      regen = null,
      telEnd = null,
      timeoutNr78 = null;
    if (c >= 0x1 && c <= 0x6) {
      timeout = at(5);
      regen = at(6);
      telEnd = at(7);
    } else if (c === 0x10b || c === 0x10c || c === 0x10d) {
      timeout = at(2);
      regen = at(3);
      telEnd = at(4);
      timeoutNr78 = at(7);
    } else if (c === 0x10f) {
      timeout = at(2);
      regen = at(3);
      telEnd = at(4);
      timeoutNr78 = at(6);
    } else if (c === 0x110) {
      timeout = at(7);
      regen = at(8);
      timeoutNr78 = at(9);
    }
    // K-line timeout written as 0 means no limit (e.g. a long flash erase).
    const unbounded =
      c >= 0x1 && c <= 0x6 && words.length > 5 && words[5] === 0;
    return {
      concept: c,
      baud: words[1],
      timeout,
      unbounded,
      regen,
      telEnd,
      timeoutNr78,
      params: words,
    };
  },
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { Best2Codec, CP1252_HIGH, FLOAT_PRECISION };
}
