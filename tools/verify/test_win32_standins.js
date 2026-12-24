// The Windows stand-ins answer file, settings-file, semaphore, region and break calls as Windows documents them.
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
load('screens/tool32-program/api32.js');

/** A host with every library installed; `call` runs a stand-in that does not wait. */
const hostFor = (runtime) =>
  vm.runInThisContext(`((runtime) => {
    const host = new Win32Host(new Win32Engine());
    win32Install(host, { runtime, base: 0x400000, exePath: 'C:\\\\APP\\\\APP.EXE', imageSize: 0x1000, resourceRva: 0 });
    win32Boot(host);
    host.call = (dll, name, ...a) => {
      const r = host.apis.get(dll + '!' + name).fn.apply(host, a);
      if (!r || typeof r.next !== 'function') return r;
      const step = r.next();
      if (!step.done) throw new Error(name + ' waits');
      return step.value;
    };
    host.text = (s) => {
      const p = host.heap.alloc(s.length + 1);
      host.putStr(p, s, s.length + 1);
      return p;
    };
    return host;
  })`)(runtime);

const ok = (what) => console.log(`  ok    ${what}`);
let count = 0;

for (const runtime of [false, true]) {
  const which = runtime ? 'runtime' : 'default';
  const host = hostFor(runtime);
  const m = host.mem;
  const files = host.files;
  const k = (name, ...a) => host.call('kernel32.dll', name, ...a);
  const T = (s) => host.text(s);
  files.mkdir('C:\\APP');

  assert.strictEqual(k('MulDiv', 997045979, 2147483633, 2147483647), 997045972);
  assert.strictEqual(k('MulDiv', 7, 1, 2), 4);
  assert.strictEqual(k('MulDiv', -7, 1, 2) | 0, -4);
  assert.strictEqual(k('MulDiv', 1, 1, 0) | 0, -1);
  assert.strictEqual(k('MulDiv', 0x7fffffff, 4, 2) | 0, -1);
  ok(`${which}: MulDiv is exact for large products`);

  let h = k('CreateFileA', T('C:\\APP\\new.txt'), 0xc0000000, 0, 0, 4, 0, 0);
  assert.ok(files.get('C:\\APP\\new.txt'), 'made at once');
  k('CloseHandle', h);
  assert.strictEqual(files.readFile('C:\\APP\\new.txt').length, 0);
  h = k('CreateFileA', T('C:\\APP\\new.txt'), 0xc0000000, 0, 0, 4, 0, 0);
  assert.strictEqual(host.lastError, 183);
  k('CloseHandle', h);
  ok(`${which}: OPEN_ALWAYS makes a missing file`);

  h = k('CreateFileA', T('C:\\APP\\t.bin'), 0xc0000000, 0, 0, 2, 0, 0);
  const buf = host.heap.alloc(16);
  m.fill(buf, 8, 0x41);
  k('WriteFile', h, buf, 8, 0, 0);
  k('SetFilePointer', h, 2, 0, 0);
  k('SetEndOfFile', h);
  k('SetFilePointer', h, 6, 0, 0);
  k('WriteFile', h, buf, 1, 0, 0);
  k('CloseHandle', h);
  assert.deepStrictEqual(
    Array.from(files.readFile('C:\\APP\\t.bin')),
    [0x41, 0x41, 0, 0, 0, 0, 0x41]
  );
  ok(`${which}: a file cut short and grown again reads zero in between`);

  const name = T('one');
  h = k('CreateMutexA', 0, 0, name);
  assert.strictEqual(host.lastError, 0);
  const second = k('CreateMutexA', 0, 0, name);
  assert.strictEqual(host.lastError, 183);
  k('CloseHandle', h);
  k('CloseHandle', second);
  k('CreateMutexA', 0, 0, name);
  assert.strictEqual(host.lastError, 0);
  ok(`${which}: a named mutex goes with its last handle`);

  const ini = 'C:\\APP\\a.ini';
  files.writeFile(
    ini,
    Buffer.from(
      '; top\r\n[S]\r\n; note\r\nk="quoted"\r\nb=1\r\n\r\n[T]\r\nx=1\r\n'
    )
  );
  const out = host.heap.alloc(64);
  const get = (sec, key) => {
    k('GetPrivateProfileStringA', T(sec), T(key), 0, out, 64, T(ini));
    return host.str(out);
  };
  const set = (sec, key, v) =>
    k('WritePrivateProfileStringA', T(sec), key && T(key), v && T(v), T(ini));
  const text = () => Buffer.from(files.readFile(ini)).toString('latin1');
  assert.strictEqual(get('S', 'k'), 'quoted');
  set('S', 'b', '2');
  set('S', 'c', '3');
  set('U', 'y', '9');
  assert.strictEqual(
    text(),
    '; top\r\n[S]\r\n; note\r\nk="quoted"\r\nb=2\r\nc=3\r\n\r\n[T]\r\nx=1\r\n[U]\r\ny=9\r\n'
  );
  set('S', 'k', null);
  set('T', null, null);
  assert.strictEqual(
    text(),
    '; top\r\n[S]\r\n; note\r\nb=2\r\nc=3\r\n\r\n[U]\r\ny=9\r\n'
  );
  assert.strictEqual(get('s', 'B'), '2');
  ok(
    `${which}: a settings file keeps its comments and other lines when written`
  );

  files.writeFile('C:\\APP\\name', new Uint8Array(1));
  files.writeFile('C:\\APP\\name.txt', new Uint8Array(1));
  const found = (mask) =>
    files
      .find(`C:\\APP\\${mask}`)
      .map((n) => n.name.slice(7))
      .sort();
  assert.deepStrictEqual(found('name.*'), ['name', 'name.txt']);
  assert.deepStrictEqual(found('*.'), ['name']);
  assert.deepStrictEqual(found('*.txt'), ['name.txt', 'new.txt']);
  assert.strictEqual(found('*.*').length, found('*').length);
  ok(
    `${which}: file masks ending in ".*" and "." match as Windows matches them`
  );

  const sem = k('CreateSemaphoreA', 0, 1, 2, 0);
  const prev = host.heap.alloc(4);
  assert.strictEqual(k('ReleaseSemaphore', sem, 1, prev), 1);
  assert.strictEqual(m.r32(prev), 1);
  assert.strictEqual(k('ReleaseSemaphore', sem, 1, prev), 0);
  assert.strictEqual(host.lastError, 298);
  assert.strictEqual(k('ReleaseSemaphore', sem, 0, 0), 0);
  ok(`${which}: a semaphore release past its maximum fails`);

  const g = (name, ...a) => host.call('gdi32.dll', name, ...a);
  const a = g('CreateRectRgn', 0, 0, 10, 10);
  const b = g('CreateRectRgn', 5, 0, 20, 10);
  const d = g('CreateRectRgn', 0, 0, 0, 0);
  const rects = () =>
    host
      .obj(d)
      .rects.map((r) => [r.l, r.t, r.r, r.b].join(' '))
      .sort();
  assert.strictEqual(g('CombineRgn', d, a, b, 1), 2);
  assert.deepStrictEqual(rects(), ['5 0 10 10']);
  assert.strictEqual(g('CombineRgn', d, a, b, 4), 2);
  assert.deepStrictEqual(rects(), ['0 0 5 10']);
  assert.strictEqual(g('CombineRgn', d, a, b, 3), 3);
  assert.deepStrictEqual(rects(), ['0 0 5 10', '10 0 20 10']);
  assert.strictEqual(g('CombineRgn', d, a, 0, 5), 2);
  assert.deepStrictEqual(rects(), ['0 0 10 10']);
  assert.strictEqual(g('CombineRgn', d, a, b, 9), 0);
  ok(`${which}: CombineRgn follows its mode`);

  const dc = host.gdi.newDC({ type: 'memory' });
  host.obj(dc).printer = { doc: { pages: [] } };
  assert.strictEqual(g('AbortDoc', dc), 1);
  assert.strictEqual(host.obj(dc).printer.doc, null);
  ok(`${which}: AbortDoc drops the open document`);

  const scr = host.call('user32.dll', 'GetDC', 0);
  const dcA = g('CreateCompatibleDC', scr);
  const dcB = g('CreateCompatibleDC', scr);
  const bmA = g('CreateCompatibleBitmap', scr, 8, 8);
  const bmB = g('CreateCompatibleBitmap', scr, 8, 8);
  const first = g('SelectObject', dcA, bmA);
  assert.strictEqual(g('SelectObject', dcB, bmB), first);
  assert.strictEqual(g('SelectObject', dcA, first), bmA);
  assert.strictEqual(g('SelectObject', dcB, first), bmB);
  ok(`${which}: the first bitmap of memory DCs goes back into each of them`);

  g('SelectObject', dcA, bmA);
  assert.strictEqual(g('DeleteObject', bmA), 0);
  g('SelectObject', dcA, first);
  assert.strictEqual(g('DeleteObject', bmA), 1);
  ok(`${which}: an object a DC has selected is not deleted`);
  count += 11;
}

