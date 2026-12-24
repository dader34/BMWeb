/**
 * @file advapi32 stand-ins: the registry over an in-memory tree of keys and
 * values, which the owner seeds and saves through `host.registry`, and
 * CryptoAPI hashing.
 */

/** Root key handles. */
const HKEY_ROOTS = {
  0x80000000: 'HKEY_CLASSES_ROOT',
  0x80000001: 'HKEY_CURRENT_USER',
  0x80000002: 'HKEY_LOCAL_MACHINE',
  0x80000003: 'HKEY_USERS',
};

class Win32Registry {
  constructor() {
    /** upper-case path -> {name, values: Map(upper name -> {name, type, data: Uint8Array})} */
    this.keys = new Map();
    for (const r of Object.values(HKEY_ROOTS))
      this.keys.set(r, { name: r, values: new Map() });
    /** called after each change, for saving */
    this.onChange = null;
  }

  /** @private */
  norm(path) {
    return path.replace(/\\+$/, '').replace(/^\\+/, '');
  }

  get(path) {
    return this.keys.get(this.norm(path).toUpperCase()) || null;
  }

  /** Create a key and its parents; returns [key, created]. */
  create(path) {
    const parts = this.norm(path).split('\\');
    let cur = '';
    let created = false;
    let key = null;
    for (const p of parts) {
      cur = cur ? `${cur}\\${p}` : p;
      key = this.keys.get(cur.toUpperCase());
      if (!key) {
        key = { name: cur, values: new Map() };
        this.keys.set(cur.toUpperCase(), key);
        created = true;
      }
    }
    if (created && this.onChange) this.onChange();
    return [key, created];
  }

  /** Set a value: type 1 string, 3 binary, 4 dword. */
  set(path, name, type, data) {
    const [key] = this.create(path);
    key.values.set((name || '').toUpperCase(), {
      name: name || '',
      type,
      data: data instanceof Uint8Array ? data : new Uint8Array(data),
    });
    if (this.onChange) this.onChange();
  }

  /** Plain-object copy for saving. */
  toJSON() {
    const out = {};
    for (const k of this.keys.values()) {
      const vals = {};
      for (const v of k.values.values())
        vals[v.name] = { type: v.type, data: Array.from(v.data) };
      out[k.name] = vals;
    }
    return out;
  }

  /** Load a copy made by toJSON. */
  load(obj) {
    for (const [path, vals] of Object.entries(obj || {})) {
      const [key] = this.create(path);
      for (const [name, v] of Object.entries(vals))
        key.values.set(name.toUpperCase(), {
          name,
          type: v.type,
          data: Uint8Array.from(v.data),
        });
    }
  }
}

/**
 * Install advapi32 stand-ins.
 * @param {Win32Host} host
 */
