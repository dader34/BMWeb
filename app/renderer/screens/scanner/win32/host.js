/**
 * @file Windows for a program: binds its imports to JavaScript stand-ins,
 * calls back into its code and dispatches its exceptions.
 *
 * - A stand-in may be a generator: `yield host.callback(fn, args)` runs
 *   program code and resumes with its eax; `yield promise` waits.
 * - No stand-in runs program code inside a JavaScript call, so any of
 *   them may wait on the cable or the user.
 */

if (typeof require === 'function' && typeof module !== 'undefined') {
  Object.assign(globalThis, require('../../../core/x86/index.js'));
}

/** Regions the host owns, between the heap and the stack. */
const WIN_LAYOUT = {
  /** one hook address per imported function */
  thunks: 0x3c00000,
  thunksEnd: 0x3c10000,
  /** process block, thread storage, command line and other fixed host data */
  data: 0x3c10000,
  dataEnd: 0x3d00000,
  /** pages handed out by VirtualAlloc; the program may run code here */
  virt: 0x3d00000,
  virtEnd: 0x3ef0000,
};

/** Exception codes and flags. */
const WIN_EXC = {
  accessViolation: 0xc0000005,
  intDivide: 0xc0000094,
  intOverflow: 0xc0000095,
  privileged: 0xc0000096,
  illegal: 0xc000001d,
  breakpoint: 0x80000003,
  stackOverflow: 0xc00000fd,
  fltDivide: 0xc000008e,
  fltInvalid: 0xc0000090,
  fltOverflow: 0xc0000091,
  fltUnderflow: 0xc0000093,
  fltInexact: 0xc000008f,
  fltDenormal: 0xc000008d,
  fltStack: 0xc0000092,
  /** ExceptionFlags bits */
  noncontinuable: 1,
  unwinding: 2,
  exitUnwind: 4,
};

/** A request, yielded by a stand-in, to run program code. */
class Win32Call {
  /**
   * @param {number} fn - entry address
   * @param {number[]} args - stack arguments, first one nearest the return address
   * @param {{cdecl?: boolean, eax?: number, edx?: number, ecx?: number}} [opts]
   */
  constructor(fn, args, opts = {}) {
    this.fn = fn >>> 0;
    this.args = args;
    this.cdecl = !!opts.cdecl;
    this.regs = opts;
  }
}

/** Returned by a stand-in that has already set eip and esp itself. */
const WIN_RESUMED = Symbol('resumed');

/** Size of the CONTEXT record on the stack. */
const WIN_CONTEXT_SIZE = 0x2cc;

class Win32Host {
  /**
   * @param {ScannerEngine} engine - memory, processor and heap to work in
   */
  constructor(engine) {
    this.engine = engine;
    this.mem = engine.mem;
    this.cpu = engine.cpu;
    this.heap = engine.heap;
    /** 'dll!name' -> {dll, name, n, fn, cdecl, addr} */
    this.apis = new Map();
    /** hook address -> api */
    this.byAddr = new Map();
    this.nextThunk = WIN_LAYOUT.thunks;
    /** stand-ins waiting on program code, innermost last */
    this.frames = [];
    /** handle -> object */
    this.handles = new Map();
    this.nextHandle = 0x1000;
    this.lastError = 0;
    /** set to a function(api, args) to see every call */
    this.trace = null;
    this.calls = 0;
    this.dataTop = WIN_LAYOUT.data;
    this.virtPages = new Map();
    this.cont = this.nextThunk;
    this.nextThunk += 16;
    this.cpu.hook(this.cont, () => this.resume());
    /** where VirtualAlloc hands out pages; an engine may give a larger region */
    this.virtLo = engine.virt ? engine.virt[0] : WIN_LAYOUT.virt;
    this.virtHi = engine.virt ? engine.virt[1] : WIN_LAYOUT.virtEnd;
    this.cpu.execRanges.push([this.virtLo, this.virtHi]);
  }

  // ---- imports -----------------------------------------------------------

