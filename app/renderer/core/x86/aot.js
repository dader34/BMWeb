/**
 * @file Translates a program's functions to WebAssembly ahead of running them.
 * The translated code shares the CPU's state (registers, lazy flags, memory)
 * and gives control back to the CPU before any instruction it does not cover,
 * so the two can take turns at any instruction boundary.
 *
 * - Memory must be an X86Memory over a WebAssembly.Memory (x86MemoryForAot).
 * - Writes to pages holding code go through the memory's own check.
 */

if (typeof require === 'function' && typeof module !== 'undefined') {
  Object.assign(
    globalThis,
    require('./memory.js'),
    require('./cpu.js'),
    require('./decode.js')
  );
}

// ---- WebAssembly encoding ------------------------------------------------------

const AOT_I32 = 0x7f;
const AOT_I64 = 0x7e;
const AOT_VOID = 0x40;

function aotUleb(n, out = []) {
  n >>>= 0;
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n) b |= 0x80;
    out.push(b);
  } while (n);
  return out;
}

function aotSleb(n, out = []) {
  let v = BigInt.asIntN(64, BigInt(n));
  for (;;) {
    const b = Number(v & 0x7fn);
    v >>= 7n;
    const done = (v === 0n && !(b & 0x40)) || (v === -1n && b & 0x40);
    out.push(done ? b : b | 0x80);
    if (done) return out;
  }
}

/** A function body under construction. */
class AotCode {
  /** @param {number} [regs] first of 8 locals that stand for the registers */
  constructor(regs = -1) {
    this.b = [];
    this.regs = regs;
    // registers the code reads or writes, and where it copies them in and out
    this.used = new Set();
    this.written = new Set();
    this.copies = [];
    // open blocks, loops and ifs; a translated function leaves through its outermost block
    this.depth = 0;
  }

  block(t = AOT_VOID) {
    this.depth++;
    return this.op(0x02, t);
  }

  loop(t = AOT_VOID) {
    this.depth++;
    return this.op(0x03, t);
  }

  op(...bytes) {
    for (const x of bytes) this.b.push(x);
    return this;
  }

  i32(v) {
    this.b.push(0x41);
    aotSleb(v | 0, this.b);
    return this;
  }

  i64(v) {
    this.b.push(0x42);
    aotSleb(v, this.b);
    return this;
  }

  get(i) {
    this.b.push(0x20);
    aotUleb(i, this.b);
    return this;
  }

  set(i) {
    this.b.push(0x21);
    aotUleb(i, this.b);
    return this;
  }

  tee(i) {
    this.b.push(0x22);
    aotUleb(i, this.b);
    return this;
  }

  gget(i) {
    if (i < 8 && this.regs >= 0) {
      this.used.add(i);
      return this.get(this.regs + i);
    }
    this.b.push(0x23);
    aotUleb(i, this.b);
    return this;
  }

  gset(i) {
    if (i < 8 && this.regs >= 0) {
      this.used.add(i);
      this.written.add(i);
      return this.set(this.regs + i);
    }
    this.b.push(0x24);
    aotUleb(i, this.b);
    return this;
  }

  call(f) {
    this.b.push(0x10);
    aotUleb(f, this.b);
    return this;
  }

  /** Memory access: opcode, log2 alignment, offset. */
  mem(opc, align = 0, off = 0) {
    this.b.push(opc);
    aotUleb(align, this.b);
    aotUleb(off, this.b);
    return this;
  }

  br(d) {
    this.b.push(0x0c);
    aotUleb(d, this.b);
    return this;
  }

  brIf(d) {
    this.b.push(0x0d);
    aotUleb(d, this.b);
    return this;
  }

  /** `if` with an optional result type. */
  if(t = AOT_VOID) {
    this.depth++;
    return this.op(0x04, t);
  }

  else() {
    return this.op(0x05);
  }

  end() {
    this.depth--;
    return this.op(0x0b);
  }

  ret() {
    // a translated function copies its registers back once, on the way out
    if (this.regs >= 0) return this.br(this.depth - 1);
    return this.op(0x0f);
  }

  /** Copy the register locals back to the globals. */
  store() {
    if (this.regs < 0) return this;
    for (let i = 0; i < 8; i++) {
      const at = this.b.length;
      this.get(this.regs + i).op(0x24, i);
      this.copies.push([at, this.b.length, i, true]);
    }
    return this;
  }

  /** Copy the registers into their locals. */
  load() {
    for (let i = 0; i < 8; i++) {
      const at = this.b.length;
      this.op(0x23, i).set(this.regs + i);
      this.copies.push([at, this.b.length, i, false]);
    }
    return this;
  }

  /** Drop the copies of registers the code never touches, or never writes. */
  trim() {
    const out = [];
    let from = 0;
    for (const [at, to, i, back] of this.copies) {
      if (back ? this.written.has(i) : this.used.has(i)) continue;
      for (let k = from; k < at; k++) out.push(this.b[k]);
      from = to;
    }
    for (let k = from; k < this.b.length; k++) out.push(this.b[k]);
    this.b = out;
    return this;
  }
}

/** i32 operators by name. */
const AOT = {
  eqz: 0x45,
  eq: 0x46,
  ne: 0x47,
  ltS: 0x48,
  ltU: 0x49,
  gtS: 0x4a,
  gtU: 0x4b,
  leS: 0x4c,
  leU: 0x4d,
  geS: 0x4e,
  geU: 0x4f,
  popcnt: 0x69,
  add: 0x6a,
  sub: 0x6b,
  mul: 0x6c,
  and: 0x71,
  or: 0x72,
  xor: 0x73,
  shl: 0x74,
  shrS: 0x75,
  shrU: 0x76,
  rotl: 0x77,
  rotr: 0x78,
  ext8: 0xc0,
  ext16: 0xc1,
  wrap: 0xa7,
  i64S: 0xac,
  i64U: 0xad,
  i64Mul: 0x7e,
  i64DivS: 0x7f,
  i64DivU: 0x80,
  i64RemS: 0x81,
  i64RemU: 0x82,
  i64Shl: 0x86,
  i64ShrS: 0x87,
  i64ShrU: 0x88,
  i64Or: 0x84,
  i64Ne: 0x52,
  load: 0x28,
  load8S: 0x2c,
  load8U: 0x2d,
  load16S: 0x2e,
  load16U: 0x2f,
  store: 0x36,
  store8: 0x3a,
  store16: 0x3b,
  select: 0x1b,
  drop: 0x1a,
};

// ---- the shared state ------------------------------------------------------------

/** Globals: the eight registers, then these. */
const G = {
  EIP: 8,
  FLAGS: 9,
  DIRTY: 10,
  LOP: 11,
  LA: 12,
  LB: 13,
  LRES: 14,
  LSZ: 15,
  LC: 16,
  DIR: 17,
  STEPS: 18,
  FS: 19,
  CODEPAGE: 20,
  SIZE: 21,
  /** after a write to code: the budget left then, plus one; 0 otherwise */
  HELD: 22,
};
const AOT_GLOBALS = 23;

/** Bytes kept after the program's memory: code-page marks, then the entry table. */
const AOT_ENTRY_BYTES = 8 << 20;

/**
 * Memory for a program that may run translated code: the X86Memory's bytes
 * and its code-page marks inside one WebAssembly.Memory.
 * @param {number} size - page aligned
 * @returns {X86Memory}
 */
function x86MemoryForAot(size) {
  const pages = size >>> X86_PAGE_SHIFT;
  const total = size + pages + 136 + AOT_ENTRY_BYTES;
  const wasm = new WebAssembly.Memory({
    initial: Math.ceil(total / 65536),
    maximum: Math.ceil(total / 65536),
  });
  const m = new X86Memory(size, wasm.buffer);
  m.wasm = wasm;
  m.codePage = new Uint8Array(wasm.buffer, size, pages);
  // the CPU's state while translated code runs: registers first, as the CPU keeps them
  m.stateAt = (size + pages + 7) & ~7;
  m.entryAt = m.stateAt + 128;
  return m;
}

// ---- function discovery -------------------------------------------------------------

/**
 * The blocks of a function: from its entry, through direct jumps and branches
 * and past calls. A block also starts at every call's return address, since
 * control comes back there from elsewhere.
 * @returns {{starts: number[], ins: Map<number, object>}}
 */
