/**
 * @file Compiles the AST to the same token stream walk() reads from an .IPO,
 * with byte offsets in walk()'s coordinates.
 *
 * Control flow uses the shapes the decompiler recognises, so round trips keep it.
 */

/** Literal type -> pool type letter. */
const IPOF_LIT_TAG = {
  bool: 'b',
  byte: 'y',
  int: 'i',
  long: 'l',
  real: 'd',
  string: 's',
};

/** Types a literal takes from its context. */
const IPOF_NUM_TYPES = new Set(['byte', 'int', 'long', 'real']);

/** Operators whose result is a bool. */
const IPOF_BOOL_OPS = new Set([
  '==',
  '!=',
  '<',
  '>',
  '<=',
  '>=',
  '&&',
  '||',
  '^^',
  '!',
]);

/**
 * The type a literal is stored as.
 * @param {{type: string, value: *}} x The literal node.
 * @param {string|null} [want] The type its context asks for.
 * @returns {string}
 */
function ipofLiteralType(x, want) {
  if (x.type !== 'int') return x.type;
  if (IPOF_NUM_TYPES.has(want)) return want;
  return want === 'bool' && (x.value === 0 || x.value === 1) ? 'bool' : 'int';
}

/** Slot scopes. */
const IPOF_SC_GLOBAL = 0;
const IPOF_SC_LOCAL = 2;

/** Procref kinds of a state machine and a state label. */
const IPOF_REF_MACHINE = 0x42;
const IPOF_REF_STATE = 0x43;

/** Procref kind of a builtin named without a call, which does nothing. */
const IPOF_REF_BUILTIN = 0x81;

/** Proc kind -> procref kind. */
const IPOF_REF_KIND = {
  screen: 0x40,
  menu: 0x41,
  state: IPOF_REF_MACHINE,
  func: 0x00,
};

/** The builtins that enter a machine and move to a state. */
const IPOF_SET_MACHINE = 0x05;
const IPOF_SET_STATE = 0x06;
const IPOF_STATE_CALLS = new Set(['setstate', 'setstatemachine']);

/** Tokens that open a section. */
const IPOF_SECTION_OPS = new Set(['ITEM', 'LINE', 'state']);

/**
 * Builds one proc's token list; finish() assigns offsets and resolves jumps.
 */
class IpofProcEmitter {
  /**
   * @param {IpofCompiler} c
   * @param {Object} proc The proc AST node.
   */
  constructor(c, proc) {
    this.c = c;
    this.proc = proc;
    this.toks = [];
    this.fixups = []; // {tok, label}
    this.labels = new Map(); // label -> token index
    this.slots = new Map(); // name -> {n, scope, ref, type}
    this.states = new Map(); // state label -> index
    this.base = 1; // token index the decoder counts jumps from
    this.shift = 0; // token index the current block starts at
  }

  /**
   * Append a token.
   * @param {Object} t
   * @returns {Object} The same token.
   */
  push(t) {
    this.toks.push(t);
    return t;
  }

  /**
   * A new unique label.
   * @returns {string}
   */
  label() {
    this._nlabel = (this._nlabel || 0) + 1;
    return `L${this._nlabel}`;
  }

  /**
   * Bind a label to the next token.
   * @param {string} l
   * @returns {void}
   */
  mark(l) {
    this.labels.set(l, this.toks.length);
  }

  /**
   * Emit a jump to a label, resolved in finish().
   * @param {string} op 'jump' or 'jfalse'.
   * @param {string} l
   * @returns {void}
   */
  jumpTo(op, l) {
    const t = this.push({ op, to: 0 });
    this.fixups.push({
      tok: t,
      label: l,
      base: this.base,
      shift: this.shift || this.base,
    });
  }

  /**
   * A token's byte length: 4, except for the inline headers.
   * @param {Object} t
   * @returns {number}
   */
  static size(t) {
    if (t.op === 'ITEM' || t.op === 'LINE') {
      // type + empty name + u16 id + u16 nr + label \n + keys \n + marker + u16 size
      return 6 + t.label.length + 1 + (t.keys || '').length + 1 + 3;
    }
    if (t.op === 'state') return t.name.length + 1 + 4 + 1;
    return 4;
  }

  /**
   * Assign byte offsets and resolve jump targets. As in a decoded file, a
   * jump inside a state counts its distance from the proc's own block.
   * @param {number} start Offset of the first token.
   * @returns {number} Offset just past the proc.
   */
  finish(start) {
    let at = start;
    const offs = [];
    for (const t of this.toks) {
      offs.push(at);
      t.at = at;
      at += IpofProcEmitter.size(t);
    }
    offs.push(at); // a jump past the last token
    for (const f of this.fixups) {
      const idx = this.labels.get(f.label);
      const to = offs[idx === undefined ? this.toks.length : idx];
      f.tok.to = to - offs[f.shift] + offs[f.base];
    }
    return at;
  }
}