  /**
   * Add stand-ins for one library.
   * @param {string} dll - lower case, with extension
   * @param {Object<string, [number, Function] | [number, Function, {cdecl?: boolean}]>} table -
   *   name -> [stack argument count, function(...args)], called with `this` = host
   */
  define(dll, table) {
    for (const [name, [n, fn, opts]] of Object.entries(table)) {
      const key = `${dll}!${name}`;
      const old = this.apis.get(key);
      const api = old || { dll, name, n, fn, cdecl: false, addr: 0 };
      Object.assign(api, { n, fn, cdecl: !!(opts && opts.cdecl) });
      this.apis.set(key, api);
    }
  }

  /** Hook address for a function, made on first use. */
  procAddress(dll, name) {
    const key = `${dll.toLowerCase()}!${name}`;
    let api = this.apis.get(key);
    if (!api) {
      api = {
        dll: dll.toLowerCase(),
        name,
        n: -1,
        fn: null,
        cdecl: false,
        addr: 0,
      };
      this.apis.set(key, api);
    }
    if (!api.addr) {
      if (this.nextThunk >= WIN_LAYOUT.thunksEnd)
        throw new Error('out of import thunks');
      api.addr = this.nextThunk;
      this.nextThunk += 16;
      this.byAddr.set(api.addr, api);
      this.cpu.hook(
        api.addr,
        () => (api.fast !== undefined && this.fastCall(api)) || this.enter(api)
      );
    }
    return api.addr;
  }

  /**
   * Point every import slot at its stand-in.
   * @param {Object<string, [string, string]>} imports - slot address (hex) -> [dll, name]
   */
  bind(imports) {
    for (const [slot, [dll, name]] of Object.entries(imports))
      this.mem.w32(parseInt(slot, 16), this.procAddress(dll, name));
  }

  /** Names of bound imports that have no stand-in yet. */
  missing() {
    return [...this.apis.values()]
      .filter((a) => a.addr && !a.fn)
      .map((a) => `${a.dll}!${a.name}`);
  }

  // ---- calls in and out --------------------------------------------------

  /**
   * Give a stand-in a direct path for its common case, run in the call's
   * hook without the usual bookkeeping. Plain stdcall functions only.
   * @param {string} dll
   * @param {string} name
   * @param {(...args: number[]) => number|undefined} fn - undefined to take
   *   the usual path
   */
  fastApi(dll, name, fn) {
    this.procAddress(dll, name);
    this.apis.get(`${dll.toLowerCase()}!${name}`).fast = fn;
  }

  /** @private True when the direct path answered the call. */
  fastCall(api) {
    if (this.trace) return false;
    const cpu = this.cpu;
    const m = cpu.mem;
    const esp = cpu.r[ESP] >>> 0;
    const n = api.n;
    const v =
      n === 1
        ? api.fast(m.r32(esp + 4) >>> 0)
        : api.fast(
            ...Array.from({ length: n }, (_, i) => m.r32(esp + 4 + 4 * i) >>> 0)
          );
    if (v === undefined) return false;
    cpu.eip = m.r32(esp) >>> 0;
    cpu.r[ESP] = esp + 4 + 4 * n;
    cpu.r[EAX] = v | 0;
    this.calls++;
    return true;
  }

  /** @private */
  enter(api) {
    const cpu = this.cpu;
    const esp = cpu.r[ESP];
    this.dropDeadFrames(esp);
    if (!api.fn)
      throw new X86Fault('import', `${api.dll}!${api.name} has no stand-in`, {
        eip: cpu.mem.r32(esp) >>> 0,
      });
    const ret = cpu.mem.r32(esp) >>> 0;
    const args = new Array(Math.max(api.n, 0));
    for (let i = 0; i < args.length; i++)
      args[i] = cpu.mem.r32(esp + 4 + 4 * i) >>> 0;
    cpu.r[ESP] = esp + 4 + (api.cdecl ? 0 : 4 * args.length);
    this.calls++;
    if (this.trace) this.trace(api, args, ret);
    this.caller = ret;
    const r = api.fn.apply(this, args);
    if (r && typeof r.next === 'function')
      this.step(
        {
          gen: r,
          ret,
          api,
          espAfter: 0,
          cdeclArgs: 0,
          id: (this.frameIds = (this.frameIds || 0) + 1),
        },
        undefined
      );
    else this.finish(ret, r);
  }

