/**
 * @file kernel32 and ntdll stand-ins: memory, files, settings files,
 * resources, locale, time, synchronisation and exceptions.
 *
 * - One thread: critical sections do nothing, waits never block on another thread.
 */

/** Windows-1252 characters for bytes 0x80..0x9f. */
const WIN_CP1252_HIGH = [
  0x20ac, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030,
  0x160, 0x2039, 0x152, 0x8d, 0x17d, 0x8f, 0x90, 0x2018, 0x2019, 0x201c, 0x201d,
  0x2022, 0x2013, 0x2014, 0x2dc, 0x2122, 0x161, 0x203a, 0x153, 0x9d, 0x17e,
  0x178,
];

/** Unicode character for a Windows-1252 byte. */
function cp1252ToChar(b) {
  return b >= 0x80 && b < 0xa0 ? WIN_CP1252_HIGH[b - 0x80] : b;
}

/** Windows-1252 byte for a Unicode character, or -1. */
function charToCp1252(c) {
  if (c < 0x80 || (c >= 0xa0 && c < 0x100)) return c;
  const i = WIN_CP1252_HIGH.indexOf(c);
  return i >= 0 ? 0x80 + i : -1;
}

/** Byte of a text character in program memory: raw bytes as they are, other characters as Windows-1252, '?' when it has none. */
function winCharByte(c) {
  if (c < 0x100) return c;
  const b = charToCp1252(c);
  return b < 0 ? 0x3f : b;
}

/** Windows-1252 byte in the other case; a letter with no single-byte counterpart stays. */
function winCaseByte(b, upper) {
  const ch = String.fromCharCode(cp1252ToChar(b));
  const to = upper ? ch.toUpperCase() : ch.toLowerCase();
  const v = to.length === 1 ? charToCp1252(to.charCodeAt(0)) : -1;
  return v < 0 ? b : v;
}

/** Change the case of `n` bytes in program memory. */
function winCaseMem(m, p, n, upper) {
  for (let i = 0; i < n; i++) m.w8(p + i, winCaseByte(m.r8(p + i), upper));
}

/**
 * Text as wsprintf builds it.
 * @param {Win32Host} host
 * @param {string} fmt
 * @param {(i: number) => number} arg - the i-th 32-bit argument
 * @param {boolean} wide - whether plain %s names UTF-16 text
 * @returns {string}
 */
