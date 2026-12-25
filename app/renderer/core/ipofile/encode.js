/**
 * @file Writes an exec object back to .IPO container bytes; the inverse of
 * ipofDecodeExec.
 *
 *     HEADER   <u8 verHi> <u8 verLo> <magic> 0a
 *     BLOCK*   <u8 type> <name> 0a <u16 id> <u16 flags>
 *              <arg1> 0a <arg2> 0a <u8 marker> <u16 size> <payload>
 *
 * Each ITEM / LINE token starts its own block. Fields with no token come from
 * `exec.container` when present, else IPOF_ENCODE_DEFAULTS.
 */

/** Block type bytes. */
const IPOF_BLOCK_SCREEN = 0x01;
const IPOF_BLOCK_MENU = 0x02;
const IPOF_BLOCK_STATEMACHINE = 0x03;
// 0x04, the logic table, is never written from tokens
const IPOF_BLOCK_FUNCTION = 0x05;
const IPOF_BLOCK_GLOBALDATA = 0x11;
const IPOF_BLOCK_CONSTANTDATA = 0x12;
const IPOF_BLOCK_SCREENFUNC = 0x21;
const IPOF_BLOCK_LINEFUNC = 0x22;
const IPOF_BLOCK_MENUITEMFUNC = 0x24;
const IPOF_BLOCK_STATEFUNC = 0x25;

/** Declaration kind -> block type byte; both state kinds are type 3. */
const IPOF_KIND_BLOCK = {
  screen: IPOF_BLOCK_SCREEN,
  menu: IPOF_BLOCK_MENU,
  state: IPOF_BLOCK_STATEMACHINE,
  statemachine: IPOF_BLOCK_STATEMACHINE,
  func: IPOF_BLOCK_FUNCTION,
};

/**
 * The block type of a proc's section.
 * @param {number} parent The proc's block type.
 * @param {number} index The section's position, from 0.
 * @returns {number}
 */
function ipofSubBlockType(parent, index) {
  if (parent === IPOF_BLOCK_MENU) return IPOF_BLOCK_MENUITEMFUNC;
  if (parent === IPOF_BLOCK_STATEMACHINE) return IPOF_BLOCK_STATEFUNC;
  return index === 0 ? IPOF_BLOCK_SCREENFUNC : IPOF_BLOCK_LINEFUNC;
}

/** Container fields for an exec compiled from source. */
const IPOF_ENCODE_DEFAULTS = {
  verHi: 5,
  verLo: 0,
  magic: 'TEST-Infotext',
  marker: 0,
};

/** Declared global type -> Global Data byte. */
const IPOF_GLOBAL_CODE = {
  void: 0x00,
  bool: 0x01,
  byte: 0x02,
  int: 0x03,
  long: 0x04,
  real: 0x05,
  string: 0x06,
};

/** Pool type letter -> v5.x ValueType byte. */
const IPOF_TAG_VT5 = { b: 0x01, y: 0x02, i: 0x03, l: 0x04, d: 0x05, s: 0x06 };

/** Pool type letter -> v1.x ValueType byte. */
const IPOF_TAG_VT1 = { b: 0x01, i: 0x02, l: 0x03, s: 0x04, d: 0x05 };

/**
 * @param {number} verHi Container major version.
 * @returns {Object<string, number>} Type letter -> ValueType byte.
 */
function ipofVtTable(verHi) {
  return verHi === 1 ? IPOF_TAG_VT1 : IPOF_TAG_VT5;
}

/**
 * A growable byte buffer.
 */
class IpofWriter {
  constructor() {
    this.buf = new Uint8Array(1024);
    this.len = 0;
  }

  /**
   * Make room for `n` more bytes.
   * @param {number} n
   * @returns {void}
   */
  need(n) {
    if (this.len + n <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < this.len + n) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
  }

  /**
   * @param {number} v Low 8 bits are written.
   * @returns {void}
   */
  u8(v) {
    this.need(1);
    this.buf[this.len] = v & 0xff;
    this.len += 1;
  }

  /**
   * Little-endian 16-bit.
   * @param {number} v
   * @returns {void}
   */
  u16(v) {
    this.u8(v);
    this.u8(v >> 8);
  }

  /**
   * Little-endian 32-bit.
   * @param {number} v
   * @returns {void}
   */
  u32(v) {
    this.u16(v);
    this.u16(v >>> 16);
  }