function aotWalk(cpu, entry, isCode) {
  const ins = new Map();
  const starts = new Set([entry]);
  const todo = [entry];
  while (todo.length) {
    let at = todo.pop();
    for (;;) {
      if (ins.has(at) || !isCode(at) || cpu.hooks.has(at)) break;
      let d;
      try {
        d = aotDecode(cpu.mem, at);
      } catch {
        d = null;
      }
      if (!d) {
        // not translated: the CPU runs it and comes back after it, if it falls through
        let fall = null;
        try {
          const x = x86Decode(cpu, at);
          if (!x.flow) fall = (at + x.len) >>> 0;
        } catch {
          fall = null;
        }
        ins.set(at, { at, exit: true, len: 0, fall });
        if (fall !== null && isCode(fall) && !starts.has(fall)) {
          starts.add(fall);
          todo.push(fall);
        }
        break;
      }
      ins.set(at, d);
      const next = (at + d.len) >>> 0;
      const fl = d.flow;
      if (!fl) {
        at = next;
        continue;
      }
      if (fl.t === 'jcc') {
        for (const t of [fl.to, next])
          if (isCode(t) && !starts.has(t)) {
            starts.add(t);
            todo.push(t);
          }
        break;
      }
      if (fl.t === 'jmp') {
        if (isCode(fl.to) && !starts.has(fl.to)) {
          starts.add(fl.to);
          todo.push(fl.to);
        }
        break;
      }
      if (fl.t === 'dyn' && fl.table >= 0 && fl.table < cpu.mem.size - 4096) {
        // entries run until the first that is not code (the bounds check comes before)
        for (let i = 0; i < 1024; i++) {
          const t = cpu.mem.r32(fl.table + 4 * i) >>> 0;
          if (!isCode(t)) break;
          if (!starts.has(t)) {
            starts.add(t);
            todo.push(t);
          }
        }
        break;
      }
      if (fl.t === 'call') {
        if (!starts.has(next)) {
          starts.add(next);
          todo.push(next);
        }
        break;
      }
      break;
    }
  }
  return { starts: [...starts].sort((a, b) => a - b), ins };
}

// ---- decoding the covered instructions ------------------------------------------------

/**
 * One instruction the translator covers, as an emitter, or null.
 * @param {X86Memory} mem
 * @param {number} at
 * @returns {{len: number, flow: object|null, emit: (e: object) => void}|null}
 */
function aotDecode(mem, at) {
  let p = at;
  let fs = false;
  // operand size of the word forms, and a rep prefix (only `rep ret` is taken)
  let W = 32;
  let rep = false;
  for (;;) {
    const b = mem.r8(p);
    if (b === 0x64) fs = true;
    else if (b === 0x66) W = 16;
    else if (b === 0xf3 || b === 0xf2) rep = true;
    else if (b === 0x26 || b === 0x2e || b === 0x36 || b === 0x3e) {
      // flat segments
    } else break;
    p++;
  }
  const u8 = () => mem.r8(p++);
  const s8 = () => (mem.r8(p++) << 24) >> 24;
  const i32 = () => {
    const v = mem.r32(p);
    p += 4;
    return v | 0;
  };
  const immW = () => {
    if (W === 32) return i32();
    const v = mem.r16(p);
    p += 2;
    return v;
  };
  const modrm = () => {
    const b = u8();
    const mod = b >> 6;
    const M = {
      mod,
      reg: (b >> 3) & 7,
      rm: b & 7,
      base: -1,
      index: -1,
      scale: 0,
      disp: 0,
      fs,
    };
    if (mod === 3) return M;
    if (M.rm === 4) {
      const sib = u8();
      M.scale = sib >> 6;
      M.index = (sib >> 3) & 7;
      M.base = sib & 7;
      if (M.index === 4) M.index = -1;
      if (M.base === 5 && mod === 0) {
        M.base = -1;
        M.disp = i32();
      }
    } else if (M.rm === 5 && mod === 0) M.disp = i32();
    else M.base = M.rm;
    if (mod === 1) M.disp = s8();
    else if (mod === 2) M.disp = i32();
    return M;
  };
  const op = u8();
  if (rep && op !== 0xc3 && op !== 0xc2) return null;
  // 16-bit operands only where the word forms below take them
  const word16 =
    (op < 0x40 && [1, 3, 5].includes(op & 7)) ||
    (op >= 0x40 && op <= 0x4f) ||
    [
      0x81, 0x83, 0x85, 0x89, 0x8b, 0x98, 0xa1, 0xa3, 0xa9, 0xc7, 0xc1, 0xd1,
      0xd3, 0xf7, 0xff,
    ].includes(op) ||
    (op >= 0xb8 && op <= 0xbf);
  if (W === 16 && !word16) return null;
  const done = (emit, flow = null) => ({
    len: p - at,
    flow,
    emit,
    at,
    reads: false,
  });
  // an instruction that reads the flags the one before it set
  const reads = (d) => ((d.reads = true), d);
  const next = () => (at + (p - at)) >>> 0;

  // the eight ALU ops: r/m,r r,r/m acc,imm
  if (op < 0x40 && (op & 7) < 6) {
    const k = op >> 3;
    const form = op & 7;
    if (form < 4) {
      const s = form & 1 ? W : 8;
      const M = modrm();
      const toReg = form >= 2;
      return done((e) => e.alu(k, s, M, toReg));
    }
    const s = form === 5 ? W : 8;
    const v = s === 8 ? u8() : immW();
    return done((e) => e.aluAccImm(k, s, v));
  }
  if (op >= 0x40 && op <= 0x4f)
    return done((e) => e.incDecReg(op & 7, op >= 0x48, W));
  if (op >= 0x50 && op <= 0x57) return done((e) => e.pushReg(op & 7));
  if (op >= 0x58 && op <= 0x5f) return done((e) => e.popReg(op & 7));
  if (op === 0x68) {
    const v = i32();
    return done((e) => e.pushImm(v));
  }
  if (op === 0x6a) {
    const v = s8();
    return done((e) => e.pushImm(v));
  }
  if (op === 0x69 || op === 0x6b) {
    const M = modrm();
    const v = op === 0x69 ? i32() : s8();
    return done((e) => e.imul3(M, v));
  }
  if (op >= 0x70 && op <= 0x7f) {
    const d = s8();
    return reads(
      done((e) => e.jcc(op & 15), {
        t: 'jcc',
        cc: op & 15,
        to: (next() + d) >>> 0,
      })
    );
  }
  if (op === 0x80 || op === 0x81 || op === 0x83) {
    const s = op === 0x80 ? 8 : W;
    const M = modrm();
    const v = op === 0x81 ? immW() : op === 0x83 ? s8() : u8();
    return done((e) => e.aluImm(M.reg, s, M, v));
  }
  if (op === 0x84 || op === 0x85) {
    const s = op & 1 ? W : 8;
    const M = modrm();
    return done((e) => e.test(s, M));
  }
  if (op >= 0x88 && op <= 0x8b) {
    const s = op & 1 ? W : 8;
    const M = modrm();
    return done((e) => e.mov(s, M, op >= 0x8a));
  }
  if (op >= 0xa0 && op <= 0xa3) {
    // mov al/eax to or from a fixed address
    const s = op & 1 ? W : 8;
    const M = {
      mod: 0,
      reg: 0,
      rm: 5,
      base: -1,
      index: -1,
      scale: 0,
      disp: i32(),
      fs,
    };
    return done((e) => e.mov(s, M, op <= 0xa1));
  }
  if (op === 0x8d) {
    const M = modrm();
    if (M.mod === 3) return null;
    return done((e) => e.lea(M));
  }
  if (op === 0x90) return done(() => {});
  if (op === 0x99) return done((e) => e.cdq());
  if (op === 0x98) return done((e) => e.cwde(W));
  if (op === 0xa8 || op === 0xa9) {
    const s = op === 0xa9 ? W : 8;
    const v = s === 8 ? u8() : immW();
    return done((e) => e.testAccImm(s, v));
  }
  if (op >= 0xb0 && op <= 0xbf) {
    const s = op >= 0xb8 ? W : 8;
    const v = s === 8 ? u8() : immW();
    return done((e) => e.movRegImm(s, op & 7, v));
  }
  if (op === 0xc0 || op === 0xc1 || op === 0xd0 || op === 0xd1 || op === 0xd3) {
    const s = op & 1 ? W : 8;
    const M = modrm();
    if (M.reg === 2 || M.reg === 3) return null;
    const cnt = op <= 0xc1 ? u8() : op <= 0xd1 ? 1 : -1;
    return done((e) => e.shift(M.reg, s, M, cnt));
  }
  if (op === 0xc3) return done((e) => e.ret(0), { t: 'ret' });
  if (op === 0xc2) {
    const n = mem.r16(p);
    p += 2;
    return done((e) => e.ret(n), { t: 'ret' });
  }
  if (op === 0xc6 || op === 0xc7) {
    const s = op === 0xc7 ? W : 8;
    const M = modrm();
    if (M.reg !== 0) return null;
    const v = s === 8 ? u8() : immW();
    return done((e) => e.movImm(s, M, v));
  }
  if (op === 0xc9) return done((e) => e.leave());
  if (op === 0xe8) {
    const d = i32();
    const to = (next() + d) >>> 0;
    return done((e) => e.call(to), { t: 'call', to });
  }
  if (op === 0xe9 || op === 0xeb) {
    const d = op === 0xe9 ? i32() : s8();
    const to = (next() + d) >>> 0;
    return done((e) => e.jmp(to), { t: 'jmp', to });
  }
  if (op === 0xf6 || op === 0xf7) {
    const s = op & 1 ? W : 8;
    const M = modrm();
    if (M.reg <= 1) {
      const v = s === 8 ? u8() : immW();
      return done((e) => e.testImm(s, M, v));
    }
    if (M.reg === 2 || M.reg === 3)
      return done((e) => e.notNeg(s, M, M.reg === 3));
    if (s === 32) return done((e) => e.mulDiv(M.reg, M));
    return null;
  }
  if (op === 0xfe || op === 0xff) {
    const s = op & 1 ? W : 8;
    const M = modrm();
    if (M.reg <= 1) return done((e) => e.incDec(s, M, M.reg === 1));
    if (op === 0xfe || W === 16) return null;
    if (M.reg === 2) return done((e) => e.callInd(M), { t: 'dyn' });
    if (M.reg === 4) {
      // `jmp [table + 4*reg]`: the table's entries are blocks of this function
      const table =
        M.base === -1 && M.index >= 0 && M.scale === 2 && !M.fs
          ? M.disp >>> 0
          : -1;
      return done((e) => e.jmpInd(M), { t: 'dyn', table });
    }
    if (M.reg === 6) return done((e) => e.pushRm(M));
    return null;
  }
  if (op === 0x0f) {
    const o2 = u8();
    if (o2 >= 0x80 && o2 <= 0x8f) {
      const d = i32();
      return reads(
        done((e) => e.jcc(o2 & 15), {
          t: 'jcc',
          cc: o2 & 15,
          to: (next() + d) >>> 0,
        })
      );
    }
    if (o2 >= 0x90 && o2 <= 0x9f) {
      const M = modrm();
      return reads(done((e) => e.setcc(o2 & 15, M)));
    }
    if (o2 >= 0x40 && o2 <= 0x4f) {
      const M = modrm();
      return reads(done((e) => e.cmov(o2 & 15, M)));
    }
    if (o2 === 0xb6 || o2 === 0xb7 || o2 === 0xbe || o2 === 0xbf) {
      const M = modrm();
      return done((e) => e.movx(o2 & 1 ? 16 : 8, o2 >= 0xbe, M));
    }
    if (o2 === 0xaf) {
      const M = modrm();
      return done((e) => e.imul2(M));
    }
    return null;
  }
  return null;
}

