// Tool32 on the x86 engine, headless: Microsoft's Visual Basic runtime
// starts, Tool32's own code runs, asks the EDIABAS interface for its
// settings and puts its main window on the screen.
//
// Needs the real files in data/tool32/ (none are in the repo; the test
// skips without them):
//   Tool32.exe TOOL32.ini apivb32.dll                              EDIABAS\Bin
//   MSFLXGRD.OCX Richtx32.ocx                                      EDIABAS\Bin
//   msvbvm60.dll oleaut32.dll olepro32.dll asycfilt.dll            vbrun60sp6
//   stdole2.tlb                                                    vbrun60sp6
//
//   node tools/verify/test_tool32_boot.js [trace]
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const DIR = path.join(__dirname, '../../data/tool32');
const RENDERER = path.join(__dirname, '../../app/renderer');
const NEED = [
  'Tool32.exe',
  'apivb32.dll',
  'MSFLXGRD.OCX',
  'Richtx32.ocx',
  'msvbvm60.dll',
  'oleaut32.dll',
  'olepro32.dll',
  'asycfilt.dll',
  'stdole2.tlb',
];
const missing = NEED.filter((n) => !fs.existsSync(path.join(DIR, n)));
if (missing.length) {
  console.log(`SKIP: no data/tool32/${missing[0]}`);
  process.exit(0);
}

// the renderer's files are classic scripts sharing one scope
const load = (f) =>
  vm.runInThisContext(fs.readFileSync(path.join(RENDERER, f), 'utf8'), {
    filename: f,
  });
for (const f of ['memory', 'cpu', 'decode', 'jit', 'f80', 'fpu'])
  load(`core/x86/${f}.js`);
for (const f of [
  'engine',
  'host',
  'raster',
  'font',
  'files',
  'resources',
  'kernel32',
  'gdi32',
  'wm',
  'draw',
  'modern',
  'user',
  'user32',
  'icons',
  'menu',
  'edit',
  'listbox',
  'combo',
  'listview',
  'controls',
  'advapi32',
  'oleaut32',
  'shell',
  'comctl32',
  'dialogs',
  'pe',
  'runtime',
  'ole32',
  'user-more',
  'mdi',
  'process',
  'display',
])
  load(`screens/scanner/win32/${f}.js`);
load('screens/tool32-program/api32.js');
load('screens/tool32-program/ediabas.js');
load('screens/tool32-program/xtract32.js');
load('screens/tool32-program/machine.js');

globalThis.T32 = {
  files: Object.fromEntries(
    NEED.map((n) => [n, new Uint8Array(fs.readFileSync(path.join(DIR, n)))])
  ),
  ini: fs.existsSync(path.join(DIR, 'TOOL32.ini'))
    ? new Uint8Array(fs.readFileSync(path.join(DIR, 'TOOL32.ini')))
    : null,
  trace: process.argv.includes('trace'),
};

