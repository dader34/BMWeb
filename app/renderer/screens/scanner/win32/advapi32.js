/**
 * @file advapi32 registry stand-ins over an in-memory tree of keys and
 * values. The owner seeds and saves it through `host.registry`.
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
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { Win32Registry, win32Advapi32, HKEY_ROOTS };