// ---- helper functions inside the module ----------------------------------------------

/** Function indices: the import, then the helpers in this order, then the program's. */
const F = {
  codeWrite: 0,
  w8: 1,
  w16: 2,
  w32: 3,
  lzCF: 4,
  lzOF: 5,
  mat: 6,
  cond: 7,
  setResult: 8,
  setCFOF: 9,
  incdec: 10,
  shift: 11,
  lookup: 12,
  run: 13,
};
const AOT_FIRST = 14;

/** Types: index -> [params, results]. */
const AOT_TYPES = [
  [[AOT_I32, AOT_I32], []], // 0 (addr, value) store, codeWrite
  [[], [AOT_I32]], // 1 () -> i32
  [[], []], // 2 ()
  [[AOT_I32], [AOT_I32]], // 3 (i32) -> i32: translated functions, cond, lookup
  [[AOT_I32, AOT_I32, AOT_I32, AOT_I32], []], // 4 setResult, incdec
  [[AOT_I32, AOT_I32], []], // 5 setCFOF
  [[AOT_I32, AOT_I32, AOT_I32, AOT_I32], [AOT_I32]], // 6 shift
];
const T_FN = 3;

/** The helper bodies: [type, locals(i32 count), code]. */
function aotHelpers(codePageAt) {
  const out = [];
  const store = (opc, n) => {
    const c = new AotCode();
    // a write to a page holding code goes through the memory's own check first
    c.get(0).i32(12).op(AOT.shrU).mem(AOT.load8U, 0, codePageAt);
    if (n > 1) {
      c.get(0)
        .i32(n - 1)
        .op(AOT.add)
        .i32(12)
        .op(AOT.shrU)
        .mem(AOT.load8U, 0, codePageAt)
        .op(AOT.or);
    }
    // then translated code stops at the next block: its own may be stale now
    c.if().get(0).i32(n).call(F.codeWrite);
    c.gget(G.HELD).op(AOT.eqz).if();
    c.gget(G.STEPS).i32(1).op(AOT.add).gset(G.HELD).i32(-1).gset(G.STEPS);
    c.end().end();
    c.get(0).get(1).mem(opc, 0, 0);
    return [0, 0, c];
  };
  out.push(store(AOT.store8, 1), store(AOT.store16, 2), store(AOT.store, 4));

  // lzCF: carry from the recorded operation
  {
    const c = new AotCode();
    const a = () => c.gget(G.LA);
    const b = () => c.gget(G.LB);
    const r = () => c.gget(G.LRES);
    const isOp = (k) => c.gget(G.LOP).i32(k).op(AOT.eq);
    isOp(LZ_ADD).if(AOT_I32);
    r().op(...[]);
    a();
    c.op(AOT.ltU);
    c.else();
    isOp(LZ_ADC).if(AOT_I32);
    c.gget(G.LC).if(AOT_I32);
    r();
    a();
    c.op(AOT.leU);
    c.else();
    r();
    a();
    c.op(AOT.ltU);
    c.end();
    c.else();
    isOp(LZ_SUB).if(AOT_I32);
    a();
    b();
    c.op(AOT.ltU);
    c.else();
    isOp(LZ_SBB).if(AOT_I32);
    c.gget(G.LC).if(AOT_I32);
    a();
    b();
    c.op(AOT.leU);
    c.else();
    a();
    b();
    c.op(AOT.ltU);
    c.end();
    c.else().i32(0).end();
    c.end().end().end();
    out.push([1, 1, c]);
  }
  // lzOF
  {
    const c = new AotCode();
    const SG = 0;
    // the sign bit of the recorded size
    c.i32(1).gget(G.LSZ).i32(1).op(AOT.sub).op(AOT.shl).set(SG);
    const isOp = (k) => c.gget(G.LOP).i32(k).op(AOT.eq);
    isOp(LZ_ADD).gget(G.LOP).i32(LZ_ADC).op(AOT.eq).op(AOT.or).if(AOT_I32);
    c.gget(G.LA)
      .gget(G.LRES)
      .op(AOT.xor)
      .gget(G.LB)
      .gget(G.LRES)
      .op(AOT.xor)
      .op(AOT.and)
      .get(SG)
      .op(AOT.and)
      .i32(0)
      .op(AOT.ne);
    c.else();
    isOp(LZ_SUB).gget(G.LOP).i32(LZ_SBB).op(AOT.eq).op(AOT.or).if(AOT_I32);
    c.gget(G.LA)
      .gget(G.LB)
      .op(AOT.xor)
      .gget(G.LA)
      .gget(G.LRES)
      .op(AOT.xor)
      .op(AOT.and)
      .get(SG)
      .op(AOT.and)
      .i32(0)
      .op(AOT.ne);
    c.else();
    isOp(LZ_INC).if(AOT_I32);
    c.gget(G.LRES).get(SG).op(AOT.eq);
    c.else();
    isOp(LZ_DEC).if(AOT_I32);
    c.gget(G.LRES).get(SG).i32(1).op(AOT.sub).op(AOT.eq);
    c.else().i32(0).end();
    c.end().end().end();
    out.push([1, 1, c]);
  }
  // mat: settle the lazy flags into FLAGS
  {
    const c = new AotCode();
    const f = 0;
    const d = 1;
    c.gget(G.DIRTY).tee(d).if();
    c.gget(G.FLAGS).get(d).i32(-1).op(AOT.xor).op(AOT.and).set(f);
    c.get(d)
      .i32(F_CF)
      .op(AOT.and)
      .if()
      .get(f)
      .call(F.lzCF)
      .op(AOT.or)
      .set(f)
      .end();
    c.get(d).i32(F_PF).op(AOT.and).if();
    c.get(f)
      .gget(G.LRES)
      .i32(0xff)
      .op(AOT.and)
      .op(AOT.popcnt)
      .i32(1)
      .op(AOT.and)
      .i32(1)
      .op(AOT.xor)
      .i32(2)
      .op(AOT.shl)
      .op(AOT.or)
      .set(f);
    c.end();
    c.get(d).i32(F_AF).op(AOT.and).if();
    c.gget(G.LOP).i32(LZ_LOGIC).op(AOT.ne).if();
    c.get(f)
      .gget(G.LA)
      .gget(G.LB)
      .op(AOT.xor)
      .gget(G.LRES)
      .op(AOT.xor)
      .i32(0x10)
      .op(AOT.and)
      .op(AOT.or)
      .set(f);
    c.end().end();
    c.get(d).i32(F_ZF).op(AOT.and).if();
    c.get(f).gget(G.LRES).op(AOT.eqz).i32(6).op(AOT.shl).op(AOT.or).set(f);
    c.end();
    c.get(d).i32(F_SF).op(AOT.and).if();
    c.get(f)
      .gget(G.LRES)
      .i32(1)
      .gget(G.LSZ)
      .i32(1)
      .op(AOT.sub)
      .op(AOT.shl)
      .op(AOT.and)
      .i32(0)
      .op(AOT.ne)
      .i32(7)
      .op(AOT.shl)
      .op(AOT.or)
      .set(f);
    c.end();
    c.get(d)
      .i32(F_OF)
      .op(AOT.and)
      .if()
      .get(f)
      .call(F.lzOF)
      .i32(11)
      .op(AOT.shl)
      .op(AOT.or)
      .set(f)
      .end();
    c.get(f).gset(G.FLAGS).i32(0).gset(G.DIRTY);
    c.end();
    out.push([2, 2, c]);
  }
  // cond(cc): after settling, from FLAGS
  {
    const c = new AotCode();
    const f = 1;
    c.call(F.mat).gget(G.FLAGS).set(f);
    const bit = (sh) => c.get(f).i32(sh).op(AOT.shrU).i32(1).op(AOT.and);
    // r = value for the even code of the pair; odd codes negate it
    const r = 2;
    const cc = () => c.get(0).i32(1).op(AOT.shrU);
    const table = [
      () => bit(11), // o
      () => bit(0), // c
      () => bit(6), // z
      () => {
        bit(0);
        bit(6);
        c.op(AOT.or);
      }, // be
      () => bit(7), // s
      () => bit(2), // p
      () => {
        bit(7);
        bit(11);
        c.op(AOT.xor);
      }, // l
      () => {
        bit(6);
        bit(7);
        bit(11);
        c.op(AOT.xor).op(AOT.or);
      }, // le
    ];
    c.i32(0).set(r);
    for (let k = 0; k < 8; k++) {
      cc().i32(k).op(AOT.eq).if();
      table[k]();
      c.set(r).end();
    }
    c.get(r).get(0).i32(1).op(AOT.and).op(AOT.xor);
    out.push([3, 2, c]);
  }
  // setResult(res, s, cf, of)
  {
    const c = new AotCode();
    c.gget(G.FLAGS).i32(~F_ARITH).op(AOT.and);
    c.get(2).i32(0).op(AOT.ne).op(AOT.or);
    c.get(0)
      .i32(0xff)
      .op(AOT.and)
      .op(AOT.popcnt)
      .i32(1)
      .op(AOT.and)
      .i32(1)
      .op(AOT.xor)
      .i32(2)
      .op(AOT.shl)
      .op(AOT.or);
    c.get(0).op(AOT.eqz).i32(6).op(AOT.shl).op(AOT.or);
    c.get(0)
      .i32(1)
      .get(1)
      .i32(1)
      .op(AOT.sub)
      .op(AOT.shl)
      .op(AOT.and)
      .i32(0)
      .op(AOT.ne)
      .i32(7)
      .op(AOT.shl)
      .op(AOT.or);
    c.get(3).i32(0).op(AOT.ne).i32(11).op(AOT.shl).op(AOT.or);
    c.gset(G.FLAGS).i32(0).gset(G.DIRTY);
    out.push([4, 0, c]);
  }
  // setCFOF(cf, of)
  {
    const c = new AotCode();
    c.call(F.mat);
    c.gget(G.FLAGS)
      .i32(~(F_CF | F_OF))
      .op(AOT.and);
    c.get(0).i32(0).op(AOT.ne).op(AOT.or);
    c.get(1).i32(0).op(AOT.ne).i32(11).op(AOT.shl).op(AOT.or).gset(G.FLAGS);
    out.push([5, 0, c]);
  }
  // incdec(kind, a, res, s): every arithmetic flag but CF from the result
  {
    const c = new AotCode();
    c.gget(G.DIRTY).i32(F_CF).op(AOT.and).if();
    c.gget(G.FLAGS)
      .i32(~F_CF)
      .op(AOT.and)
      .call(F.lzCF)
      .op(AOT.or)
      .gset(G.FLAGS);
    c.end();
    c.get(0)
      .gset(G.LOP)
      .get(1)
      .gset(G.LA)
      .i32(1)
      .gset(G.LB)
      .get(2)
      .gset(G.LRES)
      .get(3)
      .gset(G.LSZ);
    c.i32(F_ARITH & ~F_CF).gset(G.DIRTY);
    out.push([4, 0, c]);
  }
  // shift(op, v, cnt, s) -> result: rol ror shl shr sal sar (count already masked, non-zero)
  {
    const c = new AotCode();
    const [OP, V, CNT, S] = [0, 1, 2, 3];
    const SG = 4;
    const R = 5;
    const CF = 6;
    const M = 7;
    const norm = () => {
      // r & mask(s)
      c.get(M).op(AOT.and);
    };
    c.i32(1).get(S).i32(1).op(AOT.sub).op(AOT.shl).set(SG);
    c.get(S)
      .i32(32)
      .op(AOT.eq)
      .if(AOT_I32)
      .i32(-1)
      .else()
      .i32(1)
      .get(S)
      .op(AOT.shl)
      .i32(1)
      .op(AOT.sub)
      .end()
      .set(M);
    // rol
    c.get(OP).op(AOT.eqz).if();
    {
      const K = 8;
      c.get(CNT).get(S).op(0x70).tee(K).if(AOT_I32); // rem_u
      c.get(V)
        .get(K)
        .op(AOT.shl)
        .get(V)
        .get(S)
        .get(K)
        .op(AOT.sub)
        .op(AOT.shrU)
        .op(AOT.or);
      norm();
      c.else().get(V).end().set(R);
      c.get(R).i32(1).op(AOT.and).set(CF);
      c.get(CF)
        .get(R)
        .get(SG)
        .op(AOT.and)
        .i32(0)
        .op(AOT.ne)
        .get(CF)
        .op(AOT.xor)
        .call(F.setCFOF);
      c.get(R).ret();
    }
    c.end();
    // ror
    c.get(OP).i32(1).op(AOT.eq).if();
    {
      const K = 8;
      c.get(CNT).get(S).op(0x70).tee(K).if(AOT_I32);
      c.get(V)
        .get(K)
        .op(AOT.shrU)
        .get(V)
        .get(S)
        .get(K)
        .op(AOT.sub)
        .op(AOT.shl)
        .op(AOT.or);
      norm();
      c.else().get(V).end().set(R);
      c.get(R).get(SG).op(AOT.and).i32(0).op(AOT.ne).set(CF);
      c.get(CF)
        .get(CF)
        .get(R)
        .get(SG)
        .i32(1)
        .op(AOT.shrU)
        .op(AOT.and)
        .i32(0)
        .op(AOT.ne)
        .op(AOT.xor)
        .call(F.setCFOF);
      c.get(R).ret();
    }
    c.end();
    // shl / sal
    c.get(OP).i32(4).op(AOT.eq).get(OP).i32(6).op(AOT.eq).op(AOT.or).if();
    {
      c.get(V).get(CNT).op(AOT.shl);
      norm();
      c.set(R);
      c.get(CNT).get(S).op(AOT.leU).if(AOT_I32);
      c.get(V).get(S).get(CNT).op(AOT.sub).op(AOT.shrU).i32(1).op(AOT.and);
      c.else().i32(0).end().set(CF);
      c.get(R)
        .get(S)
        .get(CF)
        .get(R)
        .get(SG)
        .op(AOT.and)
        .i32(0)
        .op(AOT.ne)
        .get(CF)
        .op(AOT.xor)
        .call(F.setResult);
      c.get(R).ret();
    }
    c.end();
    // shr
    c.get(OP).i32(5).op(AOT.eq).if();
    {
      c.get(V).get(CNT).op(AOT.shrU).set(R);
      c.get(V)
        .get(CNT)
        .i32(1)
        .op(AOT.sub)
        .op(AOT.shrU)
        .i32(1)
        .op(AOT.and)
        .set(CF);
      c.get(R)
        .get(S)
        .get(CF)
        .get(V)
        .get(SG)
        .op(AOT.and)
        .i32(0)
        .op(AOT.ne)
        .call(F.setResult);
      c.get(R).ret();
    }
    c.end();
    // sar
    {
      const SV = 8;
      // sign-extend v from s
      c.get(S).i32(32).op(AOT.eq).if(AOT_I32).get(V).else();
      c.get(S)
        .i32(16)
        .op(AOT.eq)
        .if(AOT_I32)
        .get(V)
        .op(AOT.ext16)
        .else()
        .get(V)
        .op(AOT.ext8)
        .end();
      c.end().set(SV);
      c.get(SV).get(CNT).op(AOT.shrS);
      norm();
      c.set(R);
      c.get(R)
        .get(S)
        .get(SV)
        .get(CNT)
        .i32(1)
        .op(AOT.sub)
        .op(AOT.shrS)
        .i32(1)
        .op(AOT.and)
        .i32(0)
        .call(F.setResult);
      c.get(R);
    }
    out.push([6, 5, c]);
  }
  return out;
}