function win32Advapi32(host) {
  const reg = (host.registry = host.registry || new Win32Registry());
  const m = host.mem;
  const pathOf = (hk, sub) => {
    const base = HKEY_ROOTS[hk >>> 0] || (host.obj(hk, 'regkey') || {}).path;
    if (!base) return null;
    return sub ? `${base}\\${sub}` : base;
  };
  host.define('advapi32.dll', {
    RegOpenKeyExA: [
      5,
      function (hk, sub, opts, sam, out) {
        const path = pathOf(hk, sub ? this.str(sub) : '');
        if (!path) return 6;
        const key = reg.get(path);
        if (host.onRegistry) host.onRegistry('open', path, '', key ? 0 : -1);
        if (!key) return 2;
        m.w32(out, this.newHandle({ kind: 'regkey', path: key.name }));
        return 0;
      },
    ],
    RegCreateKeyExA: [
      9,
      function (hk, sub, res, cls, opts, sam, sa, out, disp) {
        const path = pathOf(hk, sub ? this.str(sub) : '');
        if (!path) return 6;
        const [key, created] = reg.create(path);
        m.w32(out, this.newHandle({ kind: 'regkey', path: key.name }));
        if (disp) m.w32(disp, created ? 1 : 2);
        return 0;
      },
    ],
    RegCloseKey: [
      1,
      function (hk) {
        if (HKEY_ROOTS[hk >>> 0]) return 0;
        return this.closeHandle(hk) ? 0 : 6;
      },
    ],
    RegFlushKey: [1, () => 0],
    RegQueryValueExA: [
      6,
      function (hk, name, res, typep, data, sizep) {
        const path = pathOf(hk, '');
        const key = path && reg.get(path);
        if (!key) return 6;
        const v = key.values.get((name ? this.str(name) : '').toUpperCase());
        if (host.onRegistry)
          host.onRegistry(
            'query',
            path,
            name ? this.str(name) : '',
            v ? v.data.length : -1
          );
        if (!v) return 2;
        if (typep) m.w32(typep, v.type);
        const need = v.data.length;
        if (!sizep) return data ? 87 : 0;
        const have = m.r32(sizep) >>> 0;
        m.w32(sizep, need);
        if (!data) return 0;
        if (have < need) return 234;
        m.write(data, v.data);
        return 0;
      },
    ],
    RegSetValueExA: [
      6,
      function (hk, name, res, type, data, size) {
        const path = pathOf(hk, '');
        if (!path) return 6;
        let bytes = data ? m.read(data, size) : new Uint8Array(0);
        if (
          (type === 1 || type === 2) &&
          (!bytes.length || bytes[bytes.length - 1] !== 0)
        )
          bytes = Uint8Array.from([...bytes, 0]);
        reg.set(path, name ? this.str(name) : '', type, bytes);
        if (host.onRegistry)
          host.onRegistry(
            'set',
            path,
            name ? this.str(name) : '',
            bytes.length
          );
        return 0;
      },
    ],
  });

  // CryptoAPI hashing: MD5 and SHA-1
  host.define('advapi32.dll', {
    CryptAcquireContextA: [
      5,
      (out) => (m.w32(out, host.newHandle({ kind: 'cryptprov' })), 1),
    ],
    CryptReleaseContext: [2, (h) => (host.closeHandle(h), 1)],
    CryptCreateHash: [
      5,
      (prov, alg, key, flags, out) => {
        if (!CRYPT_HASHES[alg]) return 0;
        m.w32(out, host.newHandle({ kind: 'crypthash', alg, data: [] }));
        return 1;
      },
    ],
    CryptHashData: [
      4,
      (h, p, n) => {
        const o = host.obj(h, 'crypthash');
        if (!o || o.value) return 0;
        for (const b of m.read(p, n)) o.data.push(b);
        return 1;
      },
    ],
    CryptGetHashParam: [
      5,
      (h, param, p, pn) => {
        const o = host.obj(h, 'crypthash');
        if (!o) return 0;
        let bytes;
        if (param === CRYPT_HP.algId || param === CRYPT_HP.hashSize) {
          const v = param === CRYPT_HP.algId ? o.alg : CRYPT_HASHES[o.alg].size;
          bytes = [v & 255, (v >> 8) & 255, (v >> 16) & 255, v >>> 24];
        } else if (param === CRYPT_HP.hashVal) {
          if (!o.value) o.value = CRYPT_HASHES[o.alg].run(o.data);
          bytes = o.value;
        } else return 0;
        const room = m.r32(pn);
        m.w32(pn, bytes.length);
        if (!p) return 1;
        if (room < bytes.length) return 0;
        m.write(p, Uint8Array.from(bytes));
        return 1;
      },
    ],
    CryptDestroyHash: [1, (h) => (host.closeHandle(h), 1)],
  });

  // ---- the remaining key and value calls, in both character widths
  const text = (p, wide) => (p ? (wide ? host.wstr(p) : host.str(p)) : '');
  const open = (wide) =>
    function (hk, sub, out) {
      const path = pathOf(hk, text(sub, wide));
      if (!path) return 6;
      const key = reg.get(path);
      if (host.onRegistry) host.onRegistry('open', path, '', key ? 0 : -1);
      if (!key) return 2;
      m.w32(out, this.newHandle({ kind: 'regkey', path: key.name }));
      return 0;
    };
  const create = (wide) =>
    function (hk, sub, out, disp) {
      const path = pathOf(hk, text(sub, wide));
      if (!path) return 6;
      const [key, created] = reg.create(path);
      m.w32(out, this.newHandle({ kind: 'regkey', path: key.name }));
      if (disp) m.w32(disp, created ? 1 : 2);
      return 0;
    };
  /** Names of the keys directly under a path. */
  const children = (path) => {
    const up = path.toUpperCase() + '\\';
    const out = [];
    for (const [k, key] of reg.keys)
      if (k.startsWith(up) && !k.slice(up.length).includes('\\'))
        out.push(key.name.slice(up.length));
    return out;
  };
  const removeKey = (path) => {
    const up = path.toUpperCase();
    for (const k of [...reg.keys.keys()])
      if (k === up || k.startsWith(up + '\\')) reg.keys.delete(k);
    if (reg.onChange) reg.onChange();
  };
  const putText = (buf, s, wide, size) =>
    wide ? host.putWStr(buf, s, size) : host.putStr(buf, s, size);
  const enumKey = (wide) =>
    function (hk, i, buf, size) {
      const path = pathOf(hk, '');
      if (!path || !reg.get(path)) return 6;
      const names = children(path);
      if (i >= names.length) return 259;
      if (names[i].length + 1 > size) return 234;
      putText(buf, names[i], wide, size);
      return 0;
    };
  const enumKeyEx = (wide) =>
    function (hk, i, buf, sizep) {
      const path = pathOf(hk, '');
      if (!path || !reg.get(path)) return 6;
      const names = children(path);
      if (i >= names.length) return 259;
      if (names[i].length + 1 > m.r32(sizep)) return 234;
      m.w32(sizep, putText(buf, names[i], wide, m.r32(sizep)));
      return 0;
    };
  /** Value bytes as the caller's character width wants them. */
  const valueBytes = (v, wide) => {
    if (!wide || (v.type !== 1 && v.type !== 2)) return v.data;
    const out = new Uint8Array(2 * v.data.length);
    v.data.forEach((b, i) => {
      const c = cp1252ToChar(b);
      out[2 * i] = c & 0xff;
      out[2 * i + 1] = c >> 8;
    });
    return out;
  };
  const queryEx = (wide) =>
    function (hk, name, res, typep, data, sizep) {
      const path = pathOf(hk, '');
      const key = path && reg.get(path);
      if (!key) return 6;
      const nm = text(name, wide);
      const v = key.values.get(nm.toUpperCase());
      if (host.onRegistry) host.onRegistry('query', path, nm, v ? 0 : -1);
      if (!v) return 2;
      const bytes = valueBytes(v, wide);
      if (typep) m.w32(typep, v.type);
      if (!sizep) return data ? 87 : 0;
      const have = m.r32(sizep) >>> 0;
      m.w32(sizep, bytes.length);
      if (!data) return 0;
      if (have < bytes.length) return 234;
      m.write(data, bytes);
      return 0;
    };
  // the default value of a key or of a key under it
  const query = (wide) =>
    function (hk, sub, data, sizep) {
      const path = pathOf(hk, text(sub, wide));
      const key = path && reg.get(path);
      if (host.onRegistry)
        host.onRegistry('query', path || '?', '', key ? 0 : -1);
      if (!key) return 2;
      const v = key.values.get('');
      const bytes = v ? valueBytes(v, wide) : new Uint8Array(wide ? 2 : 1);
      if (!sizep) return 0;
      const have = m.r32(sizep) | 0;
      m.w32(sizep, bytes.length);
      if (!data) return 0;
      if (have < bytes.length) return 234;
      m.write(data, bytes);
      return 0;
    };
  const narrow = (data, size, wide, type) => {
    if (!data) return new Uint8Array(0);
    if (wide && (type === 1 || type === 2)) {
      const out = [];
      for (let i = 0; i + 1 < size; i += 2)
        out.push(winCharByte(m.r16(data + i)));
      if (!out.length || out[out.length - 1]) out.push(0);
      return Uint8Array.from(out);
    }
    let bytes = m.read(data, size);
    if (
      (type === 1 || type === 2) &&
      (!bytes.length || bytes[bytes.length - 1])
    )
      bytes = Uint8Array.from([...bytes, 0]);
    return bytes;
  };
  const setEx = (wide) =>
    function (hk, name, res, type, data, size) {
      const path = pathOf(hk, '');
      if (!path) return 6;
      reg.set(path, text(name, wide), type, narrow(data, size, wide, type));
      return 0;
    };
  const set = (wide) =>
    function (hk, sub, type, data) {
      const path = pathOf(hk, text(sub, wide));
      if (!path) return 6;
      const s = text(data, wide);
      reg.set(
        path,
        '',
        1,
        Uint8Array.from(
          [...s].map((c) => winCharByte(c.charCodeAt(0))).concat(0)
        )
      );
      return 0;
    };
  const delKey = (wide) =>
    function (hk, sub) {
      const path = pathOf(hk, text(sub, wide));
      if (!path || !reg.get(path)) return 2;
      // a key that still has keys under it is not deleted
      if (children(path).length) return 5;
      removeKey(path);
      return 0;
    };
  const delValue = (wide) =>
    function (hk, name) {
      const key = reg.get(pathOf(hk, '') || '');
      if (!key) return 6;
      if (!key.values.delete(text(name, wide).toUpperCase())) return 2;
      if (reg.onChange) reg.onChange();
      return 0;
    };
  const enumValue = (wide) =>
    function (hk, i, name, namep, res, typep, data, sizep) {
      const key = reg.get(pathOf(hk, '') || '');
      if (!key) return 6;
      const v = [...key.values.values()][i];
      if (!v) return 259;
      if (v.name.length + 1 > m.r32(namep)) return 234;
      m.w32(namep, putText(name, v.name, wide, m.r32(namep)));
      if (typep) m.w32(typep, v.type);
      const bytes = valueBytes(v, wide);
      if (sizep) {
        const have = m.r32(sizep) >>> 0;
        m.w32(sizep, bytes.length);
        if (data) {
          if (have < bytes.length) return 234;
          m.write(data, bytes);
        }
      }
      return 0;
    };
  host.define('advapi32.dll', {
    RegOpenKeyA: [3, open(false)],
    RegOpenKeyW: [3, open(true)],
    RegOpenKeyExW: [
      5,
      function (hk, sub, opts, sam, out) {
        return open(true).call(this, hk, sub, out);
      },
    ],
    RegCreateKeyA: [
      3,
      function (hk, sub, out) {
        return create(false).call(this, hk, sub, out, 0);
      },
    ],
    RegCreateKeyW: [
      3,
      function (hk, sub, out) {
        return create(true).call(this, hk, sub, out, 0);
      },
    ],
    RegCreateKeyExW: [
      9,
      function (hk, sub, res, cls, opts, sam, sa, out, disp) {
        return create(true).call(this, hk, sub, out, disp);
      },
    ],
    RegEnumKeyA: [4, enumKey(false)],
    RegEnumKeyW: [4, enumKey(true)],
    RegEnumKeyExA: [8, enumKeyEx(false)],
    RegEnumKeyExW: [8, enumKeyEx(true)],
    RegEnumValueA: [8, enumValue(false)],
    RegEnumValueW: [8, enumValue(true)],
    RegQueryValueExW: [6, queryEx(true)],
    RegQueryValueA: [4, query(false)],
    RegQueryValueW: [4, query(true)],
    RegSetValueA: [5, set(false)],
    RegSetValueW: [5, set(true)],
    RegSetValueExW: [6, setEx(true)],
    RegDeleteKeyA: [2, delKey(false)],
    RegDeleteKeyW: [2, delKey(true)],
    RegDeleteValueA: [2, delValue(false)],
    RegDeleteValueW: [2, delValue(true)],
    RegQueryInfoKeyA: [
      12,
      function (
        hk,
        cls,
        clsn,
        res,
        nsub,
        maxsub,
        maxcls,
        nval,
        maxname,
        maxval
      ) {
        const path = pathOf(hk, '');
        const key = path && reg.get(path);
        if (!key) return 6;
        const names = children(path);
        const vals = [...key.values.values()];
        if (nsub) m.w32(nsub, names.length);
        if (maxsub) m.w32(maxsub, Math.max(0, ...names.map((n) => n.length)));
        if (maxcls) m.w32(maxcls, 0);
        if (nval) m.w32(nval, vals.length);
        if (maxname)
          m.w32(maxname, Math.max(0, ...vals.map((v) => v.name.length)));
        if (maxval)
          m.w32(maxval, Math.max(0, ...vals.map((v) => v.data.length)));
        return 0;
      },
    ],
  });
}

