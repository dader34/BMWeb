/**
 * @file Tokenizer for INPA's C-like script language (.IPS / .SRC). Every
 * token carries its line.
 */

/** Keywords, as opposed to identifiers. */
const IPOF_KEYWORDS = new Set([
  'MENU',
  'SCREEN',
  'STATEMACHINE',
  'STATE',
  'INIT',
  'ITEM',
  'LINE',
  'if',
  'else',
  'while',
  'return',
  'in',
  'out',
  'inout',
  'bool',
  'byte',
  'int',
  'long',
  'real',
  'string',
  'TRUE',
  'FALSE',
]);

/**
 * Two-character operators, matched before single ones.
 * @type {string[]}
 */
const IPOF_OPS3 = ['&&', '||', '^^', '<=', '>=', '==', '!='];

const IPOF_OPS1 = '+-*/<>=!&|^(){},;:%';

/**
 * A syntax error with its source line.
 */
class IpofSyntaxError extends Error {
  /**
   * @param {string} message
   * @param {number} line 1-based.
   */
  constructor(message, line) {
    super(`line ${line}: ${message}`);
    this.name = 'IpofSyntaxError';
    this.line = line;
  }
}

/**
 * Read a quoted string literal. A backslash is an ordinary character, except
 * that `\\` and `\"` stand for one backslash and a quote.
 * @param {string} src
 * @param {number} i Offset of the opening quote.
 * @param {number} line For errors.
 * @returns {{value: string, next: number}}
 */
function ipofLexString(src, i, line) {
  let s = '';
  let p = i + 1;
  while (p < src.length && src[p] !== '"') {
    if (src[p] === '\\' && (src[p + 1] === '\\' || src[p + 1] === '"')) {
      s += src[p + 1];
      p += 2;
      continue;
    }
    if (src[p] === '\n') throw new IpofSyntaxError('unterminated string', line);
    s += src[p];
    p += 1;
  }
  if (p >= src.length) throw new IpofSyntaxError('unterminated string', line);
  return { value: s, next: p + 1 };
}

/**
 * Read a numeric literal; a dot or exponent makes it a real, `0x` hex.
 * @param {string} src
 * @param {number} i Offset of the first digit, or of a leading dot.
 * @returns {{value: number, real: boolean, next: number}}
 */
function ipofLexNumber(src, i) {
  let p = i;
  if (src[p] === '0' && (src[p + 1] === 'x' || src[p + 1] === 'X')) {
    p += 2;
    while (p < src.length && /[0-9a-fA-F]/.test(src[p])) p += 1;
    return { value: parseInt(src.slice(i, p), 16), real: false, next: p };
  }
  let real = false;
  while (p < src.length && /[0-9]/.test(src[p])) p += 1;
  if (src[p] === '.' && /[0-9]/.test(src[p + 1] || '')) {
    real = true;
    p += 1;
    while (p < src.length && /[0-9]/.test(src[p])) p += 1;
  }
  if (src[p] === 'e' || src[p] === 'E') {
    const save = p;
    p += 1;
    if (src[p] === '+' || src[p] === '-') p += 1;
    if (/[0-9]/.test(src[p] || '')) {
      real = true;
      while (p < src.length && /[0-9]/.test(src[p])) p += 1;
    } else p = save;
  }
  const text = src.slice(i, p);
  return { value: real ? parseFloat(text) : parseInt(text, 10), real, next: p };
}

/**
 * Replace a source's comments with spaces, keeping its line breaks.
 * @param {string} src
 * @returns {string}
 */
function ipofBlankComments(src) {
  return String(src).replace(
    /"(?:\\["\\]|[^"\n])*"|\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g,
    (m) => (m[0] === '"' ? m : m.replace(/[^\n]/g, ' '))
  );
}

/**
 * Tokenize one INPA source file.
 * @param {string} src
 * @returns {Array<{kind: string, value: *, line: number, real?: boolean}>}
 *   `kind`: include, id, kw, str, num, op, state or eof.
 * @throws {IpofSyntaxError} On an unterminated string or an illegal character.
 */
function ipofLex(src) {
  const toks = [];
  let i = 0;
  let line = 1;
  while (i < src.length) {
    const c = src[i];
    if (c === '\n') {
      line += 1;
      i += 1;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      i += 1;
      continue;
    }
    if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i += 1;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') line += 1;
        i += 1;
      }
      i += 2;
      continue;
    }
    if (c === '#') {
      const m = /^#\s*include\s*"([^"]*)"/.exec(src.slice(i));
      if (m) {
        toks.push({ kind: 'include', value: m[1], line });
        i += m[0].length;
        continue;
      }
      // skip other directives
      while (i < src.length && src[i] !== '\n') i += 1;
      continue;
    }
    if (c === '"') {
      const r = ipofLexString(src, i, line);
      toks.push({ kind: 'str', value: r.value, line });
      i = r.next;
      continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      const r = ipofLexNumber(src, i);
      toks.push({
        kind: 'num',
        value: r.value,
        real: r.real,
        line,
      });
      i = r.next;
      continue;
    }
    if (c === '%' && /[A-Za-z_]/.test(src[i + 1] || '')) {
      // `%NAME` state label
      let p = i + 1;
      while (p < src.length && /[A-Za-z0-9_]/.test(src[p])) p += 1;
      toks.push({ kind: 'state', value: src.slice(i + 1, p), line });
      i = p;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let p = i;
      while (p < src.length && /[A-Za-z0-9_]/.test(src[p])) p += 1;
      const word = src.slice(i, p);
      toks.push({
        kind: IPOF_KEYWORDS.has(word) ? 'kw' : 'id',
        value: word,
        line,
      });
      i = p;
      continue;
    }
    const two = src.substr(i, 2);
    if (IPOF_OPS3.indexOf(two) >= 0) {
      toks.push({ kind: 'op', value: two, line });
      i += 2;
      continue;
    }
    if (IPOF_OPS1.indexOf(c) >= 0) {
      toks.push({ kind: 'op', value: c, line });
      i += 1;
      continue;
    }
    throw new IpofSyntaxError(
      `unexpected character ${JSON.stringify(c)}`,
      line
    );
  }
  toks.push({ kind: 'eof', value: null, line });
  return toks;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ipofLex,
    ipofBlankComments,
    IpofSyntaxError,
    IPOF_KEYWORDS,
  };
}