// ---- code for one function ----------------------------------------------------------------

/** Locals of a translated function: the block parameter, then scratch. */
const L = { BLK: 0, A: 1, B: 2, R: 3, AD: 4, T: 5, U: 6, X: 7, Q: 8 };
const AOT_LOCALS_I32 = 8;
const AOT_LOCALS_I64 = 2;
/** the registers, as locals of a translated function */
const AOT_REG_LOCALS = 1 + AOT_LOCALS_I32 + AOT_LOCALS_I64;
const L64 = { P: 9, N: 10 };

/** Code for the instructions of one function. */
class AotEmitter {
  constructor(c, fnIndexOf) {
    this.c = c;
    this.fnIndexOf = fnIndexOf;
    /** set by the block emitter for the current instruction */
    this.at = 0;
    this.next = 0;
    /** instructions of the block, this one included, that have not run yet */
    this.unrun = 0;
    /** flags known from the last instruction of this block: {t:'sub'|'logic', s} */
    this.known = null;
    this.onJump = null;
  }

  // registers
  reg(s, n) {
    const c = this.c;
    if (s === 32) return c.gget(n);
    if (s === 16) return c.gget(n).i32(0xffff).op(AOT.and);
    if (n < 4) return c.gget(n).i32(0xff).op(AOT.and);
    return c
      .gget(n - 4)
      .i32(8)
      .op(AOT.shrU)
      .i32(0xff)
      .op(AOT.and);
  }