/** CryptGetHashParam parameters (HP_*). */
const CRYPT_HP = { algId: 1, hashVal: 2, hashSize: 4 };

const cryptRol = (x, n) => (x << n) | (x >>> (32 - n));

/**
 * Message bytes padded to 64-byte blocks, as MD5 and SHA-1 both do.
 * @param {number[]} data
 * @param {boolean} bigEndian - byte order of the bit length
 * @returns {number[]}
 */
function cryptPad(data, bigEndian) {
  const out = data.slice();
  out.push(0x80);
  while (out.length % 64 !== 56) out.push(0);
  const bits = data.length * 8;
  const len = [];
  for (let i = 0; i < 8; i++) len.push(i < 4 ? (bits >>> (8 * i)) & 255 : 0);
  // lengths here stay under 2^32 bits
  out.push(...(bigEndian ? len.reverse() : len));
  return out;
}

const CRYPT_MD5_SHIFT = [
  7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21,
];
const CRYPT_MD5_K = Array.from(
  { length: 64 },
  (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0
);

/**
 * @param {number[]} data
 * @returns {number[]} 16 bytes
 */
function cryptMd5(data) {
  const msg = cryptPad(data, false);
  const h = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
  for (let at = 0; at < msg.length; at += 64) {
    const w = [];
    for (let i = 0; i < 16; i++)
      w.push(
        msg[at + 4 * i] |
          (msg[at + 4 * i + 1] << 8) |
          (msg[at + 4 * i + 2] << 16) |
          (msg[at + 4 * i + 3] << 24)
      );
    let [a, b, c, d] = h;
    for (let i = 0; i < 64; i++) {
      const round = i >> 4;
      let f;
      let g;
      if (round === 0) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (round === 1) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (round === 2) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }
      const sum = (a + f + CRYPT_MD5_K[i] + w[g]) | 0;
      a = d;
      d = c;
      c = b;
      b = (b + cryptRol(sum, CRYPT_MD5_SHIFT[round * 4 + (i % 4)])) | 0;
    }
    h[0] = (h[0] + a) | 0;
    h[1] = (h[1] + b) | 0;
    h[2] = (h[2] + c) | 0;
    h[3] = (h[3] + d) | 0;
  }
  return h.flatMap((x) => [x & 255, (x >> 8) & 255, (x >> 16) & 255, x >>> 24]);
}

