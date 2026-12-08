/**
 * @file Vehicle order (FA) text: parse, rebuild, and the SA codes it carries.
 * Wire form: E46_#0303*BW32%0A08&N6TT|7531125$205$210+633L-1234
 *
 * - Keep each token's own marker and replay it on rebuild; never derive
 *   markers from category, or the module rejects the write.
 * - `#` is part of a date's value.
 */

/**
 * One marker-delimited token of the order, marker kept.
 * @typedef {object} FaToken
 * @property {string} marker - `$`, `#`, `+`, ...
 * @property {string} value - a date keeps its `#`
 * @property {string|undefined} field - sa, date, howort, ...
 */

/**
 * A parsed vehicle order.
 * @typedef {object} FaOrder
 * @property {string|null} br - Chassis (E46).
 * @property {string|null} date - `#`-prefixed (#0303).
 * @property {string|null} typ - Type key (BW32).
 * @property {string|null} lack - Paint code.
 * @property {string|null} polster - Upholstery code.
 * @property {string[]} zusbau - Additional build numbers.
 * @property {string[]} sa - SA option codes as written.
 * @property {string[]} howort - HO words (build codes, not options).
 * @property {string[]} ewort - E words.
 * @property {FaToken[]} tokens - Every token in order.
 * @property {string} raw - The trimmed input.
 */

(function (root) {
  'use strict';

  const VI = root.VehicleIdentity || (root.VehicleIdentity = {});

  /** Marker character to the order field it introduces. */
  const FA_MARKERS = {
    _: 'br',
    '#': 'date',
    '*': 'typ',
    '%': 'lack',
    '&': 'polster',
    '|': 'zusbau',
    $: 'sa',
    '+': 'howort',
    '-': 'ewort',
  };
  /** Any single marker character. */
  const FA_MARKER_RE = /[_#*%&|$+-]/;
  /** A marker followed by its run of non-marker characters. */
  const FA_TOKEN_RE = /([_#*%&|$+-])([^_#*%&|$+-]*)/g;

  /**
   * Parse an order's wire form into its fields.
   * @param {unknown} text
   * @returns {FaOrder|null} null when the text has no marker
   */
  function parseFa(text) {
    const raw = String(text == null ? '' : text).trim();
    if (!raw) return null;
    // The chassis is everything before the first marker.
    const first = raw.search(FA_MARKER_RE);
    if (first < 0) return null;
    const out = {
      br: raw.slice(0, first) || null,
      date: null,
      typ: null,
      lack: null,
      polster: null,
      zusbau: [],
      sa: [],
      howort: [],
      ewort: [],
      tokens: [],
      raw,
    };
    const re = new RegExp(FA_TOKEN_RE.source, 'g');
    let m;
    while ((m = re.exec(raw)) !== null) {
      const marker = m[1];
      // `#` stays in a date's value; other markers are separators.
      const value = (marker === '#' ? '#' : '') + m[2];
      const field = FA_MARKERS[marker];
      out.tokens.push({ marker, value, field });
      switch (field) {
        case 'br':
          if (m[2]) out.br = m[2];
          break;
        case 'date':
          out.date = value;
          break;
        case 'typ':
          out.typ = m[2];
          break;
        case 'lack':
          out.lack = m[2];
          break;
        case 'polster':
          out.polster = m[2];
          break;
        case 'zusbau':
          if (m[2]) out.zusbau.push(m[2]);
          break;
        case 'sa':
          if (m[2]) out.sa.push(m[2]);
          break;
        case 'howort':
          if (m[2]) out.howort.push(m[2]);
          break;
        case 'ewort':
          if (m[2]) out.ewort.push(m[2]);
          break;
        default:
          break;
      }
    }
    return out;
  }

  /**
   * Back to the wire form, replaying each token's own marker.
   * @param {FaOrder|null|undefined} fa
   * @returns {string} '' for no order
   */
  function formatFa(fa) {
    if (!fa) return '';
    let out = fa.br || '';
    for (const t of fa.tokens || []) {
      const v = t.marker === '#' ? String(t.value).replace(/^#/, '') : t.value;
      out += t.marker + v;
    }
    return out;
  }

  /**
   * An SA code as the catalogue writes it: numbers lose zero padding,
   * alphanumeric codes are kept whole.
   * @param {unknown} s
   * @returns {string|null} null for an empty token
   */
  function saCode(s) {
    const v = String(s == null ? '' : s)
      .trim()
      .toUpperCase();
    if (!v) return null;
    return /^\d+$/.test(v) ? String(parseInt(v, 10)) : v;
  }

  /**
   * Sort SA codes: numbers ascending first, then the rest in order.
   * @param {string} a
   * @param {string} b
   * @returns {number}
   */
  function saCompare(a, b) {
    const na = /^\d+$/.test(a);
    const nb = /^\d+$/.test(b);
    if (na && nb) return Number(a) - Number(b);
    return na === nb ? 0 : na ? -1 : 1;
  }

  /**
   * The normalised SA option codes an order carries (`$` tokens only).
   * @param {FaOrder|string|null|undefined} fa - A parsed order or its text.
   * @returns {string[]} Unique codes, numbers first.
   */
  function saCodesFromFa(fa) {
    const f = typeof fa === 'string' ? parseFa(fa) : fa;
    if (!f) return [];
    const out = [];
    for (const s of f.sa) {
      const k = saCode(s);
      if (k && !out.includes(k)) out.push(k);
    }
    return out.sort(saCompare);
  }

  const api = { FA_MARKERS, parseFa, formatFa, saCode, saCodesFromFa };
  Object.assign(VI, api);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
