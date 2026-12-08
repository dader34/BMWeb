/**
 * @file Decodes an .IPO into the `exec` object the ipovm runs.
 *
 * Must match tools/export/ipo_exec.py, so a dropped script runs like a
 * shipped data/inpa-ir dump.
 */

/**
 * Block types whose payload is 4-byte instruction words.
 * @type {Object<number, boolean>}
 */
const IPOF_CODE_BLOCKS = {
  0x01: true,
  0x02: true,
  0x03: true,
  0x05: true,
  0x21: true,
  0x22: true,
  0x23: true,
  0x24: true,
  0x25: true,
};

/**
 * The constant pool's byte length; type widths depend on the version.
 * @param {Uint8Array} data
 * @param {number} at The first pool byte.
 * @param {number} count Entries.
 * @param {number} verHi Container major version.
 * @returns {number}
 */
function ipofPoolLen(data, at, count, verHi) {
  const width =
    verHi === 1
      ? { 0x01: 1, 0x02: 2, 0x03: 4, 0x05: 8 }
      : {
          0x01: 1,
          0x02: 1,
          0x03: 2,
          0x04: 4,
          0x05: 8,
          0x07: 4,
          0x08: 4,
          0x09: 4,
        };
  const strTag = verHi === 1 ? 0x04 : 0x06;
  let i = at;
  for (let k = 0; k < count; k += 1) {
    if (i >= data.length) throw new Error('constant pool truncated');
    const t = data[i];
    i += 1;
    if (t === strTag) {
      const j = ipofFindNl(data, i, data.length);
      if (j < 0) throw new Error('unterminated pool string');
      i = j + 1;
      continue;
    }
    const n = width[t];
    if (n === undefined)
      throw new Error(`unknown constant type 0x${t.toString(16)}`);
    i += n;
  }
  return i - at;
}

/**
 * Read the .IPO as a list of blocks, so ipofEncode can write it back exactly.
 * @param {Uint8Array} data
 * @returns {{verHi: number, verLo: number, magic: string,
 *   blocks: Object[], globals: Uint8Array}|null} null when the bytes don't tile.
 */
function ipofReadContainer(data) {
  try {
    if (data.length < 4) return null;
    const verHi = data[0];
    const verLo = data[1];
    const m = ipofFindNl(data, 2, data.length);
    if (m < 0) return null;
    const magic = ipofLatin1(data, 2, m);
    let i = m + 1;
    const blocks = [];
    let globals = new Uint8Array(0);
    while (i < data.length) {
      const type = data[i];
      i += 1;
      const n1 = ipofFindNl(data, i, data.length);
      if (n1 < 0) return null;
      const name = ipofLatin1(data, i, n1);
      i = n1 + 1;
      if (i + 4 > data.length) return null;
      const id = ipofUint(data, i, 2);
      const flags = ipofUint(data, i + 2, 2);
      i += 4;
      const n2 = ipofFindNl(data, i, data.length);
      if (n2 < 0) return null;
      const arg1 = ipofLatin1(data, i, n2);
      i = n2 + 1;
      const n3 = ipofFindNl(data, i, data.length);
      if (n3 < 0) return null;
      const arg2 = ipofLatin1(data, i, n3);
      i = n3 + 1;
      if (i + 3 > data.length) return null;
      const marker = data[i];
      const size = ipofUint(data, i + 1, 2);
      i += 3;
      let plen;
      if (IPOF_CODE_BLOCKS[type]) plen = size * 4;
      else if (type === 0x11) plen = size;
      else if (type === 0x04) plen = size * 12;
      else if (type === 0x12) plen = ipofPoolLen(data, i, size, verHi);
      else plen = size;
      if (i + plen > data.length) return null;
      const payload = data.subarray(i, i + plen);
      if (type === 0x11) globals = payload;
      blocks.push({
        type,
        name,
        id,
        flags,
        arg1,
        arg2,
        marker,
        size,
        payload,
      });
      i += plen;
    }
    return { verHi, verLo, magic, blocks, globals };
  } catch (err) {
    void err;
    return null;
  }
}