function winSprintf(host, fmt, arg, wide) {
  let i = 0;
  return fmt.replace(
    /%([-#0]*)(\d+)?(?:\.(\d+))?(l|h|w)?([cCdiusSxXp%])/g,
    (all, flags, width, prec, size, kind) => {
      if (kind === '%') return '%';
      const v = arg(i++);
      let sign = '';
      let t;
      if (kind === 'c' || kind === 'C') {
        // a byte character comes sign-extended from a C char
        const w = size === 'l' || size === 'w' || (kind === 'C') !== wide;
        t = String.fromCharCode(v & (w ? 0xffff : 0xff));
      } else if (kind === 's' || kind === 'S') {
        const w = size === 'l' || size === 'w' || (kind === 'S') !== wide;
        t = (w ? host.wstr(v) : host.str(v)) ?? '(null)';
        if (prec !== undefined) t = t.slice(0, Number(prec));
      } else {
        if (kind === 'd' || kind === 'i') {
          t = String(Math.abs(v | 0));
          if ((v | 0) < 0) sign = '-';
        } else if (kind === 'u') t = String(v >>> 0);
        else t = (v >>> 0).toString(16);
        if (kind === 'X') t = t.toUpperCase();
        if (prec !== undefined) t = t.padStart(Number(prec), '0');
        if (flags.includes('#') && (kind === 'x' || kind === 'X'))
          sign = kind === 'x' ? '0x' : '0X';
      }
      const w = Number(width || 0);
      if (flags.includes('-')) return (sign + t).padEnd(w);
      if (flags.includes('0')) return sign + t.padStart(w - sign.length, '0');
      return (sign + t).padStart(w);
    }
  );
}

const WIN_ERR = {
  success: 0,
  fileNotFound: 2,
  pathNotFound: 3,
  accessDenied: 5,
  invalidHandle: 6,
  noMoreFiles: 18,
  fileExists: 80,
  insufficientBuffer: 122,
  alreadyExists: 183,
  invalidParameter: 87,
  moreData: 234,
  dirNotEmpty: 145,
  noUnicodeTranslation: 1113,
};

const WIN_INVALID = -1;
/** Access bits that let a file be written: GENERIC_WRITE, GENERIC_ALL, MAXIMUM_ALLOWED, write and append data. */
const WIN_FILE_WRITE_ACCESS = 0x40000000 | 0x10000000 | 0x02000000 | 0x6;
/** The UTF-8 code page. */
const WIN_CP_UTF8 = 65001;

/** en-US locale answers by LOCALE_* number. */
const WIN_LOCALE = (() => {
  const t = {
    0x1: '0409',
    0x2: 'English (United States)',
    0x3: 'ENU',
    0x4: 'English',
    0x5: '1',
    0x6: 'United States',
    0x7: 'USA',
    0x8: 'United States',
    0x9: '0409',
    0xa: '1',
    0xb: '437',
    0xc: ',',
    0xd: '1',
    0xe: '.',
    0xf: ',',
    0x10: '3;0',
    0x11: '2',
    0x12: '1',
    0x13: '0123456789',
    0x14: '$',
    0x15: 'USD',
    0x16: '.',
    0x17: ',',
    0x18: '3;0',
    0x19: '2',
    0x1a: '2',
    0x1b: '0',
    0x1c: '0',
    0x1d: '/',
    0x1e: ':',
    0x1f: 'M/d/yyyy',
    0x20: 'dddd, MMMM d, yyyy',
    0x21: '0',
    0x22: '0',
    0x23: '0',
    0x24: '1',
    0x25: '0',
    0x26: '0',
    0x27: '0',
    0x28: 'AM',
    0x29: 'PM',
    0x50: '',
    0x51: '-',
    0x52: '3',
    0x53: '0',
    0x54: '0',
    0x55: '0',
    0x56: '1',
    0x57: '0',
    0x1001: 'English',
    0x1002: 'United States',
    0x1003: 'h:mm:ss tt',
    0x1004: '1252',
    0x1005: '0',
    0x1006: 'MMMM yyyy',
    0x1007: 'United States',
    0x1009: '1',
    0x100b: '0',
    0x100c: '6',
    0x100d: '0',
    0x1010: '1',
    0x1014: '\u2013',
    0x1015: '\u2013',
  };
  const days = [
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
    'Saturday',
    'Sunday',
  ];
  const months = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ];
  days.forEach((d, i) => {
    t[0x2a + i] = d;
    t[0x31 + i] = d.slice(0, 3);
  });
  months.forEach((m, i) => {
    t[0x38 + i] = m;
    t[0x44 + i] = m.slice(0, 3);
  });
  t[0x100e] = '';
  return t;
})();

const WIN_DAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];
const WIN_MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** Windows date picture (d, dd, ddd, dddd, M.., y.., g, 'quoted') for a date. */
function winFormatDate(fmt, st) {
  let out = '';
  for (let i = 0; i < fmt.length;) {
    const c = fmt[i];
    if (c === "'") {
      const j = fmt.indexOf("'", i + 1);
      const end = j < 0 ? fmt.length : j;
      out += end === i + 1 ? "'" : fmt.slice(i + 1, end);
      i = end + 1;
      continue;
    }
    let n = 1;
    while (fmt[i + n] === c) n++;
    if (c === 'd')
      out +=
        n === 1
          ? st.day
          : n === 2
            ? String(st.day).padStart(2, '0')
            : n === 3
              ? WIN_DAY_NAMES[st.dow].slice(0, 3)
              : WIN_DAY_NAMES[st.dow];
    else if (c === 'M')
      out +=
        n === 1
          ? st.month
          : n === 2
            ? String(st.month).padStart(2, '0')
            : n === 3
              ? WIN_MONTH_NAMES[st.month - 1].slice(0, 3)
              : WIN_MONTH_NAMES[st.month - 1];
    else if (c === 'y')
      out += n <= 2 ? String(st.year % 100).padStart(n, '0') : String(st.year);
    else if (c === 'g') out += 'A.D.';
    else out += c.repeat(n);
    i += n;
  }
  return out;
}

/** Local time as SYSTEMTIME fields. */
function winSystemTime(d, utc) {
  return utc
    ? {
        year: d.getUTCFullYear(),
        month: d.getUTCMonth() + 1,
        dow: d.getUTCDay(),
        day: d.getUTCDate(),
        hour: d.getUTCHours(),
        min: d.getUTCMinutes(),
        sec: d.getUTCSeconds(),
        ms: d.getUTCMilliseconds(),
      }
    : {
        year: d.getFullYear(),
        month: d.getMonth() + 1,
        dow: d.getDay(),
        day: d.getDate(),
        hour: d.getHours(),
        min: d.getMinutes(),
        sec: d.getSeconds(),
        ms: d.getMilliseconds(),
      };
}

/** 100 ns ticks since 1601 for a JavaScript time. */
function winFileTime(ms) {
  return (BigInt(Math.round(ms)) + 11644473600000n) * 10000n;
}

/** Character class bits (CT_CTYPE1) for a Windows-1252 byte. */
function winCtype1(b) {
  const ch = String.fromCharCode(cp1252ToChar(b));
  let f = 0;
  const up = ch.toUpperCase();
  const lo = ch.toLowerCase();
  if (/\p{L}/u.test(ch)) {
    f |= 0x100;
    if (ch === up && ch !== lo) f |= 1;
    if (ch === lo && ch !== up) f |= 2;
  }
  if (b >= 0x30 && b <= 0x39) f |= 4;
  if (b === 0x20 || (b >= 9 && b <= 13) || b === 0xa0) f |= 8;
  if (b === 0x20 || b === 9 || b === 0xa0) f |= 0x40;
  if (b < 0x20 || b === 0x7f) f |= 0x20;
  if (/[0-9A-Fa-f]/.test(ch) && b < 0x80) f |= 0x80;
  if (
    !(f & 0x12d) &&
    b > 0x20 &&
    b !== 0x7f &&
    !(b >= 0x80 && b < 0xa0 && WIN_CP1252_HIGH[b - 0x80] === b)
  )
    f |= 0x10;
  return f;
}

/**
 * Install kernel32 and ntdll stand-ins.
 * @param {Win32Host} host
 */
