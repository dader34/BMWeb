/**
 * @file Evaluates BMW's AUFTRAGSAUSDRUCK, the byte-coded equipment
 * expression that says whether a coding (SGET) row applies to this car.
 * Published as the `CodingAuftrag` global.
 *
 * - Operators: S<u16> code, '+' AND, ',' OR, '!' NOT, parens; '+' binds
 *   tighter than ','.
 * - Codes are the chassis keyword-table ids (CodingSelect.aswIds), not
 *   option numbers. Unknown codes are false; malformed input throws.
 */

/**
 * @typedef {{t: 'ref', id: number} | {t: '+' | ',' | '!' | '(' | ')'}} AuftragToken
 */

/**
 * @typedef {{op: 'ref', id: number}
 *   | {op: 'not', a: AuftragNode}
 *   | {op: 'and', a: AuftragNode, b: AuftragNode}
 *   | {op: 'or', a: AuftragNode, b: AuftragNode}} AuftragNode
 */

/**
 * A compiled expression.
 * @typedef {Object} AuftragProgram
 * @property {AuftragNode} tree
 * @property {number[]} refs - Codes referenced, in first-seen order.
 */

/**
 * The car's equipment codes: a Set, an array, or a predicate.
 * @typedef {Set<number|string> | Array<number|string> | ((id: number) => boolean)} EquipmentCodes
 */

