/**
 * @file Threads for programs that start them. One runs at a time; another
 * runs while it waits (Sleep, a wait on an object, a held lock, an empty
 * message queue). Each has its own registers, stack, thread block,
 * thread storage and pending stand-ins.
 */

/** Stack size for a new thread when the program asks for none. */
const WIN_THREAD_STACK = 0x80000;
/** Gap between checks while a thread waits on an object, in ms. */
const WIN_WAIT_POLL_MS = 2;
/** A wait ended by a mutex whose owner ended without releasing it. */
const WIN_WAIT_ABANDONED = 0x80;

/**
 * Let the page run, then go on: a message-channel turn, which browsers do
 * not hold back the way they hold back repeated zero-delay timers.
 * @returns {Promise<void>}
 */
const winYield = (() => {
  if (typeof MessageChannel !== 'function')
    return () => new Promise((r) => setTimeout(r, 0));
  const ch = new MessageChannel();
  const waiting = [];
  ch.port1.onmessage = () => {
    const r = waiting.shift();
    if (r) r();
  };
  return () =>
    new Promise((r) => {
      waiting.push(r);
      ch.port2.postMessage(0);
    });
})();

class Win32Thread {
  constructor(id) {
    this.id = id;
    /** saved registers while another thread runs */
    this.ctx = null;
    /** stand-ins waiting on program code */
    this.frames = [];
    /** {pause, done, value}: a stand-in waiting on a promise */
    this.pending = null;
    this.suspended = 0;
    this.done = false;
    this.exitCode = 259;
    this.lastError = 0;
    this.tlsArray = 0;
    this.teb = 0;
    /** heap blocks freed when it ends: stack, thread block, storage */
    this.owned = [];
    /** ends a wait for its own suspension to be lifted */
    this.wake = null;
  }
}

class Win32Threads {
  /**
   * @param {Win32Host} host
   */
  constructor(host) {
    this.host = host;
    const main = new Win32Thread(0x104);
    main.tlsArray = host.tlsArray;
    main.teb = host.cpu.fsBase;
    main.frames = host.frames;
    this.main = main;
    this.list = [main];
    this.current = main;
    this.nextId = 0x200;
    /** called when a waiting thread can go on */
    this.kick = null;
    // a thread's start routine returns here
    this.exitAt = host.nextThunk;
    host.nextThunk += 16;
    host.cpu.hook(this.exitAt, (cpu) => this.exit(cpu.r[0] >>> 0));
  }

  /**
   * Start a thread.
   * @param {number} fn - start routine
   * @param {number} param
   * @param {number} stack - size, 0 for the default
   * @param {boolean} suspended
   * @returns {{thread: Win32Thread, handle: number}}
   */
  create(fn, param, stack, suspended) {
    const host = this.host;
    const m = host.mem;
    const t = new Win32Thread(this.nextId);
    this.nextId += 4;
    const size = Math.max(stack || 0, WIN_THREAD_STACK);
    const base = host.heap.alloc(size);
    const top = (base + size - 16) & ~15;
    t.teb = host.heap.alloc(0x1000);
    m.fill(t.teb, 0x1000, 0);
    t.tlsArray = host.heap.alloc(64 * 4);
    for (let i = 0; i < 64; i++) m.w32(t.tlsArray + 4 * i, 0);
    // static thread storage: fs:[0x2c] points at pointers to the thread's own block
    const block = host.heap.alloc(0x2000);
    m.fill(block, 0x2000, 0);
    const statics = host.heap.alloc(64 * 4);
    for (let i = 0; i < 64; i++) m.w32(statics + 4 * i, block);
    t.owned = [base, t.teb, t.tlsArray, block, statics];
    if (typeof winTlsFill === 'function')
      t.owned.push(...winTlsFill(host, statics, (n) => host.heap.alloc(n)));
    const main = this.main.teb;
    m.w32(t.teb, -1);
    m.w32(t.teb + 4, top);
    m.w32(t.teb + 8, base);
    m.w32(t.teb + 0x18, t.teb);
    m.w32(t.teb + 0x20, m.r32(main + 0x20));
    m.w32(t.teb + 0x24, t.id);
    m.w32(t.teb + 0x2c, statics);
    m.w32(t.teb + 0x30, m.r32(main + 0x30));
    // the start routine is called with its parameter and returns to exitAt
    m.w32(top - 4, param);
    m.w32(top - 8, this.exitAt);
    const r = new Int32Array(8);
    r[4] = top - 8;
    r[5] = top;
    t.ctx = {
      r,
      eip: fn,
      flags: 0x202,
      dirty: 0,
      lop: 0,
      la: 0,
      lb: 0,
      lres: 0,
      lsz: 32,
      lc: 0,
      dir: 1,
      fsBase: t.teb,
      gsBase: 0,
      fpu: null,
    };
    t.suspended = suspended ? 1 : 0;
    t.handle = host.newHandle({ kind: 'thread', thread: t, done: false });
    this.list.push(t);
    if (this.kick) this.kick();
    return t;
  }

