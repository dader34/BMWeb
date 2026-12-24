/**
 * @file Loads Windows program files (PE, 32-bit) into the engine's memory:
 * sections, relocation to the address they land at, exports, and imports
 * bound either to another loaded file's exports or to the host's stand-ins.
 *
 * - A program made of several real files (an EXE, its runtime DLLs and
 *   controls) is loaded with `win32LoadExe`; libraries the program asks
 *   for later come from the same set through `host.loadLibrary`.
 * - A library with no real file is a stand-in module: every import from it
 *   becomes a host hook, which faults by name if it has no stand-in.
 */

/** Directory indices in the optional header. */
const PE_DIR = { exports: 0, imports: 1, resources: 2, relocs: 5, tls: 9 };

/** One parsed program file. */
class PeFile {
  /**
   * @param {Uint8Array} bytes - the file
   * @param {string} name - file name, any case
   */
  constructor(bytes, name) {
    this.bytes = bytes;
    this.name = name.toLowerCase();
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.dv = dv;
    if (dv.getUint16(0, true) !== 0x5a4d)
      throw new Error(`${name} is not a program file`);
    const pe = dv.getUint32(0x3c, true);
    if (
      dv.getUint32(pe, true) !== 0x4550 ||
      dv.getUint16(pe + 24, true) !== 0x10b
    )
      throw new Error(`${name} is not a 32-bit program file`);
    const nsec = dv.getUint16(pe + 6, true);
    this.isDll = !!(dv.getUint16(pe + 22, true) & 0x2000);
    const opt = pe + 24;
    this.entryRva = dv.getUint32(opt + 16, true);
    this.preferredBase = dv.getUint32(opt + 28, true);
    this.imageSize = (dv.getUint32(opt + 56, true) + 0xfff) & ~0xfff;
    this.headerSize = dv.getUint32(opt + 60, true);
    const ndir = dv.getUint32(opt + 92, true);
    /** @type {{rva: number, size: number}[]} */
    this.dirs = [];
    for (let i = 0; i < Math.min(ndir, 16); i++)
      this.dirs.push({
        rva: dv.getUint32(opt + 96 + 8 * i, true),
        size: dv.getUint32(opt + 100 + 8 * i, true),
      });
    const so = opt + dv.getUint16(pe + 20, true);
    /** @type {{name: string, rva: number, vsize: number, raw: number, rsize: number, flags: number}[]} */
    this.sections = [];
    for (let i = 0; i < nsec; i++) {
      const o = so + 40 * i;
      let nm = '';
      for (let k = 0; k < 8 && bytes[o + k]; k++)
        nm += String.fromCharCode(bytes[o + k]);
      this.sections.push({
        name: nm,
        vsize: dv.getUint32(o + 8, true),
        rva: dv.getUint32(o + 12, true),
        rsize: dv.getUint32(o + 16, true),
        raw: dv.getUint32(o + 20, true),
        flags: dv.getUint32(o + 36, true),
      });
    }
  }

  /** Directory entry, or a zero one. */
  dir(i) {
    return this.dirs[i] || { rva: 0, size: 0 };
  }
}

/** One file mapped into memory. */
class PeModule {
  /**
   * @param {PeFile} file
   * @param {number} base - where it was mapped
   * @param {string} path - the Windows path it claims
   */
  constructor(file, base, path) {
    this.file = file;
    this.name = file.name;
    this.base = base >>> 0;
    this.size = file.imageSize;
    this.path = path;
    this.real = true;
    this.entry = file.entryRva ? (base + file.entryRva) >>> 0 : 0;
    this.isDll = file.isDll;
    this.resourceRva = file.dir(PE_DIR.resources).rva;
    /** exported name -> address or 'dll.name' forward */
    this.exportsByName = new Map();
    /** ordinal -> address or forward */
    this.exportsByOrdinal = new Map();
    /** {dll, slot, name}[] with name '#n' for ordinals */
    this.imports = [];
    this.attached = false;
  }

  /** Address range of the sections that hold code. */
  codeRange() {
    let lo = Infinity;
    let hi = 0;
    for (const s of this.file.sections)
      if (s.flags & 0x20000020) {
        lo = Math.min(lo, this.base + s.rva);
        hi = Math.max(hi, this.base + s.rva + Math.max(s.vsize, s.rsize));
      }
    return hi ? [lo >>> 0, hi >>> 0] : null;
  }
}

/**
 * Copy a file's headers and sections to `base` and fix its addresses.
 * @param {X86Memory} mem
 * @param {PeFile} file
 * @param {number} base
 * @param {string} path
 * @returns {PeModule}
 */