/**
 * Compiles a parsed file into an exec object.
 */
class IpofCompiler {
  /**
   * @param {{includes: string[], globals: Object[], procs: Object[]}} ast
   * @param {Object} [opts]
   * @param {Object<string, number>} [opts.builtins] Builtin name -> number.
   * @param {string[]} [opts.imports] DLL import names, by index.
   * @param {Object<string, Object>} [opts.protos] Prototypes by name.
   * @param {string[]} [opts.includes] Names the script includes.
   */
  constructor(ast, opts) {
    const o = opts || {};
    this.ast = ast;
    this.builtins = o.builtins || {};
    this.imports = o.imports || [];
    this.includes = o.includes || [];
    this.protos = o.protos || {};
    this.protosByNumber = new Map(); // builtin number -> prototype
    for (const name of Object.keys(this.protos)) {
      const n = this.builtins[name];
      if (n !== undefined && !this.protosByNumber.has(n))
        this.protosByNumber.set(n, this.protos[name]);
    }
    this.errors = [];
    this.globals = new Map(); // name -> {n, type}
    this.procIds = new Map(); // name -> {kind, id}
    this.signatures = new Map(); // name -> {modes, types}
  }

  /**
   * Record a compile error.
   * @param {string} message
   * @param {number} line
   * @returns {void}
   */
  error(message, line) {
    this.errors.push({ message, line, text: `line ${line}: ${message}` });
  }

  /**
   * Assign global slots and proc ids, then compile every proc.
   * @returns {{ecu: string, procs: Object, byid: Object, errors: Object[]}}
   */
  compile() {
    // slot 0 is reserved
    let slot = 1;
    for (const g of this.ast.globals) {
      if (!this.globals.has(g.name))
        this.globals.set(g.name, { n: slot++, type: g.type });
    }
    // ids count per kind
    const nextId = {
      func: 0,
      menu: 0,
      screen: 0,
      state: 0,
    };
    // on duplicate definitions the script's (last) one wins
    const kept = [];
    for (let k = this.ast.procs.length - 1; k >= 0; k -= 1) {
      const p = this.ast.procs[k];
      if (this.procIds.has(p.name)) continue;
      this.procIds.set(p.name, { kind: p.kind, id: 0 });
      kept.unshift(p);
    }
    this.ast.procs = kept;
    this.procIds.clear();
    for (const p of kept) {
      // the decoder's name for a state machine
      const kind = p.kind === 'statemachine' ? 'state' : p.kind;
      this.procIds.set(p.name, { kind, id: nextId[kind]++ });
      this.signatures.set(p.name, {
        modes: p.params.map((x) => x.mode),
        types: p.params.map((x) => x.type),
      });
    }
    const procs = {};
    const byid = {};
    let at = 0;
    const startup = this.startupProc();
    if (startup) this.ast.procs.unshift(startup);
    for (const p of this.ast.procs) {
      const e = new IpofProcEmitter(this, p);
      try {
        this.emitProc(e, p);
      } catch (err) {
        if (!(err instanceof IpofSyntaxError)) throw err;
        this.error(err.message.replace(/^line \d+: /, ''), err.line);
      }
      at = e.finish(at) + 32; // room for the next declaration header
      procs[p.name] = e.toks;
      const id = this.procIds.get(p.name);
      if (id) byid[`${id.kind}:${id.id}`] = p.name;
    }
    return {
      ecu: this.ecu || 'script',
      procs,
      byid,
      globals: ['void', ...[...this.globals.values()].map((g) => g.type)],
      errors: this.errors,
    };
  }

  /**
   * A startup proc holding the global initialisers, or null.
   * @returns {Object|null}
   */
  startupProc() {
    const body = this.ast.globals
      .filter((g) => g.init)
      .map((g) => ({
        node: 'assign',
        name: g.name,
        value: g.init,
        line: g.line,
      }));
    if (!body.length) return null;
    const name = '__inpa_startup__';
    if (this.procIds.has(name)) return null;
    this.procIds.set(name, { kind: 'func', id: 900 });
    return {
      node: 'proc',
      kind: 'func',
      name,
      params: [],
      locals: [],
      body,
      line: 0,
    };
  }