  /** @private The running thread's start routine returned, or it called ExitThread. */
  exit(code) {
    const t = this.current;
    t.done = true;
    t.exitCode = code;
    const h = this.host.obj(t.handle);
    if (h) h.done = true;
    // its stack and storage go back; the main thread's are the program's
    for (const p of t.owned) this.host.heap.free(p);
    t.owned = [];
    if (t !== this.main) this.list.splice(this.list.indexOf(t), 1);
    // stop running it; the scheduler moves on
    this.host.cpu.pauseWith = { promise: new Promise(() => {}), finish() {} };
  }

  /** @private */
  save(t) {
    const c = this.host.cpu;
    const f = c.fpu;
    t.ctx = {
      r: Int32Array.from(c.r),
      eip: c.eip,
      flags: c.flags,
      dirty: c.dirty,
      lop: c.lop,
      la: c.la,
      lb: c.lb,
      lres: c.lres,
      lsz: c.lsz,
      lc: c.lc,
      dir: c.dir,
      fsBase: c.fsBase,
      gsBase: c.gsBase,
      fpu: f
        ? {
            st: f.st.slice(),
            empty: f.empty.slice(),
            top: f.top,
            cw: f.cw,
            sw: f.sw,
          }
        : null,
    };
    t.frames = this.host.frames;
    t.lastError = this.host.lastError;
    t.tlsArray = this.host.tlsArray;
  }

  /** @private */
  load(t) {
    const host = this.host;
    const c = host.cpu;
    const x = t.ctx;
    c.r.set(x.r);
    for (const k of [
      'eip',
      'flags',
      'dirty',
      'lop',
      'la',
      'lb',
      'lres',
      'lsz',
      'lc',
      'dir',
      'fsBase',
      'gsBase',
    ])
      c[k] = x[k];
    if (c.fpu) {
      if (x.fpu) {
        c.fpu.st = x.fpu.st.slice();
        c.fpu.empty.set(x.fpu.empty);
        c.fpu.top = x.fpu.top;
        c.fpu.cw = x.fpu.cw;
        c.fpu.sw = x.fpu.sw;
      } else c.fpu.reset();
    }
    host.frames = t.frames;
    host.lastError = t.lastError;
    host.tlsArray = t.tlsArray;
    this.current = t;
  }

  /** @private Whether a thread can run now. */
  ready(t) {
    return !t.done && !t.suspended && (!t.pending || t.pending.done);
  }

  /** @private The next thread to run after `t`, round robin; null when none can. */
  next(t) {
    const L = this.list;
    const i = L.indexOf(t);
    for (let k = 1; k <= L.length; k++) {
      const u = L[(i + k) % L.length];
      if (this.ready(u)) return u;
    }
    return null;
  }

  /**
   * Run the program from `eip` until the main thread returns; other
   * threads run while it waits.
   * @param {number} eip
   * @param {{slice?: number, stop?: number}} opts
   * @returns {Promise<number>} the exit code
   */
  async run(eip, opts = {}) {
    const host = this.host;
    const cpu = host.cpu;
    cpu.push(opts.stop ?? SCN_LAYOUT.stop);
    cpu.eip = eip;
    const slice = opts.slice || 2e6;
    let t = this.main;
    for (;;) {
      // a suspended thread's wait is finished once it is resumed
      if (t.pending && t.pending.done && !t.suspended) {
        const p = t.pending;
        t.pending = null;
        if (p.error) throw p.error;
        p.pause.finish(p.value);
      }
      let why = null;
      if (this.ready(t)) {
        if (typeof win32LookUse === 'function') win32LookUse(host);
        why = cpu.run(slice);
        if (why === X86_STOPPED) {
          if (t === this.main) return cpu.r[0] | 0;
          this.exit(cpu.r[0] >>> 0);
          cpu.pauseWith = null;
        } else if (why === X86_PAUSED) {
          const pause = cpu.pauseWith;
          cpu.pauseWith = null;
          if (!t.done) {
            const pend = (t.pending = { pause, done: false, value: undefined });
            pause.promise.then(
              (v) => {
                pend.value = v;
                pend.done = true;
                if (this.kick) this.kick();
              },
              (e) => {
                pend.error = e;
                pend.done = true;
                if (this.kick) this.kick();
              }
            );
          }
        }
      }
      if (this.main.done) return this.main.exitCode | 0;
      const u = this.next(t);
      if (!u) {
        // everyone waits: sleep until a wait ends
        await new Promise((r) => (this.kick = r));
        this.kick = null;
        const v = this.ready(t) ? t : this.next(t);
        if (v && v !== t) {
          this.save(t);
          this.load(v);
          t = v;
        }
        continue;
      }
      if (why === X86_BUDGET) await winYield();
      if (u !== t) {
        this.save(t);
        this.load(u);
        t = u;
      }
    }
  }
}