  /** @private */
  finish(ret, v) {
    const cpu = this.cpu;
    if (v === WIN_RESUMED) return;
    if (typeof v === 'number') cpu.r[EAX] = v | 0;
    else if (typeof v === 'boolean') cpu.r[EAX] = v ? 1 : 0;
    else if (typeof v === 'bigint') {
      cpu.r[EAX] = Number(BigInt.asIntN(32, v));
      cpu.r[EDX] = Number(BigInt.asIntN(32, v >> 32n));
    }
    cpu.eip = ret;
  }

  /** @private */
  step(frame, input) {
    const cpu = this.cpu;
    const res = frame.gen.next(input);
    if (res.done) {
      this.finish(frame.ret, res.value);
      return;
    }
    const y = res.value;
    if (y instanceof Win32Call) {
      const a = y.args;
      for (let k = a.length - 1; k >= 0; k--) cpu.push(a[k]);
      cpu.push(this.cont);
      frame.espAfter = (cpu.r[ESP] + 4 + (y.cdecl ? 0 : 4 * a.length)) | 0;
      frame.cdeclArgs = y.cdecl ? a.length : 0;
      if (y.regs.eax !== undefined) cpu.r[EAX] = y.regs.eax;
      if (y.regs.edx !== undefined) cpu.r[EDX] = y.regs.edx;
      if (y.regs.ecx !== undefined) cpu.r[ECX] = y.regs.ecx;
      this.frames.push(frame);
      if (this.onCallback) this.onCallback('call', frame, y);
      cpu.eip = y.fn;
      return;
    }
    if (y && typeof y.then === 'function') {
      cpu.pauseWith = { promise: y, finish: (v) => this.step(frame, v) };
      return;
    }
    throw new Error(
      `${frame.api.name} yielded something that is neither a call nor a promise`
    );
  }

  /** @private Program code returned to a waiting stand-in. */
  resume() {
    const cpu = this.cpu;
    const esp = cpu.r[ESP];
    this.dropDeadFrames(esp);
    const frame = this.frames.pop();
    if (this.onCallback) this.onCallback('return', frame, esp);
    if (!frame || frame.espAfter !== esp) {
      const who = frame
        ? `${frame.api.name} (esp ${(esp >>> 0).toString(16)}, expected ${(frame.espAfter >>> 0).toString(16)}, ${this.frames.length} frames left)`
        : 'no waiting stand-in';
      throw new X86Fault(
        'host',
        `a callback returned with an unbalanced stack: ${who}`,
        { eip: this.cont }
      );
    }
    cpu.r[ESP] = esp + 4 * frame.cdeclArgs;
    this.step(frame, cpu.r[EAX] >>> 0);
  }

  /** @private Forget stand-ins whose stack the program has unwound past. */
  dropDeadFrames(esp) {
    const f = this.frames;
    while (f.length && f[f.length - 1].espAfter < esp) {
      const dead = f.pop();
      if (this.onDeadFrame) this.onDeadFrame(dead, esp);
      try {
        dead.gen.return(undefined);
      } catch {
        // a dead generator's cleanup has nothing to report
      }
    }
  }

  /**
   * A request to run program code (stdcall unless opts.cdecl); yield it.
   * @param {number} fn
   * @param {number[]} [args]
   * @param {{cdecl?: boolean, eax?: number, edx?: number, ecx?: number}} [opts]
   */
  callback(fn, args = [], opts) {
    return new Win32Call(fn, args, opts);
  }

  // ---- exceptions --------------------------------------------------------