/**
 * Decode one .IPO into its exec object.
 * @param {Uint8Array} data
 * @param {string} stem The exec's ecu name.
 * @returns {{ecu: string, procs: Object<string, Object[]>, byid: Object<string,
 *   string>, includes: string[], imports: Object<number, string>,
 *   unknown: number, bytes: number}}
 */
function ipofDecodeExec(data, stem) {
  let { start: ps, entries: pool } = ipofFindPool(data);
  let coding = false;
  if (ps === null) {
    // NCS coding dispatchers use another pool format and host table
    const apool = ipofAPool(data);
    if (!apool)
      throw new Error(`${stem}: no constant pool -- not an INPA .IPO?`);
    pool = apool;
    ps = ipofCodeEnd(data, null);
    coding = true;
  }
  const codeEnd = ipofCodeEnd(data, ps);
  const decls = ipofFindDecls(data, codeEnd);
  if (decls.length < 3)
    throw new Error(`${stem}: no procedure declarations found`);
  const procs = {};
  const byid = {};
  let unknown = 0;
  let bytes = 0;
  decls.forEach((d, k) => {
    // the VM's bounds: no version-field probe, last proc ends at the pool
    const lo = d.off + 1 + d.name.length + 1 + 4 + 1;
    const hi = k + 1 < decls.length ? decls[k + 1].off : ps;
    const r = ipofWalk(data, lo, hi, pool, coding ? IPOF_CDH_NAMES : null);
    procs[d.name] = r.toks;
    byid[`${d.typ}:${d.id}`] = d.name;
    unknown += r.unknown;
    bytes += r.len;
  });
  let meta = ipofConstantData(pool);
  if (!meta.includes.length)
    meta = { includes: ipofIncludesFromBytes(data), imports: meta.imports };
  return {
    ecu: stem,
    procs,
    byid,
    coding,
    includes: meta.includes,
    imports: meta.imports,
    unknown,
    bytes,
    container: ipofReadContainer(data),
  };
}

/**
 * Proc names by kind, sorted.
 * @param {Object} exec
 * @returns {{menus: string[], screens: string[], funcs: string[],
 *   machines: string[]}}
 */
function ipofInventory(exec) {
  const out = {
    menus: [],
    screens: [],
    funcs: [],
    machines: [],
  };
  const bucket = {
    menu: 'menus',
    screen: 'screens',
    func: 'funcs',
    statemachine: 'machines',
    state: 'machines',
  };
  for (const key of Object.keys(exec.byid || {})) {
    const kind = key.split(':')[0];
    const b = bucket[kind];
    if (b) out[b].push(exec.byid[key]);
  }
  for (const k of Object.keys(out)) out[k] = out[k].slice().sort();
  return out;
}

/**
 * @param {File} file
 * @returns {Promise<Uint8Array>}
 */
function ipofReadBytes(file) {
  return file.arrayBuffer().then((buf) => new Uint8Array(buf));
}

/**
 * @param {string} name
 * @returns {boolean} True for .ipo.
 */
function ipofIsCompiled(name) {
  return /\.ipo$/i.test(name || '');
}

/**
 * @param {string} name
 * @returns {boolean} True for .ips or .src.
 */
function ipofIsSource(name) {
  return /\.(ips|src)$/i.test(name || '');
}

/**
 * @param {string} name
 * @returns {boolean} True for .h or .src.
 */
function ipofIsInclude(name) {
  return /\.(h|src)$/i.test(name || '');
}

/**
 * A file name without its extension.
 * @param {string} name
 * @returns {string}
 */
function ipofStem(name) {
  return String(name || 'script').replace(/\.[^.]*$/, '');
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ipofDecodeExec,
    ipofReadContainer,
    ipofPoolLen,
    ipofInventory,
    ipofReadBytes,
    ipofIsCompiled,
    ipofIsSource,
    ipofIsInclude,
    ipofStem,
  };
}