/**
 * Install threads and the waits that let another thread run.
 * @param {Win32Host} host
 */
function win32Threads(host) {
  const m = host.mem;
  const th = (host.threads = new Win32Threads(host));
  const idle = () => new Promise((r) => setTimeout(r, WIN_WAIT_POLL_MS));
  host.onThread = (fn, param, flags, idp, stack) => {
    const t = th.create(fn, param, stack, !!(flags & 4));
    if (idp) m.w32(idp, t.id);
    return t.handle;
  };
  /** Whether a wait on an object would end now. */
  const signalled = (o) => {
    if (!o) return true;
    if (o.kind === 'event') return !!o.set;
    if (o.kind === 'thread') return !!o.done;
    if (o.kind === 'mutex')
      return !o.owner || o.owner === th.current || !!o.owner.done;
    if (o.kind === 'semaphore') return o.count > 0;
    return true;
  };
  /**
   * Take an object as a finished wait does.
   * @returns {number} 0 not signalled, 1 taken, 2 a mutex taken from an owner that ended
   */
  const take = (o) => {
    if (!signalled(o)) return 0;
    if (!o) return 1;
    if (o.kind === 'event' && !o.manual) o.set = false;
    else if (o.kind === 'mutex') {
      const abandoned = !!o.owner && o.owner !== th.current && o.owner.done;
      if (abandoned) o.count = 0;
      o.owner = th.current;
      o.count = (o.count || 0) + 1;
      if (abandoned) return 2;
    } else if (o.kind === 'semaphore') o.count--;
    return 1;
  };
  function* wait(handles, all, ms) {
    const t0 = host.ticks();
    for (;;) {
      const objs = handles.map((h) => host.obj(h));
      if (all) {
        if (objs.every(signalled))
          return objs.map(take).includes(2) ? WIN_WAIT_ABANDONED : 0;
      } else
        for (let i = 0; i < objs.length; i++) {
          const got = take(objs[i]);
          if (got) return (got === 2 ? WIN_WAIT_ABANDONED : 0) + i;
        }
      if (ms === 0 || (ms !== 0xffffffff && host.ticks() - t0 >= ms))
        return 258;
      yield idle();
    }
  }
  const cs = {
    // CRITICAL_SECTION: LockCount +4, RecursionCount +8, OwningThread +0xc
    init: (p) => {
      m.fill(p, 24, 0);
      m.w32(p + 4, -1);
      return 1;
    },
    // a free lock is taken at once; a held one is waited for
    enter(p) {
      if (cs.tryEnter(p)) return 0;
      return (function* () {
        while (!cs.tryEnter(p)) yield idle();
        return 0;
      })();
    },
    leave(p) {
      const n = m.r32(p + 8) - 1;
      m.w32(p + 8, Math.max(0, n));
      if (n <= 0) m.w32(p + 0xc, 0);
      return 0;
    },
    tryEnter(p) {
      const me = th.current.id;
      const owner = m.r32(p + 0xc);
      if (owner && owner !== me) return 0;
      m.w32(p + 0xc, me);
      m.w32(p + 8, m.r32(p + 8) + 1);
      return 1;
    },
  };
  const k32 = {
    GetCurrentThreadId: [0, () => th.current.id],
    Sleep: [
      1,
      function* (ms) {
        const alone = th.list.filter((t) => !t.done).length === 1;
        const early = host.onSleep && host.onSleep(ms);
        if (early && early.then) {
          // the wait ends sooner, when what it waits for is done
          yield early;
          return;
        }
        if (early) {
          // the time has passed; the other threads still get a turn
          if (!alone) yield winYield();
          return;
        }
        if (ms) yield new Promise((r) => setTimeout(r, ms));
        else if (!alone) yield winYield();
      },
    ],
    SwitchToThread: [
      0,
      function* () {
        // 0 when no other thread could take the turn
        const others = th.list.some(
          (t) => t !== th.current && !t.done && !t.suspended
        );
        if (!others) return 0;
        yield winYield();
        return 1;
      },
    ],
    WaitForSingleObject: [
      2,
      function* (h, ms) {
        if (!host.obj(h)) {
          host.lastError = 6;
          return -1;
        }
        return yield* wait([h], false, ms);
      },
    ],
    WaitForMultipleObjects: [
      4,
      function* (n, p, all, ms) {
        const hs = Array.from({ length: n }, (_, i) => m.r32(p + 4 * i) >>> 0);
        return yield* wait(hs, !!all, ms);
      },
    ],
    ReleaseMutex: [
      1,
      (h) => {
        const o = host.obj(h, 'mutex');
        if (!o || o.owner !== th.current) return 0;
        o.count--;
        if (o.count <= 0) {
          o.owner = null;
          o.count = 0;
        }
        return 1;
      },
    ],
    CreateSemaphoreA: [
      4,
      (sa, init, max) =>
        host.newHandle({ kind: 'semaphore', count: init, max }),
    ],
    ReleaseSemaphore: [
      3,
      (h, n, prev) => {
        const o = host.obj(h, 'semaphore');
        if (!o) return 0;
        // a release past the maximum fails and changes nothing
        if ((n | 0) <= 0 || o.count + n > o.max) {
          host.lastError = (n | 0) <= 0 ? 87 : 298;
          return 0;
        }
        if (prev) m.w32(prev, o.count);
        o.count += n;
        return 1;
      },
    ],
    ResumeThread: [
      1,
      (h) => {
        const o = host.obj(h, 'thread');
        if (!o || !o.thread) return 0xffffffff;
        const t = o.thread;
        const before = t.suspended;
        if (before) t.suspended--;
        if (!t.suspended && t.wake) {
          t.wake();
          t.wake = null;
        }
        if (th.kick) th.kick();
        return before;
      },
    ],
    SuspendThread: [
      1,
      function* (h) {
        const o = host.obj(h, 'thread');
        if (!o || !o.thread) return 0xffffffff;
        const t = o.thread;
        const before = t.suspended++;
        // a thread that suspends itself goes no further until resumed
        if (t === th.current) yield new Promise((r) => (t.wake = r));
        return before;
      },
    ],
    GetExitCodeThread: [
      2,
      (h, p) => {
        const o = host.obj(h, 'thread');
        if (!o || !o.thread) return 0;
        m.w32(p, o.thread.exitCode);
        return 1;
      },
    ],
    ExitThread: [
      1,
      (code) => {
        th.exit(code);
        return 0;
      },
    ],
    SetThreadPriority: [2, () => 1],
    GetThreadPriority: [1, () => 0],
    InitializeCriticalSection: [1, (p) => (cs.init(p), 0)],
    InitializeCriticalSectionAndSpinCount: [2, (p) => cs.init(p)],
    DeleteCriticalSection: [1, () => 0],
    EnterCriticalSection: [1, cs.enter],
    LeaveCriticalSection: [1, cs.leave],
    TryEnterCriticalSection: [1, cs.tryEnter],
  };
  host.define('kernel32.dll', k32);
  host.define('ntdll.dll', {
    RtlInitializeCriticalSection: [1, (p) => (cs.init(p), 0)],
    RtlDeleteCriticalSection: [1, () => 0],
    RtlEnterCriticalSection: [1, cs.enter],
    RtlLeaveCriticalSection: [1, cs.leave],
  });
  // called for every character a C runtime reads; keep it cheap
  const enterFree = (p) => (cs.tryEnter(p) ? 0 : undefined);
  for (const [dll, pre] of [
    ['kernel32.dll', ''],
    ['ntdll.dll', 'Rtl'],
  ]) {
    host.fastApi(dll, `${pre}EnterCriticalSection`, enterFree);
    host.fastApi(dll, `${pre}LeaveCriticalSection`, cs.leave);
  }
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = {
    Win32Threads,
    Win32Thread,
    win32Threads,
    WIN_THREAD_STACK,
  };
