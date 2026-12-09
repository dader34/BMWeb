/**
 * @file The scanner program's disk: an in-memory tree of files and folders
 * under Windows paths, with INI file reading and writing on top.
 */

/** Paths that exist from the start. */
const WIN_FILES_ROOTS = [
  'C:\\',
  'C:\\WINDOWS',
  'C:\\WINDOWS\\SYSTEM32',
  'C:\\TEMP',
  'C:\\BMWScan140',
];

class Win32Files {
  /**
   * @param {string} [cwd] - current folder
   */
  constructor(cwd = 'C:\\BMWScan140') {
    /** upper-case full path -> {name, dir, data, attrs, time} */
    this.nodes = new Map();
    for (const p of WIN_FILES_ROOTS)
      this.nodes.set(p.toUpperCase(), {
        name: p,
        dir: true,
        data: null,
        attrs: 0x10,
        time: Date.now(),
      });
    this.cwd = cwd;
    /** called with a full path after each change, for saving */
    this.onChange = null;
  }

  /** Full, normalised path for a program path. */
  full(p) {
    let s = String(p).replace(/\//g, '\\');
    if (s.startsWith('\\\\?\\')) s = s.slice(4);
    if (/^[A-Za-z]:\\/.test(s)) {
      // absolute
    } else if (s.startsWith('\\')) s = this.cwd.slice(0, 2) + s;
    else if (/^[A-Za-z]:/.test(s)) {
      // "C:" and "C:name" are relative to the drive's current folder
      const here =
        this.cwd.slice(0, 2).toUpperCase() === s.slice(0, 2).toUpperCase();
      s = (here ? this.cwd : s.slice(0, 2)) + '\\' + s.slice(2);
    } else s = this.cwd + '\\' + s;
    const parts = [];
    for (const seg of s.slice(3).split('\\')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') parts.pop();
      else parts.push(seg.replace(/[. ]+$/, '') || seg);
    }
    return s.slice(0, 2).toUpperCase() + '\\' + parts.join('\\');
  }

  /** @private */
  key(p) {
    return this.full(p).toUpperCase();
  }

  parent(full) {
    const i = full.lastIndexOf('\\');
    return i <= 2 ? full.slice(0, 3) : full.slice(0, i);
  }

  /** Node at a path, or null. */
  get(p) {
    return this.nodes.get(this.key(p)) || null;
  }

  /** Whether the folder holding p exists. */
  parentExists(p) {
    const par = this.nodes.get(this.parent(this.full(p)).toUpperCase());
    return !!(par && par.dir);
  }

  /** Create or replace a file's bytes; false when its folder is missing. */
  writeFile(p, data) {
    const full = this.full(p);
    if (!this.parentExists(full)) return false;
    const k = full.toUpperCase();
    const old = this.nodes.get(k);
    if (old && old.dir) return false;
    this.nodes.set(k, {
      name: full,
      dir: false,
      data: data instanceof Uint8Array ? data : new Uint8Array(data),
      attrs: old ? old.attrs : 0x20,
      time: Date.now(),
    });
    this.changed(full);
    return true;
  }

  /** Bytes of a file, or null. */
  readFile(p) {
    const n = this.get(p);
    return n && !n.dir ? n.data : null;
  }

  /**
   * A file's size without reading it: a file fetched on first read gives
   * the size it was listed with.
   * @param {{dir: boolean, size?: number, data: Uint8Array|null}} n
   * @returns {number}
   */
  sizeOf(n) {
    if (n.dir) return 0;
    return n.size !== undefined ? n.size : n.data ? n.data.length : 0;
  }

  /**
   * A promise that settles once a file fetched on first read is here, or
   * null when its bytes are already in hand.
   * @param {string} p
   * @returns {Promise<void>|null}
   */
  pending(p) {
    const n = this.get(p);
    return n && !n.dir && typeof n.fetch === 'function' ? n.fetch() : null;
  }

  mkdir(p) {
    const full = this.full(p);
    if (this.nodes.has(full.toUpperCase()) || !this.parentExists(full))
      return false;
    this.nodes.set(full.toUpperCase(), {
      name: full,
      dir: true,
      data: null,
      attrs: 0x10,
      time: Date.now(),
    });
    this.changed(full);
    return true;
  }

  /** Remove a file, or a folder if empty. */
  remove(p, dir) {
    const full = this.full(p);
    const k = full.toUpperCase();
    const n = this.nodes.get(k);
    if (!n || n.dir !== dir) return false;
    if (dir && this.list(full).length) return false;
    this.nodes.delete(k);
    this.changed(full);
    return true;
  }

  /** Nodes directly inside a folder. */
  list(folder) {
    const base = this.full(folder).toUpperCase();
    const pre = base.endsWith('\\') ? base : base + '\\';
    const out = [];
    for (const [k, n] of this.nodes)
      if (
        k.startsWith(pre) &&
        k.length > pre.length &&
        !k.slice(pre.length).includes('\\')
      )
        out.push(n);
    return out;
  }

  /** Nodes matching a pattern such as C:\X\*.ini (? and * wildcards). */
  find(pattern) {
    const full = this.full(pattern);
    const i = full.lastIndexOf('\\');
    const folder = i <= 2 ? full.slice(0, 3) : full.slice(0, i);
    const mask = full.slice(i + 1) === '*.*' ? '*' : full.slice(i + 1);
    if (!/[*?]/.test(mask)) {
      const n = this.nodes.get(full.toUpperCase());
      return n ? [n] : [];
    }
    const src = mask
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*')
      .replace(/\?/g, '.');
    const re = new RegExp(`^${src}$`, 'i');
    return this.list(folder).filter((n) =>
      re.test(n.name.slice(n.name.lastIndexOf('\\') + 1))
    );
  }

  /** @private */
  changed(full) {
    if (this.onChange) this.onChange(full);
  }

  // ---- INI files ---------------------------------------------------------

  /** @private [{name, keys: [[key, value]]}] */
  iniRead(p) {
    const data = this.readFile(p);
    const out = [];
    if (!data) return out;
    let cur = null;
    for (const raw of String.fromCharCode(...data).split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith(';')) continue;
      const m = /^\[(.*)\]$/.exec(line);
      if (m) {
        cur = { name: m[1].trim(), keys: [] };
        out.push(cur);
      } else if (cur) {
        const eq = line.indexOf('=');
        if (eq < 0) cur.keys.push([line, '']);
        else
          cur.keys.push([line.slice(0, eq).trim(), line.slice(eq + 1).trim()]);
      }
    }
    return out;
  }