vm.runInThisContext(`(async () => {
  // a small made-up ECU description file, answered by the job bridge
  const asked = [];
  const backend = {
    jobs: async (s) =>
      s.toUpperCase() === 'TESTECU' ? ['INFO', 'IDENT', 'STATUS_LESEN'] : null,
    comments: async (s, j) => ['Comment for ' + j],
    args: async () => [],
    results: async () => [{ name: 'JOB_STATUS', type: 'string', comment: 'OKAY' }],
    tables: async () => ['JOBRESULT'],
    table: async () => [['SB', 'STATUS_TEXT'], ['0xA0', 'OKAY']],
    info: async () => ({ author: 'BMWeb', revision: '1.0' }),
    run: async () => ({ sets: [{ ID_SG_ADR: 18, JOB_STATUS: 'OKAY' }], types: [{ ID_SG_ADR: 2 }] }),
  };
  const runner = tool32JobRunner(backend);
  const { host, run } = tool32Machine(T32.files, {
    ini: T32.ini,
    describe: (sgbd) => tool32Describe(backend, sgbd),
    job: (call) => {
      asked.push(call.ecu + ' ' + call.job);
      return runner(call);
    },
  });
  host.files.writeFile('C:\\\\EDIABAS\\\\ECU\\\\TESTECU.PRG', new Uint8Array(16));
  host.onFileDialog = () => ({ path: 'C:\\\\EDIABAS\\\\ECU\\\\TESTECU.PRG' });
  const where = (a) => {
    for (const mod of new Set(host.modules.values()))
      if (mod.base && a >= mod.base && a < mod.base + mod.size)
        return mod.name + '+0x' + (a - mod.base).toString(16);
    return '0x' + (a >>> 0).toString(16);
  };
  const log = [];
  if (T32.trace)
    host.trace = (api, args, ret) => {
      log.push(api.dll + '!' + api.name + '(' + args.map((x) => x.toString(16)).join(',') + ') <- ' + where(ret));
      if (log.length > 60) log.shift();
    };
  const boxes = [];
  host.onMessageBox = (text, caption) => {
    boxes.push(caption + ': ' + text.trim());
    return 1;
  };
  const main = () =>
    [...host.wm.windows.values()].find(
      (w) => w.cls && w.cls.name === 'ThunderRT6MDIForm'
    );
  // the program is up once its main window shows and it waits for input
  let fault = null;
  let ended = false;
  const up = new Promise((done) => {
    const t = setInterval(() => {
      const w = main();
      const waiting = host.wm.waiters.length > 0;
      if (ended || fault || (w && w.style & 0x10000000 && waiting)) {
        clearInterval(t);
        done();
      }
    }, 50);
  });
  run().then(
    () => (ended = true),
    (e) => (fault = e)
  );
  const limit = setTimeout(() => {
    console.log('FAIL: Tool32 was not up after 5 minutes');
    process.exit(1);
  }, 300000);
  await up;
  clearTimeout(limit);
  if (T32.trace) console.log(log.join('\\n'));
  for (const b of boxes) console.log('message box:', b);
  if (fault)
    console.log('stopped: ' + fault.message + ' at ' + where((fault.eip ?? host.cpu.eip) >>> 0));
  console.log(host.cpu.steps + ' instructions, ' + host.calls + ' Windows calls');
  const fail = (why) => {
    console.log('FAIL: ' + why);
    process.exit(1);
  };
  const w = main();
  if (fault || ended || !w) fail('Tool32 did not stay up with its main window');
  if (!/^EDIABAS Toolset 32/.test(w.text)) fail('main window title: ' + w.text);
  const kinds = {};
  for (const c of host.wm.descendants(w))
    kinds[c.cls.name] = (kinds[c.cls.name] || 0) + 1;
  if (!kinds.MDIClient) fail('no MDI client window');
  if ((kinds.ThunderRT6CommandButton || 0) < 10) fail('toolbar buttons missing');
  // the picture in the middle of the empty workspace was decoded and drawn
  const s = host.screen;
  const seen = new Set();
  for (let y = 300; y < 600; y += 7)
    for (let x = 250; x < 800; x += 7) seen.add(s.px[y * s.w + x]);
  if (seen.size < 200) fail('workspace picture not drawn (' + seen.size + ' colours)');
  // load an ECU file with the first toolbar button: Tool32 asks EDIABAS
  // for its jobs and opens its job, result and information windows, the
  // two ActiveX controls inside them
  const titled = (re) =>
    [...host.wm.windows.values()].find((x) => re.test(x.text || ''));
  for (const type of ['mousemove', 'mousedown', 'mouseup'])
    host.wm.input({ type, x: 14, y: 52, button: 0, vkButton: 1 });
  const loaded = await new Promise((done) => {
    const until = Date.now() + 120000;
    const t = setInterval(() => {
      const ok = titled(/^Select Job: TESTECU/) && titled(/^Job-Info/);
      if (fault || ended || Date.now() > until || (ok && host.wm.waiters.length)) {
        clearInterval(t);
        done(!!ok && !fault && !ended);
      }
    }, 50);
  });
  for (const b of boxes) console.log('message box:', b);
  if (fault)
    console.log('stopped: ' + fault.message + ' at ' + where((fault.eip ?? host.cpu.eip) >>> 0));
  if (!loaded) fail('the ECU file did not open (asked: ' + asked.join(', ') + ')');
  for (const job of ['_JOBS', '_VERSIONINFO'])
    if (!asked.includes('TESTECU ' + job)) fail('Tool32 did not ask for ' + job);
  const all = {};
  for (const c of host.wm.descendants(w))
    all[c.cls.name] = (all[c.cls.name] || 0) + 1;
  for (const cls of ['MSFlexGridWndClass', 'RichTextWndClass'])
    if (!all[cls]) fail('no ' + cls + ' window');
  if (!titled(/^Results/)) fail('no Results window');
  // the second job in the list: one click shows what the file says about
  // it, a double click runs it and lists its results
  const rich = () =>
    [...host.wm.windows.values()]
      .filter((x) => x.cls && x.cls.name === 'RichTextWndClass')
      .map((x) => x.text || '');
  const click = (x, y, times) => {
    host.wm.input({ type: 'mousemove', x, y });
    for (let i = 0; i < times; i++)
      for (const type of ['mousedown', 'mouseup'])
        host.wm.input({ type, x, y, button: 0, vkButton: 1 });
  };
  const shows = (re, ms) =>
    new Promise((done) => {
      const until = Date.now() + ms;
      const t = setInterval(() => {
        const ok = rich().some((text) => re.test(text));
        if (fault || ended || Date.now() > until || (ok && host.wm.waiters.length)) {
          clearInterval(t);
          done(ok && !fault && !ended);
        }
      }, 50);
    });
  click(40, 239, 1);
  if (!(await shows(/name\\s*: IDENT[\\s\\S]*Comment for IDENT[\\s\\S]*result\\s*: JOB_STATUS/, 60000)))
    fail('no job information for IDENT: ' + JSON.stringify(rich()));
  click(40, 239, 2);
  // a number is followed by its bytes in hex
  if (!(await shows(/apiJob\\("TESTECU","ident"[\\s\\S]*JOB_STATUS\\s*= OKAY[\\s\\S]*ID_SG_ADR\\s*= 18\\s+00 12\\s/i, 60000)))
    fail('no results for IDENT: ' + JSON.stringify(rich()));
  for (const b of boxes) console.log('message box:', b);
  if (boxes.length) fail('Tool32 reported an error');
  console.log('PASS');
  process.exit(0);
})()`);
