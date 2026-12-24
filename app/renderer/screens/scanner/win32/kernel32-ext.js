/**
 * @file kernel32 calls MSVC programs use beyond the base set: C runtime
 * start-up, heaps, wide strings, locale, files and times.
 */

/**
 * Install the stand-ins.
 * @param {Win32Host} host
 */
function win32Kernel32Ext(host) {
  const m = host.mem;
  const k32 = (name) => host.apis.get(`kernel32.dll!${name}`);
  const callA = (name, ...a) => k32(name).fn.apply(host, a);
  const ft = (p, ms) => {
    // 100 ns units since 1601
    const v = BigInt(Math.round(ms)) * 10000n + 116444736000000000n;
    m.w32(p, Number(v & 0xffffffffn));
    m.w32(p + 4, Number(v >> 32n));
  };
  const heaps = new Map();
  let tls = 0;
  const w = (p) => (p ? host.wstr(p) : '');
  const fail = (e) => {
    host.lastError = e;
    return 0;
  };
  /** Call `fn` with a short-lived ANSI copy of a wide string. */
  const withA = (p, fn) => {
    const s = w(p);
    const t = host.heap.alloc(s.length + 1);
    host.putStr(t, s, s.length + 1);
    const r = fn(t);
    host.heap.free(t);
    return r;
  };
  /** As withA; a resource number passes through. */
  const withIdA = (p, fn) => (p < 0x10000 ? fn(p) : withA(p, fn));
  const findResourceW = (h, name, type) =>
    withIdA(name, (n) => withIdA(type, (t) => callA('FindResourceA', h, n, t)));
  /** Copy a path out, or answer the room it needs when `size` is too small. */
  const putPath = (buf, size, s, wide = false) => {
    if (s.length + 1 > size) return s.length + 1;
    return wide ? host.putWStr(buf, s, size) : host.putStr(buf, s, size);
  };
  host.define('kernel32.dll', {
    GetSystemTimeAsFileTime: [1, (p) => (ft(p, Date.now()), 0)],
    GetCurrentProcess: [0, () => 0xffffffff],
    GetCurrentThread: [0, () => 0xfffffffe],
    IsDebuggerPresent: [0, () => 0],
    IsProcessorFeaturePresent: [1, () => 0],
    SetUnhandledExceptionFilter: [1, () => 0],
    EncodePointer: [1, (p) => p],
    DecodePointer: [1, (p) => p],
    HeapSetInformation: [4, () => 1],
    HeapQueryInformation: [5, () => 0],
    HeapCreate: [
      3,
      () => {
        const h = host.newHandle({ kind: 'heap' });
        heaps.set(h, true);
        return h;
      },
    ],
    GetProcessHeap: [0, () => 0x5000],
    HeapAlloc: [
      3,
      (h, flags, n) => {
        const p = host.heap.alloc(Math.max(n, 1));
        if (p && flags & 8) m.fill(p, n, 0);
        return p;
      },
    ],
    HeapFree: [3, (h, f, p) => (p && host.heap.free(p), 1)],
    HeapSize: [3, (h, f, p) => host.heap.sizeOf(p)],
    HeapReAlloc: [
      4,
      (h, flags, p, n) => {
        const q = host.heap.alloc(Math.max(n, 1));
        if (!q) return 0;
        const old = p ? host.heap.sizeOf(p) : 0;
        if (p) m.write(q, m.read(p, Math.min(old, n)));
        if (flags & 8 && n > old) m.fill(q + old, n - old, 0);
        if (p) host.heap.free(p);
        return q;
      },
    ],
    TlsAlloc: [0, () => tls++],
    TlsFree: [1, () => 1],
    InterlockedExchange: [
      2,
      (p, v) => {
        const o = m.r32(p);
        m.w32(p, v);
        return o;
      },
    ],
    SetLastError: [1, (e) => ((host.lastError = e), 0)],
    SetHandleCount: [1, (n) => n],
    GetStartupInfoW: [1, (p) => (m.fill(p, 68, 0), m.w32(p, 68), 0)],
    GetEnvironmentStringsW: [
      0,
      () => {
        const p = host.heap.alloc(4);
        m.w32(p, 0);
        return p;
      },
    ],
    FreeEnvironmentStringsW: [1, () => 1],
    IsValidCodePage: [
      1,
      (cp) => (cp === 1252 || cp === 437 || cp === 65001 ? 1 : 0),
    ],
    GetConsoleCP: [0, () => 437],
    GetConsoleMode: [2, () => 0],
    QueryPerformanceFrequency: [
      1,
      (p) => (m.w32(p, 1000000), m.w32(p + 4, 0), 1),
    ],
    QueryPerformanceCounter: [
      1,
      (p) => {
        const us = Math.round(host.ticks() * 1000);
        m.w32(p, us >>> 0);
        m.w32(p + 4, Math.floor(us / 4294967296));
        return 1;
      },
    ],
    lstrlenA: [1, (p) => (p ? host.str(p).length : 0)],
    lstrlenW: [1, (p) => (p ? host.wstr(p).length : 0)],
    lstrcpyA: [2, (d, s) => (host.putStr(d, host.str(s), 0x10000), d)],
    lstrcmpiA: [
      2,
      (a, b) => {
        const x = host.str(a).toLowerCase();
        const y = host.str(b).toLowerCase();
        return x < y ? -1 : x > y ? 1 : 0;
      },
    ],
    lstrcmpW: [
      2,
      (a, b) => {
        const x = w(a);
        const y = w(b);
        return x < y ? -1 : x > y ? 1 : 0;
      },
    ],
    GetModuleHandleW: [
      1,
      function (p) {
        if (!p) return callA('GetModuleHandleA', 0);
        return withA(p, (s) => callA('GetModuleHandleA', s));
      },
    ],
    GetModuleFileNameW: [
      3,
      function (h, p, n) {
        const tmp = host.heap.alloc(520);
        const k = callA('GetModuleFileNameA', h, tmp, 260);
        host.putWStr(p, host.str(tmp), n);
        host.heap.free(tmp);
        return k;
      },
    ],
    LoadLibraryW: [
      1,
      function (p) {
        return withA(p, (s) => callA('LoadLibraryA', s));
      },
    ],
    GetSystemDefaultUILanguage: [0, () => 0x409],
    GetUserDefaultUILanguage: [0, () => 0x409],
    ConvertDefaultLocale: [1, (l) => (l === 0x400 || l === 0x800 ? 0x409 : l)],
    GetOEMCP: [0, () => 437],
    GetSystemDirectoryA: [
      2,
      (p, n) => (host.putStr(p, 'C:\\WINDOWS\\SYSTEM32', n), 19),
    ],
    GetSystemDirectoryW: [
      2,
      (p, n) => (host.putWStr(p, 'C:\\WINDOWS\\SYSTEM32', n), 19),
    ],
    GetWindowsDirectoryA: [2, (p, n) => (host.putStr(p, 'C:\\WINDOWS', n), 10)],
    GetTimeZoneInformation: [1, (p) => (m.fill(p, 172, 0), 0)],
  });

  host.define('kernel32.dll', {
    GetStringTypeW: [
      4,
      (type, src, n, out) => {
        const len =
          n === -1 || n === 0xffffffff ? host.wstr(src).length + 1 : n;
        for (let i = 0; i < len; i++) {
          const c = m.r16(src + 2 * i);
          let t = 0;
          if (type === 1) {
            const ch = String.fromCharCode(c);
            if (/[A-Z]/.test(ch)) t |= 1 | 0x100;
            if (/[a-z]/.test(ch)) t |= 2 | 0x100;
            if (/[0-9]/.test(ch)) t |= 4;
            if (/\s/.test(ch)) t |= 8;
            if (/[!-/:-@[-`{-~]/.test(ch)) t |= 0x10;
            if (c < 0x20 || c === 0x7f) t |= 0x20;
            if (c === 0x20 || c === 9) t |= 0x40;
            if (/[0-9a-fA-F]/.test(ch)) t |= 0x80;
            if (c > 0x7f && ch.toLowerCase() !== ch.toUpperCase())
              t |= 0x100 | (ch === ch.toUpperCase() ? 1 : 2);
          }
          m.w16(out + 2 * i, t);
        }
        return 1;
      },
    ],
    LCMapStringW: [
      6,
      (lcid, flags, src, n, dst, dn) => {
        let s =
          n === -1 || n === 0xffffffff
            ? host.wstr(src) + '\0'
            : String.fromCharCode(
                ...Array.from({ length: n }, (_, i) => m.r16(src + 2 * i))
              );
        // one character in, one out: a letter whose other case is longer stays
        const each = (f) =>
          Array.from(s, (c) => (f(c).length === 1 ? f(c) : c)).join('');
        if (flags & 0x100) s = each((c) => c.toLowerCase());
        if (flags & 0x200) s = each((c) => c.toUpperCase());
        if (!dn) return s.length;
        for (let i = 0; i < Math.min(s.length, dn); i++)
          m.w16(dst + 2 * i, s.charCodeAt(i));
        return Math.min(s.length, dn);
      },
    ],
    CompareStringW: [
      6,
      (lcid, flags, a, na, b, nb) => {
        const rd = (p, n) =>
          n === -1 || n === 0xffffffff
            ? host.wstr(p)
            : String.fromCharCode(
                ...Array.from({ length: n }, (_, i) => m.r16(p + 2 * i))
              );
        let x = rd(a, na);
        let y = rd(b, nb);
        if (flags & 1) [x, y] = [x.toLowerCase(), y.toLowerCase()];
        return x < y ? 1 : x > y ? 3 : 2;
      },
    ],
    GetCurrentDirectoryW: [2, (n, p) => putPath(p, n, host.files.cwd, true)],
    SetCurrentDirectoryW: [
      1,
      (p) => withA(p, (s) => callA('SetCurrentDirectoryA', s)),
    ],
    GetDriveTypeW: [1, () => 3],
    GetFileSizeEx: [
      2,
      function (h, p) {
        const size = callA('GetFileSize', h, 0);
        if (size === -1) return 0;
        m.w32(p, size);
        m.w32(p + 4, 0);
        return 1;
      },
    ],
    CreateFileW: [
      7,
      function (p, ...rest) {
        return withA(p, (s) => callA('CreateFileA', s, ...rest));
      },
    ],
    GetStartupInfoA: [1, (p) => (m.fill(p, 68, 0), m.w32(p, 68), 0)],
    SetEnvironmentVariableA: [2, () => 1],
    ExpandEnvironmentStringsA: [
      3,
      (s, d, n) => {
        const t = host.str(s);
        if (d && n) host.putStr(d, t, n);
        return t.length + 1;
      },
    ],
    GlobalSize: [1, (h) => host.heap.sizeOf(h) || 0],
    GlobalFlags: [1, () => 0],
    LocalReAlloc: [
      3,
      (p, n) => {
        const q = host.heap.alloc(Math.max(n, 1));
        if (p) {
          m.write(q, m.read(p, Math.min(host.heap.sizeOf(p), n)));
          host.heap.free(p);
        }
        return q;
      },
    ],
    GetVersionExW: [
      1,
      (p) => {
        m.w32(p + 4, 5);
        m.w32(p + 8, 1);
        m.w32(p + 12, 2600);
        m.w32(p + 16, 2);
        return 1;
      },
    ],
    GetProfileIntA: [3, (a, b, d) => d],
    GetPrivateProfileIntA: [
      4,
      function (sec, key, def, file) {
        const v = host.files.iniGet(
          host.profilePath(host.str(file)),
          host.str(sec),
          host.str(key)
        );
        return v == null ? def : parseInt(v, 10) || 0;
      },
    ],
    GetFullPathNameA: [
      4,
      (p, n, buf, part) => {
        const full = host.files.full(host.str(p));
        const k = putPath(buf, n, full);
        if (part && k === full.length)
          m.w32(part, buf + full.lastIndexOf('\\') + 1);
        return k;
      },
    ],
    GetShortPathNameA: [
      3,
      (p, d, n) => {
        return putPath(d, n, host.str(p));
      },
    ],
    FlushFileBuffers: [1, () => 1],
    GetFileTime: [
      4,
      (h, a, b, c) => {
        for (const p of [a, b, c]) if (p) ft(p, Date.now());
        return 1;
      },
    ],
    SetFileTime: [4, () => 1],
    FileTimeToSystemTime: [
      2,
      (f, st) => {
        const v = (BigInt(m.r32(f + 4) >>> 0) << 32n) | BigInt(m.r32(f) >>> 0);
        const d = new Date(Number((v - 116444736000000000n) / 10000n));
        [
          d.getUTCFullYear(),
          d.getUTCMonth() + 1,
          d.getUTCDay(),
          d.getUTCDate(),
          d.getUTCHours(),
          d.getUTCMinutes(),
          d.getUTCSeconds(),
          d.getUTCMilliseconds(),
        ].forEach((x, i) => m.w16(st + 2 * i, x));
        return 1;
      },
    ],
    SystemTimeToFileTime: [
      2,
      (st, f) => {
        const g = (i) => m.r16(st + 2 * i);
        ft(f, Date.UTC(g(0), g(1) - 1, g(3), g(4), g(5), g(6), g(7)));
        return 1;
      },
    ],
    TerminateProcess: [
      2,
      () => {
        throw Object.assign(new Error('TerminateProcess'), { kind: 'exit' });
      },
    ],
  });

  host.define('kernel32.dll', {
    CreateActCtxW: [1, () => host.newHandle({ kind: 'actctx' })],
    ActivateActCtx: [2, (h, p) => (p && m.w32(p, 1), 1)],
    DeactivateActCtx: [2, () => 1],
    ReleaseActCtx: [1, () => 0],
    GetFileAttributesExA: [
      3,
      (p, lvl, out) => {
        const n = host.files.get(host.str(p));
        if (!n) return ((host.lastError = 2), 0);
        m.fill(out, 36, 0);
        m.w32(out, n.attrs || (n.dir ? 0x10 : 0x20));
        for (const o of [4, 12, 20]) ft(out + o, n.time || Date.now());
        m.w32(out + 32, host.files.sizeOf(n));
        return 1;
      },
    ],
    GetVolumeInformationA: [
      8,
      (root, name, nn, serial, maxc, flags, fs, fsn) => {
        if (name && nn) host.putStr(name, 'BMWEB', nn);
        if (serial) m.w32(serial, 0x12345678);
        if (maxc) m.w32(maxc, 255);
        if (flags) m.w32(flags, 3);
        if (fs && fsn) host.putStr(fs, 'NTFS', fsn);
        return 1;
      },
    ],
    GetTempFileNameA: [
      4,
      (dir, pre, u, out) => {
        const start = `${host.str(dir).replace(/\\$/, '')}\\${host.str(pre).slice(0, 3)}`;
        const path = (n) => `${start}${n.toString(16).toUpperCase()}.TMP`;
        let n = u & 0xffff;
        if (!u) {
          n = Date.now() & 0xffff || 1;
          while (host.files.get(path(n))) n = (n + 1) & 0xffff || 1;
          if (!host.files.writeFile(path(n), new Uint8Array(0))) return fail(3);
        }
        host.putStr(out, path(n), 260);
        return n;
      },
    ],
    MoveFileA: [
      2,
      (a, b) => {
        const files = host.files;
        const from = host.str(a);
        const to = host.str(b);
        const d = files.readFile(from);
        if (!d) return fail(2);
        // the same file under another case is only renamed
        const same = files.get(to) === files.get(from);
        if (!same && files.get(to)) return fail(183);
        if (!files.writeFile(to, d)) return fail(3);
        if (!same) files.remove(from, false);
        return 1;
      },
    ],
    ReplaceFileA: [
      6,
      (a, b, backup) => {
        const files = host.files;
        const old = files.readFile(host.str(a));
        const d = files.readFile(host.str(b));
        if (!d) return fail(2);
        if (backup && old && !files.writeFile(host.str(backup), old))
          return fail(3);
        if (!files.writeFile(host.str(a), d)) return fail(3);
        files.remove(host.str(b), false);
        return 1;
      },
    ],
    DuplicateHandle: [7, (sp, h, tp, out) => (m.w32(out, h), 1)],
    LockFile: [5, () => 1],
    UnlockFile: [5, () => 1],
    SearchPathA: [
      6,
      (path, file, ext, n, buf, part) => {
        const f =
          host.str(file) +
          (ext && !/\.[^.\\]+$/.test(host.str(file)) ? host.str(ext) : '');
        const full = host.files.full(f);
        if (!host.files.get(full)) return 0;
        const k = putPath(buf, n, full);
        if (part && k === full.length)
          m.w32(part, buf + full.lastIndexOf('\\') + 1);
        return k;
      },
    ],
    VirtualProtect: [4, (a, n, prot, old) => (old && m.w32(old, 4), 1)],
    FindResourceW: [3, (h, n, t) => findResourceW(h, n, t)],
    FindResourceExW: [4, (h, t, n) => findResourceW(h, n, t)],
    // a text editor run on a file shows it in a window; nothing else starts
    WinExec: [
      2,
      function* (cmd) {
        const line = this.str(cmd).trim();
        const m1 = /^("([^"]+)"|(\S+))\s*(.*)$/.exec(line);
        const prog = m1 ? (m1[2] || m1[3]).replace(/^.*[\\/]/, '') : '';
        if (!/^(notepad|write|wordpad)(\.exe)?$/i.test(prog)) return 2;
        // the editor's switches (/A, /W) come before the file
        const file = m1[4]
          .replace(/^(\/\w+(\s+|$))+/, '')
          .replace(/^"(.*)"$/, '$1')
          .trim();
        const r = this.onShellExecute
          ? this.onShellExecute({ verb: 'open', file, params: '' })
          : 2;
        if (r && typeof r === 'object') {
          // centred on the program's window, as the editor would open over it
          const owner = this.wm.active ? this.wm.active.hwnd : 0;
          yield* this.textWindow({ ...r, owner });
          return 33;
        }
        return r || 2;
      },
    ],
    GlobalGetAtomNameA: [
      3,
      (a, p, n) => {
        const name = host.atoms.name(a);
        return name === null ? 0 : host.putStr(p, name, n);
      },
    ],
    GetNumberFormatA: [
      6,
      (l, f, v, fmt, out, n) => {
        const t = host.str(v);
        if (out && n) host.putStr(out, t, n);
        return t.length + 1;
      },
    ],
    GetPrivateProfileSectionNamesA: [
      3,
      (p, n, file) => {
        const secs = host.files.iniRead
          ? host.files.iniRead(host.profilePath(host.str(file)))
          : [];
        if (n < 2) return 0;
        let t = (secs || []).map((x) => x.name).join('\0') + '\0\0';
        if (t.length > n) t = t.slice(0, n - 2) + '\0\0';
        m.write(
          p,
          Uint8Array.from(t, (c) => c.charCodeAt(0))
        );
        return t.length - 2;
      },
    ],
    SetStdHandle: [2, () => 1],
    WriteConsoleW: [5, (h, p, n, out) => (out && m.w32(out, n), 1)],
  });
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { win32Kernel32Ext };