function win32Kernel32(host) {
  const m = host.mem;
  const files = host.files;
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
  /** A named kernel object: an existing name gives a new handle to it and ERROR_ALREADY_EXISTS. */
  const named = (name, make, kind) => {
    if (!name) return ok(host.newHandle(make()));
    const old = host.namedObjects.get(name);
    if (old) {
      if (old.kind !== kind) return fail(6);
      return fail(0xb7, host.shareHandle(old));
    }
    const obj = make();
    obj.name = name;
    host.namedObjects.set(name, obj);
    return ok(host.newHandle(obj));
  };
  const putSt = (p, st) =>
    [st.year, st.month, st.dow, st.day, st.hour, st.min, st.sec, st.ms].forEach(
      (v, i) => m.w16(p + 2 * i, v)
    );
  const getSt = (p) => ({
    year: m.r16(p),
    month: m.r16(p + 2),
    dow: m.r16(p + 4),
    day: m.r16(p + 6),
    hour: m.r16(p + 8),
    min: m.r16(p + 10),
    sec: m.r16(p + 12),
    ms: m.r16(p + 14),
  });
  const put64 = (p, v) => {
    m.w32(p, Number(v & 0xffffffffn) | 0);
    m.w32(p + 4, Number((v >> 32n) & 0xffffffffn) | 0);
  };
  const get64 = (p) =>
    (BigInt(m.r32(p + 4) >>> 0) << 32n) | BigInt(m.r32(p) >>> 0);
  const modByName = (name) => {
    if (name === null) return host.modules.get('');
    let n = name.toLowerCase().replace(/^.*\\/, '');
    if (!n.includes('.')) n += '.dll';
    return host.modules.get(n) || null;
  };
  const fileObj = (h) => {
    const o = host.obj(h);
    return o && (o.kind === 'file' || o.kind === 'device') ? o : null;
  };
  const writeFind = (p, n) => {
    m.fill(p, 320, 0);
    m.w32(p, n.dir ? 0x10 : n.attrs || 0x20);
    const ft = winFileTime(n.time);
    put64(p + 4, ft);
    put64(p + 12, ft);
    put64(p + 20, ft);
    m.w32(p + 32, files.sizeOf(n));
    host.putStr(p + 44, n.name.slice(n.name.lastIndexOf('\\') + 1), 260);
  };
  /** Open a file by its CreateFile disposition; its bytes must be here. */
  const openFile = (full, access, disp) => {
    const node = files.get(full);
    if (node && node.dir) return fail(WIN_ERR.accessDenied, WIN_INVALID);
    if (!files.parentExists(full))
      return fail(WIN_ERR.pathNotFound, WIN_INVALID);
    let data;
    let err = 0;
    if (disp === 1) {
      if (node) return fail(WIN_ERR.fileExists, WIN_INVALID);
      data = new Uint8Array(0);
    } else if (disp === 2) {
      if (node) err = WIN_ERR.alreadyExists;
      data = new Uint8Array(0);
    } else if (disp === 3) {
      if (!node) return fail(WIN_ERR.fileNotFound, WIN_INVALID);
      data = node.data;
    } else if (disp === 4) {
      if (node) err = WIN_ERR.alreadyExists;
      data = node ? node.data : new Uint8Array(0);
    } else if (disp === 5) {
      if (!node) return fail(WIN_ERR.fileNotFound, WIN_INVALID);
      data = new Uint8Array(0);
    } else return fail(WIN_ERR.invalidParameter, WIN_INVALID);
    const f = {
      kind: 'file',
      path: full,
      data: data.slice(),
      size: data.length,
      pos: 0,
      write: !!(access & WIN_FILE_WRITE_ACCESS),
      // a file made or emptied here is on the disk at once
      dirty: disp !== 3 && !(disp === 4 && node),
    };
    if (f.dirty) files.writeFile(full, f.data.subarray(0, 0));
    setErr(err);
    return host.newHandle(f);
  };
  const atoms = host.atoms;

  host.define('kernel32.dll', {
    // ---- process and modules
    GetModuleHandleA: [
      1,
      function (name) {
        const mod = modByName(this.str(name));
        return mod ? ok(mod.base) : fail(126);
      },
    ],
    GetModuleFileNameA: [
      3,
      function (h, buf, size) {
        const mod = [...this.modules.values()].find(
          (x) => x.base === (h || this.modules.get('').base)
        );
        if (!mod) return fail(126);
        return ok(this.putStr(buf, mod.path, size));
      },
    ],
    LoadLibraryA: [
      1,
      function (name) {
        const s = this.str(name);
        const mod = modByName(s);
        if (!mod) {
          if (this.onMissingLibrary) this.onMissingLibrary(s);
          return fail(126);
        }
        return ok(mod.base);
      },
    ],
    LoadLibraryExA: [
      3,
      function (name) {
        const mod = modByName(this.str(name));
        return mod ? ok(mod.base) : fail(126);
      },
    ],
    FreeLibrary: [1, () => 1],
    GetProcAddress: [
      2,
      function (h, name) {
        const mod = [...this.modules.values()].find((x) => x.base === h);
        if (!mod) return fail(126);
        const n = name < 0x10000 ? `#${name}` : this.str(name);
        const api = this.apis.get(`${mod.name}!${n}`);
        if (!api || !api.fn) {
          if (this.onMissingProc) this.onMissingProc(mod.name, n);
          return fail(127);
        }
        return ok(this.procAddress(mod.name, n));
      },
    ],
    GetCommandLineA: [
      0,
      function () {
        return this.commandLine;
      },
    ],
    GetStartupInfoA: [
      1,
      function (p) {
        m.fill(p, 68, 0);
        m.w32(p, 68);
      },
    ],
    GetVersion: [0, () => 0x0a280105],
    GetVersionExA: [
      1,
      function (p) {
        m.fill(p + 4, 144, 0);
        m.w32(p + 4, 5);
        m.w32(p + 8, 1);
        m.w32(p + 12, 2600);
        m.w32(p + 16, 2);
        this.putStr(p + 20, 'Service Pack 3', 128);
        return 1;
      },
    ],
    GetSystemInfo: [
      1,
      function (p) {
        m.fill(p, 36, 0);
        m.w32(p + 4, 0x1000);
        m.w32(p + 8, 0x10000);
        m.w32(p + 12, 0x7ffeffff);
        m.w32(p + 16, 1);
        m.w32(p + 20, 1);
        m.w32(p + 24, 586);
        m.w32(p + 28, 0x10000);
        m.w16(p + 32, 6);
      },
    ],
    GetCurrentProcessId: [0, () => 0x100],
    GetCurrentThreadId: [0, () => 0x104],
    SetErrorMode: [
      1,
      function (mode) {
        const old = this.errorMode || 0;
        this.errorMode = mode;
        return old;
      },
    ],
    ExitProcess: [
      1,
      function (code) {
        this.exitCode = code;
        throw new X86Fault('exit', `the program exited with code ${code}`);
      },
    ],
    UnhandledExceptionFilter: [1, () => 1],
    GetLastError: [
      0,
      function () {
        return this.lastError;
      },
    ],
    FormatMessageA: [
      7,
      function (flags, src, id, lang, buf, size) {
        const text = `${this.errorText(id)}\r\n`;
        if (flags & 0x100) {
          const p = this.heap.alloc(text.length + 1);
          this.putStr(p, text, text.length + 1);
          m.w32(buf, p);
          return text.length;
        }
        return this.putStr(buf, text, size);
      },
    ],
    RaiseException: [
      4,
      function* (code, flags, n, args) {
        const info = [];
        for (let i = 0; i < Math.min(n, 15); i++)
          info.push(m.r32(args + 4 * i) >>> 0);
        return yield* this.raise(
          code,
          flags & 1,
          info,
          this.caller,
          this.caller
        );
      },
    ],
    RtlUnwind: [
      4,
      function* (target, ip, rec) {
        yield* this.unwind(target, rec);
      },
    ],

    // ---- memory
    VirtualAlloc: [
      4,
      function (at, size, type) {
        if (at && type & 0x1000 && !(type & 0x2000)) {
          for (const [b, s] of this.virtPages)
            if (at >= b && at < b + s) return ok(at);
        }
        const p = this.virtAlloc(0, size);
        return p ? ok(p) : fail(8);
      },
    ],
    VirtualFree: [
      3,
      function (p, size, type) {
        if (type & 0x8000) this.virtFree(p);
        return 1;
      },
    ],
    VirtualQuery: [
      3,
      function (p, mbi, len) {
        if (len < 28) return 0;
        const img = this.modules.get('');
        m.fill(mbi, 28, 0);
        let base = p & ~0xfff;
        let alloc = 0;
        let size = 0x1000;
        if (p >= img.base && p < img.base + img.size) {
          alloc = img.base;
          size = img.base + img.size - base;
        } else {
          for (const [b, s] of this.virtPages)
            if (p >= b && p < b + s) {
              alloc = b;
              size = b + s - base;
            }
          if (!alloc) {
            alloc = base;
          }
        }
        m.w32(mbi, base);
        m.w32(mbi + 4, alloc);
        m.w32(mbi + 8, 0x40);
        m.w32(mbi + 12, size);
        m.w32(mbi + 16, 0x1000);
        m.w32(mbi + 20, 0x40);
        m.w32(mbi + 24, alloc === img.base ? 0x1000000 : 0x20000);
        return 28;
      },
    ],
    LocalAlloc: [
      2,
      function (flags, n) {
        return this.heap.alloc(Math.max(n, 1));
      },
    ],
    LocalFree: [
      1,
      function (h) {
        if (h) this.heap.free(h);
        return 0;
      },
    ],
    GlobalAlloc: [
      2,
      function (flags, n) {
        return this.heap.alloc(Math.max(n, 1));
      },
    ],
    GlobalReAlloc: [
      3,
      function (h, n) {
        return this.heap.realloc(h, Math.max(n, 1));
      },
    ],
    GlobalFree: [
      1,
      function (h) {
        if (h) this.heap.free(h);
        return 0;
      },
    ],
    GlobalLock: [1, (h) => h],
    GlobalUnlock: [1, () => 1],
    GlobalHandle: [1, (p) => p],
    InterlockedIncrement: [
      1,
      function (p) {
        const v = (m.r32(p) + 1) | 0;
        m.w32(p, v);
        return v;
      },
    ],
    InterlockedDecrement: [
      1,
      function (p) {
        const v = (m.r32(p) - 1) | 0;
        m.w32(p, v);
        return v;
      },
    ],
    TlsGetValue: [
      1,
      function (i) {
        setErr(0);
        return m.r32(this.tlsArray + 4 * i);
      },
    ],
    TlsSetValue: [
      2,
      function (i, v) {
        m.w32(this.tlsArray + 4 * i, v);
        return 1;
      },
    ],

    // ---- resources
    FindResourceA: [
      3,
      function (h, name, type) {
        const key = (v) => (v < 0x10000 ? v : this.str(v));
        const e = this.res.find(key(type), key(name));
        return e ? ok(e) : fail(1814);
      },
    ],
    LoadResource: [
      2,
      function (h, e) {
        return e ? this.res.data(e).at : 0;
      },
    ],
    LockResource: [1, (p) => p],
    SizeofResource: [
      2,
      function (h, e) {
        return e ? this.res.data(e).size : 0;
      },
    ],
    FreeResource: [1, () => 0],

    // ---- strings and locale
    lstrlen: [
      1,
      function (p) {
        return p ? this.str(p).length : 0;
      },
    ],
    lstrcpy: [
      2,
      function (d, s) {
        const t = this.str(s);
        this.putStr(d, t, t.length + 1);
        return d;
      },
    ],
    lstrcpyn: [
      3,
      function (d, s, n) {
        this.putStr(d, this.str(s), n);
        return d;
      },
    ],
    lstrcmpA: [
      2,
      function (a, b) {
        return winCompare(this.str(a) || '', this.str(b) || '', false);
      },
    ],
    CompareStringA: [
      6,
      function (lcid, flags, a, na, b, nb) {
        const get = (p, n) =>
          n < 0
            ? this.str(p)
            : String.fromCharCode(...m.read(p, n)).replace(/\0.*$/s, '');
        return winCompare(get(a, na | 0), get(b, nb | 0), !!(flags & 1)) + 2;
      },
    ],
    GetStringTypeExA: [
      5,
      function (lcid, type, src, n, out) {
        if (type !== 1) return 0;
        const len = (n | 0) < 0 ? this.str(src).length + 1 : n;
        for (let i = 0; i < len; i++)
          m.w16(out + 2 * i, winCtype1(m.r8(src + i)));
        return 1;
      },
    ],
    MultiByteToWideChar: [
      6,
      function (cp, flags, src, n, dst, size) {
        let len = n;
        if ((n | 0) < 0) for (len = 1; m.r8(src + len - 1);) len++;
        if (cp === WIN_CP_UTF8) {
          // MB_ERR_INVALID_CHARS refuses a broken sequence
          let text;
          try {
            text = new TextDecoder('utf-8', {
              ignoreBOM: true,
              fatal: !!(flags & 8),
            }).decode(m.read(src, len));
          } catch {
            return fail(WIN_ERR.noUnicodeTranslation);
          }
          if (!size) return text.length;
          if (size < text.length) return fail(WIN_ERR.insufficientBuffer);
          for (let i = 0; i < text.length; i++)
            m.w16(dst + 2 * i, text.charCodeAt(i));
          return text.length;
        }
        if (!size) return len;
        if (size < len) return fail(WIN_ERR.insufficientBuffer);
        for (let i = 0; i < len; i++)
          m.w16(dst + 2 * i, cp1252ToChar(m.r8(src + i)));
        return len;
      },
    ],
    WideCharToMultiByte: [
      8,
      function (cp, flags, src, n, dst, size, defChar, usedDef) {
        let len = n;
        if ((n | 0) < 0) for (len = 1; m.r16(src + 2 * len - 2);) len++;
        if (cp === WIN_CP_UTF8) {
          let text = '';
          for (let i = 0; i < len; i++)
            text += String.fromCharCode(m.r16(src + 2 * i));
          const bytes = new TextEncoder().encode(text);
          if (!size) return bytes.length;
          if (size < bytes.length) return fail(WIN_ERR.insufficientBuffer);
          m.write(dst, bytes);
          return bytes.length;
        }
        if (!size) return len;
        if (size < len) return fail(WIN_ERR.insufficientBuffer);
        let used = 0;
        for (let i = 0; i < len; i++) {
          let b = charToCp1252(m.r16(src + 2 * i));
          if (b < 0) {
            b = defChar ? m.r8(defChar) : 0x3f;
            used = 1;
          }
          m.w8(dst + i, b);
        }
        if (usedDef) m.w32(usedDef, used);
        return len;
      },
    ],
    GetACP: [0, () => 1252],
    GetCPInfo: [
      2,
      function (cp, p) {
        m.fill(p, 20, 0);
        m.w32(p, 1);
        m.w8(p + 4, 0x3f);
        return 1;
      },
    ],
    GetThreadLocale: [0, () => 0x409],
    SetThreadLocale: [1, () => 1],
    GetLocaleInfoA: [
      4,
      function (lcid, type, buf, size) {
        const t = type & 0xffff;
        const v = WIN_LOCALE[t];
        if (v === undefined) return fail(WIN_ERR.invalidParameter);
        if (type & 0x20000000) {
          if (size < 4) return size ? fail(WIN_ERR.insufficientBuffer) : 4;
          m.w32(buf, parseInt(v, t === 1 || t === 9 ? 16 : 10) || 0);
          return 4;
        }
        if (!size) return v.length + 1;
        if (size < v.length + 1) return fail(WIN_ERR.insufficientBuffer);
        this.putStr(buf, v, size);
        return v.length + 1;
      },
    ],
    GetDateFormatA: [
      6,
      function (lcid, flags, stp, fmt, buf, size) {
        const st = stp ? getSt(stp) : winSystemTime(new Date());
        const picture = fmt
          ? this.str(fmt)
          : flags & 2
            ? WIN_LOCALE[0x20]
            : WIN_LOCALE[0x1f];
        const s = winFormatDate(picture, st);
        if (!size) return s.length + 1;
        if (size < s.length + 1) return fail(WIN_ERR.insufficientBuffer);
        this.putStr(buf, s, size);
        return s.length + 1;
      },
    ],
    EnumCalendarInfoA: [4, () => 1],
    MulDiv: [
      3,
      (a, b, c) => {
        a |= 0;
        b |= 0;
        c |= 0;
        if (!c) return -1;
        // the product needs 64 bits; halves round away from zero
        const p = BigInt(a) * BigInt(b);
        const d = BigInt(c);
        const neg = p < 0n !== d < 0n;
        const ap = p < 0n ? -p : p;
        const ad = d < 0n ? -d : d;
        const q = (2n * ap + ad) / (2n * ad);
        const r = Number(neg ? -q : q);
        return r > 0x7fffffff || r < -0x80000000 ? -1 : r;
      },
    ],

    // ---- time
    GetTickCount: [
      0,
      function () {
        return this.ticks() >>> 0;
      },
    ],
    GetLocalTime: [1, (p) => putSt(p, winSystemTime(new Date()))],
    GetSystemTime: [1, (p) => putSt(p, winSystemTime(new Date(), true))],
    FileTimeToLocalFileTime: [
      2,
      (src, dst) => {
        const off = BigInt(-new Date().getTimezoneOffset()) * 600000000n;
        put64(dst, get64(src) + off);
        return 1;
      },
    ],
    LocalFileTimeToFileTime: [
      2,
      (src, dst) => {
        const off = BigInt(-new Date().getTimezoneOffset()) * 600000000n;
        put64(dst, get64(src) - off);
        return 1;
      },
    ],
    FileTimeToDosDateTime: [
      3,
      (ft, date, time) => {
        const ms = Number(get64(ft) / 10000n - 11644473600000n);
        const st = winSystemTime(new Date(ms), true);
        m.w16(date, ((st.year - 1980) << 9) | (st.month << 5) | st.day);
        m.w16(time, (st.hour << 11) | (st.min << 5) | (st.sec >> 1));
        return 1;
      },
    ],
    // really waits, so timers fall due, unless onSleep(ms) has passed the time itself
    Sleep: [
      1,
      function* (ms) {
        const early = this.onSleep && this.onSleep(ms);
        if (early && early.then) {
          yield early;
          return;
        }
        if (early) return;
        if (ms) yield new Promise((r) => setTimeout(r, ms));
      },
    ],

    // ---- synchronisation
    CreateMutexA: [
      3,
      function (sa, owner, name) {
        // a new mutex asked for as owned belongs to the calling thread
        const mine = owner && this.threads ? this.threads.current : null;
        return named(
          name ? this.str(name) : '',
          () => ({ kind: 'mutex', owner: mine, count: mine ? 1 : 0 }),
          'mutex'
        );
      },
    ],
    CreateEventA: [
      4,
      function (sa, manual, initial, name) {
        return named(
          name ? this.str(name) : '',
          () => ({ kind: 'event', manual: !!manual, set: !!initial }),
          'event'
        );
      },
    ],
    SetEvent: [
      1,
      function (h) {
        const o = this.obj(h, 'event');
        if (o) o.set = true;
        return o ? 1 : fail(WIN_ERR.invalidHandle);
      },
    ],
    ResetEvent: [
      1,
      function (h) {
        const o = this.obj(h, 'event');
        if (o) o.set = false;
        return o ? 1 : fail(WIN_ERR.invalidHandle);
      },
    ],
    WaitForSingleObject: [
      2,
      function (h) {
        const o = this.obj(h);
        if (!o) return fail(WIN_ERR.invalidHandle, -1);
        if (o.kind === 'event') {
          if (!o.set) return 258;
          if (!o.manual) o.set = false;
          return 0;
        }
        if (o.kind === 'thread') return o.done ? 0 : 258;
        // one thread: a wait cannot block, but it takes a count that is there
        if (o.kind === 'semaphore' && o.count > 0) o.count--;
        return 0;
      },
    ],
    CreateThread: [
      6,
      function (sa, stack, fn, param, flags, idp) {
        if (this.onThread) return this.onThread(fn, param, flags, idp);
        throw new X86Fault('host', 'the program started a thread');
      },
    ],
    CloseHandle: [
      1,
      function (h) {
        const o = this.obj(h);
        if (!o) return fail(WIN_ERR.invalidHandle);
        if (o.kind === 'file') this.flushFile(o);
        this.closeHandle(h);
        // a named object goes with its last handle
        if (
          o.name !== undefined &&
          this.namedObjects.get(o.name) === o &&
          ![...this.handles.values()].includes(o)
        )
          this.namedObjects.delete(o.name);
        return 1;
      },
    ],
    GlobalAddAtomA: [
      1,
      function (p) {
        return atoms.add(p < 0x10000 ? `#${p}` : this.str(p));
      },
    ],
    GlobalFindAtomA: [
      1,
      function (p) {
        return atoms.find(p < 0x10000 ? `#${p}` : this.str(p));
      },
    ],
    GlobalDeleteAtom: [
      1,
      (a) => {
        atoms.remove(a);
        return 0;
      },
    ],

    // ---- files
    CreateFileA: [
      7,
      function (name, access, share, sa, disp) {
        const path = this.str(name);
        const dev = this.openDevice ? this.openDevice(path, access) : null;
        if (dev) return ok(this.newHandle(dev));
        const full = files.full(path);
        // a file fetched on first read: the program waits until it is here
        const wait = disp === 3 || disp === 4 ? files.pending(full) : null;
        const open = () => openFile(full, access, disp);
        return wait
          ? (function* () {
              yield wait;
              return open();
            })()
          : open();
      },
    ],
    ReadFile: [
      5,
      function* (h, buf, n, readp) {
        const f = fileObj(h);
        if (!f) return fail(WIN_ERR.invalidHandle);
        if (f.kind === 'device') {
          const got = yield f.read(n);
          m.write(buf, got);
          if (readp) m.w32(readp, got.length);
          return 1;
        }
        const k = Math.max(0, Math.min(n, f.size - f.pos));
        if (k) m.write(buf, f.data.subarray(f.pos, f.pos + k));
        f.pos += k;
        if (readp) m.w32(readp, k);
        return ok(1);
      },
    ],
    WriteFile: [
      5,
      function* (h, buf, n, wrotep) {
        const f = fileObj(h);
        if (!f) return fail(WIN_ERR.invalidHandle);
        const bytes = m.read(buf, n);
        if (f.kind === 'device') {
          yield f.write(bytes);
          if (wrotep) m.w32(wrotep, n);
          return 1;
        }
        // a file not opened for writing is not written
        if (!f.write) {
          if (wrotep) m.w32(wrotep, 0);
          return fail(WIN_ERR.accessDenied);
        }
        const end = f.pos + n;
        if (end > f.data.length) {
          const grown = new Uint8Array(Math.max(end, f.data.length * 2, 256));
          grown.set(f.data.subarray(0, f.size));
          f.data = grown;
        }
        f.data.set(bytes, f.pos);
        f.pos = end;
        f.size = Math.max(f.size, end);
        f.dirty = true;
        if (wrotep) m.w32(wrotep, n);
        return ok(1);
      },
    ],
    SetFilePointer: [
      4,
      function (h, lo, hip, how) {
        const f = fileObj(h);
        if (!f || f.kind !== 'file')
          return fail(WIN_ERR.invalidHandle, WIN_INVALID);
        const dist = lo | 0;
        const base = how === 0 ? 0 : how === 1 ? f.pos : f.size;
        const pos = base + dist;
        if (pos < 0) return fail(131, WIN_INVALID);
        f.pos = pos;
        if (hip) m.w32(hip, 0);
        return ok(pos);
      },
    ],
    SetEndOfFile: [
      1,
      function (h) {
        const f = fileObj(h);
        if (!f || f.kind !== 'file') return fail(WIN_ERR.invalidHandle);
        if (f.pos > f.data.length) {
          const grown = new Uint8Array(f.pos);
          grown.set(f.data.subarray(0, f.size));
          f.data = grown;
        }
        // bytes cut off read as zero if the file grows again
        if (f.pos < f.size) f.data.fill(0, f.pos, f.size);
        f.size = f.pos;
        f.dirty = true;
        return ok(1);
      },
    ],
    GetFileSize: [
      2,
      function (h, hip) {
        const f = fileObj(h);
        if (!f || f.kind !== 'file')
          return fail(WIN_ERR.invalidHandle, WIN_INVALID);
        if (hip) m.w32(hip, 0);
        return ok(f.size);
      },
    ],
    GetFileType: [
      1,
      function (h) {
        const o = this.obj(h);
        return !o ? 0 : o.kind === 'file' ? 1 : 2;
      },
    ],
    GetStdHandle: [
      1,
      function (which) {
        return this.stdHandles[(which | 0) + 12] || WIN_INVALID;
      },
    ],
    FindFirstFileA: [
      2,
      function (pattern, data) {
        const text = this.str(pattern);
        const found = files.find(text);
        // nothing found in a folder that is not there is a missing path
        if (!found.length)
          return fail(
            files.parentExists(files.full(text))
              ? WIN_ERR.fileNotFound
              : WIN_ERR.pathNotFound,
            WIN_INVALID
          );
        writeFind(data, found[0]);
        return ok(this.newHandle({ kind: 'find', found, i: 1 }));
      },
    ],
    FindNextFileA: [
      2,
      function (h, data) {
        const o = this.obj(h, 'find');
        if (!o) return fail(WIN_ERR.invalidHandle);
        if (o.i >= o.found.length) return fail(WIN_ERR.noMoreFiles);
        writeFind(data, o.found[o.i++]);
        return ok(1);
      },
    ],
    FindClose: [
      1,
      function (h) {
        return this.closeHandle(h) ? 1 : 0;
      },
    ],
    GetFileAttributesA: [
      1,
      function (p) {
        const n = files.get(this.str(p));
        return n
          ? ok(n.dir ? 0x10 : n.attrs || 0x20)
          : fail(WIN_ERR.fileNotFound, WIN_INVALID);
      },
    ],
    SetFileAttributesA: [
      2,
      function (p, a) {
        const n = files.get(this.str(p));
        if (!n) return fail(WIN_ERR.fileNotFound);
        if (!n.dir) n.attrs = a || 0x80;
        return 1;
      },
    ],
    CreateDirectoryA: [
      2,
      function (p) {
        const s = this.str(p);
        if (files.get(s)) return fail(WIN_ERR.alreadyExists);
        return files.mkdir(s) ? ok(1) : fail(WIN_ERR.pathNotFound);
      },
    ],
    RemoveDirectoryA: [
      1,
      function (p) {
        const s = this.str(p);
        if (files.remove(s, true)) return ok(1);
        const n = files.get(s);
        // only an empty folder is removed
        if (n && n.dir) return fail(WIN_ERR.dirNotEmpty);
        return fail(
          files.parentExists(files.full(s))
            ? WIN_ERR.fileNotFound
            : WIN_ERR.pathNotFound
        );
      },
    ],
    DeleteFileA: [
      1,
      function (p) {
        return files.remove(this.str(p), false)
          ? ok(1)
          : fail(WIN_ERR.fileNotFound);
      },
    ],
    CopyFileA: [
      3,
      function (a, b, failIfExists) {
        const from = this.str(a);
        const to = this.str(b);
        const copy = () => {
          const src = files.readFile(from);
          if (!src) return fail(WIN_ERR.fileNotFound);
          if (failIfExists && files.get(to)) return fail(WIN_ERR.fileExists);
          return files.writeFile(to, src.slice())
            ? ok(1)
            : fail(WIN_ERR.pathNotFound);
        };
        const wait = files.pending(from);
        return wait
          ? (function* () {
              yield wait;
              return copy();
            })()
          : copy();
      },
    ],
    SetCurrentDirectoryA: [
      1,
      function (p) {
        const n = files.get(this.str(p));
        if (!n || !n.dir) return fail(WIN_ERR.pathNotFound);
        files.cwd = files.full(this.str(p));
        return ok(1);
      },
    ],
    GetCurrentDirectoryA: [
      2,
      function (size, buf) {
        const s = files.cwd;
        if (size < s.length + 1) return s.length + 1;
        return this.putStr(buf, s, size);
      },
    ],
    GetTempPathA: [
      2,
      function (size, buf) {
        const s = 'C:\\TEMP\\';
        if (size < s.length + 1) return s.length + 1;
        return this.putStr(buf, s, size);
      },
    ],
    GetDiskFreeSpaceA: [
      5,
      function (root, spc, bps, free, total) {
        if (spc) m.w32(spc, 8);
        if (bps) m.w32(bps, 512);
        if (free) m.w32(free, 0x100000);
        if (total) m.w32(total, 0x200000);
        return 1;
      },
    ],
    GetPrivateProfileStringA: [
      6,
      function (sec, key, def, buf, size, file) {
        const path = this.profilePath(this.str(file));
        const v = files.iniGet(
          path,
          sec ? this.str(sec) : null,
          key ? this.str(key) : null
        );
        if (Array.isArray(v)) {
          let at = 0;
          for (const s of v) {
            if (at + s.length + 2 > size) break;
            this.putStr(buf + at, s, s.length + 1);
            at += s.length + 1;
          }
          if (size) m.w8(buf + at, 0);
          return at;
        }
        const s = v !== null ? v : def ? this.str(def).replace(/\s+$/, '') : '';
        return this.putStr(buf, s, size);
      },
    ],
    WritePrivateProfileStringA: [
      4,
      function (sec, key, val, file) {
        if (!sec) return 1;
        return files.iniSet(
          this.profilePath(this.str(file)),
          this.str(sec),
          key ? this.str(key) : null,
          val ? this.str(val) : null
        )
          ? 1
          : 0;
      },
    ],
    GetProfileStringA: [
      5,
      function (sec, key, def, buf, size) {
        const v =
          sec && key
            ? files.iniGet('C:\\WINDOWS\\WIN.INI', this.str(sec), this.str(key))
            : null;
        return this.putStr(
          buf,
          v !== null ? v : def ? this.str(def) : '',
          size
        );
      },
    ],
  });

  host.define('ntdll.dll', {
    RtlInitializeCriticalSection: [
      1,
      (p) => {
        m.fill(p, 24, 0);
        m.w32(p + 4, -1);
        return 0;
      },
    ],
    RtlDeleteCriticalSection: [1, () => 0],
    RtlEnterCriticalSection: [1, () => 0],
    RtlLeaveCriticalSection: [1, () => 0],
  });
}

/** -1, 0 or 1, the way the Windows word sort orders two strings. */
function winCompare(a, b, ignoreCase) {
  const c = ignoreCase ? winCompare.ci : winCompare.cs;
  const r = c.compare(a, b);
  if (r || ignoreCase) return Math.sign(r);
  return a < b ? -1 : a > b ? 1 : 0;
}
winCompare.ci = new Intl.Collator('en-US', { sensitivity: 'accent' });
winCompare.cs = new Intl.Collator('en-US', {
  sensitivity: 'variant',
  caseFirst: 'lower',
});

if (typeof module !== 'undefined' && module.exports)
  module.exports = {
    win32Kernel32,
    winCompare,
    winFormatDate,
    winSystemTime,
    winFileTime,
    cp1252ToChar,
    charToCp1252,
    winCharByte,
    winCaseByte,
    winCaseMem,
    winSprintf,
    WIN_ERR,
    WIN_LOCALE,
  };