  /** Store the value in local `l` to a register. */
  setReg(s, n, l) {
    const c = this.c;
    if (s === 32) return c.get(l).gset(n);
    if (s === 16)
      return c
        .gget(n)
        .i32(~0xffff)
        .op(AOT.and)
        .get(l)
        .i32(0xffff)
        .op(AOT.and)
        .op(AOT.or)
        .gset(n);
    if (n < 4)
      return c
        .gget(n)
        .i32(~0xff)
        .op(AOT.and)
        .get(l)
        .i32(0xff)
        .op(AOT.and)
        .op(AOT.or)
        .gset(n);
    return c
      .gget(n - 4)
      .i32(~0xff00)
      .op(AOT.and)
      .get(l)
      .i32(0xff)
      .op(AOT.and)
      .i32(8)
      .op(AOT.shl)
      .op(AOT.or)
      .gset(n - 4);
  }

  /** Push the address of a memory operand. */
  ea(M) {
    const c = this.c;
    let any = false;
    const plus = () => {
      if (any) c.op(AOT.add);
      any = true;
    };
    if (M.base >= 0) {
      c.gget(M.base);
      plus();
    }
    if (M.index >= 0) {
      c.gget(M.index);
      if (M.scale) c.i32(M.scale).op(AOT.shl);
      plus();
    }
    if (M.disp || !any) {
      c.i32(M.disp);
      plus();
    }
    if (M.fs) c.gget(G.FS).op(AOT.add);
    return c;
  }

  /**
   * An access of `n` bytes at the address in AD that would leave memory goes
   * to the CPU, which raises the fault; nothing of this instruction has run.
   */
  bound(n) {
    const c = this.c;
    c.get(L.AD).gget(G.SIZE).i32(n).op(AOT.sub).op(AOT.gtU).if();
    this.exitHere();
    c.end();
    return c;
  }

  load(s) {
    return this.c.mem(
      s === 32 ? AOT.load : s === 16 ? AOT.load16U : AOT.load8U,
      0,
      0
    );
  }

  /** Store local `l` at the address in local `ad`. */
  store(s, ad, l) {
    return this.c
      .get(ad)
      .get(l)
      .call(s === 32 ? F.w32 : s === 16 ? F.w16 : F.w8);
  }

  /** The r/m operand's value onto the stack; a memory operand's address kept in AD. */
  getRm(s, M) {
    if (M.mod === 3) return this.reg(s, M.rm);
    this.ea(M).set(L.AD);
    this.bound(s >> 3).get(L.AD);
    return this.load(s);
  }

  /** Write local `l` to the r/m operand (AD already holds a memory operand's address). */
  setRm(s, M, l) {
    if (M.mod === 3) return this.setReg(s, M.rm, l);
    this.bound(s >> 3);
    return this.store(s, L.AD, l);
  }

  mask(s) {
    if (s !== 32) this.c.i32(s === 16 ? 0xffff : 0xff).op(AOT.and);
    return this.c;
  }

  // flags, recorded as the CPU records them
  lazy(kind, s) {
    const c = this.c;
    c.i32(kind)
      .gset(G.LOP)
      .get(L.A)
      .gset(G.LA)
      .get(L.B)
      .gset(G.LB)
      .get(L.R)
      .gset(G.LRES)
      .i32(s)
      .gset(G.LSZ)
      .i32(F_ARITH)
      .gset(G.DIRTY);
  }

  logic(s) {
    const c = this.c;
    c.i32(LZ_LOGIC)
      .gset(G.LOP)
      .get(L.R)
      .gset(G.LRES)
      .i32(s)
      .gset(G.LSZ)
      .i32(F_ARITH)
      .gset(G.DIRTY);
  }

  /** CF as a value (settles nothing). */
  cf() {
    const c = this.c;
    c.gget(G.DIRTY)
      .i32(F_CF)
      .op(AOT.and)
      .if(AOT_I32)
      .call(F.lzCF)
      .else()
      .gget(G.FLAGS)
      .i32(1)
      .op(AOT.and)
      .end();
    return c;
  }

  /** A, B hold the operands (normalised): compute R and the flags for ALU op k. */
  aluCore(k, s) {
    const c = this.c;
    switch (k) {
      case 0:
        c.get(L.A).get(L.B).op(AOT.add);
        this.mask(s).set(L.R);
        this.lazy(LZ_ADD, s);
        this.known = { t: 'add', s };
        return true;
      case 1:
      case 4:
      case 6:
        c.get(L.A)
          .get(L.B)
          .op(k === 1 ? AOT.or : k === 4 ? AOT.and : AOT.xor)
          .set(L.R);
        this.logic(s);
        this.known = { t: 'logic', s };
        return true;
      case 2:
      case 3:
        this.cf().set(L.T);
        c.get(L.A)
          .get(L.B)
          .op(k === 2 ? AOT.add : AOT.sub)
          .get(L.T)
          .op(k === 2 ? AOT.add : AOT.sub);
        this.mask(s).set(L.R);
        this.lazy(k === 2 ? LZ_ADC : LZ_SBB, s);
        c.get(L.T).gset(G.LC);
        this.known = null;
        return true;
      case 5:
      case 7:
        c.get(L.A).get(L.B).op(AOT.sub);
        this.mask(s).set(L.R);
        this.lazy(LZ_SUB, s);
        this.known = { t: 'sub', s };
        return k === 5;
    }
    return false;
  }

  alu(k, s, M, toReg) {
    const c = this.c;
    if (toReg) {
      this.reg(s, M.reg).set(L.A);
      this.getRm(s, M).set(L.B);
      if (this.aluCore(k, s)) this.setReg(s, M.reg, L.R);
    } else {
      this.getRm(s, M).set(L.A);
      this.reg(s, M.reg).set(L.B);
      if (this.aluCore(k, s)) this.setRm(s, M, L.R);
    }
    return c;
  }

  aluAccImm(k, s, v) {
    this.reg(s, 0).set(L.A);
    this.c.i32(s === 32 ? v : s === 16 ? v & 0xffff : v & 0xff).set(L.B);
    if (this.aluCore(k, s)) this.setReg(s, 0, L.R);
  }

  aluImm(k, s, M, v) {
    this.getRm(s, M).set(L.A);
    this.c.i32(s === 32 ? v : s === 16 ? v & 0xffff : v & 0xff).set(L.B);
    if (this.aluCore(k, s)) this.setRm(s, M, L.R);
  }

  test(s, M) {
    this.getRm(s, M).set(L.A);
    this.reg(s, M.reg).set(L.B);
    this.aluCore(4, s);
  }

  testAccImm(s, v) {
    this.reg(s, 0).set(L.A);
    this.c.i32(s === 32 ? v : s === 16 ? v & 0xffff : v & 0xff).set(L.B);
    this.aluCore(4, s);
  }

  testImm(s, M, v) {
    this.getRm(s, M).set(L.A);
    this.c.i32(s === 32 ? v : s === 16 ? v & 0xffff : v & 0xff).set(L.B);
    this.aluCore(4, s);
  }

  incDecCore(s, dec) {
    const c = this.c;
    c.get(L.A)
      .i32(1)
      .op(dec ? AOT.sub : AOT.add);
    this.mask(s).set(L.R);
    c.i32(dec ? LZ_DEC : LZ_INC)
      .get(L.A)
      .get(L.R)
      .i32(s)
      .call(F.incdec);
    this.known = null;
  }

  incDecReg(n, dec, s) {
    this.reg(s, n).set(L.A);
    this.incDecCore(s, dec);
    this.setReg(s, n, L.R);
  }

  incDec(s, M, dec) {
    this.getRm(s, M).set(L.A);
    this.incDecCore(s, dec);
    this.setRm(s, M, L.R);
  }

  notNeg(s, M, neg) {
    const c = this.c;
    this.getRm(s, M).set(L.B);
    if (neg) {
      c.i32(0).set(L.A);
      this.aluCore(5, s);
    } else {
      c.get(L.B).i32(-1).op(AOT.xor);
      this.mask(s).set(L.R);
    }
    this.setRm(s, M, L.R);
  }

