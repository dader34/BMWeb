// The Windows stand-ins for threads, waits, thread storage, values, storage files and the registry answer as Windows documents them.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const RENDERER = path.join(__dirname, '../../app/renderer');
const load = (f) =>
  vm.runInThisContext(fs.readFileSync(path.join(RENDERER, f), 'utf8'), {
    filename: f,
  });
for (const f of ['memory', 'cpu', 'decode', 'jit', 'f80', 'fpu'])
  load(`core/x86/${f}.js`);
for (const f of [
  ...['engine', 'host', 'raster', 'font', 'files', 'resources', 'kernel32'],
  ...['gdi32', 'wm', 'draw', 'modern', 'user', 'user32', 'icons', 'menu'],
  ...['edit', 'listbox', 'combo', 'listview', 'controls', 'advapi32'],
  ...['oleaut32', 'shell', 'comctl32', 'dialogs', 'pe', 'threads', 'ediabas'],
  ...['ftd2xx', 'kernel32-ext', 'user32-ext', 'system-ext', 'runtime'],
  ...['ole32', 'user-more', 'mdi', 'process', 'display'],
])
  load(`screens/scanner/win32/${f}.js`);

const G = vm.runInThisContext(
  '({ Win32Host, Win32Engine, win32Install, win32Boot, win32Run, win32Loader, win32LoadExe })'
);

/** A host with every library installed. */
const hostFor = (runtime) => {
  const host = new G.Win32Host(new G.Win32Engine());
  G.win32Install(host, {
    runtime,
    base: 0x400000,
    exePath: 'C:\\APP\\APP.EXE',
    imageSize: 0x1000,
    resourceRva: 0,
  });
  G.win32Boot(host);
  return host;
};

/** Run a stand-in to its end, waiting on what it waits on. */
const call = async (host, dll, name, ...a) => {
  const api = host.apis.get(`${dll}!${name}`);
  assert(api && api.fn, `${name} has a stand-in`);
  assert.strictEqual(api.n, a.length, `${name} argument count`);
  let r = api.fn.apply(host, a);
  if (r && typeof r.next === 'function') {
    let s = r.next();
    while (!s.done) s = r.next(await s.value);
    r = s.value;
  }
  return typeof r === 'boolean' ? +r : r;
};

// A tiny assembler: bytes, {l: label}, {abs: label}, {rel: label}, {d: dword}.
const CODE = 0x400000;
const DATA = 0x500000;
const asm = (items) => {
  const pos = {};
  let p = CODE;
  for (const i of items) {
    if (typeof i === 'number') p++;
    else if (i.l) pos[i.l] = p;
    else p += 4;
  }
  const out = [];
  p = CODE;
  const d = (v) => {
    for (let k = 0; k < 4; k++) out.push((v >>> (8 * k)) & 255);
    p += 4;
  };
  for (const i of items) {
    if (typeof i === 'number') {
      out.push(i);
      p++;
    } else if (i.l) continue;
    else if (i.rel) d(pos[i.rel] - (p + 4));
    else if (i.abs) d(pos[i.abs]);
    else d(i.d);
  }
  return { bytes: Uint8Array.from(out), pos };
};
/** mov eax, stand-in; call eax */
const api = (host, name, dll = 'kernel32.dll') => [
  0xb8,
  { d: host.procAddress(dll, name) },
  0xff,
  0xd0,
];
const push = (v) => [0x68, typeof v === 'string' ? { abs: v } : { d: v }];
/** push dword [a] */
const pushAt = (a) => [0xff, 0x35, { d: a }];
/** mov [a], eax */
const store = (a) => [0xa3, { d: a }];
/** mov dword [a], v */
const setAt = (a, v) => [0xc7, 0x05, { d: a }, { d: v }];
const RET4 = [0xc2, 4, 0];
/** Run a program from its `main` label; fails after two seconds. */
const run = (host, items) => {
  const { bytes, pos } = asm(items.flat());
  host.mem.write(CODE, bytes);
  return Promise.race([
    G.win32Run(host, pos.main, { stop: 0x1ff0 }),
    new Promise((r) => setTimeout(() => r('hang'), 2000)),
  ]);
};
/** CreateThread(start label, flags); the handle goes to [at]. */
const thread = (host, label, at, flags = 0) => [
  ...push(0),
  ...push(flags),
  ...push(0),
  ...push(label),
  ...push(0),
  ...push(0),
  ...api(host, 'CreateThread'),
  ...store(at),
];
const waitOn = (host, at, ms = 0xffffffff) => [
  ...push(ms),
  ...pushAt(at),
  ...api(host, 'WaitForSingleObject'),
];

const ok = (what) => console.log(`  ok    ${what}`);
let count = 0;
const failed = [];
/** Run one check; a failure is listed and the rest still run. */
const test = async (what, fn) => {
  try {
    await fn();
    ok(what);
    count++;
  } catch (e) {
    console.log(`  FAIL  ${what}: ${String(e.message).split('\n')[0]}`);
    failed.push(what);
  }
};