  /**
   * Little-endian double.
   * @param {number} v
   * @returns {void}
   */
  f64(v) {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setFloat64(0, v, true);
    this.raw(b);
  }

  /**
   * @param {Uint8Array|number[]} b
   * @returns {void}
   */
  raw(b) {
    this.need(b.length);
    for (let i = 0; i < b.length; i += 1) this.buf[this.len + i] = b[i] & 0xff;
    this.len += b.length;
  }

  /**
   * Append text as Latin-1; throws on any character above U+00FF.
   * @param {string} s
   * @param {string} what For the error message.
   * @returns {void}
   */
  latin1(s, what) {
    const str = String(s === undefined || s === null ? '' : s);
    this.need(str.length);
    for (let i = 0; i < str.length; i += 1) {
      const c = str.charCodeAt(i);
      if (c > 0xff) {
        throw new Error(
          `${what}: "${str}" holds a character the container cannot store ` +
            `(U+${c.toString(16).toUpperCase()}); .IPO text is Latin-1`
        );
      }
      this.buf[this.len + i] = c;
    }
    this.len += str.length;
  }

  /**
   * Append text and its 0x0a terminator.
   * @param {string} s Must not hold a line feed, which ends the text.
   * @param {string} what For the error message.
   * @returns {void}
   */
  strz(s, what) {
    if (String(s).indexOf('\n') >= 0)
      throw new Error(`${what}: .IPO text cannot hold a line feed`);
    this.latin1(s, what);
    this.u8(0x0a);
  }

  /**
   * A copy of the bytes written.
   * @returns {Uint8Array}
   */
  bytes() {
    return this.buf.slice(0, this.len);
  }
}

/**
 * Encode one token as its 4-byte instruction word; the inverse of walk().
 * @param {IpofWriter} w
 * @param {Object} t The token.
 * @param {number} base Byte offset of the block's first word, for jumps.
 * @param {string} where The proc name, for errors.
 * @returns {void}
 */
function ipofEncodeToken(w, t, base, where) {
  /**
   * @param {number} b0 Opcode.
   * @param {number} b1 First operand byte.
   * @param {number} u16 Second operand word.
   * @returns {void}
   */
  const word = (b0, b1, u16) => {
    w.u8(b0);
    w.u8(b1);
    w.u16(u16);
  };
  switch (t.op) {
    case 'const':
      word(0x01, 0x01, t.n);
      return;
    case 'var':
      word(t.ref ? 0x03 : 0x01, t.sc, t.n);
      return;
    case 'store':
      word(t.ref ? 0x07 : 0x06, t.sc, t.n);
      return;
    case 'decl': {
      const code = IPOF_DECL_LOCAL_CODE[t.type];
      if (code === undefined)
        throw new Error(`${where}: no local type byte for "${t.type}"`);
      word(0x08, code, 0);
      return;
    }
    case 'procref':
      // a by-reference parameter passed on is written as itself
      word(t.param ? 0x01 : 0x02, t.kind, t.n);
      return;
    case 'binop':
      // the operator sits in the middle two bytes
      w.u8(0x09);
      w.u16(t.n);
      w.u8(0x00);
      return;
    case 'block':
      word(0x0a, 0x00, t.dwords);
      return;
    case 'jump':
    case 'jfalse': {
      const rel = (t.to - base) / 4;
      if (!Number.isInteger(rel) || rel < 0 || rel > 0xffff) {
        throw new Error(
          `${where}: a ${t.op} to byte ${t.to} is not a dword offset from ` +
            `block base ${base}; the exec's offsets are inconsistent`
        );
      }
      word(t.op === 'jump' ? 0x0a : 0x0b, 0x00, rel);
      return;
    }
    case 'ret':
      word(0x0e, 0x00, 0);
      return;
    case 'endproc':
      word(0x0d, 0x00, 0);
      return;
    case 'dllcall':
      word(0x0d, 0x01, t.n);
      return;
    case 'stmt':
      word(0x05, 0x00, t.n);
      return;
    case 'calluser':
      word(0x0c, 0x80, t.n);
      return;
    case 'call':
      word(0x0c, 0x81, t.n);
      return;
    case 'frame':
      word(0x0f, 0x00, 0);
      return;
    case 'unk': {
      // unknown word, kept as hex
      const hex = String(t.bytes || '');
      if (!/^[0-9a-f]{8}$/i.test(hex))
        throw new Error(`${where}: an unk token carries no 4 bytes ("${hex}")`);
      for (let i = 0; i < 4; i += 1) w.u8(parseInt(hex.substr(i * 2, 2), 16));
      return;
    }
    case 'state':
      // `%NAME \n <u32 index> 0a`
      w.strz(t.name, `${where}: state label`);
      w.u32(t.index);
      w.u8(0x0a);
      return;
    default:
      throw new Error(`${where}: cannot encode a "${t.op}" token`);
  }
}