  mov(s, M, toReg) {
    if (toReg) {
      this.getRm(s, M).set(L.R);
      this.setReg(s, M.reg, L.R);
    } else {
      if (M.mod !== 3) this.ea(M).set(L.AD);
      this.reg(s, M.reg).set(L.R);
      this.setRm(s, M, L.R);
    }
  }

  movImm(s, M, v) {
    if (M.mod !== 3) this.ea(M).set(L.AD);
    this.c.i32(s === 32 ? v : s === 16 ? v & 0xffff : v & 0xff).set(L.R);
    this.setRm(s, M, L.R);
  }

  movRegImm(s, n, v) {
    this.c.i32(s === 32 ? v : s === 16 ? v & 0xffff : v & 0xff).set(L.R);
    this.setReg(s, n, L.R);
  }

  movx(s, signed, M) {
    const c = this.c;
    this.getRm(s, M);
    if (signed) c.op(s === 8 ? AOT.ext8 : AOT.ext16);
    c.gset(M.reg);
  }

  lea(M) {
    this.ea({ ...M, fs: false }).gset(M.reg);
  }

  /** cwde, or cbw with a 16-bit operand. */
  cwde(s) {
    const c = this.c;
    if (s === 32) c.gget(0).i32(16).op(AOT.shl).i32(16).op(AOT.shrS).gset(0);
    else
      c.gget(0)
        .i32(~0xffff)
        .op(AOT.and)
        .gget(0)
        .i32(24)
        .op(AOT.shl)
        .i32(24)
        .op(AOT.shrS)
        .i32(0xffff)
        .op(AOT.and)
        .op(AOT.or)
        .gset(0);
  }

  cdq() {
    this.c.gget(0).i32(31).op(AOT.shrS).gset(2);
  }

  // stack
  push(valueFn) {
    const c = this.c;
    valueFn();
    c.set(L.R);
    c.gget(4).i32(4).op(AOT.sub).set(L.AD);
    this.bound(4);
    this.store(32, L.AD, L.R);
    c.get(L.AD).gset(4);
  }

  pushReg(n) {
    // push esp pushes the value before the decrement
    this.push(() => this.c.gget(n));
  }

  pushImm(v) {
    this.push(() => this.c.i32(v));
  }

  pushRm(M) {
    this.getRm(32, M).set(L.X);
    this.push(() => this.c.get(L.X));
  }

  popReg(n) {
    const c = this.c;
    c.gget(4).set(L.AD);
    this.bound(4);
    c.get(L.AD).mem(AOT.load, 0, 0).set(L.R);
    c.gget(4).i32(4).op(AOT.add).gset(4);
    c.get(L.R).gset(n);
  }

  leave() {
    const c = this.c;
    c.gget(5).gset(4);
    this.popReg(5);
  }

  // multiply and divide
  imulCore(s) {
    // A * B, 32-bit, into R; flags as the CPU sets them
    const c = this.c;
    c.get(L.A).op(AOT.i64S).get(L.B).op(AOT.i64S).op(AOT.i64Mul).set(L64.P);
    c.get(L64.P).op(AOT.wrap).set(L.R);
    c.get(L.R)
      .i32(32)
      .get(L64.P)
      .get(L.R)
      .op(AOT.i64S)
      .op(AOT.i64Ne)
      .tee(L.T)
      .get(L.T)
      .call(F.setResult);
    this.known = null;
  }

  imul2(M) {
    this.c.gget(M.reg).set(L.A);
    this.getRm(32, M).set(L.B);
    this.imulCore(32);
    this.c.get(L.R).gset(M.reg);
  }

  imul3(M, v) {
    this.getRm(32, M).set(L.A);
    this.c.i32(v).set(L.B);
    this.imulCore(32);
    this.c.get(L.R).gset(M.reg);
  }

  /** mul imul div idiv on 32-bit operands; a fault goes to the CPU. */
  mulDiv(kind, M) {
    const c = this.c;
    this.getRm(32, M).set(L.B);
    if (kind === 4 || kind === 5) {
      const ext = kind === 5 ? AOT.i64S : AOT.i64U;
      c.gget(0).op(ext).get(L.B).op(ext).op(AOT.i64Mul).set(L64.P);
      c.get(L64.P).op(AOT.wrap).set(L.R);
      c.get(L64.P).i64(32).op(AOT.i64ShrU).op(AOT.wrap).set(L.T);
      c.get(L.R).gset(0).get(L.T).gset(2);
      // overflow: the high half is more than the low half's sign (imul) or not zero (mul)
      if (kind === 5) c.get(L.T).get(L.R).i32(31).op(AOT.shrS).op(AOT.ne);
      else c.get(L.T).i32(0).op(AOT.ne);
      c.set(L.U);
      c.get(L.R).i32(32).get(L.U).get(L.U).call(F.setResult);
      this.known = null;
      return;
    }
    const signed = kind === 7;
    // dividend edx:eax
    c.gget(2)
      .op(AOT.i64U)
      .i64(32)
      .op(AOT.i64Shl)
      .gget(0)
      .op(AOT.i64U)
      .op(AOT.i64Or)
      .set(L64.N);
    // division by zero, or a quotient that does not fit: the CPU raises it
    c.get(L.B).op(AOT.eqz);
    if (signed) {
      // -2^63 / -1 would trap here
      c.get(L.B)
        .i32(-1)
        .op(AOT.eq)
        .get(L64.N)
        .i64(-0x8000000000000000n)
        .op(0x51)
        .op(AOT.and)
        .op(AOT.or);
    }
    c.if();
    this.exitHere();
    c.end();
    c.get(L64.N)
      .get(L.B)
      .op(signed ? AOT.i64S : AOT.i64U)
      .op(signed ? AOT.i64DivS : AOT.i64DivU)
      .set(L64.P);
    if (signed) {
      c.get(L64.P).get(L64.P).op(AOT.wrap).op(AOT.i64S).op(AOT.i64Ne);
    } else {
      c.get(L64.P).i64(32).op(AOT.i64ShrU).op(AOT.wrap);
    }
    c.if();
    this.exitHere();
    c.end();
    c.get(L64.N)
      .get(L.B)
      .op(signed ? AOT.i64S : AOT.i64U)
      .op(signed ? AOT.i64RemS : AOT.i64RemU)
      .op(AOT.wrap)
      .gset(2);
    c.get(L64.P).op(AOT.wrap).gset(0);
  }

  // shifts
  shift(kind, s, M, cnt) {
    const c = this.c;
    this.getRm(s, M).set(L.A);
    if (cnt < 0) c.gget(1).i32(31).op(AOT.and).set(L.B);
    else c.i32(cnt & 31).set(L.B);
    // a count of zero changes nothing, flags included
    c.get(L.B).if();
    c.i32(kind).get(L.A).get(L.B).i32(s).call(F.shift).set(L.R);
    this.setRm(s, M, L.R);
    c.end();
    this.known = null;
  }

  // conditions
  condValue(cc) {
    const c = this.c;
    const k = this.known;
    const sx = (l, s) =>
      s === 32 ? c.get(l) : c.get(l).op(s === 16 ? AOT.ext16 : AOT.ext8);
    if (k && k.t === 'sub') {
      const u = {
        2: AOT.ltU,
        3: AOT.geU,
        4: AOT.eq,
        5: AOT.ne,
        6: AOT.leU,
        7: AOT.gtU,
      }[cc];
      if (u) return c.get(L.A).get(L.B).op(u);
      const sg = { 12: AOT.ltS, 13: AOT.geS, 14: AOT.leS, 15: AOT.gtS }[cc];
      if (sg) {
        sx(L.A, k.s);
        sx(L.B, k.s);
        return c.op(sg);
      }
    }
    if (k && (k.t === 'logic' || k.t === 'sub' || k.t === 'add')) {
      if (cc === 4) return c.get(L.R).op(AOT.eqz);
      if (cc === 5) return c.get(L.R).i32(0).op(AOT.ne);
      if (cc === 8 || cc === 9) {
        sx(L.R, k.s)
          .i32(0)
          .op(cc === 8 ? AOT.ltS : AOT.geS);
        return c;
      }
    }
    if (k && k.t === 'logic') {
      if (cc === 2) return c.i32(0);
      if (cc === 3) return c.i32(1);
      if (cc === 6) return c.get(L.R).op(AOT.eqz);
      if (cc === 7) return c.get(L.R).i32(0).op(AOT.ne);
      if (cc === 12 || cc === 13) {
        sx(L.R, k.s)
          .i32(0)
          .op(cc === 12 ? AOT.ltS : AOT.geS);
        return c;
      }
    }
    return c.i32(cc).call(F.cond);
  }

  setcc(cc, M) {
    if (M.mod !== 3) this.ea(M).set(L.AD);
    this.condValue(cc).set(L.R);
    this.setRm(8, M, L.R);
  }

  cmov(cc, M) {
    this.getRm(32, M).set(L.X);
    this.condValue(cc).if().get(L.X).gset(M.reg).end();
  }

