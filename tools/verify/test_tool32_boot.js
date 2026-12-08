// Tool32 on the x86 engine, headless: Microsoft's Visual Basic runtime
// starts, Tool32's own code runs and it registers its main window class.
//
// Needs the real files in data/tool32/ (none are in the repo; the test
// skips without them):
//   Tool32.exe TOOL32.ini MSFLXGRD.OCX Richtx32.ocx XTRACT32.DLL   EDIABAS\Bin
//   msvbvm60.dll oleaut32.dll olepro32.dll asycfilt.dll            vbrun60sp6
//
//   node tools/verify/test_tool32_boot.js [trace]
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const DIR = path.join(__dirname, '../../data/tool32');
const RENDERER = path.join(__dirname, '../../app/renderer');
const NEED = {
  'Tool32.exe': 'C:\\EDIABAS\\BIN',
  'XTRACT32.DLL': 'C:\\EDIABAS\\BIN',
  'MSFLXGRD.OCX': 'C:\\WINDOWS\\SYSTEM32',
  'Richtx32.ocx': 'C:\\WINDOWS\\SYSTEM32',
  'msvbvm60.dll': 'C:\\WINDOWS\\SYSTEM32',
  'oleaut32.dll': 'C:\\WINDOWS\\SYSTEM32',
  'olepro32.dll': 'C:\\WINDOWS\\SYSTEM32',
  'asycfilt.dll': 'C:\\WINDOWS\\SYSTEM32',
};
const missing = Object.keys(NEED).filter(
  (n) => !fs.existsSync(path.join(DIR, n))
);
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
  'process',
  'display',
])
  load(`screens/scanner/win32/${f}.js`);

globalThis.T32 = {
  files: Object.fromEntries(
    Object.keys(NEED).map((n) => [
      n,
      new Uint8Array(fs.readFileSync(path.join(DIR, n))),
    ])
  ),
  dirs: NEED,
  ini: fs.existsSync(path.join(DIR, 'TOOL32.ini'))
    ? new Uint8Array(fs.readFileSync(path.join(DIR, 'TOOL32.ini')))
    : null,
  trace: process.argv.includes('trace'),
};

vm.runInThisContext(`(async () => {
  const L = WIN_PROGRAM_LAYOUT;
  const EXE = 'C:\\\\EDIABAS\\\\BIN\\\\TOOL32.EXE';
  const host = new Win32Host(new Win32Engine());
  const exeFile = new PeFile(T32.files['Tool32.exe'], 'Tool32.exe');
  win32Install(host, {
    runtime: true,
    base: exeFile.preferredBase,
    exePath: EXE,
    imageSize: exeFile.imageSize,
    resourceRva: exeFile.dir(PE_DIR.resources).rva,
  });
  win32Loader(host, { files: T32.files, dllLo: L.dllLo, dllHi: L.dllHi });
  for (const d of ['C:\\\\EDIABAS', 'C:\\\\EDIABAS\\\\BIN', 'C:\\\\EDIABAS\\\\ECU'])
    host.files.mkdir(d);
  host.files.cwd = 'C:\\\\EDIABAS\\\\BIN';
  for (const [n, b] of Object.entries(T32.files))
    host.files.writeFile(T32.dirs[n] + '\\\\' + n.toUpperCase(), b);
  if (T32.ini) host.files.writeFile('C:\\\\EDIABAS\\\\BIN\\\\TOOL32.INI', T32.ini);
  const exe = win32LoadExe(host, 'Tool32.exe', EXE);
  win32Boot(host);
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
  // the runtime removes its classes again on the way out
  const classes = new Set();
  const register = host.wm.registerClass.bind(host.wm);
  host.wm.registerClass = (c) => {
    classes.add(c.name);
    return register(c);
  };
  const boxes = [];
  host.onMessageBox = (text, caption) => {
    boxes.push(caption + ': ' + text.trim());
    return 1;
  };
  host.define('host', {
    boot: [
      0,
      function* () {
        yield* this.attachPending();
        return yield this.callback(exe.entry, []);
      },
    ],
  });
  let fault = null;
  try {
    await win32Run(host, host.procAddress('host', 'boot'), { stop: L.stop, slice: 5e6 });
  } catch (e) {
    fault = e;
  }
  if (T32.trace) console.log(log.join('\\n'));
  for (const b of boxes) console.log('message box:', b);
  if (fault)
    console.log('stopped: ' + fault.message + ' at ' + where((fault.eip ?? host.cpu.eip) >>> 0));
  console.log(host.cpu.steps + ' instructions, ' + host.calls + ' Windows calls');
  if (!classes.has('ThunderRT6MDIForm')) {
    console.log('FAIL: Tool32 did not register its main window class');
    process.exit(1);
  }
  console.log('PASS');
})()`);