(function (root) {
  'use strict';

  /** 'S': a u16 LE code follows. */
  const T_REF = 0x53;
  const T_AND = 0x2b;
  const T_OR = 0x2c;
  const T_NOT = 0x21;
  const T_LP = 0x28;
  const T_RP = 0x29;
  /** '\': continues in the next chunk. */
  const T_CONT = 0x5c;

  // ---- lexer ----

  /**
   * Bytes to tokens; continuation markers are dropped.
   * @param {ArrayLike<number>} bytes
   * @returns {AuftragToken[]}
   * @throws {Error}
   */
  function lex(bytes) {
    const b = Array.from(bytes, (x) => x & 0xff);
    /** @type {AuftragToken[]} */
    const out = [];
    for (let i = 0; i < b.length; i++) {
      const c = b[i];
      if (c === T_REF) {
        if (i + 2 >= b.length) {
          throw new Error('AUFTRAGSAUSDRUCK: truncated S token at ' + i);
        }
        out.push({ t: 'ref', id: b[i + 1] | (b[i + 2] << 8) });
        i += 2;
        continue;
      }
      if (c === T_AND) {
        out.push({ t: '+' });
        continue;
      }
      if (c === T_OR) {
        out.push({ t: ',' });
        continue;
      }
      if (c === T_NOT) {
        out.push({ t: '!' });
        continue;
      }
      if (c === T_LP) {
        out.push({ t: '(' });
        continue;
      }
      if (c === T_RP) {
        out.push({ t: ')' });
        continue;
      }
      if (c === T_CONT) continue;
      if (c === 0x00) continue; // NUL padding
      throw new Error(
        'AUFTRAGSAUSDRUCK: unexpected byte 0x' + c.toString(16) + ' at ' + i
      );
    }
    return out;
  }

  // ---- parser ----

  /**
   * Parse tokens into an expression tree.
   * @param {AuftragToken[]} tokens
   * @returns {AuftragNode}
   * @throws {Error}
   */
  function parse(tokens) {
    let pos = 0;
    const peek = () => tokens[pos];
    /**
     * Consume the next token, which must be of type `t`.
     * @param {string} t
     * @returns {AuftragToken}
     */
    const eat = (t) => {
      if (!tokens[pos] || tokens[pos].t !== t) {
        throw new Error(`AUFTRAGSAUSDRUCK: expected ${t} at token ${pos}`);
      }
      return tokens[pos++];
    };

    /** @returns {AuftragNode} */
    function atom() {
      const tk = peek();
      if (!tk)
        throw new Error('AUFTRAGSAUSDRUCK: unexpected end of expression');
      if (tk.t === 'ref') {
        pos++;
        return { op: 'ref', id: tk.id };
      }
      if (tk.t === '(') {
        eat('(');
        const e = expr();
        eat(')');
        return e;
      }
      throw new Error(`AUFTRAGSAUSDRUCK: unexpected token ${tk.t} at ${pos}`);
    }

    /** @returns {AuftragNode} */
    function unary() {
      if (peek() && peek().t === '!') {
        pos++;
        return { op: 'not', a: unary() };
      }
      return atom();
    }

    /** @returns {AuftragNode} AND chain */
    function and() {
      let l = unary();
      while (peek() && peek().t === '+') {
        pos++;
        l = { op: 'and', a: l, b: unary() };
      }
      return l;
    }

    /** @returns {AuftragNode} OR chain */
    function expr() {
      let l = and();
      while (peek() && peek().t === ',') {
        pos++;
        l = { op: 'or', a: l, b: and() };
      }
      return l;
    }

    const tree = expr();
    if (pos !== tokens.length) {
      throw new Error(`AUFTRAGSAUSDRUCK: trailing tokens at ${pos}`);
    }
    return tree;
  }

  // ---- evaluation ----

  /**
   * Evaluate a tree against a car.
   * @param {AuftragNode} node
   * @param {(id: number) => boolean} has
   * @returns {boolean}
   * @throws {Error}
   */
  function evalTree(node, has) {
    switch (node.op) {
      case 'ref':
        return !!has(node.id);
      case 'not':
        return !evalTree(node.a, has);
      case 'and':
        return evalTree(node.a, has) && evalTree(node.b, has);
      case 'or':
        return evalTree(node.a, has) || evalTree(node.b, has);
      default:
        throw new Error(
          'AUFTRAGSAUSDRUCK: bad node ' + /** @type {any} */ (node).op
        );
    }
  }

  /**
   * Build a numeric `has(id)` predicate.
   * @param {EquipmentCodes|null|undefined} codes
   * @returns {(id: number) => boolean}
   */
  function hasFrom(codes) {
    if (typeof codes === 'function') return codes;
    const set = new Set();
    for (const c of codes || []) {
      const n = typeof c === 'number' ? c : parseInt(String(c).trim(), 10);
      if (Number.isFinite(n)) set.add(n);
    }
    return (id) => set.has(id);
  }

  // ---- public API ----

  /**
   * Compile an expression to its tree and referenced codes.
   * @param {ArrayLike<number>} bytes
   * @returns {AuftragProgram}
   * @throws {Error}
   */
  function compile(bytes) {
    const tree = parse(lex(bytes));
    /** @type {number[]} */
    const refs = [];
    (function walk(n) {
      if (!n) return;
      if (n.op === 'ref') {
        if (!refs.includes(n.id)) refs.push(n.id);
        return;
      }
      walk(n.a);
      walk(/** @type {any} */ (n).b);
    })(tree);
    return { tree, refs };
  }

  /**
   * Whether a row applies to this car; an empty expression always applies.
   * @param {ArrayLike<number>|null|undefined} bytes
   * @param {EquipmentCodes|null|undefined} codes
   * @returns {boolean}
   * @throws {Error}
   */
  function matchesAuftrag(bytes, codes) {
    if (!bytes || !bytes.length) return true;
    const { tree } = compile(bytes);
    return evalTree(tree, hasFrom(codes));
  }

  /**
   * Render a tree as text, e.g. "(S99,S92+S3)+!S420".
   * @param {AuftragNode} node
   * @returns {string}
   */
  function toText(node) {
    switch (node.op) {
      case 'ref':
        return 'S' + node.id;
      case 'not': {
        const inner = toText(node.a);
        return '!' + (node.a.op === 'ref' ? inner : `(${inner})`);
      }
      case 'and': {
        /**
         * Parenthesise an OR operand.
         * @param {AuftragNode} n
         * @returns {string}
         */
        const w = (n) => (n.op === 'or' ? `(${toText(n)})` : toText(n));
        return `${w(node.a)}+${w(node.b)}`;
      }
      case 'or':
        return `${toText(node.a)},${toText(node.b)}`;
      default:
        return '?';
    }
  }

  const api = {
    lex,
    parse,
    compile,
    evalTree,
    matchesAuftrag,
    toText,
    hasFrom,
  };
  root.CodingAuftrag = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