  /**
   * Compile one proc.
   * @param {IpofProcEmitter} e
   * @param {Object} p The proc node.
   * @returns {void}
   */
  emitProc(e, p) {
    // params, then locals
    let n = 0;
    for (const par of p.params) {
      e.slots.set(par.name, {
        n: n++,
        scope: IPOF_SC_LOCAL,
        ref: par.mode === 'out' || par.mode === 'inout',
        type: par.type,
      });
    }
    for (const l of p.locals) {
      e.slots.set(l.name, {
        n: n++,
        scope: IPOF_SC_LOCAL,
        ref: false,
        type: l.type,
      });
    }
    for (const s of p.sections || [])
      if (s.node === 'STATE') this.addState(e, s.name);
    const header = e.push({ op: 'block', dwords: 0 });
    for (const l of p.locals) {
      // initialised: a literal push; otherwise a typed decl
      if (l.init) this.emitExpr(e, l.init, p, l.type);
      else e.push({ op: 'decl', type: l.type });
    }
    const end = e.label();
    e.endLabel = end;
    if (p.kind === 'screen') {
      // what precedes the first LINE is a section of its own
      this.emitSection(e, { node: 'LINE', nr: 0, label: '', body: p.body }, p);
    } else {
      this.emitBlock(e, p.body, p);
    }
    e.mark(end);
    if (p.kind === 'func') e.push({ op: 'ret' });
    const first = e.toks.findIndex((t) => IPOF_SECTION_OPS.has(t.op));
    header.dwords = (first < 0 ? e.toks.length : first) - 1;
    for (const s of p.sections || []) this.emitSection(e, s, p);
  }

  /**
   * Compile one ITEM / LINE / STATE section.
   * @param {IpofProcEmitter} e
   * @param {Object} s The section node.
   * @param {Object} p The enclosing proc.
   * @returns {void}
   */
  emitSection(e, s, p) {
    let exit = null;
    if (s.node === 'STATE') {
      this.emitState(e, s.name);
      // the state block's size word, which a decoded file shows as a jump
      exit = e.push({ op: 'jump', to: 0 });
      e.shift = e.toks.length;
    } else {
      const t = {
        op: s.node,
        nr: s.nr,
        label: s.label,
        dwords: 0,
      };
      if (s.keys) t.keys = s.keys;
      e.push(t);
      e.base = e.toks.length;
      e.shift = 0;
    }
    const mark = e.toks.length;
    const end = e.label();
    const outer = e.endLabel;
    e.endLabel = end;
    this.emitBlock(e, s.body, p);
    e.mark(end);
    e.endLabel = outer;
    if (exit) {
      e.fixups.push({ tok: exit, label: end, base: e.base, shift: e.shift });
    } else {
      e.toks[mark - 1].dwords = e.toks.length - mark;
    }
  }

  /**
   * Number a state label within its machine.
   * @param {IpofProcEmitter} e
   * @param {string} name
   * @returns {number}
   */
  addState(e, name) {
    if (!e.states.has(name)) e.states.set(name, e.states.size);
    return e.states.get(name);
  }

  /**
   * Emit a state label.
   * @param {IpofProcEmitter} e
   * @param {string} name
   * @returns {void}
   */
  emitState(e, name) {
    e.push({ op: 'state', name: `%${name}`, index: this.addState(e, name) });
  }

  /**
   * @param {IpofProcEmitter} e
   * @param {Object[]} body
   * @param {Object} p The enclosing proc.
   * @returns {void}
   */
  emitBlock(e, body, p) {
    for (const s of body) this.emitStmt(e, s, p);
  }

  /**
   * @param {IpofProcEmitter} e
   * @param {Object} s The statement node.
   * @param {Object} p The enclosing proc.
   * @returns {void}
   */
  emitStmt(e, s, p) {
    if (s.node === 'empty') return;
    if (s.node === 'block') {
      this.emitBlock(e, s.body, p);
      return;
    }
    if (s.node === 'label') {
      this.emitState(e, s.name);
      return;
    }
    if (s.node === 'return') {
      // a jump to the body's end
      e.jumpTo('jump', e.endLabel);
      return;
    }
    if (s.node === 'assign') {
      const slot = this.resolveSlot(e, s.name, s.line);
      this.emitExpr(e, s.value, p, slot.type);
      const t = { op: 'store', n: slot.n, sc: slot.scope };
      if (slot.ref) t.ref = true;
      e.push(t);
      // statement separator clears the stack
      e.push({ op: 'stmt', n: 1 });
      return;
    }
    if (s.node === 'callstmt') {
      this.emitCall(e, s.call, p);
      return;
    }
    if (s.node === 'expr') {
      this.emitExpr(e, s.value, p);
      e.push({ op: 'stmt', n: 1 });
      return;
    }
    if (s.node === 'if') {
      this.emitExpr(e, s.cond, p);
      e.push({ op: 'stmt', n: 1 });
      const alt = e.label();
      e.jumpTo('jfalse', alt);
      this.emitStmt(e, s.then, p);
      if (s.alt) {
        const done = e.label();
        e.jumpTo('jump', done);
        e.mark(alt);
        this.emitStmt(e, s.alt, p);
        e.mark(done);
      } else {
        e.mark(alt);
      }
      return;
    }
    if (s.node === 'while') {
      const top = e.label();
      const done = e.label();
      e.mark(top);
      this.emitExpr(e, s.cond, p);
      e.push({ op: 'stmt', n: 1 });
      e.jumpTo('jfalse', done);
      this.emitStmt(e, s.body, p);
      e.jumpTo('jump', top);
      e.mark(done);
      return;
    }
    this.error(`cannot compile a ${s.node} statement`, s.line);
  }

