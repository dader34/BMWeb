/**
 * @file Runs BMW Scanner 1.4.0.9's own routines on the x86 engine. Loads
 * the program image, lays out heap and stack, and stands in for the memory
 * manager, cable sends, waits and the message pump. A send either answers
 * at once or returns a promise; `callAsync` waits for it.
 */

if (typeof require === 'function' && typeof module !== 'undefined') {
  Object.assign(globalThis, require('../../core/x86/index.js'));
}

/** Where the image and our own regions sit. */
const SCN_LAYOUT = {
  memory: 0x4000000,
  base: 0x400000,
  codeLo: 0x401000,
  codeHi: 0x6d7000,
  /** first byte of writable data restored by reset */
  dataLo: 0x6d7000,
  heap: 0xc00000,
  heapSize: 0x3000000,
  stackTop: 0x3ffff00,
  stackSize: 0x100000,
  /** thread block for fs: */
  teb: 0x3000,
  /** return address that ends a call */
  stop: 0x1ff0,
};

/** Routines and data in the 1.4.0.9 image. */
const SCN_ADDR = {
  getMem: 0x40217c,
  freeMem: 0x40230c,
  reallocMem: 0x402680,
  sleep: 0x407408,
  processMessages: 0x460fc8,
  unitIndex: 0x6c8004,
  /** block decrypt, past its "not initialised" check */
  decryptBlock: 0x464ef6,
  xorBytes: 0x4630f4,
  codeHash: 0x6c88ac,
  /** cable sends, by how many tries each makes */
  send: { 0x6c8484: 2, 0x6c84b8: 3, 0x6c84ec: 1 },
  /** the 64-byte reply buffer */
  answer: 0x8ddc54,
  /** the main window object */
  mainForm: 0x8dda38,
};

class ScannerEngine {
  /**
   * @param {Uint8Array} image - the decrypted program, mapped from its base
   * @param {{onSend?: Function, onSleep?: Function, wholeProgram?: boolean}} [io]
   *   onSend({tries, dest, word, payload}) returns reply bytes, null for no
   *   reply, or a promise of either; onSleep(ms) may return a promise;
   *   wholeProgram runs the program's own sleep, message pump and cable
   *   sends (for use under the Windows host) instead of the stand-ins
   */
  constructor(image, io = {}) {
    const L = SCN_LAYOUT;
    if (L.base + image.length > L.heap)
      throw new Error('program image overlaps the heap');
    this.image = image;
    this.mem = new X86Memory(L.memory);
    this.mem.write(L.base, image);
    this.cpu = new X86Cpu(this.mem, {
      codeLo: L.codeLo,
      codeHi: L.codeHi,
      stop: L.stop,
    });
    this.heap = new X86Heap(this.mem, L.heap, L.heapSize);
    this.onSend = io.onSend || (() => null);
    this.onSleep = io.onSleep || null;
    this.wholeProgram = !!io.wholeProgram;
    this.installHooks();
    this.reset();
  }

  /** Restore the program's data, empty the heap and registers. */
  reset() {
    const L = SCN_LAYOUT;
    this.mem.write(L.dataLo, this.image.subarray(L.dataLo - L.base));
    this.mem.fill(0, 0x10000, 0);
    this.mem.fill(L.stackTop - L.stackSize, L.stackSize + 0x100, 0);
    this.heap.reset();
    const c = this.cpu;
    c.r.fill(0);
    c.r[ESP] = L.stackTop;
    c.r[EBP] = L.stackTop;
    c.fsBase = L.teb;
    c.setFlags(0x202, 0xffffffff);
    c.pauseWith = null;
    if (c.fpu) c.fpu.reset();
    // thread block: SEH chain end, stack limits, self pointer
    this.mem.w32(L.teb, -1);
    this.mem.w32(L.teb + 4, L.stackTop);
    this.mem.w32(L.teb + 8, L.stackTop - L.stackSize);
    this.mem.w32(L.teb + 0x18, L.teb);
  }