/** Local type name -> opcode-08 operand byte. */
const IPOF_DECL_LOCAL_CODE = (() => {
  const out = {};
  for (const k of Object.keys(IPOF_DECL_LOCALS))
    out[IPOF_DECL_LOCALS[k]] = Number(k);
  return out;
})();

/**
 * Split a proc's tokens at each ITEM / LINE / state into blocks.
 * @param {Object[]} toks
 * @returns {Array<{head: Object|null, toks: Object[]}>} First is the proc's own body.
 */
function ipofSplitSections(toks) {
  const out = [{ head: null, toks: [] }];
  for (const t of toks || []) {
    if (t.op === 'ITEM' || t.op === 'LINE' || t.op === 'state')
      out.push({ head: t, toks: [] });
    else out[out.length - 1].toks.push(t);
  }
  return out;
}

/**
 * Write one block header and its code payload.
 * @param {IpofWriter} w
 * @param {Object} b The block: type, name, id, flags, arg1, arg2, marker.
 * @param {Object[]} toks
 * @param {string} where The proc name, for errors.
 * @returns {void}
 */
function ipofWriteCodeBlock(w, b, toks, where) {
  w.u8(b.type);
  w.strz(b.name || '', `${where}: block name`);
  w.u16(b.id || 0);
  w.u16(b.flags || 0);
  w.strz(b.arg1 || '', `${where}: block arg1`);
  w.strz(b.arg2 || '', `${where}: block arg2`);
  w.u8(b.marker === undefined ? IPOF_ENCODE_DEFAULTS.marker : b.marker);
  // size is in instruction words, not tokens
  const body = new IpofWriter();
  const base = 0;
  for (const t of toks) ipofEncodeToken(body, t, base, where);
  if (body.len % 4 !== 0) {
    throw new Error(
      `${where}: a block payload of ${body.len} bytes is not a whole number ` +
        'of instruction words'
    );
  }
  if (body.len / 4 > 0xffff)
    throw new Error(`${where}: too long for one block`);
  w.u16(body.len / 4);
  w.raw(body.bytes());
}

/**
 * Make jump targets relative to the block start.
 * @param {Object[]} toks
 * @param {number} origin The block's absolute start, or null.
 * @returns {Object[]}
 */
function ipofRebaseJumps(toks, origin) {
  if (origin === null || origin === undefined) return toks;
  return toks.map((t) => {
    if (t.op !== 'jump' && t.op !== 'jfalse') return t;
    return Object.assign({}, t, { to: t.to - origin });
  });
}

/**
 * The instructions of one block, without the size words the decoder lists as
 * `block` and as the jump after a state label. A state's jumps count from the
 * proc's own block.
 * @param {{head: Object|null, toks: Object[]}} part From ipofSplitSections.
 * @param {Object[]} all The whole proc's tokens.
 * @returns {Object[]} Jump targets relative to the block.
 */
function ipofBlockTokens(part, all) {
  const { head, toks } = part;
  const own =
    all.length && all[0].op === 'block' && typeof all[0].at === 'number'
      ? all[0].at + 4
      : ipofFirstAt(all);
  if (!head) {
    const body = toks.length && toks[0].op === 'block' ? toks.slice(1) : toks;
    return ipofRebaseJumps(body, own);
  }
  if (head.op === 'state') {
    const body = toks.length && toks[0].op === 'jump' ? toks.slice(1) : toks;
    return ipofRebaseJumps(body, own);
  }
  return ipofRebaseJumps(toks, ipofFirstAt(toks));
}

/**
 * The first token offset in a list, or null.
 * @param {Object[]} toks
 * @returns {number|null}
 */
