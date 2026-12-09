/**
 * @file Puts the original Tool32 together on the x86 engine: the program,
 * Microsoft's Visual Basic runtime and the two controls it draws with are
 * the real files, run as they are; Windows and the EDIABAS programming
 * interface are BMWeb's.
 */
/* exported tool32Machine, TOOL32_FILES, TOOL32_DIRS, TOOL32_EXE, TOOL32_INI */

/** Folder of Tool32 and EDIABAS on the program's disk. */
const TOOL32_DIRS = {
  bin: 'C:\\EDIABAS\\BIN',
  ecu: 'C:\\EDIABAS\\ECU',
  system: 'C:\\WINDOWS\\SYSTEM32',
};
/** The program's file. */
const TOOL32_EXE = `${TOOL32_DIRS.bin}\\TOOL32.EXE`;
/** Its settings file. */
const TOOL32_INI = `${TOOL32_DIRS.bin}\\TOOL32.INI`;

/**
 * The real files the program runs from, by name: the folder each sits in
 * and whether it registers controls or is only read as data.
 */
const TOOL32_FILES = {
  'Tool32.exe': { dir: 'bin' },
  'apivb32.dll': { dir: 'bin' },
  'MSFLXGRD.OCX': { dir: 'system', controls: true },
  'RICHTX32.OCX': { dir: 'system', controls: true },
  'msvbvm60.dll': { dir: 'system' },
  'oleaut32.dll': { dir: 'system' },
  'olepro32.dll': { dir: 'system' },
  'asycfilt.dll': { dir: 'system' },
  'stdole2.tlb': { dir: 'system', data: true },
};

/**
 * Build the machine and load the program; nothing runs yet.
 * @param {Object<string, Uint8Array>} files - The real files, by the names
 *   in TOOL32_FILES (any letter case).
 * @param {{job: ApiJobFn, describe?: (sgbd: string) => Promise<Tool32Description|null>,
 *   ini?: Uint8Array, look?: string, config?: object, onBreak?: () => void,
 *   fonts?: object, width?: number, height?: number}} opts - `describe` gives
 *   what is written to an ECU file's place on the disk when the program
 *   opens it; `fonts` carries the page's canvas maker for glyphs; `width`
 *   and `height` size the screen.
 * @returns {{host: Win32Host, start: number, run: (opts?: object) => Promise<number>}}
 *   `start` is the address to run from; `run` runs the program to its end.
 * @throws {Error} A file is missing.
 */
function tool32Machine(files, opts) {
  const byName = new Map(
    Object.entries(files).map(([n, b]) => [n.toUpperCase(), b])
  );
  const have = {};
  for (const name of Object.keys(TOOL32_FILES)) {
    const bytes = byName.get(name.toUpperCase());
    if (!bytes) throw new Error(`Tool32 needs ${name}`);
    have[name] = bytes;
  }
  const L = WIN_PROGRAM_LAYOUT;
  const host = new Win32Host(new Win32Engine());
  const exeFile = new PeFile(have['Tool32.exe'], 'Tool32.exe');
  win32Install(host, {
    runtime: true,
    base: exeFile.preferredBase,
    exePath: TOOL32_EXE,
    imageSize: exeFile.imageSize,
    resourceRva: exeFile.dir(PE_DIR.resources).rva,
    look: opts.look,
    fonts: opts.fonts,
    width: opts.width,
    height: opts.height,
  });
  // the program reads a file's description from the file itself, so the
  // file is written before the program hears that it exists
  const described = new Set();
  const job = async (call) => {
    const sgbd = call.ecu
      .trim()
      .replace(/\.(prg|grp)$/i, '')
      .toUpperCase();
    if (
      opts.describe &&
      call.job.trim().toUpperCase() === '_JOBS' &&
      /^[A-Z0-9_]+$/.test(sgbd) &&
      !described.has(sgbd)
    ) {
      const d = await opts.describe(sgbd).catch(() => null);
      if (d) {
        described.add(sgbd);
        // a group file where the folder lists the name as one
        const grp = `${TOOL32_DIRS.ecu}\\${sgbd}.GRP`;
        host.files.writeFile(
          host.files.readFile(grp) ? grp : `${TOOL32_DIRS.ecu}\\${sgbd}.PRG`,
          tool32PrgFile(d)
        );
      }
    }
    return opts.job(call);
  };
  win32Api32(host, {
    job,
    config: opts.config,
    onBreak: opts.onBreak,
  });
  win32Xtract32(host);
  win32Loader(host, {
    files: Object.fromEntries(
      Object.entries(have).filter(([n]) => !TOOL32_FILES[n].data)
    ),
    dllLo: L.dllLo,
    dllHi: L.dllHi,
  });
  for (const d of [
    'C:\\EDIABAS',
    TOOL32_DIRS.bin,
    TOOL32_DIRS.ecu,
    'C:\\EDIABAS\\SIM',
    'C:\\EDIABAS\\TRACE',
    'C:\\TEMP',
  ])
    host.files.mkdir(d);
  host.files.cwd = TOOL32_DIRS.bin;
  for (const [name, bytes] of Object.entries(have))
    host.files.writeFile(
      `${TOOL32_DIRS[TOOL32_FILES[name].dir]}\\${name.toUpperCase()}`,
      bytes
    );
  if (opts.ini) host.files.writeFile(TOOL32_INI, opts.ini);
  const exe = win32LoadExe(host, 'Tool32.exe', TOOL32_EXE);
  win32Boot(host);
  host.define('tool32', {
    // libraries start, the controls enter themselves in the registry as
    // their setup would have, then the program runs
    boot: [
      0,
      function* () {
        yield* this.attachPending();
        for (const [name, f] of Object.entries(TOOL32_FILES)) {
          if (!f.controls) continue;
          const mod = yield* this.loadLibrary(name.toLowerCase());
          const reg = mod && this.exportAddress(mod, 'DllRegisterServer');
          if (reg) yield this.callback(reg, []);
        }
        return yield this.callback(exe.entry, []);
      },
    ],
  });
  const start = host.procAddress('tool32', 'boot');
  return {
    host,
    start,
    run: (run = {}) =>
      win32Run(host, start, { stop: L.stop, slice: 5e6, ...run }),
  };
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { tool32Machine, TOOL32_FILES, TOOL32_DIRS };