  // control
  /** Leave for the dispatcher at `to`. */
  goTo(to) {
    this.c.i32(to).gset(G.EIP).i32(0).ret();
  }

  /** Leave for the CPU at this instruction, state as before it. */
  exitHere() {
    const c = this.c;
    // the block paid for its instructions up front; give back the ones not run
    if (this.unrun) c.gget(G.STEPS).i32(this.unrun).op(AOT.add).gset(G.STEPS);
    c.i32(this.at).gset(G.EIP).i32(1).ret();
  }

  jcc(cc) {
    const c = this.c;
    this.condValue(cc).if();
    this.onJump(this.flow.to);
    c.end();
  }

  jmp(to) {
    this.onJump(to);
  }

  call(to) {
    this.push(() => this.c.i32(this.next));
    this.goTo(to);
  }

  callInd(M) {
    const c = this.c;
    this.getRm(32, M).set(L.X);
    this.push(() => c.i32(this.next));
    c.get(L.X).gset(G.EIP).i32(0).ret();
  }

  jmpInd(M) {
    const c = this.c;
    this.getRm(32, M).gset(G.EIP);
    c.i32(0).ret();
  }

  ret(n) {
    const c = this.c;
    c.gget(4).set(L.AD);
    this.bound(4);
    c.get(L.AD).mem(AOT.load, 0, 0).gset(G.EIP);
    c.gget(4)
      .i32(4 + n)
      .op(AOT.add)
      .gset(4);
    c.i32(0).ret();
  }
}

/**
 * The body of one translated function: a dispatch loop over its blocks.
 * @returns {{code: AotCode, starts: number[], count: number}}
 */
function aotFunctionBody(walk) {
  const { starts, ins } = walk;
  const index = new Map(starts.map((a, i) => [a, i]));
  const c = new AotCode(AOT_REG_LOCALS);
  c.load();
  c.block(AOT_I32);
  const e = new AotEmitter(c);
  const n = starts.length;
  let count = 0;
  // loop $top; block $b(n-1) ... block $b0; br_table on BLK
  c.loop();
  for (let k = n - 1; k >= 0; k--) c.block();
  c.get(L.BLK).op(0x0e);
  aotUleb(n, c.b);
  for (let k = 0; k < n; k++) aotUleb(k, c.b);
  aotUleb(n, c.b); // past the last block: leave
  // `depth` of the loop from inside block k's code is (n - 1 - k) + 1 levels up... computed per block
  for (let k = 0; k < n; k++) {
    c.end(); // end of $bk: block k's code follows
    const start = starts[k];
    const loopDepth = n - 1 - k; // blocks still open around this code
    // instructions of this block
    const list = [];
    let at = start;
    let fall = null;
    for (;;) {
      const d = ins.get(at);
      if (!d) {
        fall = at;
        break;
      }
      list.push(d);
      if (d.exit || d.flow) break;
      at = (at + d.len) >>> 0;
      if (index.has(at)) {
        fall = at;
        break;
      }
    }
    const covered = list.filter((d) => !d.exit).length;
    count += covered;
    // the time budget, checked before the block runs
    if (covered) {
      c.gget(G.STEPS).i32(covered).op(AOT.ltS).if();
      c.i32(start).gset(G.EIP).i32(1).ret();
      c.end();
      c.gget(G.STEPS).i32(covered).op(AOT.sub).gset(G.STEPS);
    }
    e.known = null;
    // a jump to a block of this function stays in the loop
    const jumpTo = (to, extra) => {
      if (index.has(to))
        c.i32(index.get(to))
          .set(L.BLK)
          .br(loopDepth + extra);
      else e.goTo(to);
    };
    let left = covered;
    for (const d of list) {
      e.at = d.at;
      e.unrun = d.exit ? 0 : left;
      left--;
      if (d.exit) {
        e.exitHere();
        break;
      }
      e.next = (d.at + d.len) >>> 0;
      e.flow = d.flow;
      // inside an `if` the loop is one level further out
      e.onJump = (to) => jumpTo(to, d.flow && d.flow.t === 'jcc' ? 1 : 0);
      // what the last instruction left in A, B and R is only good for the one right after it
      if (!d.reads) e.known = null;
      d.emit(e);
      if (d.reads) e.known = null;
      if (d.flow && d.flow.t === 'jcc') {
        e.known = null;
        jumpTo(e.next, 0);
      }
    }
    const last = list[list.length - 1];
    if (fall !== null && (!last || (!last.exit && !last.flow))) {
      if (k + 1 < n && starts[k + 1] === fall) {
        // falls into the next block's code
      } else jumpTo(fall, 0);
    }
    if (k === n - 1) {
      // nothing after the last block: leave for the dispatcher
      c.i32(0).ret();
    }
  }
  c.end(); // loop
  c.i32(0).end().store().trim();
  // the bytes it was made from, first to last
  let lo = Infinity;
  let hi = 0;
  for (const [a, d] of ins) {
    lo = Math.min(lo, a);
    hi = Math.max(hi, a + Math.max(d.len, 1));
  }
  return { code: c, starts, count, lo, hi };
}

// ---- the module -------------------------------------------------------------------------------------

function aotSection(id, bytes, out) {
  out.push(id);
  aotUleb(bytes.length, out);
  for (const b of bytes) out.push(b);
}

function aotVec(items, out = []) {
  aotUleb(items.length, out);
  for (const it of items) for (const b of it) out.push(b);
  return out;
}

function aotName(s) {
  const b = [...new TextEncoder().encode(s)];
  return [...aotUleb(b.length), ...b];
}

/**
 * Build the module for a set of translated functions.
 * @param {{code: AotCode}[]} fns
 * @param {number} codePageAt - where the code-page marks are
 * @param {number} entryAt - where the entry table is
 * @param {number} entryBits - log2 of its slots
 * @returns {Uint8Array}
 */
function aotModule(fns, codePageAt, entryAt, entryBits, stateAt) {
  const out = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
  // types
  aotSection(
    1,
    aotVec(
      AOT_TYPES.map(([p, r]) => [
        0x60,
        ...aotVec(p.map((t) => [t])),
        ...aotVec(r.map((t) => [t])),
      ])
    ),
    out
  );
  // imports: memory, codeWrite
  aotSection(
    2,
    aotVec([
      [...aotName('env'), ...aotName('mem'), 0x02, 0x00, 0x00],
      [...aotName('env'), ...aotName('codeWrite'), 0x00, ...aotUleb(0)],
    ]),
    out
  );
  const helpers = aotHelpers(codePageAt);
  // the lookup and the dispatcher
  const lookup = new AotCode();
  {
    const c = lookup;
    const H = 1;
    const K = 2;
    c.get(0)
      .i32(0x9e3779b1 | 0)
      .op(AOT.mul)
      .i32(32 - entryBits)
      .op(AOT.shrU)
      .set(H);
    c.op(0x03, AOT_VOID);
    c.get(H)
      .i32(3)
      .op(AOT.shl)
      .mem(AOT.load, 0, entryAt)
      .tee(K)
      .get(0)
      .op(AOT.eq)
      .if();
    c.get(H)
      .i32(3)
      .op(AOT.shl)
      .mem(AOT.load, 0, entryAt + 4)
      .ret();
    c.end();
    c.get(K).op(AOT.eqz).if().i32(-1).ret().end();
    c.get(H)
      .i32(1)
      .op(AOT.add)
      .i32((1 << entryBits) - 1)
      .op(AOT.and)
      .set(H);
    c.br(0);
    c.end();
    c.i32(-1);
  }
  const run = new AotCode();
  {
    const c = run;
    const V = 0;
    // the state comes in through memory and goes back out the same way
    for (let g = 0; g < AOT_GLOBALS; g++)
      c.i32(0)
        .mem(AOT.load, 2, stateAt + 4 * g)
        .gset(g);
    c.op(0x02, AOT_VOID);
    c.op(0x03, AOT_VOID);
    c.gget(G.STEPS).i32(0).op(AOT.leS).brIf(1);
    c.gget(G.EIP).call(F.lookup).tee(V).i32(0).op(AOT.ltS).brIf(1);
    c.get(V).i32(0xffff).op(AOT.and).get(V).i32(16).op(AOT.shrU);
    c.op(0x11);
    aotUleb(T_FN, c.b);
    c.op(0x00);
    c.brIf(1);
    c.br(0);
    c.end();
    c.end();
    for (let g = 0; g < AOT_GLOBALS; g++)
      c.i32(0)
        .gget(g)
        .mem(AOT.store, 2, stateAt + 4 * g);
  }
  const all = [
    ...helpers,
    [3, 2, lookup],
    [2, 1, run],
    ...fns.map((f) => [T_FN, -1, f.code]),
  ];
  // functions
  aotSection(3, aotVec(all.map(([t]) => aotUleb(t))), out);
  // table for the translated functions
  aotSection(4, aotVec([[0x70, 0x00, ...aotUleb(fns.length)]]), out);
  // globals
  aotSection(
    6,
    aotVec(
      Array.from({ length: AOT_GLOBALS }, () => [
        AOT_I32,
        0x01,
        0x41,
        0x00,
        0x0b,
      ])
    ),
    out
  );
  // exports: run and every global
  const exps = [[...aotName('run'), 0x00, ...aotUleb(F.run)]];
  for (let g = 0; g < AOT_GLOBALS; g++)
    exps.push([...aotName('g' + g), 0x03, ...aotUleb(g)]);
  aotSection(7, aotVec(exps), out);
  // elements: table slot i is translated function i
  aotSection(
    9,
    aotVec([
      [
        0x00,
        0x41,
        0x00,
        0x0b,
        ...aotVec(fns.map((_, i) => aotUleb(AOT_FIRST + i))),
      ],
    ]),
    out
  );
  // code
  const bodies = all.map(([, nl, code]) => {
    const locals =
      nl === -1
        ? [
            [...aotUleb(AOT_LOCALS_I32), AOT_I32],
            [...aotUleb(AOT_LOCALS_I64), AOT_I64],
            [...aotUleb(8), AOT_I32],
          ]
        : nl
          ? [[...aotUleb(nl + 4), AOT_I32]]
          : [];
    const b = [...aotVec(locals), ...code.b, 0x0b];
    return [...aotUleb(b.length), ...b];
  });
  aotSection(10, aotVec(bodies), out);
  return new Uint8Array(out);
}