{
  const host = hostFor(true);
  const fmt = host.text('%#x %#X %5d %c');
  const out = host.heap.alloc(64);
  const sp = host.cpu.r[4];
  [255, 255, 42, 0xffffffe4].forEach((v, i) => host.mem.w32(sp + 8 + 4 * i, v));
  host.apis.get('user32.dll!wsprintfA').fn.call(host, out, fmt);
  assert.strictEqual(host.str(out), '0xff 0XFF    42 \xe4');
  assert.strictEqual(host.mem.r8(out + 16), 0xe4);
  ok('wsprintf: # puts 0x before a hex number, %c takes one byte');
  count++;
}

/** Run a call, waiting on it when it is a generator. */
async function settle(r) {
  if (!r || typeof r.next !== 'function') return r;
  let step = r.next();
  while (!step.done) step = r.next(await step.value);
  return step.value;
}

(async () => {
  // a job that ends only when let go, broken off while it runs
  for (const [label, pre, runtime] of [
    ['programs api32', '___', false],
    ['Tool32 api32', '__', true],
  ]) {
    const host = hostFor(runtime);
    let finish;
    const job = () => new Promise((r) => (finish = () => r({ sets: [{}] })));
    if (runtime) vm.runInThisContext('win32Api32')(host, { job });
    else host.ediabas = { run: job };
    const call = (name, ...a) =>
      settle(host.apis.get(`api32.dll!${pre}${name}`).fn.apply(host, a));
    const hp = host.heap.alloc(4);
    await call('apiInit', hp);
    const h = host.mem.r32(hp);
    const T = (s) => host.text(s);
    await call('apiJob', h, T('TESTECU'), T('IDENT'), T(''), T(''));
    await new Promise((r) => setTimeout(r, 0));
    assert.strictEqual(await call('apiState', h), 0, `${label}: busy`);
    await call('apiBreak', h);
    assert.strictEqual(await call('apiState', h), 2, `${label}: break`);
    assert.strictEqual(await call('apiErrorCode', h), 121, `${label}: code`);
    finish();
    await new Promise((r) => setTimeout(r, 5));
    assert.strictEqual(await call('apiState', h), 2, `${label}: stays broken`);
    ok(`${label}: a job broken off reports a user break and stays broken off`);
    count++;
  }
  console.log(`${count} passed`);
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