  /**
   * Raise an exception in the program: run its handlers from fs:[0] and
   * either continue where a handler says or hand over to one that unwinds.
   * Yields; use from a generator stand-in.
   * @param {number} code
   * @param {number} flags
   * @param {number[]} info - ExceptionInformation
   * @param {number} at - ExceptionAddress
   * @param {number} [resumeEip] - where the program continues if a handler says so
   */
  *raise(code, flags, info, at, resumeEip = at) {
    const cpu = this.cpu;
    const m = this.mem;
    const sp = ((cpu.r[ESP] - WIN_CONTEXT_SIZE - 0x60 - 0x20) & ~0xf) | 0;
    const ctx = sp + 0x20;
    const rec = ctx + WIN_CONTEXT_SIZE;
    this.saveContext(ctx, resumeEip, cpu.r[ESP]);
    m.fill(rec, 0x50, 0);
    m.w32(rec, code);
    m.w32(rec + 4, flags);
    m.w32(rec + 12, at);
    m.w32(rec + 16, Math.min(info.length, 15));
    info.slice(0, 15).forEach((v, i) => m.w32(rec + 20 + 4 * i, v));
    cpu.r[ESP] = sp;
    const teb = cpu.fsBase;
    let frame = m.r32(teb) >>> 0;
    while (frame !== 0xffffffff && frame) {
      const handler = m.r32(frame + 4) >>> 0;
      const disp = yield this.callback(handler, [rec, frame, ctx, 0], {
        cdecl: true,
      });
      if (disp === 0) {
        this.loadContext(ctx);
        return WIN_RESUMED;
      }
      frame = m.r32(frame) >>> 0;
    }
    throw new X86Fault(
      'exception',
      `unhandled exception 0x${(code >>> 0).toString(16)} at 0x${(at >>> 0).toString(16)}`,
      { eip: at }
    );
  }

  /**
   * Unwind the handler chain down to `target`, calling each handler with
   * the unwinding flag. Yields; use from a generator stand-in.
   */
  *unwind(target, rec) {
    const m = this.mem;
    const teb = this.cpu.fsBase;
    if (!rec) {
      rec = this.dataAlloc(0x50);
      m.fill(rec, 0x50, 0);
      m.w32(rec, 0xc0000027);
    }
    m.w32(
      rec + 4,
      (m.r32(rec + 4) |
        (target
          ? WIN_EXC.unwinding
          : WIN_EXC.unwinding | WIN_EXC.exitUnwind)) >>>
        0
    );
    let frame = m.r32(teb) >>> 0;
    while (frame !== 0xffffffff && frame && frame !== target >>> 0) {
      const handler = m.r32(frame + 4) >>> 0;
      yield this.callback(handler, [rec, frame, 0, 0], { cdecl: true });
      frame = m.r32(frame) >>> 0;
      m.w32(teb, frame);
    }
  }

  /** @private Integer registers, flags and eip into a CONTEXT record. */
  saveContext(ctx, eip, esp) {
    const cpu = this.cpu;
    const m = this.mem;
    m.fill(ctx, WIN_CONTEXT_SIZE, 0);
    m.w32(ctx, 0x10007);
    m.w32(ctx + 0x9c, cpu.r[EDI]);
    m.w32(ctx + 0xa0, cpu.r[ESI]);
    m.w32(ctx + 0xa4, cpu.r[EBX]);
    m.w32(ctx + 0xa8, cpu.r[EDX]);
    m.w32(ctx + 0xac, cpu.r[ECX]);
    m.w32(ctx + 0xb0, cpu.r[EAX]);
    m.w32(ctx + 0xb4, cpu.r[EBP]);
    m.w32(ctx + 0xb8, eip);
    m.w32(ctx + 0xbc, 0x1b);
    m.w32(ctx + 0xc0, cpu.getFlags());
    m.w32(ctx + 0xc4, esp);
    m.w32(ctx + 0xc8, 0x23);
  }

  /** @private Registers, flags and eip back from a CONTEXT record. */
  loadContext(ctx) {
    const cpu = this.cpu;
    const m = this.mem;
    cpu.r[EDI] = m.r32(ctx + 0x9c);
    cpu.r[ESI] = m.r32(ctx + 0xa0);
    cpu.r[EBX] = m.r32(ctx + 0xa4);
    cpu.r[EDX] = m.r32(ctx + 0xa8);
    cpu.r[ECX] = m.r32(ctx + 0xac);
    cpu.r[EAX] = m.r32(ctx + 0xb0);
    cpu.r[EBP] = m.r32(ctx + 0xb4);
    cpu.setFlags(m.r32(ctx + 0xc0), 0x8d5 | 0x400);
    cpu.r[ESP] = m.r32(ctx + 0xc4);
    cpu.eip = m.r32(ctx + 0xb8) >>> 0;
  }