// ---- running translated code -------------------------------------------------------------------------

/**
 * Translated code for a CPU: what it covers and how to hand over.
 */
class X86Aot {
  /**
   * @param {X86Cpu} cpu
   * @param {number[]} entries - function entry points to translate
   */
  constructor(cpu, entries) {
    const mem = cpu.mem;
    if (!mem.wasm)
      throw new Error('translated code needs x86MemoryForAot memory');
    this.cpu = cpu;
    // the stop address belongs to the CPU, which returns there
    const isCode = (a) =>
      a >= cpu.codeLo &&
      a < cpu.codeHi &&
      a !== cpu.stopAt &&
      !cpu.hooks.has(a);
    const fns = [];
    const seen = new Set();
    for (const entry of entries) {
      if (seen.has(entry) || !isCode(entry)) continue;
      seen.add(entry);
      const walk = aotWalk(cpu, entry, isCode);
      if (!walk.starts.length || walk.starts.length > 0xffff) continue;
      fns.push({ entry, ...aotFunctionBody(walk) });
    }
    this.fns = fns;
    // entry table: every block start of every function
    const blocks = [];
    fns.forEach((f, i) =>
      f.starts.forEach((a, k) => blocks.push([a, (i << 16) | k]))
    );
    let bits = 4;
    while (1 << bits < blocks.length * 2) bits++;
    if ((1 << bits) * 8 > AOT_ENTRY_BYTES)
      throw new Error('too many translated blocks');
    const table = new Int32Array(mem.wasm.buffer, mem.entryAt, (1 << bits) * 2);
    table.fill(0);
    const slot = (a) => Math.imul(a, 0x9e3779b1) >>> (32 - bits);
    // the first block of a function wins over the same address inside another
    this.marks = new Uint8Array(Math.max(cpu.codeHi - cpu.codeLo, 0));
    for (const [a, v] of blocks) {
      let h = slot(a);
      while (table[h * 2] !== 0 && table[h * 2] !== (a | 0))
        h = (h + 1) & ((1 << bits) - 1);
      if (table[h * 2] === (a | 0)) continue;
      table[h * 2] = a | 0;
      table[h * 2 + 1] = v;
      this.marks[a - cpu.codeLo] = 1;
    }
    this.table = table;
    this.bits = bits;
    this.bytes = aotModule(fns, mem.size, mem.entryAt, bits, mem.stateAt);
    this.state = new Int32Array(mem.wasm.buffer, mem.stateAt, AOT_GLOBALS);
    this.blocks = blocks.length;
    // a CPU made on this memory keeps its registers in the state block
    this.shared =
      cpu.r.buffer === mem.wasm.buffer && cpu.r.byteOffset === mem.stateAt;
  }

  /** @private The imports the module asks for. */
  imports() {
    const mem = this.cpu.mem;
    return {
      env: {
        mem: mem.wasm,
        codeWrite: (a, n) => mem.touched(a >>> 0, n),
      },
    };
  }

  /** @private Take the compiled module's run and state, and mark the code pages. */
  attach(instance) {
    const mem = this.cpu.mem;
    this.run = instance.exports.run;
    this.g = Array.from(
      { length: AOT_GLOBALS },
      (_, i) => instance.exports['g' + i]
    );
    this.state[G.SIZE] = mem.size | 0;
    // code pages: a write there reaches the CPU, which drops what it compiled
    for (const f of this.fns)
      for (
        let p = f.lo >>> X86_PAGE_SHIFT;
        p <= (f.hi - 1) >>> X86_PAGE_SHIFT;
        p++
      )
        mem.codePage[p] = 1;
    return this;
  }

  /**
   * Compile in the background (a browser compiles large modules only so).
   * @returns {Promise<X86Aot>}
   */
  async init() {
    const { instance } = await WebAssembly.instantiate(
      this.bytes,
      this.imports()
    );
    return this.attach(instance);
  }

  /** Compile now (node, or a small module). */
  initSync() {
    return this.attach(
      new WebAssembly.Instance(
        new WebAssembly.Module(this.bytes),
        this.imports()
      )
    );
  }

  /** True when translated code starts at `eip`. */
  has(eip) {
    const i = eip - this.cpu.codeLo;
    return i >= 0 && i < this.marks.length && this.marks[i] === 1;
  }

  /** Forget the translated code on a page the program has written to. */
  dropPage(page) {
    const lo = page << X86_PAGE_SHIFT;
    const hi = lo + X86_PAGE_SIZE;
    // a function made from bytes there goes whole: its blocks jump to each other directly
    for (const f of this.fns) {
      if (f.dropped || f.hi <= lo || f.lo >= hi) continue;
      f.dropped = true;
      for (const a of f.starts) {
        const h = this.slotOf(a);
        if (h >= 0) this.table[h + 1] = -1;
        const i = a - this.cpu.codeLo;
        if (i >= 0 && i < this.marks.length) this.marks[i] = 0;
      }
    }
  }

  /** @private Index in the entry table of block start `a`, or -1. */
  slotOf(a) {
    const t = this.table;
    const mask = (1 << this.bits) - 1;
    let h = Math.imul(a, 0x9e3779b1) >>> (32 - this.bits);
    while (t[h * 2] !== 0) {
      if (t[h * 2] === (a | 0)) return h * 2;
      h = (h + 1) & mask;
    }
    return -1;
  }

  /**
   * Run translated code from the CPU's eip until it hands back.
   * @param {number} budget - instructions at most
   * @returns {number} instructions run
   */
  enter(budget) {
    const c = this.cpu;
    const st = this.state;
    if (!this.shared) for (let i = 0; i < 8; i++) st[i] = c.r[i];
    st[G.EIP] = c.eip | 0;
    st[G.FLAGS] = c.flags;
    st[G.DIRTY] = c.dirty;
    st[G.LOP] = c.lop;
    st[G.LA] = c.la;
    st[G.LB] = c.lb;
    st[G.LRES] = c.lres;
    st[G.LSZ] = c.lsz;
    st[G.LC] = c.lc;
    st[G.DIR] = c.dir;
    st[G.FS] = c.fsBase;
    const give = Math.min(budget, 0x3fffffff);
    st[G.STEPS] = give;
    st[G.HELD] = 0;
    try {
      this.run();
    } catch (e) {
      // the run stopped part way: its state is still in the globals
      for (let i = 0; i < AOT_GLOBALS; i++) st[i] = this.g[i].value;
      throw e;
    } finally {
      if (!this.shared) for (let i = 0; i < 8; i++) c.r[i] = st[i];
      c.eip = st[G.EIP] >>> 0;
      c.flags = st[G.FLAGS];
      c.dirty = st[G.DIRTY];
      c.lop = st[G.LOP];
      const sz = st[G.LSZ];
      c.lsz = sz;
      const mask = sz === 32 ? -1 : sz === 16 ? 0xffff : 0xff;
      c.la = sz === 32 ? st[G.LA] >>> 0 : st[G.LA] & mask;
      c.lb = sz === 32 ? st[G.LB] >>> 0 : st[G.LB] & mask;
      c.lres = sz === 32 ? st[G.LRES] >>> 0 : st[G.LRES] & mask;
      c.lc = st[G.LC];
    }
    // budget changes after a held write were made on top of -1
    return give - (st[G.HELD] ? st[G.HELD] + st[G.STEPS] : st[G.STEPS]);
  }
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = {
    AotCode,
    AOT,
    G,
    AOT_GLOBALS,
    AOT_I32,
    AOT_I64,
    AOT_VOID,
    aotUleb,
    aotSleb,
    aotDecode,
    aotWalk,
    aotFunctionBody,
    aotModule,
    x86MemoryForAot,
    X86Aot,
  };