function ipofFirstAt(toks) {
  for (const t of toks) if (typeof t.at === 'number') return t.at;
  return null;
}

/**
 * Encode a constant pool entry.
 * @param {IpofWriter} w
 * @param {Array} e `[typeLetter, value]`.
 * @param {Object<string, number>} vt Type letter -> ValueType byte.
 * @param {number} i For errors.
 * @returns {void}
 */
function ipofWritePoolEntry(w, e, vt, i) {
  const tag = e[0];
  const v = e[1];
  const t = vt[tag];
  if (t === undefined)
    throw new Error(`constant ${i}: no ValueType for a "${tag}" literal`);
  w.u8(t);
  if (tag === 's') {
    w.strz(v, `constant ${i}`);
    return;
  }
  if (tag === 'd') {
    w.f64(Number(v));
    return;
  }
  if (tag === 'b' || tag === 'y') {
    const n = Number(v);
    if (!Number.isInteger(n) || n < -0x80 || n > 0xff)
      throw new Error(`constant ${i}: ${n} does not fit a byte`);
    w.u8(n);
    return;
  }
  if (tag === 'i') {
    // an int is 16 bits; refuse rather than write a different number
    const n = Number(v);
    if (!Number.isInteger(n) || n < -0x8000 || n > 0xffff) {
      throw new Error(
        `constant ${i}: ${n} does not fit the container's 16-bit int; ` +
          'declare the literal as a long'
      );
    }
    w.u16(n);
    return;
  }
  if (tag === 'l') {
    const n = Number(v);
    if (!Number.isInteger(n) || n < -0x80000000 || n > 0xffffffff)
      throw new Error(`constant ${i}: ${n} does not fit a 32-bit long`);
    w.u32(n);
    return;
  }
  throw new Error(`constant ${i}: cannot encode a "${tag}" literal`);
}

/**
 * Rebuild the constant pool from the include names and the `const` tokens.
 * @param {Object} exec
 * @returns {Array<Array>} Entries by index.
 */
function ipofPoolFromTokens(exec) {
  const byIndex = (exec.includes || []).map((s) => ['s', s]);
  for (const name of Object.keys(exec.procs || {})) {
    for (const t of exec.procs[name] || []) {
      if (t.op !== 'const') continue;
      if (byIndex[t.n] !== undefined) continue;
      let tag = t.t;
      // an int too big for 16 bits is stored as a long
      if (tag === 'i') {
        const n = Number(t.v);
        if (Number.isInteger(n) && (n < -0x8000 || n > 0xffff)) tag = 'l';
      }
      byIndex[t.n] = [tag, t.v];
    }
  }
  for (let i = 0; i < byIndex.length; i += 1) {
    // fill unused indexes so later ones don't shift
    if (byIndex[i] === undefined) byIndex[i] = ['i', 0];
  }
  return byIndex;
}

/**
 * Encode an exec object as .IPO bytes; a recorded `exec.container` is written
 * back byte-exact, otherwise the file is rebuilt from the tokens.
 * @param {Object} exec From ipofDecodeExec or the compiler.
 * @param {Object} [opts]
 * @param {number} [opts.verHi] Container major version.
 * @param {number} [opts.verLo] Container minor version.
 * @param {string} [opts.magic] Container magic string.
 * @returns {Uint8Array} The .IPO bytes.
 */
function ipofEncode(exec, opts) {
  const o = opts || {};
  const c = exec && exec.container ? exec.container : null;
  if (c && c.blocks) return ipofEncodeContainer(c, o);
  return ipofEncodeFromTokens(exec, o);
}

/**
 * Write a recorded container block for block.
 * @param {Object} c
 * @param {Object} o Version and magic overrides.
 * @returns {Uint8Array}
 */
function ipofEncodeContainer(c, o) {
  const w = new IpofWriter();
  w.u8(o.verHi === undefined ? c.verHi : o.verHi);
  w.u8(o.verLo === undefined ? c.verLo : o.verLo);
  w.strz(o.magic === undefined ? c.magic : o.magic, 'the file magic');
  for (const b of c.blocks) {
    w.u8(b.type);
    w.strz(b.name || '', 'a block name');
    w.u16(b.id || 0);
    w.u16(b.flags || 0);
    w.strz(b.arg1 || '', 'a block arg1');
    w.strz(b.arg2 || '', 'a block arg2');
    w.u8(b.marker || 0);
    w.u16(b.size || 0);
    w.raw(b.payload);
  }
  return w.bytes();
}