function peMap(mem, file, base, path) {
  const b = file.bytes;
  mem.fill(base, file.imageSize, 0);
  mem.write(base, b.subarray(0, Math.min(file.headerSize, b.length)));
  for (const s of file.sections) {
    const n = Math.min(s.rsize, s.vsize || s.rsize, b.length - s.raw);
    if (n > 0) mem.write(base + s.rva, b.subarray(s.raw, s.raw + n));
  }
  const delta = (base - file.preferredBase) | 0;
  const rel = file.dir(PE_DIR.relocs);
  if (delta) {
    if (!rel.rva)
      throw new Error(`${file.name} cannot be moved from its own address`);
    let p = base + rel.rva;
    const end = p + rel.size;
    while (p + 8 <= end) {
      const page = mem.r32(p) >>> 0;
      const size = mem.r32(p + 4) >>> 0;
      if (!size) break;
      for (let q = p + 8; q < p + size; q += 2) {
        const e = mem.r16(q);
        if (e >>> 12 === 3) {
          const at = base + page + (e & 0xfff);
          mem.w32(at, (mem.r32(at) + delta) | 0);
        }
      }
      p += size;
    }
  }
  const mod = new PeModule(file, base, path);
  const cstr = (a) => {
    let s = '';
    for (let c; (c = mem.r8(a)); a++) s += String.fromCharCode(c);
    return s;
  };
  const exp = file.dir(PE_DIR.exports);
  if (exp.rva) {
    const e = base + exp.rva;
    const ordBase = mem.r32(e + 16) >>> 0;
    const nfn = mem.r32(e + 20) >>> 0;
    const nnm = mem.r32(e + 24) >>> 0;
    const fns = base + mem.r32(e + 28);
    const nms = base + mem.r32(e + 32);
    const ords = base + mem.r32(e + 36);
    const target = (i) => {
      const rva = mem.r32(fns + 4 * i) >>> 0;
      if (!rva) return 0;
      if (rva >= exp.rva && rva < exp.rva + exp.size) return cstr(base + rva);
      return (base + rva) >>> 0;
    };
    for (let i = 0; i < nfn; i++) {
      const t = target(i);
      if (t) mod.exportsByOrdinal.set(ordBase + i, t);
    }
    for (let i = 0; i < nnm; i++) {
      const t = target(mem.r16(ords + 2 * i));
      if (t) mod.exportsByName.set(cstr(base + mem.r32(nms + 4 * i)), t);
    }
  }
  const imp = file.dir(PE_DIR.imports);
  if (imp.rva) {
    for (let d = base + imp.rva; mem.r32(d + 12); d += 20) {
      const dll = cstr(base + mem.r32(d + 12)).toLowerCase();
      const names = mem.r32(d) || mem.r32(d + 16);
      let look = base + names;
      let slot = base + mem.r32(d + 16);
      for (let v; (v = mem.r32(look) >>> 0); look += 4, slot += 4)
        mod.imports.push({
          dll,
          slot: slot >>> 0,
          name: v >>> 31 ? `#${v & 0xffff}` : cstr(base + v + 2),
        });
    }
  }
  return mod;
}

/**
 * Give a mapped file with static thread storage its index; each thread
 * then gets its own copy of the file's starting data.
 * @param {Win32Host} host
 * @param {PeModule} mod
 */
function peTls(host, mod) {
  const dir = mod.file.dir(PE_DIR.tls);
  if (!dir.rva) return;
  const mem = host.mem;
  const d = mod.base + dir.rva;
  const start = mem.r32(d) >>> 0;
  const list = (host.tlsModules = host.tlsModules || []);
  const entry = {
    start,
    size: (mem.r32(d + 4) >>> 0) - start,
    zero: mem.r32(d + 16) >>> 0,
    index: list.length,
    main: 0,
  };
  list.push(entry);
  const indexAt = mem.r32(d + 8) >>> 0;
  if (indexAt) mem.w32(indexAt, entry.index);
  // a file loaded while the program runs joins the first thread
  if (host.tlsStatics) winTlsFill(host, host.tlsStatics, null);
}

/**
 * Point a thread's static storage slots at its own copies of each file's
 * starting data.
 * @param {Win32Host} host
 * @param {number} array - the thread's slots (fs:[0x2c])
 * @param {?function(number): number} alloc - null for the first thread
 * @returns {number[]} the blocks made with `alloc`
 */
function winTlsFill(host, array, alloc) {
  const mem = host.mem;
  const made = [];
  for (const e of host.tlsModules || []) {
    const size = e.size + e.zero;
    let block;
    if (alloc) made.push((block = alloc(Math.max(size, 4))));
    else block = e.main = e.main || host.dataAlloc(Math.max(size, 4));
    mem.fill(block, size, 0);
    if (e.size) mem.write(block, mem.read(e.start, e.size));
    mem.w32(array + 4 * e.index, block);
  }
  return made;
}

