/**
 * @file XDF MATH equations (arithmetic only, e.g. "0.75*X-48"): parse,
 * evaluate, invert linear ones, and tally those that fail to compile. Adds
 * to `window.XDF`.
 */

(function (root) {
  'use strict';

  const XDF = root.XDF || (root.XDF = {});

  /**
   * @typedef {{ kind: 'num', value: number }} MathNum
   * @typedef {{ kind: 'var', name: string }} MathVar
   * @typedef {{ kind: 'neg', arg: MathNode }} MathNeg
   * @typedef {{ kind: 'binop', op: '+'|'-'|'*'|'/', left: MathNode, right: MathNode }} MathBinop
   * @typedef {MathNum|MathVar|MathNeg|MathBinop} MathNode
   */

  /** A MATH string outside the grammar, with the offending position. */
  class MathParseError extends Error {
    /**
     * @param {string} message
     * @param {string} source
     * @param {number} position
     */
    constructor(message, source, position) {
      super(`${message} at position ${position} of "${source}"`);
      this.name = 'MathParseError';
      this.source = source;
      this.position = position;
    }
  }

  /**
   * Parse a MATH string into an expression tree.
   * @param {string} src
   * @returns {MathNode}
   * @throws {MathParseError} On any token outside the grammar.
   */
  function parseMath(src) {
    let pos = 0;
    const skipWs = () => {
      while (pos < src.length && /\s/.test(src[pos])) pos++;
    };

    function parseNumber() {
      const start = pos;
      while (pos < src.length && /[0-9.]/.test(src[pos])) pos++;
      if (pos < src.length && (src[pos] === 'e' || src[pos] === 'E')) {
        pos++;
        if (src[pos] === '+' || src[pos] === '-') pos++;
        while (pos < src.length && /[0-9]/.test(src[pos])) pos++;
      }
      const text = src.slice(start, pos);
      const value = Number(text);
      if (!Number.isFinite(value))
        throw new MathParseError(`Invalid number "${text}"`, src, start);
      return { kind: 'num', value };
    }
    function parseIdent() {
      const start = pos;
      while (pos < src.length && /[A-Za-z0-9_]/.test(src[pos])) pos++;
      return { kind: 'var', name: src.slice(start, pos).toUpperCase() };
    }
    function parseFactor() {
      skipWs();
      const ch = src[pos];
      if (ch === undefined)
        throw new MathParseError('Unexpected end of expression', src, pos);
      if (ch === '-') {
        pos++;
        return { kind: 'neg', arg: parseFactor() };
      }
      if (ch === '+') {
        pos++;
        return parseFactor();
      }
      if (ch === '(') {
        pos++;
        const inner = parseExpr();
        skipWs();
        if (src[pos] !== ')')
          throw new MathParseError("Expected ')'", src, pos);
        pos++;
        return inner;
      }
      if (/[0-9.]/.test(ch)) return parseNumber();
      if (/[A-Za-z_]/.test(ch)) return parseIdent();
      throw new MathParseError(`Unexpected "${ch}"`, src, pos);
    }
    function parseTerm() {
      let left = parseFactor();
      for (;;) {
        skipWs();
        const ch = src[pos];
        if (ch !== '*' && ch !== '/') return left;
        pos++;
        left = { kind: 'binop', op: ch, left, right: parseFactor() };
      }
    }
    function parseExpr() {
      let left = parseTerm();
      for (;;) {
        skipWs();
        const ch = src[pos];
        if (ch !== '+' && ch !== '-') return left;
        pos++;
        left = { kind: 'binop', op: ch, left, right: parseTerm() };
      }
    }
    const expr = parseExpr();
    skipWs();
    if (pos < src.length)
      throw new MathParseError(`Unexpected "${src[pos]}"`, src, pos);
    return expr;
  }

  /**
   * Evaluate an expression tree.
   * @param {MathNode} expr
   * @param {Object<string, number>} vars - Upper-cased names.
   * @returns {number}
   * @throws {Error} On an unbound variable or a malformed node.
   */
  function evalMath(expr, vars) {
    switch (expr.kind) {
      case 'num':
        return expr.value;
      case 'var': {
        const v = vars[expr.name];
        if (typeof v !== 'number')
          throw new Error(`Unbound variable "${expr.name}"`);
        return v;
      }
      case 'neg':
        return -evalMath(expr.arg, vars);
      case 'binop': {
        const l = evalMath(expr.left, vars),
          r = evalMath(expr.right, vars);
        switch (expr.op) {
          case '+':
            return l + r;
          case '-':
            return l - r;
          case '*':
            return l * r;
          case '/':
            return l / r;
        }
      }
    }
    throw new Error('bad expr node');
  }

  /**
   * Count of uncompilable equations, which fall back to raw values; shown to
   * the user via parseXdf's `mathFailures`.
   * @type {Map<string, number>}
   */
  const mathMisses = new Map();

  /**
   * Count one failed compile.
   * @param {string|null|undefined} eq
   * @returns {void}
   */
  function noteMathMiss(eq) {
    const k = String(eq == null ? '(none)' : eq).slice(0, 120);
    mathMisses.set(k, (mathMisses.get(k) || 0) + 1);
  }

  /**
   * Failed equations, most frequent first.
   * @returns {{ equation: string, count: number }[]}
   */
  function mathMissReport() {
    return [...mathMisses.entries()]
      .map(([equation, count]) => ({ equation, count }))
      .sort((a, b) => b.count - a.count);
  }

  /**
   * Compile a MATH string to a raw-to-engineering function.
   * @param {string} src
   * @param {string} [varName] - Default "X".
   * @returns {(x: number) => number}
   * @throws {MathParseError}
   */
  function compileMath(src, varName) {
    varName = (varName || 'X').toUpperCase();
    const ast = parseMath(src);
    return (x) => evalMath(ast, { [varName]: x });
  }

  /**
   * The tree as aX + b, or null when non-linear.
   * @param {MathNode} expr
   * @param {string} [varName] - Default "X".
   * @returns {{ a: number, b: number }|null}
   */
  function linearize(expr, varName) {
    const v = (varName || 'X').toUpperCase();
    switch (expr.kind) {
      case 'num':
        return { a: 0, b: expr.value };
      case 'var':
        return expr.name === v ? { a: 1, b: 0 } : null;
      case 'neg': {
        const inner = linearize(expr.arg, v);
        if (!inner) return null;
        return {
          a: inner.a === 0 ? 0 : -inner.a,
          b: inner.b === 0 ? 0 : -inner.b,
        };
      }
      case 'binop': {
        const l = linearize(expr.left, v),
          r = linearize(expr.right, v);
        if (!l || !r) return null;
        switch (expr.op) {
          case '+':
            return { a: l.a + r.a, b: l.b + r.b };
          case '-':
            return { a: l.a - r.a, b: l.b - r.b };
          case '*':
            if (l.a === 0) return { a: l.b * r.a, b: l.b * r.b };
            if (r.a === 0) return { a: r.b * l.a, b: r.b * l.b };
            return null;
          case '/':
            if (r.a !== 0) return null;
            if (r.b === 0) return null;
            return { a: l.a / r.b, b: l.b / r.b };
        }
      }
    }
    return null;
  }

  /**
   * Engineering-to-raw inverse of a linear MATH string.
   * @param {string} src
   * @param {string} [varName] - Default "X".
   * @returns {((y: number) => number)|null} null when not invertible.
   * @throws {MathParseError}
   */
  function invertLinear(src, varName) {
    const lin = linearize(parseMath(src), varName);
    if (!lin || lin.a === 0) return null;
    const { a, b } = lin;
    return (y) => (y - b) / a;
  }

  Object.assign(XDF, {
    parseMath,
    evalMath,
    compileMath,
    linearize,
    invertLinear,
    MathParseError,
    mathMisses,
    noteMathMiss,
    mathMissReport,
  });
})(typeof window !== 'undefined' ? window : this);