  /** @private */
  installHooks() {
    const c = this.cpu;
    const A = SCN_ADDR;
    c.hook(A.getMem, (cpu) => {
      cpu.r[EAX] = this.heap.alloc(cpu.r[EAX] >>> 0);
      cpu.ret();
    });
    c.hook(A.freeMem, (cpu) => {
      this.heap.free(cpu.r[EAX]);
      cpu.r[EAX] = 0;
      cpu.ret();
    });
    c.hook(A.reallocMem, (cpu) => {
      cpu.r[EAX] = this.heap.realloc(cpu.r[EAX], cpu.r[EDX] >>> 0);
      cpu.ret();
    });
    this.installFastPaths();
    if (this.wholeProgram) return;
    c.hook(A.sleep, (cpu) => {
      const ms = cpu.arg(0);
      const p = this.onSleep ? this.onSleep(ms) : null;
      if (p && typeof p.then === 'function') {
        cpu.pauseWith = { promise: p, finish: () => cpu.ret(4) };
        return;
      }
      cpu.ret(4);
    });
    c.hook(A.unitIndex, (cpu) => {
      cpu.r[EAX] = 0;
      cpu.ret();
    });
    c.hook(A.processMessages, (cpu) => cpu.ret());
    for (const [at, tries] of Object.entries(A.send)) {
      c.hook(Number(at), (cpu) => {
        const word = cpu.r[ECX] & 0xffff;
        const dest = cpu.r[EDX] & 0xff;
        const hi = cpu.arg(0);
        const ptr = cpu.arg(1) >>> 0;
        const payload =
          hi >= 0 && ptr ? Array.from(this.mem.read(ptr, hi + 1)) : [];
        const reply = this.onSend({ tries, dest, word, payload });
        if (reply && typeof reply.then === 'function') {
          cpu.pauseWith = { promise: reply, finish: (r) => this.finishSend(r) };
          return;
        }
        this.finishSend(reply);
      });
    }
  }

  /**
   * Stand-ins for the three loops that dominate startup. Each leaves memory
   * and registers as the program's own routine does; flags are not kept.
   * @private
   */
  installFastPaths() {
    const c = this.cpu;
    const m = this.mem;
    const A = SCN_ADDR;
    // eax = cipher object, edx = input block, [esp] = output block
    c.hook(A.decryptBlock, (cpu) => {
      const r = cpu.r;
      const o = r[EAX] >>> 0;
      const src = r[EDX] >>> 0;
      const sp = r[ESP] >>> 0;
      const out = m.r32(sp) >>> 0;
      const t = (x, i0, i1, i2, i3) =>
        m.r32(o + 0xf8 + 8 * ((x >>> i0) & 0xff)) ^
        m.r32(o + 0xfc + 8 * ((x >>> i1) & 0xff)) ^
        m.r32(o + 0x8f8 + 8 * ((x >>> i2) & 0xff)) ^
        m.r32(o + 0x8fc + 8 * ((x >>> i3) & 0xff));
      const key = (i) => m.r32(o + 0x58 + 4 * i);
      let s8 = m.r32(src) ^ key(4);
      let sc = m.r32(src + 4) ^ key(5);
      let s0 = m.r32(src + 8) ^ key(6);
      let s4 = m.r32(src + 12) ^ key(7);
      for (let k = 14; k >= 0; k -= 2) {
        let t0 = t(s8, 0, 8, 16, 24);
        let t1 = t(sc, 24, 0, 8, 16);
        s0 = ((s0 << 1) | (s0 >>> 31)) ^ ((t0 + t1 + key(2 * k + 10)) | 0);
        s4 ^= (t0 + 2 * t1 + key(2 * k + 11)) | 0;
        s4 = (s4 >>> 1) | (s4 << 31);
        t0 = t(s0, 0, 8, 16, 24);
        t1 = t(s4, 24, 0, 8, 16);
        s8 = ((s8 << 1) | (s8 >>> 31)) ^ ((t0 + t1 + key(2 * k + 8)) | 0);
        sc ^= (t0 + 2 * t1 + key(2 * k + 9)) | 0;
        sc = (sc >>> 1) | (sc << 31);
      }
      m.w32(out, s0 ^ key(0));
      m.w32(out + 4, s4 ^ key(1));
      m.w32(out + 8, s8 ^ key(2));
      const last = sc ^ key(3);
      m.w32(out + 12, last);
      r[EAX] = out + 12;
      r[ECX] = out + 8;
      r[EDX] = last;
      r[EBP] = m.r32(sp + 0x14);
      r[EDI] = m.r32(sp + 0x18);
      r[ESI] = m.r32(sp + 0x1c);
      r[EBX] = m.r32(sp + 0x20);
      r[ESP] = sp + 0x24;
      cpu.ret();
    });
    // eax = bytes to change, edx = bytes to XOR in, ecx = count
    c.hook(A.xorBytes, (cpu) => {
      const r = cpu.r;
      const dst = r[EAX] >>> 0;
      const src = r[EDX] >>> 0;
      const n = r[ECX] >>> 0;
      for (let i = 0; i < n; i++) m.w8(dst + i, m.r8(dst + i) ^ m.r8(src + i));
      if (n) r[ECX] = n + 1;
      cpu.ret();
    });
    // eax = 16-byte result; hashes the first section named in the header
    c.hook(A.codeHash, (cpu) => {
      const r = cpu.r;
      const L = SCN_LAYOUT;
      const res = r[EAX] >>> 0;
      const from = (m.r32(L.base + 0x204) + L.base) >>> 0;
      const to = (m.r32(L.base + 0x200) + from) >>> 0;
      const acc = new Uint8Array(16);
      for (let a = from; a !== to; a = (a + 1) >>> 0)
        acc[a & 15] =
          m.r8(a) + acc[(a + 1) & 15] + acc[(a + 2) & 15] + acc[(a + 3) & 15];
      m.write(res, acc);
      r[EAX] = (to - 1) & 15;
      cpu.ret();
    });
  }