/**
 * Build a container from the exec's tokens.
 * @param {Object} exec
 * @param {Object} o Version and magic overrides.
 * @returns {Uint8Array}
 */
function ipofEncodeFromTokens(exec, o) {
  if (!exec || !exec.procs) throw new Error('ipofEncode: not an exec object');
  const verHi = o.verHi === undefined ? IPOF_ENCODE_DEFAULTS.verHi : o.verHi;
  const verLo = o.verLo === undefined ? IPOF_ENCODE_DEFAULTS.verLo : o.verLo;
  const magic = o.magic === undefined ? IPOF_ENCODE_DEFAULTS.magic : o.magic;
  const w = new IpofWriter();
  w.u8(verHi);
  w.u8(verLo);
  w.strz(magic, 'the file magic');
  // proc name -> kind and id
  const kindOf = {};
  const idOf = {};
  for (const key of Object.keys(exec.byid || {})) {
    const cut = key.indexOf(':');
    kindOf[exec.byid[key]] = key.slice(0, cut);
    idOf[exec.byid[key]] = Number(key.slice(cut + 1));
  }
  // a reader takes the global types for part of the last proc, which only a
  // function, ending in ret, survives
  const names = Object.keys(exec.procs);
  const lastFunc = names.filter((n) => (kindOf[n] || 'func') === 'func').pop();
  if (lastFunc) names.push(...names.splice(names.indexOf(lastFunc), 1));
  for (const name of names) {
    const kind = kindOf[name] || 'func';
    const type = IPOF_KIND_BLOCK[kind];
    if (type === undefined)
      throw new Error(`${name}: no block type for a "${kind}" declaration`);
    const parts = ipofSplitSections(exec.procs[name]);
    parts.forEach((part, k) => {
      const head = part.head;
      const toks = ipofBlockTokens(part, exec.procs[name]);
      if (k === 0) {
        ipofWriteCodeBlock(
          w,
          {
            type,
            name,
            id: idOf[name] || 0,
            flags: 0,
            arg1: '',
            arg2: '',
            marker: IPOF_ENCODE_DEFAULTS.marker,
          },
          toks,
          name
        );
        return;
      }
      const state = head.op === 'state';
      ipofWriteCodeBlock(
        w,
        {
          type: ipofSubBlockType(type, k - 1),
          name: state ? head.name.slice(1) : '',
          id: state ? head.index : 0,
          flags: head.nr || 0,
          arg1: head.label || '',
          arg2: head.keys || '',
          marker: IPOF_ENCODE_DEFAULTS.marker,
        },
        toks,
        name
      );
    });
  }
  // global slot types, then the pool
  const globals =
    (exec.container && exec.container.globals) ||
    (exec.globals || []).map((t) => IPOF_GLOBAL_CODE[t]);
  w.u8(IPOF_BLOCK_GLOBALDATA);
  w.strz('Global Data', 'the global block name');
  w.u16(0);
  w.u16(0);
  w.strz('', 'the global block arg1');
  w.strz('', 'the global block arg2');
  w.u8(IPOF_ENCODE_DEFAULTS.marker);
  w.u16(globals.length);
  w.raw(globals);
  const pool = ipofPoolFromTokens(exec);
  const vt = ipofVtTable(verHi);
  const body = new IpofWriter();
  pool.forEach((e, i) => ipofWritePoolEntry(body, e, vt, i));
  w.u8(IPOF_BLOCK_CONSTANTDATA);
  w.strz('Constant Data', 'the constant block name');
  w.u16(0);
  w.u16(0);
  w.strz('', 'the constant block arg1');
  w.strz('', 'the constant block arg2');
  w.u8(IPOF_ENCODE_DEFAULTS.marker);
  w.u16(pool.length);
  w.raw(body.bytes());
  return w.bytes();
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ipofEncode,
    IpofWriter,
    ipofEncodeToken,
    ipofWritePoolEntry,
    ipofPoolFromTokens,
    ipofSplitSections,
    ipofSubBlockType,
    ipofVtTable,
    IPOF_ENCODE_DEFAULTS,
    IPOF_TAG_VT5,
    IPOF_TAG_VT1,
    IPOF_KIND_BLOCK,
  };
}