  // ---- memory, handles and strings ---------------------------------------

  /** Zeroed host memory that lives as long as the program. */
  dataAlloc(n) {
    const p = (this.dataTop + 15) & ~15;
    if (p + n > WIN_LAYOUT.dataEnd) throw new Error('host data region full');
    this.dataTop = p + n;
    this.mem.fill(p, n, 0);
    return p;
  }

  /** Pages for VirtualAlloc; `at` asks for a fixed address. */
  virtAlloc(at, size) {
    const n = (size + 0xfff) & ~0xfff;
    if (at) {
      const base = at & ~0xfff;
      if (this.virtPages.has(base)) return base;
      return 0;
    }
    let p = this.virtLo;
    for (const [b, s] of [...this.virtPages].sort((x, y) => x[0] - y[0])) {
      if (b - p >= n) break;
      p = Math.max(p, b + s);
    }
    if (p + n > this.virtHi) return 0;
    this.virtPages.set(p, n);
    this.mem.fill(p, n, 0);
    return p;
  }

  virtFree(p) {
    return this.virtPages.delete(p >>> 0);
  }

  /** New handle for an object; the object gets a `handle` field. */
  newHandle(obj, step = 4) {
    const h = this.nextHandle;
    this.nextHandle += step;
    obj.handle = h;
    this.handles.set(h, obj);
    return h;
  }

  /** Another handle to an object that already has one. */
  shareHandle(obj) {
    const h = this.nextHandle;
    this.nextHandle += 4;
    this.handles.set(h, obj);
    return h;
  }

  /** Object for a handle, of a given kind when asked. */
  obj(h, kind) {
    const o = this.handles.get(h >>> 0);
    return o && (!kind || o.kind === kind) ? o : null;
  }

  closeHandle(h) {
    return this.handles.delete(h >>> 0);
  }

  /** NUL-terminated 8-bit string at p. */
  str(p, max = 0x10000) {
    if (!p) return null;
    const m = this.mem;
    let s = '';
    for (let i = 0; i < max; i++) {
      const c = m.r8(p + i);
      if (!c) break;
      s += String.fromCharCode(c);
    }
    return s;
  }

  /** NUL-terminated UTF-16 string at p. */
  wstr(p, max = 0x10000) {
    if (!p) return null;
    const m = this.mem;
    let s = '';
    for (let i = 0; i < max; i++) {
      const c = m.r16(p + 2 * i);
      if (!c) break;
      s += String.fromCharCode(c);
    }
    return s;
  }

  /**
   * Copy a string into a program buffer of `size` bytes, NUL included,
   * truncating to fit. Returns the characters written, NUL excluded.
   */
  putStr(p, s, size) {
    if (!p || size <= 0) return 0;
    const n = Math.min(s.length, size - 1);
    for (let i = 0; i < n; i++)
      this.mem.w8(p + i, winCharByte(s.charCodeAt(i)));
    this.mem.w8(p + n, 0);
    return n;
  }

  /** As putStr, in UTF-16, size in characters. */
  putWStr(p, s, size) {
    if (!p || size <= 0) return 0;
    const n = Math.min(s.length, size - 1);
    for (let i = 0; i < n; i++) this.mem.w16(p + 2 * i, s.charCodeAt(i));
    this.mem.w16(p + 2 * n, 0);
    return n;
  }

  /** A host-owned NUL-terminated copy of s. */
  dataStr(s) {
    const p = this.dataAlloc(s.length + 1);
    this.putStr(p, s, s.length + 1);
    return p;
  }
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = {
    Win32Host,
    Win32Call,
    WIN_LAYOUT,
    WIN_EXC,
    WIN_RESUMED,
    WIN_CONTEXT_SIZE,
  };