  /**
   * Compile one call.
   * @param {IpofProcEmitter} e
   * @param {Object} c The call node.
   * @param {Object} p The enclosing proc.
   * @returns {void}
   */
  emitCall(e, c, p) {
    e.push({ op: 'frame' });
    const proc = this.procIds.get(c.name);
    const sig = this.signature(c.name);
    c.args.forEach((a, k) => {
      const byRef = sig.modes[k] === 'out' || sig.modes[k] === 'inout';
      this.emitArg(e, a, p, byRef, sig.types[k]);
    });
    if (proc && proc.kind === 'func') {
      e.push({ op: 'calluser', n: proc.id });
      return;
    }
    const alias = (this.imports.alias || {})[c.name];
    const imp = this.imports.indexOf(alias || c.name);
    if (imp >= 0) {
      e.push({ op: 'dllcall', n: imp });
      return;
    }
    const n = this.builtinFor(e, c);
    if (n === undefined) {
      // never invent a builtin number
      this.error(
        `unknown function "${c.name}" -- no builtin number for it`,
        c.line
      );
      e.push({ op: 'stmt', n: 1 });
      return;
    }
    e.push({ op: 'call', n, name: ipofBuiltinNameFor(n, this.builtinNames) });
  }

  /**
   * A callee's parameter modes and types.
   * @param {string} name
   * @returns {{modes: string[], types: string[]}} Empty lists when unknown.
   */
  signature(name) {
    return (
      this.signatures.get(name) ||
      this.protos[name] ||
      this.protosByNumber.get(this.builtins[name]) || { modes: [], types: [] }
    );
  }

  /**
   * A builtin's number. Entering a machine and moving to one of its states are
   * two builtins, told apart by what the argument names.
   * @param {IpofProcEmitter} e
   * @param {Object} c The call node.
   * @returns {number|undefined}
   */
  builtinFor(e, c) {
    if (IPOF_STATE_CALLS.has(c.name) && c.args.length === 1) {
      const ref = this.procRef(e, c.args[0]);
      if (ref && ref.kind === IPOF_REF_STATE) return IPOF_SET_STATE;
      if (ref && ref.kind === IPOF_REF_MACHINE) return IPOF_SET_MACHINE;
    }
    return this.builtins[c.name];
  }

  /**
   * What a name refers to when it is a proc, state label or builtin, else null.
   * @param {IpofProcEmitter} e
   * @param {Object} a The expression node.
   * @returns {{kind: number, n: number}|null}
   */
  procRef(e, a) {
    if (a.node !== 'name' || e.slots.has(a.name) || this.globals.has(a.name))
      return null;
    if (e.states.has(a.name))
      return { kind: IPOF_REF_STATE, n: e.states.get(a.name) };
    const r = this.procIds.get(a.name);
    if (r) return { kind: IPOF_REF_KIND[r.kind], n: r.id };
    const n = this.builtins[a.name];
    return n === undefined ? null : { kind: IPOF_REF_BUILTIN, n };
  }

  /**
   * Compile one call argument; a proc name becomes a procref, a by-reference
   * name its slot.
   * @param {IpofProcEmitter} e
   * @param {Object} a The argument expression.
   * @param {Object} p The enclosing proc.
   * @param {boolean} byRef Whether the parameter is out or inout.
   * @param {string} [type] The parameter's type.
   * @returns {void}
   */
  emitArg(e, a, p, byRef, type) {
    if (byRef && a.node === 'name' && !this.procRef(e, a)) {
      const slot = this.resolveSlot(e, a.name, a.line);
      const t = { op: 'procref', kind: slot.scope, n: slot.n };
      if (slot.ref) t.param = true;
      e.push(t);
      return;
    }
    this.emitExpr(e, a, p, type);
  }

