/**
 * @file Finds procedure declarations and Constant Data metadata in an .IPO.
 *
 * A declaration is `<type u8> <name> \n <u32 id> \n [version] \n \x00 <u16 dwords>`.
 */

/** Declaration type byte -> kind. */
const IPOF_DECL_TYPES = {
  1: 'screen',
  2: 'menu',
  3: 'state',
  4: 'statemachine',
  5: 'func',
};

/**
 * @param {number} c Byte value.
 * @returns {boolean} True for A-Z, a-z or underscore.
 */
function ipofNameStart(c) {
  return (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c === 0x5f;
}

/**
 * @param {number} c Byte value.
 * @returns {boolean} True for A-Z, a-z, 0-9 or underscore.
 */
function ipofNameChar(c) {
  return ipofNameStart(c) || (c >= 0x30 && c <= 0x39);
}

/**
 * Where a declaration's code begins, past any version string.
 * @param {Uint8Array} data
 * @param {number} off Offset of the type byte.
 * @param {string} name
 * @returns {number}
 */
function ipofBodyStart(data, off, name) {
  const i = off + 1 + name.length + 1 + 4;
  if (data[i] === 0x0a) {
    // skip a non-empty version string
    for (let j = i + 1; j < Math.min(data.length, i + 64); j += 1) {
      if (data[j] === 0x0a) return j > i + 1 ? j : i + 1;
    }
  }
  return i + 1;
}

/**
 * Match one declaration at `at`, or null.
 * @param {Uint8Array} data
 * @param {number} at Offset of the candidate type byte.
 * @returns {{off: number, typ: string, name: string, id: number}|null}
 */
function ipofMatchDecl(data, at) {
  const typ = IPOF_DECL_TYPES[data[at]];
  if (!typ) return null;
  let i = at + 1;
  if (!ipofNameStart(data[i])) return null;
  const nameLo = i;
  i += 1;
  while (i < data.length && i - nameLo <= 60 && ipofNameChar(data[i])) i += 1;
  if (data[i] !== 0x0a) return null;
  const name = ipofLatin1(data, nameLo, i);
  i += 1;
  if (i + 4 > data.length) return null;
  const id = ipofUint(data, i, 4);
  i += 4;
  if (data[i] !== 0x0a) return null;
  i += 1;
  // optional version string, then the \x00 block header
  let j = i;
  const cap = Math.min(data.length, i + 33);
  while (j < cap && data[j] !== 0x0a) {
    if (data[j] < 0x20 || data[j] > 0x7e) return null;
    j += 1;
  }
  if (j >= cap || data[j] !== 0x0a) return null;
  if (data[j + 1] !== 0x00) return null;
  return { off: at, typ, name, id };
}

/**
 * Every procedure declaration in the code region, in file order.
 * @param {Uint8Array} data
 * @param {number} end End of the code region.
 * @returns {Array<{off: number, typ: string, name: string, id: number}>}
 */
function ipofFindDecls(data, end) {
  const out = [];
  const cap = Math.min(end, data.length);
  for (let i = 0; i < cap; i += 1) {
    if (!IPOF_DECL_TYPES[data[i]]) continue;
    const d = ipofMatchDecl(data, i);
    // larger ids are not proc ids
    if (d && d.id <= 2000) out.push(d);
  }
  return out;
}

/**
 * The include names (leading strings) and DLL imports (`lib::Function:sig%...`)
 * from the Constant Data entries.
 * @param {Array<Array>} entries The pool entries.
 * @returns {{includes: string[], imports: Object<number, string>}} Imports by pool index.
 */
function ipofConstantData(entries) {
  const includes = [];
  for (const e of entries) {
    if (e[0] !== 's') break;
    includes.push(e[1]);
  }
  const imports = {};
  entries.forEach((e, i) => {
    if (e[0] === 's' && e[1].indexOf('::') >= 0 && e[1].indexOf('%') >= 0) {
      imports[i] = e[1].split('::')[1].split(':')[0];
    }
  });
  return { includes, imports };
}

/**
 * The include names read straight from the bytes, for when the pool didn't decode.
 * @param {Uint8Array} data
 * @returns {string[]}
 */
function ipofIncludesFromBytes(data) {
  const marker = [0x12].concat(
    Array.from('Constant Data').map((c) => c.charCodeAt(0)),
    [0x0a]
  );
  const hits = ipofFindAll(data, marker, 0, data.length);
  if (!hits.length) return [];
  const out = [];
  let i = hits[0] + marker.length;
  while (i < data.length && data[i] === 6) {
    const j = ipofFindNl(data, i + 1, data.length);
    if (j < 0) break;
    out.push(ipofLatin1(data, i + 1, j));
    i = j + 1;
  }
  return out;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ipofFindDecls,
    ipofBodyStart,
    ipofConstantData,
    ipofIncludesFromBytes,
    IPOF_DECL_TYPES,
  };
}
