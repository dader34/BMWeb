/**
 * @file Finds resources in the program image's resource section, the way
 * FindResource does: by type and name, each a number or a string.
 */

/** Resource types by number. */
const RT = {
  cursor: 1,
  bitmap: 2,
  icon: 3,
  menu: 4,
  dialog: 5,
  string: 6,
  rcdata: 10,
  groupCursor: 12,
  groupIcon: 14,
  version: 16,
};

class Win32Resources {
  /**
   * @param {X86Memory} mem
   * @param {number} base - image base
   * @param {number} rva - resource section address relative to the base
   */
  constructor(mem, base, rva) {
    this.mem = mem;
    this.base = base;
    this.root = base + rva;
  }

  /** @private Entries of a directory: [{id | name, at, dir}] */
  entries(dir) {
    const m = this.mem;
    const named = m.r16(dir + 12);
    const ids = m.r16(dir + 14);
    const out = [];
    for (let i = 0; i < named + ids; i++) {
      const e = dir + 16 + 8 * i;
      const nm = m.r32(e) >>> 0;
      const off = m.r32(e + 4) >>> 0;
      const ent = {
        at: this.root + (off & 0x7fffffff),
        dir: !!(off & 0x80000000),
      };
      if (nm & 0x80000000) {
        const s = this.root + (nm & 0x7fffffff);
        const n = m.r16(s);
        let str = '';
        for (let k = 0; k < n; k++)
          str += String.fromCharCode(m.r16(s + 2 + 2 * k));
        ent.name = str.toUpperCase();
      } else ent.id = nm;
      out.push(ent);
    }
    return out;
  }

  /** @private A key is a number, or a string ('#12' counts as 12). */
  static norm(k) {
    if (typeof k === 'number') return k;
    if (/^#\d+$/.test(k)) return Number(k.slice(1));
    return k.toUpperCase();
  }

  /** @private */
  pick(dir, key) {
    const k = Win32Resources.norm(key);
    return (
      this.entries(dir).find((e) =>
        typeof k === 'number' ? e.id === k : e.name === k
      ) || null
    );
  }

  /**
   * Address of the data entry for a resource (as FindResource returns), or 0.
   * @param {number | string} type
   * @param {number | string} name
   */
  find(type, name) {
    const t = this.pick(this.root, type);
    if (!t || !t.dir) return 0;
    const n = this.pick(t.at, name);
    if (!n) return 0;
    let e = n;
    while (e.dir) {
      const langs = this.entries(e.at);
      if (!langs.length) return 0;
      e =
        langs.find((l) => l.id === 0x409) ||
        langs.find((l) => l.id === 0) ||
        langs[0];
    }
    return e.at;
  }

  /** Address and size of a resource's bytes from its data entry. */
  data(entry) {
    return {
      at: this.base + (this.mem.r32(entry) >>> 0),
      size: this.mem.r32(entry + 4) >>> 0,
    };
  }

  /** Names (or ids) of every resource of a type. */
  names(type) {
    const t = this.pick(this.root, type);
    return t && t.dir
      ? this.entries(t.at).map((e) => (e.name !== undefined ? e.name : e.id))
      : [];
  }

  /** String `id` from the string table, or null. */
  string(id) {
    const entry = this.find(RT.string, (id >>> 4) + 1);
    if (!entry) return null;
    let { at } = this.data(entry);
    for (let i = 0; i < (id & 15); i++) at += 2 + 2 * this.mem.r16(at);
    const n = this.mem.r16(at);
    let s = '';
    for (let k = 0; k < n; k++)
      s += String.fromCharCode(this.mem.r16(at + 2 + 2 * k));
    return s;
  }
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { Win32Resources, RT };