/** A library name as modules are keyed: lower case, with an extension. */
function peLibName(name) {
  const s = name.replace(/^.*[\\/]/, '').toLowerCase();
  return /\.[a-z0-9]+$/.test(s) ? s : `${s}.dll`;
}

/**
 * Give the host real program files to load.
 * @param {Win32Host} host
 * @param {{files: Object<string, Uint8Array>, dllLo: number, dllHi: number, dir?: string}} opts -
 *   `files` by file name; `dllLo..dllHi` is where libraries are placed;
 *   `dir` is the folder the files claim to be in
 */
function win32Loader(host, opts) {
  const mem = host.mem;
  const dir = opts.dir || 'C:\\WINDOWS\\SYSTEM32';
  /** real files not yet loaded, by library name */
  const files = new Map();
  for (const [name, bytes] of Object.entries(opts.files))
    files.set(peLibName(name), { name, bytes });
  let nextBase = opts.dllLo;
  host.realFiles = files;

  /** Address of an export, following forwards; 0 if there is none. */
  host.exportAddress = (mod, name) => {
    const t = name.startsWith('#')
      ? mod.exportsByOrdinal.get(Number(name.slice(1)))
      : mod.exportsByName.get(name);
    if (!t) return 0;
    if (typeof t === 'number') return t;
    const dot = t.lastIndexOf('.');
    return host.resolveImport(peLibName(t.slice(0, dot)), t.slice(dot + 1));
  };

  /** Address for an import: a real export if the library is real, else a hook. */
  host.resolveImport = (dll, name) => {
    const mod = host.mapLibrary(dll);
    if (mod && mod.real) {
      const a = host.exportAddress(mod, name);
      if (a) return a;
      return host.procAddress(dll, `${name} (not exported)`);
    }
    return host.procAddress(dll, name);
  };

  /** @private Map a real library and bind its imports; no entry call. */
  host.mapLibrary = (dll) => {
    const have = host.modules.get(dll);
    const f = files.get(dll);
    // a real file takes the place of a stand-in library of the same name
    if (have && (have.real || !f)) return have;
    if (!f) return null;
    const file = new PeFile(f.bytes, f.name);
    const base = nextBase;
    if (base + file.imageSize > opts.dllHi)
      throw new Error(`no room to load ${f.name}`);
    nextBase += (file.imageSize + 0xffff) & ~0xffff;
    const mod = peMap(mem, file, base, `${dir}\\${f.name}`);
    host.modules.set(dll, mod);
    peTls(host, mod);
    host.pendingAttach.push(mod);
    host.bindModule(mod);
    return mod;
  };

  /** Libraries mapped but whose entry has not run, dependencies first. */
  host.pendingAttach = [];

  host.bindModule = (mod) => {
    for (const im of mod.imports) {
      const before = host.pendingAttach.length;
      mem.w32(im.slot, host.resolveImport(im.dll, im.name));
      // a library pulled in by this one starts before it
      if (host.pendingAttach.length > before) {
        const i = host.pendingAttach.indexOf(mod);
        if (i >= 0 && i < before) {
          const moved = host.pendingAttach.splice(before);
          host.pendingAttach.splice(i, 0, ...moved);
        }
      }
    }
  };

  /** Run the entry of every library waiting for it. Yields. */
  host.attachPending = function* () {
    while (host.pendingAttach.length) {
      const mod = host.pendingAttach.shift();
      if (mod.attached || !mod.isDll) continue;
      mod.attached = true;
      if (mod.entry) yield host.callback(mod.entry, [mod.base, 1, 0]);
    }
  };

  /**
   * Load a library by name as LoadLibrary does. Yields.
   * @returns {Generator<any, object|null>} the module, or null
   */
  host.loadLibrary = function* (name) {
    const dll = peLibName(name);
    const mod = host.mapLibrary(dll);
    if (!mod) return null;
    yield* host.attachPending();
    return mod;
  };
}

/**
 * Map the program's EXE at its own address and bind it.
 * @param {Win32Host} host
 * @param {string} name - file name among the loader's files
 * @param {string} path - the path it claims
 * @returns {PeModule}
 */
function win32LoadExe(host, name, path) {
  const f = host.realFiles.get(peLibName(name));
  const file = new PeFile(f.bytes, f.name);
  const mod = peMap(host.mem, file, file.preferredBase, path);
  mod.name = file.name;
  host.modules.set('', mod);
  host.modules.set(file.name, mod);
  peTls(host, mod);
  host.bindModule(mod);
  return mod;
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = {
    PeFile,
    PeModule,
    peMap,
    peLibName,
    win32Loader,
    win32LoadExe,
    peTls,
    winTlsFill,
    PE_DIR,
  };