  /**
   * An expression's type, or null when only its context decides.
   * @param {IpofProcEmitter} e
   * @param {Object} x The expression node.
   * @returns {string|null}
   */
  typeOf(e, x) {
    if (x.node === 'lit') return x.type === 'int' ? null : x.type;
    if (x.node === 'name') {
      const slot = e.slots.get(x.name) || this.globals.get(x.name);
      return (slot && slot.type) || null;
    }
    if (x.node === 'unop')
      return IPOF_BOOL_OPS.has(x.op) ? 'bool' : this.typeOf(e, x.operand);
    if (x.node === 'binop') {
      if (IPOF_BOOL_OPS.has(x.op)) return 'bool';
      return this.typeOf(e, x.left) || this.typeOf(e, x.right);
    }
    return null;
  }

  /**
   * Resolve a name to its slot.
   * @param {IpofProcEmitter} e
   * @param {string} name
   * @param {number} line For errors.
   * @returns {{n: number, scope: number, ref: boolean, type?: string}}
   */
  resolveSlot(e, name, line) {
    if (e.slots.has(name)) return e.slots.get(name);
    if (this.globals.has(name)) {
      const g = this.globals.get(name);
      return { n: g.n, scope: IPOF_SC_GLOBAL, ref: false, type: g.type };
    }
    // decompiler placeholder names (`v2`, `gb44`) get a slot of their own
    if (/^(?:g?[bylirsv])\d+$/.test(name)) {
      const slot = { n: e.slots.size, scope: IPOF_SC_LOCAL, ref: false };
      e.slots.set(name, slot);
      return slot;
    }
    this.error(`"${name}" is not declared`, line);
    return { n: 0, scope: IPOF_SC_GLOBAL, ref: false };
  }

  /**
   * Compile an expression, leaving its value on the stack.
   * @param {IpofProcEmitter} e
   * @param {Object} x The expression node.
   * @param {Object} p The enclosing proc.
   * @param {string|null} [want] The type an int literal takes.
   * @returns {void}
   */
  emitExpr(e, x, p, want) {
    if (x.node === 'lit') {
      const type = ipofLiteralType(x, want);
      // bools are 1 / 0, as in a decoded file
      const v = type === 'bool' ? (x.value ? 1 : 0) : x.value;
      e.push({
        op: 'const',
        n: this.constSlot(type, v),
        t: IPOF_LIT_TAG[type],
        v,
      });
      return;
    }
    if (x.node === 'name') {
      const ref = this.procRef(e, x);
      if (ref) {
        e.push({ op: 'procref', kind: ref.kind, n: ref.n });
        return;
      }
      const slot = this.resolveSlot(e, x.name, x.line);
      const t = { op: 'var', n: slot.n, sc: slot.scope };
      if (slot.ref) t.ref = true;
      e.push(t);
      return;
    }
    if (x.node === 'call') {
      this.emitCall(e, x, p);
      return;
    }
    if (x.node === 'binop') {
      const type =
        this.typeOf(e, x.left) ||
        this.typeOf(e, x.right) ||
        (IPOF_BOOL_OPS.has(x.op) ? null : want);
      this.emitExpr(e, x.left, p, type);
      this.emitExpr(e, x.right, p, type);
      const code = IPOF_OP_CODE[x.op];
      e.push({ op: 'binop', n: code, name: IPOF_BINOPS[code] || null });
      return;
    }
    if (x.node === 'unop') {
      this.emitExpr(e, x.operand, p, want);
      const code = IPOF_UNOP_CODE[x.op];
      e.push({ op: 'binop', n: code, name: IPOF_BINOPS[code] || null });
      return;
    }
    this.error(`cannot compile a ${x.node} expression`, x.line);
  }

  /**
   * A stable pool index per distinct literal. The
   * include names and one spare entry come first.
   * @param {string} type
   * @param {*} value
   * @returns {number}
   */
  constSlot(type, value) {
    if (!this._consts) this._consts = new Map();
    const key = `${type} ${String(value)}`;
    if (!this._consts.has(key))
      this._consts.set(key, this.includes.length + 1 + this._consts.size);
    return this._consts.get(key);
  }
}

/**
 * A builtin's name for its number, as the walker gives it.
 * @param {number} n
 * @param {Object<number, string>} [names] An override table.
 * @returns {string}
 */
function ipofBuiltinNameFor(n, names) {
  const table = names || IPOF_BUILTINS;
  return table[n] || ipofBuiltinName(n);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    IpofCompiler,
    IpofProcEmitter,
    ipofBuiltinNameFor,
    IPOF_LIT_TAG,
  };
}
