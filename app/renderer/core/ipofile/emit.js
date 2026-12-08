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

/** Slot scopes. */
const IPOF_SC_GLOBAL = 0;
const IPOF_SC_LOCAL = 2;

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
    this.slots = new Map(); // name -> {n, scope, ref}
    this.base = 0; // token index the current block's jumps count from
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
    this.fixups.push({ tok: t, label: l, base: this.base });
  }

  /**
   * A token's byte length: 4, except for the inline headers.
   * @param {Object} t
   * @returns {number}
   */
  static size(t) {
    if (t.op === 'ITEM' || t.op === 'LINE') {
      // op + u16 + pad + u16 nr + label \n + keys \n + pad + u16 end
      return 6 + t.label.length + 1 + (t.keys || '').length + 1 + 4;
    }
    if (t.op === 'state') return t.name.length + 1 + 4 + 1;
    return 4;
  }

  /**
   * Assign byte offsets and resolve jump targets.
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
      f.tok.to = offs[idx === undefined ? this.toks.length : idx];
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
   */
  constructor(ast, opts) {
    const o = opts || {};
    this.ast = ast;
    this.builtins = o.builtins || {};
    this.imports = o.imports || [];
    this.protos = o.protos || {};
    this.errors = [];
    this.globals = new Map(); // name -> slot
    this.procIds = new Map(); // name -> {kind, id}
    this.procKinds = new Map(); // name -> kind
    this.paramModes = new Map(); // name -> ['in'|'out'|'inout', ...]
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
      if (!this.globals.has(g.name)) this.globals.set(g.name, slot++);
    }
    // ids count per kind
    const nextId = {
      func: 0,
      menu: 0,
      screen: 0,
      statemachine: 0,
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
      this.procIds.set(p.name, { kind: p.kind, id: nextId[p.kind]++ });
      this.procKinds.set(p.name, p.kind);
      this.paramModes.set(p.name, this.inferModes(p));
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
      errors: this.errors,
    };
  }

  /**
   * A function's parameter modes; any parameter the body writes becomes `out`.
   * @param {Object} p The proc node.
   * @returns {string[]}
   */
  inferModes(p) {
    const modes = (p.params || []).map((x) => x.mode);
    const byName = new Map();
    (p.params || []).forEach((x, k) => byName.set(x.name, k));
    if (!byName.size) return modes;
    /**
     * @param {string} name
     * @returns {void}
     */
    const markOut = (name) => {
      const k = byName.get(name);
      if (k !== undefined && modes[k] === 'in') modes[k] = 'out';
    };
    /**
     * Mark every parameter the statements write.
     * @param {Object[]} body
     * @returns {void}
     */
    const scan = (body) => {
      for (const s of body || []) {
        if (!s) continue;
        if (s.node === 'assign') markOut(s.name);
        if (s.node === 'callstmt' || s.node === 'expr') {
          const call = s.call || s.value;
          const outs = (call && this.protos[call.name]) || [];
          for (let k = 0; k < ((call && call.args) || []).length; k += 1) {
            const a = call.args[k];
            if (
              a &&
              a.node === 'name' &&
              (outs[k] === 'out' || outs[k] === 'inout')
            ) {
              markOut(a.name);
            }
          }
        }
        if (s.body) scan(Array.isArray(s.body) ? s.body : [s.body]);
        if (s.then) scan([s.then]);
        if (s.alt) scan([s.alt]);
      }
    };
    scan(p.body);
    for (const sec of p.sections || []) scan(sec.body);
    return modes;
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
    this.procKinds.set(name, 'func');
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
      });
    }
    for (const l of p.locals) {
      e.slots.set(l.name, { n: n++, scope: IPOF_SC_LOCAL, ref: false });
    }
    const header = e.push({ op: 'block', dwords: 0 });
    for (const l of p.locals) {
      // initialised: a literal push; otherwise a typed decl
      if (l.init) this.emitExpr(e, l.init, p);
      else e.push({ op: 'decl', type: l.type });
    }
    e.base = 0;
    const end = e.label();
    e.endLabel = end;
    this.emitBlock(e, p.body, p);
    for (const s of p.sections || []) this.emitSection(e, s, p);
    e.mark(end);
    e.push({ op: 'ret' });
    e.push({ op: 'endproc' });
    // informational; the runtime doesn't use it
    header.dwords = e.toks.length - 1;
  }

  /**
   * Compile one ITEM / LINE / STATE section.
   * @param {IpofProcEmitter} e
   * @param {Object} s The section node.
   * @param {Object} p The enclosing proc.
   * @returns {void}
   */
  emitSection(e, s, p) {
    if (s.node === 'STATE') {
      e.push({
        op: 'state',
        name: `%${s.name}`,
        index: this.stateIndex(s.name),
      });
    } else {
      const t = {
        op: s.node,
        nr: s.nr,
        label: s.label,
        dwords: 0,
      };
      if (s.keys) t.keys = s.keys;
      e.push(t);
    }
    // jumps inside count from the section header
    e.base = e.toks.length;
    const mark = e.toks.length;
    const end = e.label();
    const outer = e.endLabel;
    e.endLabel = end;
    this.emitBlock(e, s.body, p);
    e.mark(end);
    e.endLabel = outer;
    if (s.node !== 'STATE') e.toks[mark - 1].dwords = e.toks.length - mark;
  }

  /**
   * The state index of a `%LABEL`.
   * @param {string} name
   * @returns {number}
   */
  stateIndex(name) {
    if (!this._states) this._states = new Map();
    if (!this._states.has(name)) this._states.set(name, this._states.size);
    return this._states.get(name);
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
      e.push({
        op: 'state',
        name: `%${s.name}`,
        index: this.stateIndex(s.name),
      });
      return;
    }
    if (s.node === 'return') {
      // a jump to the body's end
      e.jumpTo('jump', e.endLabel);
      return;
    }
    if (s.node === 'assign') {
      this.emitExpr(e, s.value, p);
      const slot = this.resolveSlot(e, s.name, s.line);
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
    const modes =
      proc && proc.kind === 'func'
        ? this.paramModes.get(c.name) || []
        : this.protos[c.name] || [];
    c.args.forEach((a, k) => {
      const byRef = modes[k] === 'out' || modes[k] === 'inout';
      this.emitArg(e, a, p, byRef);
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
    const n = this.builtins[c.name];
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
   * Compile one call argument; a proc name becomes a procref, a by-reference
   * name its slot.
   * @param {IpofProcEmitter} e
   * @param {Object} a The argument expression.
   * @param {Object} p The enclosing proc.
   * @returns {void}
   */
  emitArg(e, a, p, byRef) {
    if (
      a.node === 'name' &&
      this.procIds.has(a.name) &&
      !e.slots.has(a.name) &&
      !this.globals.has(a.name)
    ) {
      const r = this.procIds.get(a.name);
      const kind = {
        screen: 0x40,
        menu: 0x41,
        state: 0x42,
        statemachine: 0x43,
        func: 0x00,
      }[r.kind];
      e.push({ op: 'procref', kind, n: r.id });
      return;
    }
    if (byRef && a.node === 'name') {
      const slot = this.resolveSlot(e, a.name, a.line);
      e.push({ op: 'procref', kind: slot.scope, n: slot.n });
      return;
    }
    this.emitExpr(e, a, p);
  }

  /**
   * Resolve a name to its slot.
   * @param {IpofProcEmitter} e
   * @param {string} name
   * @param {number} line For errors.
   * @returns {{n: number, scope: number, ref: boolean}}
   */
  resolveSlot(e, name, line) {
    if (e.slots.has(name)) return e.slots.get(name);
    if (this.globals.has(name)) {
      return { n: this.globals.get(name), scope: IPOF_SC_GLOBAL, ref: false };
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
   * @returns {void}
   */
  emitExpr(e, x, p) {
    if (x.node === 'lit') {
      // bools are 1 / 0, as in a decoded file
      const v = x.type === 'bool' ? (x.value ? 1 : 0) : x.value;
      e.push({
        op: 'const',
        n: this.constSlot(x),
        t: IPOF_LIT_TAG[x.type],
        v,
      });
      return;
    }
    if (x.node === 'name') {
      if (
        !e.slots.has(x.name) &&
        !this.globals.has(x.name) &&
        this.procIds.has(x.name)
      ) {
        this.emitArg(e, x, p);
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
      this.emitExpr(e, x.left, p);
      this.emitExpr(e, x.right, p);
      const code = IPOF_OP_CODE[x.op];
      e.push({ op: 'binop', n: code, name: IPOF_BINOPS[code] || null });
      return;
    }
    if (x.node === 'unop') {
      this.emitExpr(e, x.operand, p);
      const code = IPOF_UNOP_CODE[x.op];
      e.push({ op: 'binop', n: code, name: IPOF_BINOPS[code] || null });
      return;
    }
    this.error(`cannot compile a ${x.node} expression`, x.line);
  }

  /**
   * A stable pool index per distinct literal.
   * @param {Object} x The literal node.
   * @returns {number}
   */
  constSlot(x) {
    if (!this._consts) this._consts = new Map();
    const key = `${x.type} ${String(x.value)}`;
    if (!this._consts.has(key)) this._consts.set(key, this._consts.size);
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