(async () => {
  // ---- threads (the default set of stand-ins has them)
  await test('Sleep(0) lets a sleeping thread finish', async () => {
    const h = hostFor(false);
    const r = await run(h, [
      { l: 'main' },
      ...thread(h, 't', DATA + 16),
      { l: 'spin' },
      ...push(0),
      ...api(h, 'Sleep'),
      ...[0x83, 0x3d, { d: DATA }, 0, 0x0f, 0x84, { rel: 'spin' }],
      ...[0xb8, { d: 7 }, 0xc3],
      { l: 't' },
      ...push(10),
      ...api(h, 'Sleep'),
      ...setAt(DATA, 1),
      ...RET4,
    ]);
    assert.strictEqual(r, 7);
  });

  await test('SwitchToThread with no other thread answers 0', async () => {
    const h = hostFor(false);
    assert.strictEqual(await call(h, 'kernel32.dll', 'SwitchToThread'), 0);
  });

  await test('SwitchToThread lets a sleeping thread finish', async () => {
    const h = hostFor(false);
    const r = await run(h, [
      { l: 'main' },
      ...thread(h, 't', DATA + 16),
      { l: 'spin' },
      ...api(h, 'SwitchToThread'),
      ...[0x83, 0x3d, { d: DATA }, 0, 0x0f, 0x84, { rel: 'spin' }],
      ...[0xb8, { d: 7 }, 0xc3],
      { l: 't' },
      ...push(10),
      ...api(h, 'Sleep'),
      ...setAt(DATA, 1),
      ...RET4,
    ]);
    assert.strictEqual(r, 7);
  });

  await test('a mutex its owner died holding is abandoned, then owned', async () => {
    const h = hostFor(false);
    const M = DATA + 0x10;
    const r = await run(h, [
      { l: 'main' },
      ...push(0),
      ...push(0),
      ...push(0),
      ...api(h, 'CreateMutexA'),
      ...store(M),
      // thread a takes the mutex twice and ends
      ...thread(h, 'a', DATA),
      ...waitOn(h, DATA),
      ...waitOn(h, M),
      ...store(DATA + 4),
      // owned now: a second wait is plain, and one release is not enough
      ...waitOn(h, M),
      ...store(DATA + 0x20),
      ...pushAt(M),
      ...api(h, 'ReleaseMutex'),
      ...thread(h, 'b', DATA),
      ...waitOn(h, DATA),
      ...pushAt(M),
      ...api(h, 'ReleaseMutex'),
      ...store(DATA + 8),
      ...thread(h, 'c', DATA),
      ...waitOn(h, DATA),
      ...[0x31, 0xc0, 0xc3],
      { l: 'a' },
      ...waitOn(h, M),
      ...waitOn(h, M),
      ...RET4,
      { l: 'b' },
      ...waitOn(h, M, 20),
      ...store(DATA + 12),
      ...RET4,
      { l: 'c' },
      ...waitOn(h, M, 20),
      ...store(DATA + 0x24),
      ...RET4,
    ]);
    assert.strictEqual(r, 0);
    const m = h.mem;
    assert.strictEqual(m.r32(DATA + 4), 0x80, 'WAIT_ABANDONED');
    assert.strictEqual(m.r32(DATA + 0x20), 0, 'the owner waits again');
    assert.strictEqual(m.r32(DATA + 8), 1, 'the second release');
    assert.strictEqual(m.r32(DATA + 12), 0x102, 'held after one release');
    assert.strictEqual(m.r32(DATA + 0x24), 0, 'free after two');
  });

  await test('WaitForMultipleObjects reports an abandoned mutex by index', async () => {
    const h = hostFor(false);
    const M = DATA + 0x14;
    const r = await run(h, [
      { l: 'main' },
      ...push(0),
      ...push(0),
      ...push(0),
      ...push(0),
      ...api(h, 'CreateEventA'),
      ...store(DATA + 0x10),
      ...push(0),
      ...push(0),
      ...push(0),
      ...api(h, 'CreateMutexA'),
      ...store(M),
      ...thread(h, 'a', DATA),
      ...waitOn(h, DATA),
      ...push(0),
      ...push(0),
      ...push(DATA + 0x10),
      ...push(2),
      ...api(h, 'WaitForMultipleObjects'),
      0xc3,
      { l: 'a' },
      ...waitOn(h, M),
      ...RET4,
    ]);
    assert.strictEqual(r, 0x81);
  });

  await test('a thread that suspends itself stops until resumed', async () => {
    const h = hostFor(false);
    const r = await run(h, [
      { l: 'main' },
      ...thread(h, 't', DATA, 4),
      ...pushAt(DATA),
      ...api(h, 'ResumeThread'),
      ...push(30),
      ...api(h, 'Sleep'),
      // the thread has not gone past its own suspend
      ...[0xa1, { d: DATA + 4 }],
      ...store(DATA + 8),
      ...pushAt(DATA),
      ...api(h, 'ResumeThread'),
      ...store(DATA + 12),
      ...waitOn(h, DATA),
      ...[0xa1, { d: DATA + 4 }, 0xc3],
      { l: 't' },
      ...pushAt(DATA),
      ...api(h, 'SuspendThread'),
      ...store(DATA + 16),
      ...setAt(DATA + 4, 1),
      ...RET4,
    ]);
    const m = h.mem;
    assert.strictEqual(m.r32(DATA + 8), 0, 'ran while suspended');
    assert.strictEqual(m.r32(DATA + 12), 1, 'ResumeThread: count before');
    assert.strictEqual(m.r32(DATA + 16), 0, 'SuspendThread: count before');
    assert.strictEqual(r, 1);
  });

  await test('a thread left suspended does not disturb the others', async () => {
    const h = hostFor(false);
    const r = await run(h, [
      { l: 'main' },
      ...push(0),
      ...push(0),
      ...push(0),
      ...push(0),
      ...api(h, 'CreateEventA'),
      ...store(DATA + 0x10),
      ...thread(h, 't', DATA, 4),
      ...pushAt(DATA),
      ...api(h, 'ResumeThread'),
      ...push(40),
      ...api(h, 'Sleep'),
      ...[0xb8, { d: 55 }, 0xc3],
      { l: 't' },
      ...pushAt(DATA),
      ...api(h, 'SuspendThread'),
      ...waitOn(h, DATA + 0x10),
      ...RET4,
    ]);
    assert.strictEqual(r, 55);
  });

  await test('ended threads give their memory back', async () => {
    const h = hostFor(false);
    const before = h.heap.inUse;
    const r = await run(h, [
      { l: 'main' },
      ...setAt(DATA + 4, 300),
      { l: 'again' },
      ...thread(h, 't', DATA),
      ...waitOn(h, DATA),
      ...pushAt(DATA),
      ...api(h, 'CloseHandle'),
      ...[0xff, 0x0d, { d: DATA + 4 }, 0x0f, 0x85, { rel: 'again' }],
      ...[0x31, 0xc0, 0xc3],
      { l: 't' },
      ...[0x31, 0xc0],
      ...RET4,
    ]);
    assert.strictEqual(r, 0);
    assert(h.heap.inUse - before < 0x10000, 'heap grew');
    assert(h.threads.list.length <= 2, 'thread list grew');
  });

  // ---- values and safe arrays
  for (const runtime of [false, true]) {
    const which = runtime ? 'runtime' : 'default';
    const h = hostFor(runtime);
    const m = h.mem;
    const dv = new DataView(m.buf);
    const P = (n) => {
      const p = h.heap.alloc(n);
      m.fill(p, n, 0);
      return p;
    };
    const O = (name, ...a) => call(h, 'oleaut32.dll', name, ...a);
    const wide = (s) => {
      const p = P(2 * s.length + 2);
      h.putWStr(p, s, s.length + 1);
      return p;
    };
    /** Convert one value; returns [HRESULT, type, value address]. */
    const conv = async (vt, set, to) => {
      const s = P(16);
      const d = P(16);
      m.w16(s, vt);
      set(s + 8);
      const hr = await O('VariantChangeTypeEx', d, s, 0x409, 0, to);
      return [hr >>> 0, m.r16(d), d + 8];
    };

    await test(`${which}: VariantCopyInd follows a reference to a value`, async () => {
      const inner = P(16);
      const s = P(16);
      const d = P(16);
      m.w16(inner, 3);
      m.w32(inner + 8, 1234);
      m.w16(s, 0x400c);
      m.w32(s + 8, inner);
      assert.strictEqual(await O('VariantCopyInd', d, s), 0);
      assert.deepStrictEqual([m.r16(d), m.r32(d + 8)], [3, 1234]);
      // the value referred to is itself a reference to a number
      const n = P(4);
      m.w32(n, 77);
      m.w16(inner, 0x4003);
      m.w32(inner + 8, n);
      assert.strictEqual(await O('VariantCopyInd', d, s), 0);
      assert.deepStrictEqual([m.r16(d), m.r32(d + 8)], [3, 77]);
    });

    await test(`${which}: VariantCopyInd frees what the destination held`, async () => {
      const s = P(16);
      const d = P(16);
      const x = P(4);
      m.w16(d, 8);
      m.w32(d + 8, await O('SysAllocStringLen', wide('old'), 3));
      const before = h.heap.count;
      m.w16(s, 0x4003);
      m.w32(s + 8, x);
      await O('VariantCopyInd', d, s);
      assert.strictEqual(h.heap.count, before - 1);
    });

    await test(`${which}: a copied array is the copy's own`, async () => {
      const bounds = P(8);
      m.w32(bounds, 3);
      const sa = await O('SafeArrayCreate', 3, 1, bounds);
      const a = P(16);
      const b = P(16);
      const ix = P(4);
      const v = P(4);
      m.w16(a, 0x2003);
      m.w32(a + 8, sa);
      assert.strictEqual(await O('VariantCopy', b, a), 0);
      assert.notStrictEqual(m.r32(b + 8), sa);
      m.w32(v, 77);
      await O('SafeArrayPutElement', m.r32(b + 8), ix, v);
      await O('SafeArrayGetElement', sa, ix, v);
      assert.strictEqual(m.r32(v), 0, 'the original changed');
      // through a reference too
      const pp = P(4);
      const r = P(16);
      const c = P(16);
      m.w32(pp, sa);
      m.w16(r, 0x6003);
      m.w32(r + 8, pp);
      assert.strictEqual(await O('VariantCopyInd', c, r), 0);
      assert.strictEqual(m.r16(c), 0x2003);
      assert(m.r32(c + 8) && m.r32(c + 8) !== sa, 'a copy of the array');
      // clearing frees the array
      const copy = m.r32(b + 8);
      await O('VariantClear', b);
      assert.strictEqual(h.heap.sizeOf(copy), undefined);
      assert.strictEqual(m.r16(b), 0);
    });

    await test(`${which}: an array of strings is copied string by string`, async () => {
      const bounds = P(8);
      m.w32(bounds, 2);
      const sa = await O('SafeArrayCreate', 8, 1, bounds);
      const ix = P(4);
      await O(
        'SafeArrayPutElement',
        sa,
        ix,
        await O('SysAllocStringLen', wide('one'), 3)
      );
      const a = P(16);
      const b = P(16);
      m.w16(a, 0x2008);
      m.w32(a + 8, sa);
      await O('VariantCopy', b, a);
      const out = P(4);
      await O('SafeArrayGetElement', m.r32(b + 8), ix, out);
      assert.strictEqual(h.wstr(m.r32(out)), 'one');
      const p1 = P(4);
      const p2 = P(4);
      await O('SafeArrayPtrOfIndex', sa, ix, p1);
      await O('SafeArrayPtrOfIndex', m.r32(b + 8), ix, p2);
      assert.notStrictEqual(m.r32(m.r32(p1)), m.r32(m.r32(p2)));
    });

    await test(`${which}: SysAllocString(NULL) is NULL`, async () => {
      assert.strictEqual(await O('SysAllocString', 0), 0);
      const b = await O('SysAllocString', wide(''));
      assert(b && m.r32(b - 4) === 0, 'an empty string is a string');
    });

    await test(`${which}: a value that does not fit is refused`, async () => {
      const big = (p) => dv.setFloat64(p, 1e300, true);
      assert.strictEqual((await conv(5, big, 6))[0], 0x8002000a, 'currency');
      assert.strictEqual((await conv(5, big, 4))[0], 0x8002000a, 'single');
      const nan = (p) => dv.setFloat64(p, NaN, true);
      assert.strictEqual(
        (await conv(5, nan, 6))[0],
        0x8002000a,
        'not a number'
      );
      const [hr, vt, at] = await conv(
        5,
        (p) => dv.setFloat64(p, 12.5, true),
        6
      );
      assert.deepStrictEqual([hr, vt], [0, 6]);
      assert.strictEqual(dv.getBigInt64(at, true), 125000n);
    });

    await test(`${which}: a date before day zero keeps its time of day`, async () => {
      const text = async (v) => {
        const [hr, vt, at] = await conv(7, (p) => dv.setFloat64(p, v, true), 8);
        assert.deepStrictEqual([hr, vt], [0, 8]);
        return h.wstr(m.r32(at));
      };
      assert.strictEqual(await text(-1.25), '12/29/1899 6:00:00 AM');
      assert.strictEqual(await text(2.75), '1/1/1900 6:00:00 PM');
    });

    await test(`${which}: a single-precision number reads as written`, async () => {
      const [hr, , at] = await conv(4, (p) => dv.setFloat32(p, 0.1, true), 8);
      assert.strictEqual(hr, 0);
      assert.strictEqual(h.wstr(m.r32(at)), '0.1');
    });

    await test(`${which}: VariantChangeType converts as the longer form does`, async () => {
      const s = P(16);
      const d = P(16);
      m.w16(s, 3);
      m.w32(s + 8, 5);
      assert.strictEqual(await O('VariantChangeType', d, s, 0, 8), 0);
      assert.strictEqual(h.wstr(m.r32(d + 8)), '5');
    });
  }

  // ---- version information
  for (const runtime of [false, true]) {
    const which = runtime ? 'runtime' : 'default';
    await test(`${which}: a version name with no value answers length 0`, async () => {
      const h = hostFor(runtime);
      const m = h.mem;
      const W = (p, s) => h.putWStr(p, s, s.length + 1);
      const blk = h.heap.alloc(512);
      m.fill(blk, 512, 0);
      const node = (p, len, vl, type, key) => {
        m.w16(p, len);
        m.w16(p + 2, vl);
        m.w16(p + 4, type);
        W(p + 6, key);
      };
      const al = (x) => (x + 3) & ~3;
      const hdr = (k) => al(6 + 2 * (k.length + 1));
      const c1 = hdr('Comments');
      const c2 = hdr('ProductName') + 4;
      const st = hdr('040904E4');
      const sf = hdr('StringFileInfo');
      const rt = hdr('VS_VERSION_INFO');
      node(blk, rt + sf + st + c1 + c2, 0, 0, 'VS_VERSION_INFO');
      node(blk + rt, sf + st + c1 + c2, 0, 1, 'StringFileInfo');
      node(blk + rt + sf, st + c1 + c2, 0, 1, '040904E4');
      node(blk + rt + sf + st, c1, 0, 1, 'Comments');
      node(blk + rt + sf + st + c1, c2, 2, 1, 'ProductName');
      W(blk + rt + sf + st + c1 + hdr('ProductName'), 'X');
      const out = h.heap.alloc(8);
      const ask = async (k) => {
        const sub = h.heap.alloc(64);
        const name = `\\StringFileInfo\\040904E4\\${k}`;
        h.putStr(sub, name, name.length + 1);
        const r = await call(
          h,
          'version.dll',
          'VerQueryValueA',
          blk,
          sub,
          out,
          out + 4
        );
        return [r, r ? h.str(m.r32(out)) : '', m.r32(out + 4)];
      };
      assert.deepStrictEqual(await ask('Comments'), [1, '', 0]);
      assert.deepStrictEqual((await ask('ProductName')).slice(0, 2), [1, 'X']);
      assert.strictEqual((await ask('Missing'))[0], 0);
    });
  }

  // ---- storage files (the runtime set)
  await test('StgCreateDocfile replaces or refuses an existing file as its mode says', async () => {
    const h = hostFor(true);
    const m = h.mem;
    const wide = (s) => {
      const p = h.heap.alloc(2 * s.length + 2);
      h.putWStr(p, s, s.length + 1);
      return p;
    };
    const out = h.heap.alloc(16);
    const name = wide('C:\\x.dat');
    const make = (mode) =>
      call(h, 'ole32.dll', 'StgCreateDocfile', name, mode, 0, out);
    /** Call method `i` of a COM object. */
    const inv = (o, i, ...a) =>
      h.byAddr.get(m.r32(m.r32(o) + 4 * i) >>> 0).fn.call(h, o, ...a);
    assert.strictEqual(await make(0x1012), 0);
    assert.strictEqual(
      await inv(m.r32(out), 3, wide('A'), 0x12, 0, 0, out + 4),
      0
    );
    // no create flag: an existing file is in the way
    assert.strictEqual((await make(0x12)) >>> 0, 0x80030050);
    assert.strictEqual(m.r32(out), 0);
    // STGM_CREATE: the old file and its stream are gone
    assert.strictEqual(await make(0x1012), 0);
    const got = await inv(m.r32(out), 4, wide('A'), 0, 0x12, 0, out + 4);
    assert.strictEqual(got >>> 0, 0x80030002);
  });

  // ---- registry
  for (const runtime of [false, true]) {
    const which = runtime ? 'runtime' : 'default';
    await test(`${which}: keys and values are enumerated, read and deleted`, async () => {
      const h = hostFor(runtime);
      const m = h.mem;
      const A = (s) => {
        const p = h.heap.alloc(s.length + 1);
        h.putStr(p, s, s.length + 1);
        return p;
      };
      const Wd = (s) => {
        const p = h.heap.alloc(2 * s.length + 2);
        h.putWStr(p, s, s.length + 1);
        return p;
      };
      const R = (name, ...a) => call(h, 'advapi32.dll', name, ...a);
      const HKCU = 0x80000001;
      const out = h.heap.alloc(64);
      let saves = 0;
      h.registry.onChange = () => saves++;
      await R(
        'RegCreateKeyExA',
        HKCU,
        A('Software\\New'),
        0,
        0,
        0,
        0,
        0,
        out,
        out + 4
      );
      assert.strictEqual(m.r32(out + 4), 1, 'a new key');
      const hk = m.r32(out);
      await R(
        'RegCreateKeyExA',
        HKCU,
        A('Software\\New'),
        0,
        0,
        0,
        0,
        0,
        out + 8,
        out + 4
      );
      assert.strictEqual(m.r32(out + 4), 2, 'an existing key');
      await R(
        'RegCreateKeyExA',
        HKCU,
        A('Software\\New\\Sub'),
        0,
        0,
        0,
        0,
        0,
        out + 8,
        out + 4
      );
      await R('RegSetValueExA', hk, A('v'), 0, 1, A('x'), 2);
      await R('RegSetValueA', HKCU, A('Software\\New'), 1, A('dflt'), 4);
      // default value of a key
      m.w32(out + 12, 32);
      assert.strictEqual(
        await R('RegQueryValueA', HKCU, A('Software\\New'), out + 16, out + 12),
        0
      );
      assert.strictEqual(h.str(out + 16), 'dflt');
      // keys and values by index
      assert.strictEqual(await R('RegEnumKeyA', hk, 0, out + 16, 32), 0);
      assert.strictEqual(h.str(out + 16), 'Sub');
      assert.strictEqual(await R('RegEnumKeyA', hk, 1, out + 16, 32), 259);
      m.w32(out + 12, 32);
      assert.strictEqual(
        await R('RegEnumKeyExA', hk, 0, out + 16, out + 12, 0, 0, 0, 0),
        0
      );
      assert.deepStrictEqual([h.str(out + 16), m.r32(out + 12)], ['Sub', 3]);
      const names = [];
      for (let i = 0; ; i++) {
        m.w32(out + 12, 32);
        if (await R('RegEnumValueA', hk, i, out + 16, out + 12, 0, 0, 0, 0))
          break;
        names.push(h.str(out + 16));
      }
      assert.deepStrictEqual(names.sort(), ['', 'v']);
      assert.strictEqual(
        await R('RegOpenKeyExW', HKCU, Wd('Software\\New'), 0, 0, out + 8),
        0
      );
      assert.strictEqual(
        await R('RegOpenKeyExW', HKCU, Wd('Software\\None'), 0, 0, out + 8),
        2
      );
      // deleting: a value, then a key only once nothing is under it
      saves = 0;
      assert.strictEqual(await R('RegDeleteValueA', hk, A('v')), 0);
      assert.strictEqual(await R('RegDeleteValueA', hk, A('v')), 2);
      assert.notStrictEqual(
        await R('RegDeleteKeyA', HKCU, A('Software\\New')),
        0
      );
      assert.strictEqual(await R('RegDeleteKeyA', hk, A('Sub')), 0);
      assert.strictEqual(await R('RegDeleteKeyA', HKCU, A('Software\\New')), 0);
      assert.strictEqual(
        await R('RegOpenKeyExA', HKCU, A('Software\\New'), 0, 0, out + 8),
        2
      );
      assert.strictEqual(saves, 3, 'each deletion is saved');
    });
  }

  // ---- static thread storage of a loaded program file
  await test("each thread gets its own copy of a file's thread data", async () => {
    const h = hostFor(false);
    const m = h.mem;
    const BASE = 0x600000;
    const u = (b, o, v, n = 4) => {
      for (let k = 0; k < n; k++) b[o + k] = (v >>> (8 * k)) & 255;
    };
    // one section at 0x1000: the directory, then 4 bytes of data (5), the index
    const sec = new Uint8Array(0x200);
    u(sec, 0, BASE + 0x1100);
    u(sec, 4, BASE + 0x1104);
    u(sec, 8, BASE + 0x1120);
    u(sec, 16, 8);
    u(sec, 0x100, 5);
    u(sec, 0x120, 0x77);
    const exe = new Uint8Array(0x800);
    u(exe, 0, 0x5a4d, 2);
    u(exe, 0x3c, 0x80);
    u(exe, 0x80, 0x4550);
    u(exe, 0x86, 1, 2);
    u(exe, 0x94, 224, 2);
    u(exe, 0x96, 0x102, 2);
    const opt = 0x98;
    u(exe, opt, 0x10b, 2);
    u(exe, opt + 28, BASE);
    u(exe, opt + 56, 0x3000);
    u(exe, opt + 60, 0x400);
    u(exe, opt + 92, 16);
    u(exe, opt + 96 + 8 * 9, 0x1000);
    u(exe, opt + 100 + 8 * 9, 24);
    const sh = opt + 224;
    u(exe, sh + 8, 0x1000);
    u(exe, sh + 12, 0x1000);
    u(exe, sh + 16, sec.length);
    u(exe, sh + 20, 0x400);
    u(exe, sh + 36, 0xc0000040);
    exe.set(sec, 0x400);
    G.win32Loader(h, {
      files: { 'p.exe': exe },
      dllLo: 0x700000,
      dllHi: 0x900000,
    });
    G.win32LoadExe(h, 'p.exe', 'C:\\p.exe');
    G.win32Boot(h);
    assert.strictEqual(m.r32(BASE + 0x1120), 0, 'the index the file is given');
    /** mov eax, fs:[0x2c]; mov eax, [eax]: this thread's block of the file */
    const block = [0x64, 0xa1, { d: 0x2c }, 0x8b, 0x00];
    const r = await run(h, [
      { l: 'main' },
      ...block,
      ...[0x8b, 0x08], // mov ecx, [eax]
      ...[0x89, 0x0d, { d: DATA }], // mov [DATA], ecx
      ...[0x8b, 0x48, 0x08], // mov ecx, [eax + 8]
      ...[0x89, 0x0d, { d: DATA + 12 }],
      ...[0xc7, 0x00, { d: 9 }], // mov dword [eax], 9
      ...thread(h, 't', DATA + 4),
      ...waitOn(h, DATA + 4),
      ...block,
      ...[0x8b, 0x00, 0xc3], // mov eax, [eax]; ret
      { l: 't' },
      ...block,
      ...[0x8b, 0x00],
      ...store(DATA + 8),
      ...RET4,
    ]);
    assert.strictEqual(m.r32(DATA), 5, 'the first thread starts from the file');
    assert.strictEqual(m.r32(DATA + 12), 0, 'the rest starts as zero');
    assert.strictEqual(m.r32(DATA + 8), 5, 'so does a new thread');
    assert.strictEqual(r, 9, 'and each keeps its own');
  });

  for (const runtime of [false, true])
    await test(`${runtime ? 'runtime' : 'default'}: a TlsAlloc slot starts as zero`, async () => {
      const h = hostFor(runtime);
      const i = await call(h, 'kernel32.dll', 'TlsAlloc');
      assert.strictEqual(await call(h, 'kernel32.dll', 'TlsGetValue', i), 0);
      await call(h, 'kernel32.dll', 'TlsSetValue', i, 0x1234);
      assert.strictEqual(
        await call(h, 'kernel32.dll', 'TlsGetValue', i),
        0x1234
      );
      // static thread storage still has its block
      assert.notStrictEqual(
        h.mem.r32(h.mem.r32(h.cpu.fsBase + 0x2c) + 4 * i),
        0x1234
      );
    });

  // ---- files, settings files and text conversion
  for (const runtime of [false, true]) {
    const which = runtime ? 'runtime' : 'default';
    const h = hostFor(runtime);
    const m = h.mem;
    const K = (name, ...a) => call(h, 'kernel32.dll', name, ...a);
    const A = (s) => {
      const p = h.heap.alloc(s.length + 1);
      h.putStr(p, s, s.length + 1);
      return p;
    };
    h.files.mkdir('C:\\APP');
    h.files.mkdir('C:\\APP\\SUB');
    h.files.writeFile('C:\\APP\\SUB\\A.TXT', Uint8Array.of(1, 2, 3));

    await test(`${which}: a folder with files in it is not removed`, async () => {
      assert.strictEqual(await K('RemoveDirectoryA', A('C:\\APP\\SUB')), 0);
      assert.strictEqual(h.lastError, 145);
      assert.strictEqual(await K('RemoveDirectoryA', A('C:\\APP\\NONE')), 0);
      assert.strictEqual(h.lastError, 2);
      assert.strictEqual(await K('RemoveDirectoryA', A('C:\\NO\\NONE')), 0);
      assert.strictEqual(h.lastError, 3);
      h.files.mkdir('C:\\APP\\EMPTY');
      assert.strictEqual(await K('RemoveDirectoryA', A('C:\\APP\\EMPTY')), 1);
    });

    await test(`${which}: a search in a missing folder says the path is missing`, async () => {
      const data = h.heap.alloc(320);
      assert.strictEqual(
        (await K('FindFirstFileA', A('C:\\NO\\*.*'), data)) | 0,
        -1
      );
      assert.strictEqual(h.lastError, 3);
      assert.strictEqual(
        (await K('FindFirstFileA', A('C:\\NO\\A.TXT'), data)) | 0,
        -1
      );
      assert.strictEqual(h.lastError, 3);
      assert.strictEqual(
        (await K('FindFirstFileA', A('C:\\APP\\*.XYZ'), data)) | 0,
        -1
      );
      assert.strictEqual(h.lastError, 2);
      assert.strictEqual(
        (await K('FindFirstFileA', A('C:\\APP\\NONE.TXT'), data)) | 0,
        -1
      );
      assert.strictEqual(h.lastError, 2);
      assert.notStrictEqual(
        (await K('FindFirstFileA', A('C:\\APP\\SUB\\*.TXT'), data)) | 0,
        -1
      );
    });

    await test(`${which}: a file opened for reading cannot be written`, async () => {
      const buf = h.heap.alloc(8);
      const n = h.heap.alloc(4);
      const name = A('C:\\APP\\SUB\\A.TXT');
      const rd = await K('CreateFileA', name, 0x80000000, 0, 0, 3, 0, 0);
      m.w32(n, 99);
      assert.strictEqual(await K('WriteFile', rd, buf, 2, n, 0), 0);
      assert.strictEqual(h.lastError, 5);
      assert.strictEqual(m.r32(n), 0);
      await K('CloseHandle', rd);
      assert.deepStrictEqual(
        [...h.files.readFile('C:\\APP\\SUB\\A.TXT')],
        [1, 2, 3]
      );
      const wr = await K('CreateFileA', name, 0x40000000, 0, 0, 3, 0, 0);
      m.w8(buf, 7);
      assert.strictEqual(await K('WriteFile', wr, buf, 1, n, 0), 1);
      await K('CloseHandle', wr);
      assert.deepStrictEqual(
        [...h.files.readFile('C:\\APP\\SUB\\A.TXT')],
        [7, 2, 3]
      );
    });

    await test(`${which}: UTF-8 text converts both ways`, async () => {
      const CP_UTF8 = 65001;
      const src = h.heap.alloc(16);
      const wide = h.heap.alloc(32);
      // "Aä€" and a null, then the same with a character outside the first plane
      m.write(src, Uint8Array.of(0x41, 0xc3, 0xa4, 0xe2, 0x82, 0xac, 0));
      assert.strictEqual(
        await K('MultiByteToWideChar', CP_UTF8, 0, src, -1, 0, 0),
        4
      );
      assert.strictEqual(
        await K('MultiByteToWideChar', CP_UTF8, 0, src, -1, wide, 16),
        4
      );
      assert.deepStrictEqual(
        [0, 1, 2, 3].map((i) => m.r16(wide + 2 * i)),
        [0x41, 0xe4, 0x20ac, 0]
      );
      assert.strictEqual(
        await K('MultiByteToWideChar', CP_UTF8, 0, src, 6, wide, 2),
        0
      );
      assert.strictEqual(h.lastError, 122);
      const back = h.heap.alloc(16);
      assert.strictEqual(
        await K('WideCharToMultiByte', CP_UTF8, 0, wide, -1, 0, 0, 0, 0),
        7
      );
      assert.strictEqual(
        await K('WideCharToMultiByte', CP_UTF8, 0, wide, -1, back, 16, 0, 0),
        7
      );
      assert.deepStrictEqual(
        [...m.read(back, 7)],
        [0x41, 0xc3, 0xa4, 0xe2, 0x82, 0xac, 0]
      );
      m.write(src, Uint8Array.of(0xf0, 0x9f, 0x98, 0x80));
      assert.strictEqual(
        await K('MultiByteToWideChar', CP_UTF8, 0, src, 4, wide, 16),
        2
      );
      assert.deepStrictEqual([m.r16(wide), m.r16(wide + 2)], [0xd83d, 0xde00]);
      assert.strictEqual(
        await K('WideCharToMultiByte', CP_UTF8, 0, wide, 2, back, 16, 0, 0),
        4
      );
      assert.deepStrictEqual([...m.read(back, 4)], [0xf0, 0x9f, 0x98, 0x80]);
      // a broken sequence is an error only when asked for
      m.write(src, Uint8Array.of(0x41, 0xff));
      assert.strictEqual(
        await K('MultiByteToWideChar', CP_UTF8, 8, src, 2, wide, 16),
        0
      );
      assert.strictEqual(h.lastError, 1113);
      // the ANSI code page is unchanged
      m.write(src, Uint8Array.of(0xe4, 0x80, 0));
      assert.strictEqual(
        await K('MultiByteToWideChar', 0, 0, src, -1, wide, 16),
        3
      );
      assert.deepStrictEqual([m.r16(wide), m.r16(wide + 2)], [0xe4, 0x20ac]);
    });

    await test(`${which}: a setting that is not a number reads as 0, a missing one as the default`, async () => {
      h.files.writeFile(
        'C:\\APP\\T.INI',
        Uint8Array.from('[s]\r\na=12\r\nb=abc\r\nc=34xyz\r\nd=\r\n', (c) =>
          c.charCodeAt(0)
        )
      );
      const get = (k) =>
        K('GetPrivateProfileIntA', A('s'), A(k), 77, A('C:\\APP\\T.INI'));
      assert.strictEqual(await get('a'), 12);
      assert.strictEqual(await get('b'), 0);
      assert.strictEqual(await get('c'), 34);
      assert.strictEqual(await get('d'), 0);
      assert.strictEqual(await get('none'), 77);
    });
  }

  await test('a mutex created as owned is held until released', async () => {
    const h = hostFor(false);
    const M = DATA + 0x10;
    const r = await run(h, [
      { l: 'main' },
      ...push(0),
      ...push(1),
      ...push(0),
      ...api(h, 'CreateMutexA'),
      ...store(M),
      ...thread(h, 't', DATA),
      ...waitOn(h, DATA),
      ...pushAt(M),
      ...api(h, 'ReleaseMutex'),
      0xc3,
      { l: 't' },
      ...waitOn(h, M, 10),
      ...store(DATA + 4),
      ...RET4,
    ]);
    assert.strictEqual(
      h.mem.r32(DATA + 4),
      0x102,
      'the other thread times out'
    );
    assert.strictEqual(r, 1, 'the creator releases it');
  });

  console.log(`${count} passed, ${failed.length} failed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