  /** @private */
  iniWrite(p, secs) {
    let s = '';
    for (const sec of secs) {
      s += `[${sec.name}]\r\n`;
      for (const [k, v] of sec.keys) s += `${k}=${v}\r\n`;
      s += '\r\n';
    }
    return this.writeFile(
      p,
      Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff)
    );
  }

  /**
   * A value, the key names of a section (key null) or the section names
   * (section null), as Windows profile calls return them.
   * @returns {string | string[] | null}
   */
  iniGet(p, section, key) {
    const secs = this.iniRead(p);
    if (section === null) return secs.map((s) => s.name);
    const sec = secs.find(
      (s) => s.name.toUpperCase() === section.toUpperCase()
    );
    if (key === null) return sec ? sec.keys.map((k) => k[0]) : [];
    if (!sec) return null;
    const kv = sec.keys.find((k) => k[0].toUpperCase() === key.toUpperCase());
    return kv ? kv[1] : null;
  }

  /** Set a value; a null value deletes the key, a null key the section. */
  iniSet(p, section, key, value) {
    const secs = this.iniRead(p);
    let sec = secs.find((s) => s.name.toUpperCase() === section.toUpperCase());
    if (key === null) {
      if (sec) secs.splice(secs.indexOf(sec), 1);
      return this.iniWrite(p, secs);
    }
    if (!sec) {
      if (value === null) return true;
      sec = { name: section, keys: [] };
      secs.push(sec);
    }
    const i = sec.keys.findIndex(
      (k) => k[0].toUpperCase() === key.toUpperCase()
    );
    if (value === null) {
      if (i >= 0) sec.keys.splice(i, 1);
    } else if (i >= 0) sec.keys[i][1] = value;
    else sec.keys.push([key, value]);
    return this.iniWrite(p, secs);
  }
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { Win32Files, WIN_FILES_ROOTS };
