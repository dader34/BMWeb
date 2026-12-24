/**
 * @file Sets up a program's process: modules, thread block,
 * thread storage, command line, disk and atoms, then installs every
 * library's stand-ins.
 */

/** Where the program believes it is installed. */
const WIN_EXE_PATH = 'C:\\BMWScan140\\BMWScan140.exe';

/** Libraries the program may ask for by name. */
const WIN_SYSTEM_DLLS = [
  'kernel32.dll',
  'user32.dll',
  'gdi32.dll',
  'advapi32.dll',
  'oleaut32.dll',
  'ole32.dll',
  'comctl32.dll',
  'comdlg32.dll',
  'shell32.dll',
  'winspool.drv',
  'winmm.dll',
  'ntdll.dll',
  'version.dll',
  'imm32.dll',
  'msimg32.dll',
];

/** Global atom table: strings to numbers from 0xc000. */
class Win32Atoms {
  constructor() {
    this.byName = new Map();
    this.byAtom = new Map();
    this.next = 0xc000;
  }

  add(name) {
    const k = name.toUpperCase();
    let e = this.byName.get(k);
    if (!e) {
      if (/^#\d+$/.test(name)) return Number(name.slice(1));
      e = { atom: this.next++, name, refs: 0 };
      this.byName.set(k, e);
      this.byAtom.set(e.atom, e);
    }
    e.refs++;
    return e.atom;
  }

  find(name) {
    if (/^#\d+$/.test(name)) return Number(name.slice(1));
    const e = this.byName.get(name.toUpperCase());
    return e ? e.atom : 0;
  }

  name(atom) {
    const e = this.byAtom.get(atom);
    return e ? e.name : null;
  }

  remove(atom) {
    const e = this.byAtom.get(atom);
    if (e && --e.refs <= 0) {
      this.byAtom.delete(atom);
      this.byName.delete(e.name.toUpperCase());
    }
  }
}

/**
 * Give the host its process state and install every library.
 * @param {Win32Host} host
 * @param {{files?: Win32Files, imageSize?: number, resourceRva?: number, exeFile?: {size: number, tail: Uint8Array}}} [opts]
 */
function win32Install(host, opts = {}) {
  const base = opts.base ?? SCN_LAYOUT.base;
  const exePath = opts.exePath || WIN_EXE_PATH;
  host.imageBase = base;
  host.files = opts.files || new Win32Files();
  // the program reads its own file's last 16 bytes as part of a code key
  if (opts.exeFile) {
    const data = new Uint8Array(opts.exeFile.size);
    data.set(opts.exeFile.tail, opts.exeFile.size - opts.exeFile.tail.length);
    host.files.writeFile(exePath, data);
  }
  host.atoms = new Win32Atoms();
  host.res = new Win32Resources(host.mem, base, opts.resourceRva ?? 0x677000);
  host.modules = new Map();
  host.modules.set('', {
    name: exePath.slice(exePath.lastIndexOf('\\') + 1).toLowerCase(),
    base,
    size: opts.imageSize ?? 0x7a8000,
    path: exePath,
  });
  /** Add a stand-in DLL that LoadLibrary and GetModuleHandle can find. */
  host.addModule = (name) => {
    const at = host.dataAlloc(0x1000);
    host.mem.w16(at, 0x5a4d);
    const mod = {
      name,
      base: at,
      size: 0x1000,
      path: `C:\\WINDOWS\\SYSTEM32\\${name.toUpperCase()}`,
    };
    host.modules.set(name, mod);
    return mod;
  };
  for (const name of WIN_SYSTEM_DLLS) host.addModule(name);
  /** Named mutexes and events; `opts.namedObjects` lists ones that exist before the program starts. */
  host.namedObjects = new Map();
  for (const [name, kind] of opts.namedObjects || [])
    host.namedObjects.set(name, { kind });
  host.commandLine = host.dataStr(`"${exePath}"`);
  host.stdHandles = {};
  for (const which of [-10, -11, -12])
    host.stdHandles[which + 12] = host.newHandle({ kind: 'console' });
  const t0 =
    typeof performance !== 'undefined' ? performance.now() : Date.now();
  host.ticks = () =>
    Math.floor(
      (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0
    ) + 600000;
  host.errorText = (id) => WIN_ERROR_TEXT[id] || `Error ${id}`;
  host.profilePath = (name) =>
    /[\\/:]/.test(name) ? name : `C:\\WINDOWS\\${name}`;
  host.flushFile = (f) => {
    if (f.dirty) host.files.writeFile(f.path, f.data.slice(0, f.size));
    f.dirty = false;
  };
  if (typeof win32Look === 'function') win32Look(host, opts.look);
  // the two sets of extras answer many of the same calls differently, so a
  // program gets one or the other
  for (const install of [
    typeof win32Kernel32 === 'function' && win32Kernel32,
    !opts.runtime && typeof win32Threads === 'function' && win32Threads,
    !opts.runtime && typeof win32Ediabas === 'function' && win32Ediabas,
    typeof win32Gdi32 === 'function' && win32Gdi32,
    typeof win32User32 === 'function' && win32User32,
    typeof win32IconApis === 'function' && win32IconApis,
    typeof win32MenuApis === 'function' && win32MenuApis,
    typeof win32Controls === 'function' && win32Controls,
    typeof win32Dialogs === 'function' && win32Dialogs,
    typeof win32ComCtl32 === 'function' && win32ComCtl32,
    typeof win32Advapi32 === 'function' && win32Advapi32,
    typeof win32OleAut32 === 'function' && win32OleAut32,
    typeof win32Shell === 'function' && win32Shell,
    typeof win32Ftd2xx === 'function' && win32Ftd2xx,
    !opts.runtime && typeof win32Kernel32Ext === 'function' && win32Kernel32Ext,
    !opts.runtime && typeof win32User32Ext === 'function' && win32User32Ext,
    !opts.runtime && typeof win32SystemExt === 'function' && win32SystemExt,
    // programs made of real files; last, so theirs win
    opts.runtime && typeof win32Runtime === 'function' && win32Runtime,
    opts.runtime && typeof win32Ole32 === 'function' && win32Ole32,
    opts.runtime && typeof win32UserMore === 'function' && win32UserMore,
    opts.runtime && typeof win32Mdi === 'function' && win32Mdi,
  ])
    if (install) install(host, opts);
}

/**
 * Lay out the thread block, process block and thread storage. Run after
 * the engine's reset, which clears them.
 * @param {Win32Host} host
 */
function win32Boot(host) {
  const m = host.mem;
  const teb = host.cpu.fsBase;
  if (!host.peb) {
    host.peb = host.dataAlloc(0x1000);
    host.tlsArray = host.dataAlloc(64 * 4);
    host.tlsStatics = host.dataAlloc(64 * 4);
    host.tlsBlock = host.dataAlloc(0x2000);
  }
  // TlsAlloc slots start at zero; static storage slots share an empty
  // block until a loaded file claims one
  m.fill(host.tlsBlock, 0x2000, 0);
  m.fill(host.tlsArray, 64 * 4, 0);
  for (let i = 0; i < 64; i++) m.w32(host.tlsStatics + 4 * i, host.tlsBlock);
  if (typeof winTlsFill === 'function') winTlsFill(host, host.tlsStatics, null);
  m.w32(host.peb + 8, host.imageBase ?? SCN_LAYOUT.base);
  m.w32(teb + 0x20, 0x100);
  m.w32(teb + 0x24, 0x104);
  m.w32(teb + 0x2c, host.tlsStatics);
  m.w32(teb + 0x30, host.peb);
  m.w32(teb + 0x34, 0);
}

/** Messages for the error numbers the program is likely to show. */
const WIN_ERROR_TEXT = {
  0: 'The operation completed successfully.',
  2: 'The system cannot find the file specified.',
  3: 'The system cannot find the path specified.',
  5: 'Access is denied.',
  6: 'The handle is invalid.',
  8: 'Not enough storage is available to process this command.',
  32: 'The process cannot access the file because it is being used by another process.',
  80: 'The file exists.',
  87: 'The parameter is incorrect.',
  122: 'The data area passed to a system call is too small.',
  126: 'The specified module could not be found.',
  127: 'The specified procedure could not be found.',
  183: 'Cannot create a file when that file already exists.',
  1400: 'Invalid window handle.',
  1814: 'The specified resource name cannot be found in the image file.',
};

/**
 * Run the program from an address until it returns or exits, giving the
 * page a turn between slices.
 * @param {Win32Host} host
 * @param {number} eip
 * @param {{slice?: number, stop?: number}} [opts]
 * @returns {Promise<number>} the exit code
 */
async function win32Run(host, eip, opts = {}) {
  if (host.threads)
    try {
      return await host.threads.run(eip, opts);
    } catch (err) {
      if (err && err.kind === 'exit') return host.exitCode | 0;
      throw err;
    }
  const cpu = host.cpu;
  const stop = opts.stop ?? SCN_LAYOUT.stop;
  cpu.push(stop);
  cpu.eip = eip;
  try {
    for (;;) {
      if (typeof win32LookUse === 'function') win32LookUse(host);
      const why = cpu.run(opts.slice || 2e6);
      if (why === X86_PAUSED) {
        const p = cpu.pauseWith;
        cpu.pauseWith = null;
        p.finish(await p.promise);
      } else if (why === X86_BUDGET)
        await (typeof winYield === 'function'
          ? winYield()
          : new Promise((r) => setTimeout(r, 0)));
      else return cpu.regs ? cpu.regs[0] : 0;
    }
  } catch (err) {
    if (err && err.kind === 'exit') return host.exitCode | 0;
    throw err;
  }
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = {
    win32Run,
    win32Install,
    win32Boot,
    Win32Atoms,
    WIN_EXE_PATH,
    WIN_SYSTEM_DLLS,
  };