  /** Put a reply in the program's buffer and return from the send. */
  finishSend(reply) {
    const buf = new Uint8Array(64);
    if (reply) buf.set(reply.slice(0, 64));
    this.mem.write(SCN_ADDR.answer, buf);
    this.cpu.r[EAX] = reply ? 1 : 0;
    this.cpu.ret(8);
  }

  /**
   * Call a routine and run it to its return; sends must answer at once.
   * @param {number} fn
   * @param {{eax?: number, edx?: number, ecx?: number, stack?: number[]}} [args]
   * @returns {number} eax
   */
  call(fn, args = {}) {
    const c = this.cpu;
    const r = c.call(fn, args);
    if (c.pauseWith)
      throw new Error('a send or wait returned a promise; use callAsync');
    return r;
  }

  /**
   * Call a routine, waiting on sends and waits that return promises.
   * @returns {Promise<number>} eax
   */
  async callAsync(fn, args = {}, budget = 200_000_000) {
    const c = this.cpu;
    const st = args.stack || [];
    for (let k = st.length - 1; k >= 0; k--) c.push(st[k]);
    c.push(SCN_LAYOUT.stop);
    c.r[EAX] = args.eax || 0;
    c.r[EDX] = args.edx || 0;
    c.r[ECX] = args.ecx || 0;
    c.eip = fn >>> 0;
    const end = c.steps + budget;
    for (;;) {
      const why = c.run(end - c.steps);
      if (why === X86_STOPPED) return c.r[EAX];
      if (why === X86_BUDGET)
        throw new X86Fault(
          'steps',
          `routine 0x${fn.toString(16)} ran past ${budget} instructions`
        );
      const p = c.pauseWith;
      c.pauseWith = null;
      p.finish(await p.promise);
    }
  }

  // ---- values in the program's formats ---------------------------------------------

  /** Allocate zeroed memory. */
  alloc(n) {
    return this.heap.alloc(n);
  }

  /** A Delphi long string (constant reference count); 0 for empty. */
  lstr(s) {
    const b =
      typeof s === 'string'
        ? Array.from(s, (ch) => ch.charCodeAt(0) & 0xff)
        : Array.from(s);
    if (!b.length) return 0;
    const p = this.heap.alloc(b.length + 9);
    this.mem.w32(p, -1);
    this.mem.w32(p + 4, b.length);
    this.mem.write(p + 8, b);
    return p + 8;
  }

  /** Read a Delphi long string. */
  readLstr(p) {
    p >>>= 0;
    if (!p) return '';
    const n = this.mem.r32(p - 4);
    return String.fromCharCode(...this.mem.read(p, n));
  }

  /** A length-prefixed short string in fresh memory. */
  pstr(s) {
    const b = Array.from(s, (ch) => ch.charCodeAt(0) & 0xff);
    const p = this.heap.alloc(b.length + 2);
    this.mem.write(p, [b.length, ...b]);
    return p;
  }

  r32(a) {
    return this.mem.r32(a);
  }

  w32(a, v) {
    this.mem.w32(a, v);
  }
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { ScannerEngine, SCN_LAYOUT, SCN_ADDR };
