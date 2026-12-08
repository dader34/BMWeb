/**
 * @file kernel32 for programs made of real Windows files: libraries loaded
 * from those files, per-library resources, the heap and thread-storage
 * calls a C runtime makes at start-up, wide-character strings and atoms.
 *
 * Installed after kernel32.js; where both define a call, this one wins.
 */

/** CT_CTYPE1 bits for a UTF-16 character. */
function winCtype1W(c) {
  if (c < 0x100) return winCtype1(charToCp1252(c) < 0 ? 0x3f : c);
  const ch = String.fromCharCode(c);
  let t = 0;
  if (ch.toUpperCase() !== ch) t |= 0x102;
  else if (ch.toLowerCase() !== ch) t |= 0x101;
  else if (/\p{L}/u.test(ch)) t |= 0x100;
  if (/\s/.test(ch)) t |= 0x8;
  if (/\p{P}/u.test(ch)) t |= 0x10;
  return t;
}

/** Install the calls. */
function win32Runtime(host) {
  const m = host.mem;
  const setErr = (e) => {
    host.lastError = e;
    m.w32(host.cpu.fsBase + 0x34, e);
  };
  const ok = (v) => {
    setErr(0);
    return v;
  };
  const fail = (e, v = 0) => {
    setErr(e);
    return v;
  };
  const mods = () => new Set(host.modules.values());
  const modAt = (h) => {
    if (!h) return host.modules.get('');
    for (const x of mods()) if (x.base === h >>> 0) return x;
    return null;
  };
  const modHolding = (a) => {
    a >>>= 0;
    for (const x of mods())
      if (x.base && a >= x.base && a < x.base + x.size) return x;
    return null;
  };
  const libName = (s) => {
    let n = s.toLowerCase().replace(/^.*[\\/]/, '');
    if (!/\.[a-z0-9]+$/.test(n)) n += '.dll';
    return n;
  };
  /** Resources of the library a handle names. */
  host.resFor = (h) => {
    const mod = modAt(h);
    if (!mod || !mod.real) return h && mod ? null : host.res;
    if (!mod.res)
      mod.res = mod.resourceRva
        ? new Win32Resources(m, mod.base, mod.resourceRva)
        : null;
    return mod.res;
  };
  const resKey = (v) => (v < 0x10000 ? v : host.str(v));
  const resData = (e) => {
    const mod = modHolding(e);
    return {
      at: ((mod ? mod.base : host.imageBase) + (m.r32(e) >>> 0)) >>> 0,
      size: m.r32(e + 4) >>> 0,
    };
  };
  const wput = (p, s) => {
    for (let i = 0; i < s.length; i++) m.w16(p + 2 * i, s.charCodeAt(i));
    m.w16(p + 2 * s.length, 0);
  };
  const aput = (p, s) => {
    for (let i = 0; i < s.length; i++) m.w8(p + i, s.charCodeAt(i) & 0xff);
    m.w8(p + s.length, 0);
  };
  const counted = (p, n, wide) => {
    if ((n | 0) < 0) return wide ? host.wstr(p) : host.str(p);
    let s = '';
    for (let i = 0; i < n; i++)
      s += String.fromCharCode(wide ? m.r16(p + 2 * i) : m.r8(p + i));
    return s;
  };
  const envBlock = { a: 0, w: 0 };
  const env = new Map([
    ['PATH', 'C:\\WINDOWS\\SYSTEM32;C:\\WINDOWS;C:\\EDIABAS\\BIN'],
    ['TEMP', 'C:\\TEMP'],
    ['TMP', 'C:\\TEMP'],
    ['windir', 'C:\\WINDOWS'],
    ['SystemRoot', 'C:\\WINDOWS'],
  ]);
  host.env = env;
  let nextTls = 8;
  const tlsFree = [];

  /** Load a library by name; yields while its entry runs. */
  const load = function* (name) {
    if (name === null) return fail(87);
    if (host.loadLibrary) {
      const mod = yield* host.loadLibrary(name);
      if (mod) return ok(mod.base);
    }
    const mod = host.modules.get(libName(name));
    if (mod) return ok(mod.base);
    if (host.onMissingLibrary) host.onMissingLibrary(name);
    return fail(126);
  };

  host.define('kernel32.dll', {
    // ---- libraries
    LoadLibraryA: [
      1,
      function* (name) {
        return yield* load(this.str(name));
      },
    ],
    LoadLibraryW: [
      1,
      function* (name) {
        return yield* load(this.wstr(name));
      },
    ],
    LoadLibraryExA: [
      3,
      function* (name, file, flags) {
        // as a data file: only its resources are wanted, no entry call
        if (flags & 2 && host.mapLibrary) {
          const mod = host.mapLibrary(libName(this.str(name)));
          if (mod) {
            const i = host.pendingAttach.indexOf(mod);
            if (i >= 0) host.pendingAttach.splice(i, 1);
            return ok(mod.base);
          }
        }
        return yield* load(this.str(name));
      },
    ],
    GetModuleHandleA: [
      1,
      function (name) {
        if (!name) return ok(this.modules.get('').base);
        const mod = this.modules.get(libName(this.str(name)));
        return mod ? ok(mod.base) : fail(126);
      },
    ],
    GetModuleHandleW: [
      1,
      function (name) {
        if (!name) return ok(this.modules.get('').base);
        const mod = this.modules.get(libName(this.wstr(name)));
        return mod ? ok(mod.base) : fail(126);
      },
    ],
    GetModuleFileNameA: [
      3,
      function (h, buf, size) {
        const mod = modAt(h);
        return mod ? ok(this.putStr(buf, mod.path, size)) : fail(126);
      },
    ],
    GetModuleFileNameW: [
      3,
      function (h, buf, size) {
        const mod = modAt(h);
        return mod ? ok(this.putWStr(buf, mod.path, size)) : fail(126);
      },
    ],
    GetProcAddress: [
      2,
      function (h, name) {
        const mod = modAt(h);
        if (!mod) return fail(126);
        const n = name < 0x10000 ? `#${name}` : this.str(name);
        if (mod.real) {
          const a = this.exportAddress(mod, n);
          return a ? ok(a) : fail(127);
        }
        const api = this.apis.get(`${mod.name}!${n}`);
        if (!api || !api.fn) {
          if (this.onMissingProc) this.onMissingProc(mod.name, n);
          return fail(127);
        }
        return ok(this.procAddress(mod.name, n));
      },
    ],
    DisableThreadLibraryCalls: [1, () => 1],
    FreeLibrary: [1, () => 1],

    // ---- resources, by library
    FindResourceA: [
      3,
      function (h, name, type) {
        const res = this.resFor(h);
        const e = res ? res.find(resKey(type), resKey(name)) : 0;
        return e ? ok(e) : fail(1814);
      },
    ],
    FindResourceExA: [
      4,
      function (h, type, name) {
        const res = this.resFor(h);
        const e = res ? res.find(resKey(type), resKey(name)) : 0;
        return e ? ok(e) : fail(1814);
      },
    ],
    LoadResource: [2, (h, e) => (e ? resData(e).at : 0)],
    SizeofResource: [2, (h, e) => (e ? resData(e).size : 0)],

    // ---- heaps
    GetProcessHeap: [0, () => 0x150000],
    HeapCreate: [
      3,
      function () {
        return this.newHandle({ kind: 'heap' });
      },
    ],
    HeapDestroy: [1, () => 1],
    HeapAlloc: [
      3,
      function (h, flags, n) {
        return this.heap.alloc(Math.max(n, 1));
      },
    ],
    HeapReAlloc: [
      4,
      function (h, flags, p, n) {
        return this.heap.realloc(p, Math.max(n, 1));
      },
    ],
    HeapFree: [
      3,
      function (h, flags, p) {
        if (p) this.heap.free(p);
        return 1;
      },
    ],
    HeapSize: [
      3,
      function (h, flags, p) {
        return this.heap.sizeOf(p) ?? -1;
      },
    ],
    HeapValidate: [3, () => 1],
    GlobalSize: [
      1,
      function (p) {
        return this.heap.sizeOf(p) ?? 0;
      },
    ],
    LocalSize: [
      1,
      function (p) {
        return this.heap.sizeOf(p) ?? 0;
      },
    ],
    LocalReAlloc: [
      3,
      function (p, n) {
        return this.heap.realloc(p, Math.max(n, 1));
      },
    ],
    LocalLock: [1, (p) => p],
    LocalUnlock: [1, () => 1],
    GlobalFlags: [1, () => 0],
    VirtualProtect: [
      4,
      function (p, n, prot, old) {
        if (old) m.w32(old, 0x40);
        return 1;
      },
    ],
    IsBadReadPtr: [2, (p, n) => (p && p + n <= m.size ? 0 : 1)],
    IsBadWritePtr: [2, (p, n) => (p && p + n <= m.size ? 0 : 1)],
    IsBadCodePtr: [1, (p) => (p && p < m.size ? 0 : 1)],
    IsBadStringPtrA: [2, (p) => (p && p < m.size ? 0 : 1)],
    FlushInstructionCache: [3, () => 1],

    // ---- thread storage and locks; there is one thread
    TlsAlloc: [
      0,
      function () {
        const i = tlsFree.pop() ?? (nextTls < 64 ? nextTls++ : -1);
        if (i >= 0) m.w32(this.tlsArray + 4 * i, 0);
        return i;
      },
    ],
    TlsFree: [
      1,
      function (i) {
        m.w32(this.tlsArray + 4 * i, 0);
        tlsFree.push(i);
        return 1;
      },
    ],
    TlsGetValue: [
      1,
      function (i) {
        setErr(0);
        return i < 64 ? m.r32(this.tlsArray + 4 * i) : 0;
      },
    ],
    InitializeCriticalSection: [
      1,
      (p) => {
        m.fill(p, 24, 0);
        m.w32(p + 4, -1);
      },
    ],
    DeleteCriticalSection: [1, () => 0],
    EnterCriticalSection: [1, () => 0],
    LeaveCriticalSection: [1, () => 0],
    InterlockedExchange: [
      2,
      (p, v) => {
        const old = m.r32(p);
        m.w32(p, v);
        return old;
      },
    ],
    SetLastError: [1, (e) => setErr(e)],
    GetCurrentProcess: [0, () => -1],
    GetCurrentThread: [0, () => -2],
    SetHandleCount: [1, (n) => n],
    SetStdHandle: [2, () => 1],
    TerminateProcess: [
      2,
      function (h, code) {
        this.exitCode = code;
        throw Object.assign(new Error('program ended'), { kind: 'exit' });
      },
    ],
    DuplicateHandle: [
      7,
      function (sp, h, tp, out) {
        const o = this.obj(h);
        if (out) m.w32(out, o ? this.shareHandle(o) : h);
        return 1;
      },
    ],
    ReleaseMutex: [1, () => 1],
    CreateSemaphoreA: [
      4,
      function () {
        return this.newHandle({ kind: 'semaphore' });
      },
    ],
    ReleaseSemaphore: [3, () => 1],
    ResumeThread: [1, () => 0],
    WaitForMultipleObjects: [4, () => 0],

    // ---- environment
    GetEnvironmentStrings: [
      0,
      function () {
        if (!envBlock.a) {
          const s = [...env].map(([k, v]) => `${k}=${v}`).join('\0') + '\0';
          envBlock.a = this.dataAlloc(s.length + 1);
          aput(envBlock.a, s);
        }
        return envBlock.a;
      },
    ],
    GetEnvironmentStringsW: [
      0,
      function () {
        if (!envBlock.w) {
          const s = [...env].map(([k, v]) => `${k}=${v}`).join('\0') + '\0';
          envBlock.w = this.dataAlloc(2 * s.length + 2);
          wput(envBlock.w, s);
        }
        return envBlock.w;
      },
    ],
    FreeEnvironmentStringsA: [1, () => 1],
    FreeEnvironmentStringsW: [1, () => 1],
    GetEnvironmentVariableA: [
      3,
      function (name, buf, size) {
        const want = this.str(name).toUpperCase();
        const hit = [...env].find(([k]) => k.toUpperCase() === want);
        if (!hit) return fail(203);
        if (hit[1].length + 1 > size) return hit[1].length + 1;
        return this.putStr(buf, hit[1], size);
      },
    ],
    SetEnvironmentVariableA: [
      2,
      function (name, v) {
        if (v) env.set(this.str(name), this.str(v));
        else env.delete(this.str(name));
        return 1;
      },
    ],
    GetCommandLineW: [
      0,
      function () {
        if (!this.commandLineW) {
          const s = this.str(this.commandLine);
          this.commandLineW = this.dataAlloc(2 * s.length + 2);
          wput(this.commandLineW, s);
        }
        return this.commandLineW;
      },
    ],
    GetStartupInfoW: [1, (p) => m.fill(p, 68, 0)],
    GetSystemDirectoryA: [
      2,
      function (buf, size) {
        return this.putStr(buf, 'C:\\WINDOWS\\SYSTEM32', size);
      },
    ],
    GetWindowsDirectoryA: [
      2,
      function (buf, size) {
        return this.putStr(buf, 'C:\\WINDOWS', size);
      },
    ],
    GetComputerNameA: [
      2,
      function (buf, psize) {
        m.w32(psize, this.putStr(buf, 'BMWEB', m.r32(psize)));
        return 1;
      },
    ],
    // Windows 2000: the newest the libraries know that asks nothing extra of them
    GetVersion: [0, () => 0x08930005],
    GetVersionExA: [
      1,
      (p) => {
        m.w32(p + 4, 5);
        m.w32(p + 8, 0);
        m.w32(p + 12, 2195);
        m.w32(p + 16, 2);
        m.w8(p + 20, 0);
        return 1;
      },
    ],
    GetVersionExW: [
      1,
      (p) => {
        m.w32(p + 4, 5);
        m.w32(p + 8, 0);
        m.w32(p + 12, 2195);
        m.w32(p + 16, 2);
        m.w16(p + 20, 0);
        return 1;
      },
    ],

    // ---- locale and strings
    GetOEMCP: [0, () => 437],
    IsValidCodePage: [1, (cp) => (cp === 1252 || cp === 437 ? 1 : 0)],
    IsDBCSLeadByte: [1, () => 0],
    IsDBCSLeadByteEx: [2, () => 0],
    GetUserDefaultLCID: [0, () => 0x409],
    GetSystemDefaultLCID: [0, () => 0x409],
    GetUserDefaultLangID: [0, () => 0x409],
    GetSystemDefaultLangID: [0, () => 0x409],
    IsValidLocale: [2, () => 1],
    ConvertDefaultLocale: [
      1,
      (l) => (l && l !== 0x400 && l !== 0x800 ? l : 0x409),
    ],
    GetLocaleInfoW: [
      4,
      function (lcid, type, buf, size) {
        const t = type & 0xffff;
        // a number asked for as a number
        if (type & 0x20000000) {
          const v = Number(WIN_LOCALE[t] ?? 0) | 0;
          if (!size) return 2;
          m.w32(buf, v);
          return 2;
        }
        const s = String(WIN_LOCALE[t] ?? '');
        if (!size) return s.length + 1;
        if (s.length + 1 > size) return fail(122);
        return this.putWStr(buf, s, size) + 1;
      },
    ],
    GetStringTypeW: [
      4,
      (type, src, n, out) => {
        if ((n | 0) < 0) n = host.wstr(src).length + 1;
        for (let i = 0; i < n; i++) {
          const c = m.r16(src + 2 * i);
          m.w16(out + 2 * i, type === 1 ? winCtype1W(c) : 0);
        }
        return 1;
      },
    ],
    GetStringTypeExW: [
      5,
      (lcid, type, src, n, out) => {
        if ((n | 0) < 0) n = host.wstr(src).length + 1;
        for (let i = 0; i < n; i++) {
          const c = m.r16(src + 2 * i);
          m.w16(out + 2 * i, type === 1 ? winCtype1W(c) : 0);
        }
        return 1;
      },
    ],
    GetStringTypeA: [
      5,
      (lcid, type, src, n, out) => {
        if ((n | 0) < 0) n = host.str(src).length + 1;
        for (let i = 0; i < n; i++)
          m.w16(out + 2 * i, type === 1 ? winCtype1(m.r8(src + i)) : 0);
        return 1;
      },
    ],
    LCMapStringW: [
      6,
      (lcid, flags, src, n, dst, size) => {
        let s = counted(src, n, true);
        const whole = (n | 0) < 0;
        if (flags & 0x100) s = s.toLowerCase();
        else if (flags & 0x200) s = s.toUpperCase();
        const need = s.length + (whole ? 1 : 0);
        if (!size) return need;
        if (need > size) return fail(122);
        for (let i = 0; i < s.length; i++) m.w16(dst + 2 * i, s.charCodeAt(i));
        if (whole) m.w16(dst + 2 * s.length, 0);
        return need;
      },
    ],
    LCMapStringA: [
      6,
      (lcid, flags, src, n, dst, size) => {
        const whole = (n | 0) < 0;
        const b = [];
        const len = whole ? host.str(src).length : n;
        for (let i = 0; i < len; i++) {
          const ch = String.fromCharCode(cp1252ToChar(m.r8(src + i)));
          const to =
            flags & 0x100
              ? ch.toLowerCase()
              : flags & 0x200
                ? ch.toUpperCase()
                : ch;
          const back = to.length === 1 ? charToCp1252(to.charCodeAt(0)) : -1;
          b.push(back < 0 ? m.r8(src + i) : back);
        }
        if (whole) b.push(0);
        if (!size) return b.length;
        if (b.length > size) return fail(122);
        m.write(dst, b);
        return b.length;
      },
    ],
    CompareStringW: [
      6,
      (lcid, flags, a, na, b, nb) =>
        2 +
        Math.sign(
          winCompare(counted(a, na, true), counted(b, nb, true), !!(flags & 1))
        ),
    ],
    lstrlenA: [1, (p) => (p ? host.str(p, 0x100000).length : 0)],
    lstrlenW: [1, (p) => (p ? host.wstr(p, 0x100000).length : 0)],
    lstrcpyA: [
      2,
      (d, s) => {
        aput(d, host.str(s, 0x100000));
        return d;
      },
    ],
    lstrcpyW: [
      2,
      (d, s) => {
        wput(d, host.wstr(s, 0x100000));
        return d;
      },
    ],
    lstrcpynA: [
      3,
      (d, s, n) => {
        if (n > 0) host.putStr(d, host.str(s, n), n);
        return d;
      },
    ],
    lstrcpynW: [
      3,
      (d, s, n) => {
        if (n > 0) host.putWStr(d, host.wstr(s, n), n);
        return d;
      },
    ],
    lstrcatA: [
      2,
      (d, s) => {
        aput(d + host.str(d, 0x100000).length, host.str(s, 0x100000));
        return d;
      },
    ],
    lstrcatW: [
      2,
      (d, s) => {
        wput(d + 2 * host.wstr(d, 0x100000).length, host.wstr(s, 0x100000));
        return d;
      },
    ],
    lstrcmpiA: [
      2,
      (a, b) =>
        Math.sign(winCompare(host.str(a) || '', host.str(b) || '', true)),
    ],
    lstrcmpW: [
      2,
      (a, b) =>
        Math.sign(winCompare(host.wstr(a) || '', host.wstr(b) || '', false)),
    ],
    lstrcmpiW: [
      2,
      (a, b) =>
        Math.sign(winCompare(host.wstr(a) || '', host.wstr(b) || '', true)),
    ],
    FormatMessageW: [7, () => 0],

    // ---- atoms
    AddAtomA: [1, (p) => host.atoms.add(p < 0x10000 ? `#${p}` : host.str(p))],
    FindAtomA: [1, (p) => host.atoms.find(p < 0x10000 ? `#${p}` : host.str(p))],
    DeleteAtom: [
      1,
      (a) => {
        host.atoms.remove(a);
        return 0;
      },
    ],
    GetAtomNameA: [
      3,
      (a, buf, size) => {
        const n = host.atoms.name(a);
        return n === null ? 0 : host.putStr(buf, n, size);
      },
    ],
    GlobalGetAtomNameA: [
      3,
      (a, buf, size) => {
        const n = host.atoms.name(a);
        return n === null ? 0 : host.putStr(buf, n, size);
      },
    ],

    // ---- time
    GetTimeZoneInformation: [
      1,
      (p) => {
        m.fill(p, 172, 0);
        m.w32(p, new Date().getTimezoneOffset());
        return 0;
      },
    ],
    QueryPerformanceCounter: [
      1,
      (p) => {
        const t = BigInt(Math.floor(host.ticks() * 1000));
        m.w32(p, Number(t & 0xffffffffn) | 0);
        m.w32(p + 4, Number(t >> 32n) | 0);
        return 1;
      },
    ],
    QueryPerformanceFrequency: [
      1,
      (p) => {
        m.w32(p, 1000000);
        m.w32(p + 4, 0);
        return 1;
      },
    ],
    GetSystemTimeAsFileTime: [
      1,
      (p) => {
        const t = winFileTime(Date.now());
        m.w32(p, Number(t & 0xffffffffn) | 0);
        m.w32(p + 4, Number(t >> 32n) | 0);
      },
    ],
  });
  /** printf-style text for wsprintf: `arg(i)` gives the i-th 32-bit argument. */
  const sprintf = (fmt, arg, wide) => {
    let i = 0;
    return fmt.replace(
      /%([-#0]*)(\d+)?(?:\.(\d+))?(l|h|w)?([cCdiusSxXp%])/g,
      (all, flags, width, prec, size, kind) => {
        if (kind === '%') return '%';
        const v = arg(i++);
        let t;
        if (kind === 'c' || kind === 'C') t = String.fromCharCode(v & 0xffff);
        else if (kind === 's' || kind === 'S') {
          const w = size === 'l' || size === 'w' || (kind === 'S') !== wide;
          t = (w ? host.wstr(v) : host.str(v)) ?? '(null)';
          if (prec !== undefined) t = t.slice(0, Number(prec));
        } else {
          if (kind === 'd' || kind === 'i') t = String(v | 0);
          else if (kind === 'u') t = String(v >>> 0);
          else t = (v >>> 0).toString(16);
          if (kind === 'X') t = t.toUpperCase();
          if (prec !== undefined) t = t.padStart(Number(prec), '0');
        }
        const w = Number(width || 0);
        if (flags.includes('-')) return t.padEnd(w);
        return t.padStart(w, flags.includes('0') ? '0' : ' ');
      }
    );
  };
  host.sprintf = sprintf;

  host.define('user32.dll', {
    wsprintfA: [
      2,
      function (buf, fmt) {
        // the values follow the two named arguments on the caller's stack
        const at = this.cpu.r[4] + 8;
        const t = sprintf(this.str(fmt), (i) => m.r32(at + 4 * i), false);
        aput(buf, t);
        return t.length;
      },
      { cdecl: true },
    ],
    wsprintfW: [
      2,
      function (buf, fmt) {
        const at = this.cpu.r[4] + 8;
        const t = sprintf(this.wstr(fmt), (i) => m.r32(at + 4 * i), true);
        wput(buf, t);
        return t.length;
      },
      { cdecl: true },
    ],
    wvsprintfA: [
      3,
      function (buf, fmt, va) {
        const t = sprintf(this.str(fmt), (i) => m.r32(va + 4 * i), false);
        aput(buf, t);
        return t.length;
      },
    ],
  });
  // ---- files and paths
  const files = host.files;
  const searchDirs = () => {
    const exe = host.modules.get('').path;
    return [
      exe.slice(0, exe.lastIndexOf('\\')),
      files.cwd,
      'C:\\WINDOWS\\SYSTEM32',
      'C:\\WINDOWS',
      ...String(env.get('PATH') || '').split(';'),
    ];
  };
  /** Full path of a file found the way SearchPath looks, or null. */
  host.searchPath = (name, ext, dirs) => {
    let n = name;
    if (ext && !/\.[^\\.]*$/.test(n)) n += ext;
    if (/[\\/:]/.test(n)) {
      const node = files.get(n);
      return node && !node.dir ? node.name : null;
    }
    for (const d of dirs || searchDirs()) {
      if (!d) continue;
      const node = files.get(`${d}\\${n}`);
      if (node && !node.dir) return node.name;
    }
    return null;
  };
  const fileOf = (h) => {
    const o = host.obj(h);
    return o && o.kind === 'file' ? o : null;
  };
  const put64 = (p, v) => {
    m.w32(p, Number(v & 0xffffffffn) | 0);
    m.w32(p + 4, Number((v >> 32n) & 0xffffffffn) | 0);
  };
  /** Open for the 16-bit style calls: 0 read, 1 write, 2 both. */
  const lopen = (path, mode, create) => {
    const full = files.full(path);
    const node = files.get(full);
    if (create ? !files.parentExists(full) : !node || node.dir) return -1;
    const data = create ? new Uint8Array(0) : node.data;
    const f = {
      kind: 'file',
      path: full,
      data: data.slice(),
      size: data.length,
      pos: 0,
      write: create || (mode & 3) !== 0,
      dirty: !!create,
    };
    if (create) files.writeFile(full, new Uint8Array(0));
    return host.newHandle(f);
  };
  host.define('kernel32.dll', {
    SearchPathA: [
      6,
      function (path, name, ext, size, buf, part) {
        const dirs = path ? this.str(path).split(';') : null;
        const hit = host.searchPath(
          this.str(name),
          ext ? this.str(ext) : '',
          dirs
        );
        if (!hit) return fail(2);
        if (hit.length + 1 > size) return hit.length + 1;
        this.putStr(buf, hit, size);
        if (part) m.w32(part, buf + hit.lastIndexOf('\\') + 1);
        return ok(hit.length);
      },
    ],
    GetFullPathNameA: [
      4,
      function (name, size, buf, part) {
        const full = files.full(this.str(name));
        if (full.length + 1 > size) return full.length + 1;
        this.putStr(buf, full, size);
        if (part) m.w32(part, buf + full.lastIndexOf('\\') + 1);
        return full.length;
      },
    ],
    GetShortPathNameA: [
      3,
      function (name, buf, size) {
        const s = this.str(name);
        if (!files.get(s)) return fail(2);
        if (s.length + 1 > size) return s.length + 1;
        return this.putStr(buf, s, size);
      },
    ],
    GetLongPathNameA: [
      3,
      function (name, buf, size) {
        const s = this.str(name);
        if (!files.get(s)) return fail(2);
        if (s.length + 1 > size) return s.length + 1;
        return this.putStr(buf, s, size);
      },
    ],
    GetDriveTypeA: [
      1,
      function (root) {
        const s = root ? this.str(root) : 'C:\\';
        return /^c:/i.test(s) ? 3 : 1;
      },
    ],
    GetDriveTypeW: [
      1,
      function (root) {
        const s = root ? this.wstr(root) : 'C:\\';
        return /^c:/i.test(s) ? 3 : 1;
      },
    ],
    GetLogicalDrives: [0, () => 4],
    GetVolumeInformationA: [
      8,
      function (root, name, nameSize, serial, maxLen, flags, fs, fsSize) {
        if (name) this.putStr(name, 'BMWEB', nameSize);
        if (serial) m.w32(serial, 0x424d5745);
        if (maxLen) m.w32(maxLen, 255);
        if (flags) m.w32(flags, 3);
        if (fs) this.putStr(fs, 'NTFS', fsSize);
        return 1;
      },
    ],
    GetTempFileNameA: [
      4,
      function (dir, prefix, unique, buf) {
        const n = unique || (host.tempCount = (host.tempCount || 0x1000) + 1);
        const path = `${this.str(dir).replace(/\\$/, '')}\\${(this.str(prefix) || '').slice(0, 3)}${n.toString(16).toUpperCase()}.TMP`;
        aput(buf, path);
        if (!unique) files.writeFile(path, new Uint8Array(0));
        return n;
      },
    ],
    MoveFileA: [
      2,
      function (from, to) {
        const a = files.get(this.str(from));
        if (!a || a.dir) return fail(2);
        if (files.get(this.str(to))) return fail(183);
        if (!files.writeFile(this.str(to), a.data)) return fail(3);
        files.remove(this.str(from), false);
        return ok(1);
      },
    ],
    GetFileTime: [
      4,
      function (h, created, accessed, written) {
        const f = fileOf(h);
        if (!f) return fail(6);
        const node = files.get(f.path);
        const t = winFileTime(node ? node.time : Date.now());
        for (const p of [created, accessed, written]) if (p) put64(p, t);
        return 1;
      },
    ],
    SetFileTime: [4, () => 1],
    FileTimeToSystemTime: [
      2,
      (ft, st) => {
        const t =
          (BigInt(m.r32(ft + 4) >>> 0) << 32n) | BigInt(m.r32(ft) >>> 0);
        const d = new Date(Number(t / 10000n) - 11644473600000);
        const v = winSystemTime(d, true);
        [v.year, v.month, v.dow, v.day, v.hour, v.min, v.sec, v.ms].forEach(
          (x, i) => m.w16(st + 2 * i, x)
        );
        return 1;
      },
    ],
    SystemTimeToFileTime: [
      2,
      (st, ft) => {
        const ms = Date.UTC(
          m.r16(st),
          m.r16(st + 2) - 1,
          m.r16(st + 6),
          m.r16(st + 8),
          m.r16(st + 10),
          m.r16(st + 12),
          m.r16(st + 14)
        );
        put64(ft, winFileTime(ms));
        return 1;
      },
    ],
    LocalFileTimeToFileTime: [
      2,
      (a, b) => {
        m.w32(b, m.r32(a));
        m.w32(b + 4, m.r32(a + 4));
        return 1;
      },
    ],
    FlushFileBuffers: [
      1,
      function (h) {
        const f = fileOf(h);
        if (f) this.flushFile(f);
        return 1;
      },
    ],
    LockFile: [5, () => 1],
    UnlockFile: [5, () => 1],
    GetPrivateProfileIntA: [
      4,
      function (section, key, def, file) {
        const v = files.iniGet(
          this.profilePath(this.str(file)),
          this.str(section),
          this.str(key)
        );
        const n = v === null || v === undefined ? NaN : parseInt(v, 10);
        return Number.isNaN(n) ? def : n;
      },
    ],
    _lopen: [
      2,
      function (name, mode) {
        return lopen(this.str(name), mode, false);
      },
    ],
    _lcreat: [
      2,
      function (name) {
        return lopen(this.str(name), 2, true);
      },
    ],
    _lclose: [
      1,
      function (h) {
        const f = fileOf(h);
        if (!f) return -1;
        this.flushFile(f);
        this.closeHandle(h);
        return 0;
      },
    ],
    _lread: [
      3,
      (h, buf, n) => {
        const f = fileOf(h);
        if (!f) return -1;
        const k = Math.max(0, Math.min(n, f.size - f.pos));
        if (k) m.write(buf, f.data.subarray(f.pos, f.pos + k));
        f.pos += k;
        return k;
      },
    ],
    _lwrite: [
      3,
      (h, buf, n) => {
        const f = fileOf(h);
        if (!f) return -1;
        const end = f.pos + n;
        if (end > f.data.length) {
          const grown = new Uint8Array(Math.max(end, f.data.length * 2, 256));
          grown.set(f.data.subarray(0, f.size));
          f.data = grown;
        }
        f.data.set(m.read(buf, n), f.pos);
        f.pos = end;
        f.size = n ? Math.max(f.size, end) : end;
        f.dirty = true;
        return n;
      },
    ],
    _llseek: [
      3,
      (h, by, how) => {
        const f = fileOf(h);
        if (!f) return -1;
        const pos = (how === 0 ? 0 : how === 1 ? f.pos : f.size) + (by | 0);
        if (pos < 0) return -1;
        f.pos = pos;
        return pos;
      },
    ],
    CreateFileW: [
      7,
      function (name, ...rest) {
        const s = this.wstr(name);
        const p = this.heap.alloc(s.length + 1);
        aput(p, s);
        const api = this.apis.get('kernel32.dll!CreateFileA');
        const r = api.fn.call(this, p, ...rest);
        this.heap.free(p);
        return r;
      },
    ],
    GetFileAttributesW: [
      1,
      function (name) {
        const n = files.get(this.wstr(name));
        return n ? (n.dir ? 0x10 : n.attrs || 0x20) : fail(2, -1);
      },
    ],
  });

  const stringRes = (inst, id) => {
    const res = host.resFor(inst);
    return res ? res.string(id) : null;
  };
  host.define('user32.dll', {
    LoadStringA: [
      4,
      function (inst, id, buf, n) {
        const s = stringRes(inst, id);
        if (s === null) {
          if (n > 0) m.w8(buf, 0);
          return 0;
        }
        let out = '';
        for (const ch of s) {
          const b = charToCp1252(ch.charCodeAt(0));
          out += String.fromCharCode(b < 0 ? 0x3f : b);
        }
        return this.putStr(buf, out, n);
      },
    ],
    LoadStringW: [
      4,
      function (inst, id, buf, n) {
        const s = stringRes(inst, id);
        if (s === null) {
          if (n > 0) m.w16(buf, 0);
          return 0;
        }
        return this.putWStr(buf, s, n);
      },
    ],
  });

  // ---- file mappings: a view is a copy; writes to it are not carried back
  host.define('kernel32.dll', {
    CreateFileMappingA: [
      6,
      function (h, sa, protect, sizeHi, sizeLo) {
        const f = (h | 0) === -1 ? null : fileOf(h);
        if ((h | 0) !== -1 && !f) return fail(6);
        return ok(
          this.newHandle({
            kind: 'mapping',
            file: f,
            size: f ? f.size : sizeLo,
          })
        );
      },
    ],
    MapViewOfFile: [
      5,
      function (h, access, offHi, offLo, n) {
        const mp = this.obj(h, 'mapping');
        if (!mp) return fail(6);
        const len = n || Math.max(0, mp.size - offLo);
        const p = this.heap.alloc(Math.max(len, 1));
        if (mp.file)
          m.write(
            p,
            mp.file.data.subarray(offLo, Math.min(offLo + len, mp.file.size))
          );
        return ok(p);
      },
    ],
    UnmapViewOfFile: [
      1,
      function (p) {
        this.heap.free(p);
        return 1;
      },
    ],
  });

  host.define('advapi32.dll', {
    InitializeSecurityDescriptor: [2, () => 1],
    SetSecurityDescriptorDacl: [4, () => 1],
    RegisterEventSourceA: [2, () => 0],
    DeregisterEventSource: [1, () => 1],
    ReportEventA: [9, () => 1],
    OpenProcessToken: [3, () => 0],
    LookupPrivilegeValueA: [3, () => 0],
    AdjustTokenPrivileges: [6, () => 0],
    GetUserNameA: [
      2,
      (buf, psize) => {
        m.w32(psize, host.putStr(buf, 'BMWeb', m.r32(psize)) + 1);
        return 1;
      },
    ],
  });

  // ---- version information, read from a mapped file's own resources
  const verRes = (path) => {
    const want = libName(path);
    for (const mod of mods()) {
      if (libName(mod.path || mod.name || '') !== want) continue;
      const res = host.resFor(mod.base);
      const e = res ? res.find(16, 1) : 0;
      return e ? resData(e) : null;
    }
    return null;
  };
  const verNode = (at) => {
    const len = m.r16(at);
    let p = at + 6;
    let key = '';
    for (let c; (c = m.r16(p)); p += 2) key += String.fromCharCode(c);
    const value = (p + 2 + 3) & ~3;
    const valueLen = m.r16(at + 2);
    const text = m.r16(at + 4) === 1;
    return {
      key,
      value,
      valueLen,
      text,
      end: at + len,
      kids: (value + (text ? valueLen * 2 : valueLen) + 3) & ~3,
    };
  };
  const verInfo = (wide) =>
    function (path, handle, size, buf) {
      const r = verRes(wide ? this.wstr(path) : this.str(path));
      if (!r) return fail(1813);
      const n = Math.min(r.size, size);
      for (let i = 0; i < n; i++) m.w8(buf + i, m.r8(r.at + i));
      return 1;
    };
  const verSize = (wide) =>
    function (path, handle) {
      const r = verRes(wide ? this.wstr(path) : this.str(path));
      if (handle) m.w32(handle, 0);
      return r ? ok(r.size) : fail(1813);
    };
  const verQuery = (wide) =>
    function (block, sub, pbuf, plen) {
      const parts = (wide ? this.wstr(sub) : this.str(sub))
        .split('\\')
        .filter(Boolean);
      let node = verNode(block);
      for (const part of parts) {
        let found = null;
        for (let at = node.kids; at + 6 <= node.end;) {
          const kid = verNode(at);
          if (kid.end <= at) break;
          if (kid.key.toLowerCase() === part.toLowerCase()) {
            found = kid;
            break;
          }
          at = (kid.end + 3) & ~3;
        }
        if (!found) {
          m.w32(pbuf, 0);
          if (plen) m.w32(plen, 0);
          return 0;
        }
        node = found;
      }
      let at = node.value;
      let len = node.valueLen;
      if (node.text && !wide) {
        const s = this.wstr(node.value);
        at = this.heap.alloc(s.length + 1);
        aput(at, s);
        len = s.length + 1;
      }
      m.w32(pbuf, at);
      if (plen) m.w32(plen, len);
      return 1;
    };
  host.define('version.dll', {
    GetFileVersionInfoSizeA: [2, verSize(false)],
    GetFileVersionInfoSizeW: [2, verSize(true)],
    GetFileVersionInfoA: [4, verInfo(false)],
    GetFileVersionInfoW: [4, verInfo(true)],
    VerQueryValueA: [4, verQuery(false)],
    VerQueryValueW: [4, verQuery(true)],
  });

  // ---- the thread's stack is one allocation, as the runtime measures it
  const queryPlain = host.apis.get('kernel32.dll!VirtualQuery').fn;
  host.define('kernel32.dll', {
    VirtualQuery: [
      3,
      function (p, mbi, len) {
        const teb = this.cpu.fsBase;
        const hi = m.r32(teb + 4) >>> 0;
        const lo = m.r32(teb + 8) >>> 0;
        p >>>= 0;
        if (len < 28 || p < lo || p >= hi)
          return queryPlain.call(this, p, mbi, len);
        const page = p & ~0xfff;
        m.w32(mbi, page);
        m.w32(mbi + 4, lo);
        m.w32(mbi + 8, 4);
        m.w32(mbi + 12, ((hi + 0xfff) & ~0xfff) - page);
        m.w32(mbi + 16, 0x1000);
        m.w32(mbi + 20, 4);
        m.w32(mbi + 24, 0x20000);
        return 28;
      },
    ],
  });
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { win32Runtime, winCtype1W };