/**
 * @param {number[]} data
 * @returns {number[]} 20 bytes
 */
function cryptSha1(data) {
  const msg = cryptPad(data, true);
  const h = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
  for (let at = 0; at < msg.length; at += 64) {
    const w = [];
    for (let i = 0; i < 80; i++)
      w.push(
        i < 16
          ? (msg[at + 4 * i] << 24) |
              (msg[at + 4 * i + 1] << 16) |
              (msg[at + 4 * i + 2] << 8) |
              msg[at + 4 * i + 3]
          : cryptRol(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1)
      );
    let [a, b, c, d, e] = h;
    for (let i = 0; i < 80; i++) {
      let f;
      let k;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const t = (cryptRol(a, 5) + f + e + k + w[i]) | 0;
      e = d;
      d = c;
      c = cryptRol(b, 30);
      b = a;
      a = t;
    }
    h[0] = (h[0] + a) | 0;
    h[1] = (h[1] + b) | 0;
    h[2] = (h[2] + c) | 0;
    h[3] = (h[3] + d) | 0;
    h[4] = (h[4] + e) | 0;
  }
  return h.flatMap((x) => [x >>> 24, (x >> 16) & 255, (x >> 8) & 255, x & 255]);
}

/** Hash algorithms by ALG_ID (CALG_MD5, CALG_SHA1). */
const CRYPT_HASHES = {
  0x8003: { size: 16, run: cryptMd5 },
  0x8004: { size: 20, run: cryptSha1 },
};

if (typeof module !== 'undefined' && module.exports)
  module.exports = {
    Win32Registry,
    win32Advapi32,
    HKEY_ROOTS,
    cryptMd5,
    cryptSha1,
  };
