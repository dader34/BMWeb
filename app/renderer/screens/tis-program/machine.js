/**
 * @file Puts BMW TIS together on the x86 engine: tis.exe with Microsoft's
 * MFC 4 and C runtime are the real files; Windows and the database driver
 * are BMWeb's.
 */
/* exported tisMachine, TIS_DIRS, TIS_RUNTIME */

/** Where TIS sits on the program's disk; the disc is at D:. */
const TIS_DIRS = { main: 'C:\\TIS', bin: 'C:\\TIS\\BIN', disc: 'D:' };
/** The program's files besides tis.exe. */
const TIS_RUNTIME = ['MFC40.DLL', 'MSVCRT40.DLL'];
/** tis.exe 3.4.2.0: its log function (logger, level, format, ...). */
const TIS_LOG_FN = 0x40ab10;
/** A character set number of our own for ISO-8859-5 text. */
const TIS_ISO_CYRILLIC = 0xf5;

/**
 * The disc label's settings (KEY=value lines).
 * @param {Uint8Array|null} raw
 * @returns {Object<string, string>}
 */
function tisLabel(raw) {
  const out = {};
  const text = raw ? new TextDecoder('latin1').decode(raw) : '';
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

/**
 * Build the machine and load the program; nothing runs yet.
 * @param {Object<string, Uint8Array>} files - tis.exe and TIS_RUNTIME, by name (any letter case)
 * @param {{query: (sql: string, params: any[]) => Promise<object>,
 *   disk: (files: Win32Files) => void, log?: (s: string) => void,
 *   programLog?: (s: string) => void, fonts?: object, look?: string,
 *   width?: number, height?: number}} opts - `disk` fills C:\TIS and the
 *   disc; `query` answers the program's SQL; `programLog` gets the
 *   program's own log lines.
 * @returns {{host: Win32Host, label: Object<string, string>, run: (opts?: object) => Promise<number>}}
 * @throws {Error} A file is missing.
 */
function tisMachine(files, opts) {
  const byName = new Map(
    Object.entries(files).map(([n, b]) => [n.toUpperCase(), b])
  );
  const have = {};
  for (const name of ['TIS.EXE', ...TIS_RUNTIME]) {
    if (!byName.get(name)) throw new Error(`TIS needs ${name}`);
    have[name] = byName.get(name);
  }
  const L = WIN_PROGRAM_LAYOUT;
  const host = new Win32Host(new Win32Engine());
  const exeFile = new PeFile(have['TIS.EXE'], 'tis.exe');
  const exePath = `${TIS_DIRS.bin}\\TIS.EXE`;
  win32Install(host, {
    runtime: true,
    base: exeFile.preferredBase,
    exePath,
    imageSize: exeFile.imageSize,
    resourceRva: exeFile.dir(PE_DIR.resources).rva,
    fonts: opts.fonts,
    look: opts.look,
    width: opts.width,
    height: opts.height,
  });
  // the disc drive's root, as C:\ has one from the start
  const root = `${TIS_DIRS.disc}\\`;
  host.files.nodes.set(root, {
    name: root,
    dir: true,
    data: null,
    attrs: 0x10,
    time: Date.now(),
  });
  for (const d of [TIS_DIRS.main, TIS_DIRS.bin, 'C:\\TEMP'])
    host.files.mkdir(d);
  opts.disk(host.files);
  host.files.writeFile(exePath, have['TIS.EXE']);
  host.files.cwd = TIS_DIRS.bin;
  const label = tisLabel(host.files.readFile(`${TIS_DIRS.disc}\\LABEL`));

  // WinKFP's set answers what the runtime set lacks; the runtime keeps its
  // own answers except for windows and dialogs
  const keep = new Map(
    [...host.apis]
      .filter(([k, a]) => a.fn && !k.startsWith('user32.dll!'))
      .map(([k, a]) => [k, { ...a }])
  );
  for (const f of [
    win32Threads,
    win32Kernel32Ext,
    win32User32Ext,
    win32SystemExt,
  ])
    f(host, {});
  for (const [k, a] of keep)
    Object.assign(host.apis.get(k), {
      n: a.n,
      fn: a.fn,
      cdecl: a.cdecl,
      fast: a.fast,
    });
  const cyrillic = label.LANG === 'RUS';
  win32Odbc(host, {
    query: opts.query,
    log: opts.log,
    encoding: cyrillic ? 'iso-8859-5' : 'windows-1252',
  });
  // Russian TIS draws ISO-8859-5 text, in Western and Cyrillic fonts alike
  if (cyrillic) {
    WIN_CHARSET_CODEPAGE[TIS_ISO_CYRILLIC] = 'iso-8859-5';
    const api = host.apis.get('gdi32.dll!CreateFontIndirectA');
    const create = api.fn;
    api.fast = undefined;
    api.fn = function (lf, ...rest) {
      const cs = lf ? host.mem.r8(lf + 23) : -1;
      if (cs === 0 || cs === 204) host.mem.w8(lf + 23, TIS_ISO_CYRILLIC);
      return create.call(this, lf, ...rest);
    };
  }
  win32Loader(host, {
    files: {
      'tis.exe': have['TIS.EXE'],
      ...Object.fromEntries(TIS_RUNTIME.map((n) => [n, have[n]])),
    },
    dllLo: L.dllLo,
    dllHi: L.dllHi,
  });

  // what setup writes; the version and date must match the disc's label
  const settings = {
    MainPath: TIS_DIRS.main,
    PrivateDir: TIS_DIRS.main,
    HelpPath: `${TIS_DIRS.disc}\\BOHLP`,
    CDDrive: TIS_DIRS.disc,
    CDDriveOrPrivateDir: TIS_DIRS.disc,
    FullShareName: 'C:',
    Language: label.LANG || 'ENG',
    Version: label.VERSION || '',
    VersionDate: label.DATE || '',
    Country: 'US',
  };
  const text = (t) => Uint8Array.from(`${t}\0`, (c) => c.charCodeAt(0));
  for (const [k, v] of Object.entries(settings))
    host.registry.set('HKEY_LOCAL_MACHINE\\SOFTWARE\\BMW\\Tis', k, 1, text(v));

  const exe = win32LoadExe(host, 'tis.exe', exePath);
  if (opts.programLog) tisLogHook(host, opts.programLog);
  win32Boot(host);
  host.define('tisboot', {
    boot: [
      0,
      function* () {
        yield* this.attachPending();
        return yield this.callback(exe.entry, []);
      },
    ],
  });
  const start = host.procAddress('tisboot', 'boot');
  return {
    host,
    label,
    run: (run = {}) =>
      win32Run(host, start, { stop: L.stop, slice: 5e6, ...run }),
  };
}

/** tis.exe 3.4.2.0: its bookmark list and the functions that fill it. */
const TIS_BOOKMARKS = {
  /** global holding the bookmark list object */
  list: 0x508438,
  /** returns that object */
  getList: 0x435b80,
  /** makes a new, empty one */
  newList: 0x4357b0,
  /** list append: (inner list, record, record size) copies the record in */
  append: 0x474750,
  /** a bookmark record's size, and that of the vehicle block it points to */
  record: 0x7c,
  vehicle: 0xd0,
};

/**
 * Keep the program's bookmarks: give back saved ones the first time it asks
 * for its bookmark list, and read the list for saving.
 * Bookmark record: +4 and +8 numbers, +0xc title, +0x10 document key,
 * +0x61 short text, +0x64 and +0x68 numbers, +0x6c and +0x70 texts,
 * +0x74 vehicle block.
 * @param {Win32Host} host
 * @param {object[]} saved - bookmarks from `read`, in order
 * @returns {{read: () => object[], ready: () => boolean}}
 */
function tisBookmarks(host, saved) {
  const B = TIS_BOOKMARKS;
  const m = host.mem;
  const cpu = host.cpu;
  const u32 = (a) => m.r32(a) >>> 0;
  const text = (a) => {
    let s = '';
    for (let i = a; a && m.u8[i]; i++) s += String.fromCharCode(m.u8[i]);
    return a ? s : null;
  };
  const put = (a, s) => {
    for (let i = 0; i < s.length; i++) m.u8[a + i] = s.charCodeAt(i) & 0xff;
    m.u8[a + s.length] = 0;
  };
  // saved ones are back (or there were none); only then is the list worth saving
  let ready = !saved.length;
  let busy = false;
  const read = () => {
    const out = [];
    const list = u32(B.list);
    for (let n = list ? u32(u32(list + 4)) : 0; n; n = u32(n)) {
      const d = n + 8;
      const car = u32(d + 0x74);
      out.push({
        n4: u32(d + 4),
        n8: u32(d + 8),
        title: text(u32(d + 0xc)),
        key: text(d + 0x10),
        short: text(d + 0x61),
        n64: u32(d + 0x64),
        n68: u32(d + 0x68),
        t6c: text(u32(d + 0x6c)),
        t70: text(u32(d + 0x70)),
        car: car ? Array.from(m.u8.subarray(car, car + B.vehicle)) : null,
      });
    }
    return out;
  };
  // calls into the program return here
  const back = host.heap.alloc(4);
  m.u8[back] = 0xc3;
  let next = null;
  cpu.hook(back, () => next(cpu.r[0] >>> 0));
  const call = (fn, args, then) => {
    let sp = cpu.r[4] >>> 0;
    for (const a of [...args].reverse()) m.w32((sp -= 4), a);
    m.w32((sp -= 4), back);
    cpu.r[4] = sp;
    cpu.eip = fn;
    next = () => {
      cpu.r[4] = (cpu.r[4] + 4 * args.length) | 0;
      then();
    };
  };
  /** A bookmark as a record in new memory; returns it and what to free. */
  const record = (b) => {
    const temp = [];
    const mem = (n) => {
      const a = host.heap.alloc(n);
      m.fill(a, n, 0);
      temp.push(a);
      return a;
    };
    const str = (s) => {
      if (s === null) return 0;
      const a = mem(s.length + 1);
      put(a, s);
      return a;
    };
    const r = mem(B.record);
    m.w32(r + 4, b.n4);
    m.w32(r + 8, b.n8);
    m.w32(r + 0xc, str(b.title));
    put(r + 0x10, b.key.slice(0, 0x50));
    put(r + 0x61, b.short.slice(0, 2));
    m.w32(r + 0x64, b.n64);
    m.w32(r + 0x68, b.n68);
    m.w32(r + 0x6c, str(b.t6c));
    m.w32(r + 0x70, str(b.t70));
    if (b.car) {
      const car = mem(B.vehicle);
      m.u8.set(b.car.slice(0, B.vehicle), car);
      m.w32(r + 0x74, car);
    }
    return { r, temp };
  };
  cpu.hook(B.getList, () => {
    if (ready || busy) return cpu.stepOriginal();
    busy = true;
    const regs = Int32Array.from(cpu.r);
    const resume = () => {
      busy = false;
      ready = true;
      cpu.r.set(regs);
      cpu.eip = B.getList;
      cpu.stepOriginal();
    };
    let i = 0;
    const add = () => {
      if (i >= saved.length) return resume();
      const { r, temp } = record(saved[i++]);
      call(B.append, [u32(u32(B.list) + 4), r, B.record], () => {
        for (const a of temp) host.heap.free(a);
        add();
      });
    };
    if (u32(B.list)) add();
    else call(B.newList, [], add);
  });
  return { read, ready: () => ready };
}

/**
 * Pass the program's own log lines (printf-style) to a function instead of
 * its log file.
 * @param {Win32Host} host
 * @param {(line: string) => void} out
 */
function tisLogHook(host, out) {
  const m = host.mem;
  host.cpu.hook(TIS_LOG_FN, (cpu) => {
    const sp = cpu.r[4] >>> 0;
    const fmt = String(host.str(m.r32(sp + 12)) || '');
    let k = 16;
    const line = fmt.replace(/%[-0-9.]*l?([sdiuxXc])/g, (all, t) => {
      const v = m.r32(sp + k);
      k += 4;
      if (t === 's') return v ? String(host.str(v)) : '(null)';
      if (t === 'c') return String.fromCharCode(v & 0xff);
      if (t === 'x' || t === 'X') return (v >>> 0).toString(16);
      return String(t === 'u' ? v >>> 0 : v | 0);
    });
    out(line.trimEnd());
    // return to the caller (cdecl)
    cpu.r[4] = sp + 4;
    cpu.eip = m.r32(sp);
  });
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = {
    tisMachine,
    tisLabel,
    tisBookmarks,
    TIS_DIRS,
    TIS_RUNTIME,
  };
