/**
 * @file Coding codec: a field's logical value to and from the exact coding
 * bytes, lossless both ways. Pure; published as `CodingEncode`.
 *
 * A field (`rule`) gives its byte offset (`word`), width in bytes (`byte`),
 * first-byte bit mask (`mask`) and that mask's shift (`shift`).
 */

/**
 * One coding field from datenmap.js; user rows add `custom: true`.
 * @typedef {Object} DatenField
 * @property {string} name
 * @property {number} [id] - custom rows from 0xF000 up.
 * @property {number} block
 * @property {number} word - byte offset.
 * @property {number} byte - width in bytes.
 * @property {number} mask - first byte's mask.
 * @property {number[]} [masks] - the mask as bytes, high first, repeated along the field.
 * @property {number} shift - trailing zeros of `mask`.
 * @property {Array<[string, string]>} values - `[optionName, hex]` pairs.
 * @property {string} [unit] - 'h' (default), 'd', 'a', 'A', 'b'.
 * @property {Array<[string, number]>} [ops] - `[opChar, operand]` list.
 * @property {boolean} [dir] - a property field (VIN, date, keys).
 * @property {string} [label]
 * @property {boolean} [custom]
 * @property {string} [note]
 */

/**
 * A staged change.
 * @typedef {Object} StagedEdit
 * @property {DatenField} rule
 * @property {number|string|ArrayLike<number>} [value] - number up to 4 bytes,
 *   else hex or bytes.
 * @property {string} [hex] - instead of `value`, in fieldHex form.
 */

(function (root) {
  'use strict';

  const U32 = 0xffffffff;
  const MOD36_RADIX = 36;
  /**
   * To unsigned 32-bit.
   * @param {number} n
   * @returns {number}
   */
  const u32 = (n) => n >>> 0;

  // ---- operations ----
  /**
   * Apply one operation in the read direction.
   * @param {string} op - '!', '&', '*', '+', '-', '/', '>', '^' or '|'.
   * @param {number} operand
   * @param {number} value
   * @returns {number} unknown ops pass through.
   */
  function applyOp(op, operand, value) {
    value = u32(value);
    const n = u32(operand);
    switch (op) {
      case '!':
        return u32(value ^ U32);
      case '&':
        return u32(value & n);
      case '*':
        return u32(Math.imul(value, n));
      case '+':
        return u32(value + n);
      case '-':
        return u32(value - n);
      case '/':
        return u32(n === 0 ? value : Math.floor(value / n));
      case '>':
        return u32((value >>> n) & (n >= 32 ? 0 : ((1 << (32 - n)) - 1) >>> 0));
      case '^':
        return u32(value ^ n);
      case '|':
        return u32(value | n);
      default:
        return value;
    }
  }

  /**
   * Apply the inverse of one operation, for encoding.
   * @param {string} op
   * @param {number} operand
   * @param {number} value
   * @returns {number}
   */
  function applyOpInverse(op, operand, value) {
    value = u32(value);
    const n = u32(operand);
    switch (op) {
      case '!':
        return u32(value ^ U32);
      case '+':
        return u32(value - n);
      case '-':
        return u32(value + n);
      case '>':
        return u32((n >= 32 ? 0 : value << n) & U32);
      case '*':
        return u32(n === 0 ? value : Math.floor(value / n));
      case '/':
        return u32(Math.imul(value, n));
      case '&':
        return u32(value & n);
      case '|':
        return u32(value | n);
      case '^':
        return u32(value ^ n);
      default:
        return value;
    }
  }

  // ---- units ----
  // Units are a display choice; all but 'A' (base-36) and 'b' (bitstring)
  // read the bytes as a little-endian integer.
  /**
   * Masked, shifted bytes to the value before operations.
   * @param {string|undefined} unit - default 'h'.
   * @param {number[]} bytes
   * @returns {number}
   */
  function einheitDecode(unit, bytes) {
    const u = unit || 'h';
    if (u === 'A') {
      // One base-36 digit per byte, most significant first.
      let v = 0;
      for (let i = 0; i < bytes.length; i++) {
        const c = bytes[i] & 0xff;
        let d;
        if (c >= 0x30 && c <= 0x39) d = c - 0x30;
        else if (c >= 0x41 && c <= 0x5a)
          d = c - 0x37; // 'A'-'Z' -> 10..35
        else d = 0;
        v = v * MOD36_RADIX + d;
      }
      return u32(v);
    }
    if (u === 'b') {
      // Bitstring: a '1' at position i sets bit i.
      let v = 0;
      for (let i = 0; i < bytes.length; i++) {
        if ((bytes[i] & 0xff) === 0x31) v |= 1 << i;
      }
      return u32(v);
    }
    let v = 0;
    for (let i = 0; i < bytes.length; i++) v |= (bytes[i] & 0xff) << (8 * i);
    return u32(v);
  }

  /**
   * A value to `width` bytes before mask and shift; inverse of einheitDecode.
   * @param {string|undefined} unit - default 'h'.
   * @param {number} value
   * @param {number} width
   * @returns {number[]}
   */
  function einheitEncode(unit, value, width) {
    const u = unit || 'h';
    const out = new Array(width).fill(0);
    value = u32(value);
    if (u === 'A') {
      let v = value;
      for (let i = width - 1; i >= 0; i--) {
        const d = v % MOD36_RADIX;
        v = Math.floor(v / MOD36_RADIX);
        out[i] = d < 10 ? 0x30 + d : 0x41 + d - 10;
      }
      return out;
    }
    if (u === 'b') {
      for (let i = 0; i < width; i++) out[i] = (value >>> i) & 1 ? 0x31 : 0x30;
      return out;
    }
    for (let i = 0; i < width; i++) out[i] = (value >>> (8 * i)) & 0xff;
    return out;
  }

  /**
   * The unit to use: 'A' and 'b' only apply to whole bytes, else 'h'.
   * @param {DatenField} rule
   * @param {number} width
   * @returns {string|undefined}
   */
  function textUnit(rule, width) {
    const u = rule.unit;
    if (u !== 'A' && u !== 'b') return u;
    for (let i = 0; i < width; i++) if (maskAt(rule, i) !== 0xff) return 'h';
    return u;
  }

  // ---- masks ----
  /**
   * First byte's mask, default 0xFF.
   * @param {DatenField} rule
   * @returns {number}
   */
  function firstMask(rule) {
    return rule.mask === undefined || rule.mask === null
      ? 0xff
      : rule.mask & 0xff;
  }
  /**
   * First byte's shift, default 0.
   * @param {DatenField} rule
   * @returns {number}
   */
  function firstShift(rule) {
    return rule.shift || 0;
  }

  // A field's mask list is one mask of that many bytes, high byte first,
  // repeated along the field. Each repeat's value sits shifted down to bit 0
  // of the mask.
  /**
   * The mask list a field repeats along its bytes.
   * @param {DatenField} rule
   * @returns {number[]}
   */
  function maskList(rule) {
    return Array.isArray(rule.masks) && rule.masks.length
      ? rule.masks
      : [firstMask(rule)];
  }
  /**
   * The mask of a field's byte.
   * @param {DatenField} rule
   * @param {number} i - 0 = at `word`.
   * @returns {number}
   */
  function maskAt(rule, i) {
    const list = maskList(rule);
    return list[i % list.length] & 0xff;
  }
  /**
   * Why a field's bits cannot be told from its mask list, or null.
   * @param {DatenField} rule
   * @returns {string|null}
   */
  function fieldProblem(rule) {
    if (!Array.isArray(rule.masks) || rule.masks.length < 2) return null;
    const width = rule.byte || 1;
    const n = rule.masks.length;
    if (width % n)
      return `${rule.name}: its ${n}-byte mask does not divide its ${width} bytes`;
    // A list filled out to the field's width hides how often its mask repeats.
    if (n === width && width > 2 && rule.masks.some((m) => (m & 0xff) !== 0xff))
      return `${rule.name}: this coding data lists its mask padded to ${width} bytes; it is not read or written until the coding data is rebuilt`;
    return null;
  }
  /**
   * A mask list as one number, with its trailing zero count.
   * @param {number[]} list
   * @returns {{mask: bigint, shift: bigint}}
   */
  function wideMask(list) {
    let mask = 0n;
    for (const m of list) mask = (mask << 8n) | BigInt(m & 0xff);
    let shift = 0n;
    if (mask) while (!((mask >> shift) & 1n)) shift++;
    return { mask, shift };
  }
  /**
   * A field's bytes with each repeat masked and shifted down.
   * @param {DatenField} rule
   * @param {ArrayLike<number>} netto
   * @returns {number[]}
   */
  function liftBytes(rule, netto) {
    const width = rule.byte || 1;
    const at = rule.word || 0;
    const list = maskList(rule);
    const out = new Array(width);
    if (list.length === 1) {
      const m = list[0] & 0xff;
      const sh = Array.isArray(rule.masks) ? shiftOf(m) : firstShift(rule);
      for (let i = 0; i < width; i++)
        out[i] = ((netto[at + i] & m) >>> sh) & 0xff;
      return out;
    }
    const n = list.length;
    const { mask, shift } = wideMask(list);
    for (let i = 0; i < width; i += n) {
      let v = 0n;
      for (let k = 0; k < n; k++)
        v = (v << 8n) | BigInt((netto[at + i + k] ?? 0) & 0xff);
      v = (v & mask) >> shift;
      for (let k = n - 1; k >= 0; k--) {
        out[i + k] = Number(v & 0xffn);
        v >>= 8n;
      }
    }
    return out.slice(0, width);
  }
  /**
   * Put a field's bytes back under its mask, touching only its own bits.
   * @param {DatenField} rule
   * @param {ArrayLike<number>} bytes - as liftBytes gives them.
   * @param {Uint8Array|number[]} netto - mutated.
   * @param {boolean} strict - throw on a value that does not fit the mask.
   * @returns {void}
   * @throws {Error} on a field whose bits cannot be told, or a value that
   *   does not fit when `strict`.
   */
  function placeBytes(rule, bytes, netto, strict) {
    const problem = fieldProblem(rule);
    if (problem) throw new Error(problem);
    const at = rule.word || 0;
    const list = maskList(rule);
    const count = Math.min(rule.byte || 1, bytes.length);
    if (list.length === 1) {
      const m = list[0] & 0xff;
      const sh = Array.isArray(rule.masks) ? shiftOf(m) : firstShift(rule);
      for (let i = 0; i < count; i++) {
        const b = bytes[i] & 0xff;
        if (strict && ((b << sh) & ~m) !== 0)
          throw new Error(
            `${rule.name}: 0x${toHex(b)} does not fit mask 0x${toHex(m)}`
          );
        netto[at + i] =
          ((netto[at + i] & (~m & 0xff)) | ((b << sh) & m)) & 0xff;
      }
      return;
    }
    const n = list.length;
    const { mask, shift } = wideMask(list);
    for (let i = 0; i + n <= count; i += n) {
      let v = 0n;
      let held = 0n;
      for (let k = 0; k < n; k++) {
        v = (v << 8n) | BigInt(bytes[i + k] & 0xff);
        held = (held << 8n) | BigInt(netto[at + i + k] & 0xff);
      }
      if (strict && ((v << shift) & ~mask) !== 0n)
        throw new Error(
          `${rule.name}: 0x${v.toString(16)} does not fit mask 0x${mask.toString(16)}`
        );
      let next = (held & ~mask) | ((v << shift) & mask);
      for (let k = n - 1; k >= 0; k--) {
        netto[at + i + k] = Number(next & 0xffn);
        next >>= 8n;
      }
    }
  }
  /**
   * A mask's trailing zero count.
   * @param {number} m
   * @returns {number}
   */
  function shiftOf(m) {
    let sh = 0;
    while (m && !((m >> sh) & 1)) sh++;
    return sh;
  }

  // Fields wider than 4 bytes are buffers, valued as lowercase hex in address order.
  const MAX_NUMERIC_WIDTH = 4;
  /**
   * Wider than 4 bytes?
   * @param {DatenField} rule
   * @returns {boolean}
   */
  function isBuffer(rule) {
    return (rule.byte || 1) > MAX_NUMERIC_WIDTH;
  }
  const HEX = '0123456789abcdef';
  /**
   * Byte to two lowercase hex chars.
   * @param {number} b
   * @returns {string}
   */
  const toHex = (b) => HEX[(b >> 4) & 0xf] + HEX[b & 0xf];

  // ---- decode ----
  /**
   * Read a field's logical value from a coding image.
   * @param {DatenField} rule
   * @param {ArrayLike<number>} netto
   * @returns {number|string} number up to 4 bytes, else hex.
   */
  function decodeField(rule, netto) {
    const width = rule.byte || 1;

    const bytes = liftBytes(rule, netto);
    if (isBuffer(rule)) {
      // No operations on buffers.
      let s = '';
      for (let i = 0; i < width; i++) s += toHex(bytes[i]);
      return s;
    }

    let value = einheitDecode(textUnit(rule, width), bytes);
    const ops = rule.ops || [];
    for (let k = 0; k < ops.length; k++)
      value = applyOp(ops[k][0], ops[k][1], value);
    return u32(value);
  }

  // ---- encode ----
  /**
   * Write a field's logical value into a coding image, touching only its own bits.
   * @param {DatenField} rule
   * @param {number|string|ArrayLike<number>} value - buffers take hex or bytes.
   * @param {Uint8Array|number[]} netto - mutated.
   * @returns {Uint8Array|number[]} the same `netto`.
   */
  function encodeField(rule, value, netto) {
    const width = rule.byte || 1;

    if (isBuffer(rule)) {
      let bytes;
      if (typeof value === 'string') {
        bytes = [];
        for (let i = 0; i + 1 < value.length; i += 2)
          bytes.push(parseInt(value.substr(i, 2), 16) & 0xff);
      } else {
        bytes = Array.from(value, (b) => b & 0xff);
      }
      // A short value leaves the remaining bytes as they are.
      placeBytes(rule, bytes, netto, false);
      return netto;
    }

    // Undo the operations in reverse order.
    let v = u32(/** @type {number} */ (value));
    const ops = rule.ops || [];
    for (let k = ops.length - 1; k >= 0; k--)
      v = applyOpInverse(ops[k][0], ops[k][1], v);

    const enc = einheitEncode(textUnit(rule, width), v, width);

    // Touch only the mask's bits, so neighbours sharing a byte survive.
    placeBytes(rule, enc, netto, false);
    return netto;
  }

  // ---- option form ----
  // A coding description writes an option value as the field's bytes in
  // address order, each repeat shifted down to bit 0 of its mask.
  /**
   * A field's value in option form, as lowercase hex.
   * @param {DatenField} rule
   * @param {ArrayLike<number>} netto
   * @returns {string|null} null when outside the image, or its bits cannot
   *   be told.
   */
  function fieldHex(rule, netto) {
    const width = rule.byte || 1;
    const at = rule.word || 0;
    if (at < 0 || at + width > netto.length) return null;
    if (fieldProblem(rule)) return null;
    const bytes = liftBytes(rule, netto);
    let s = '';
    for (let i = 0; i < width; i++) s += toHex(bytes[i]);
    return s;
  }
  /**
   * Write an option-form value into an image, touching only the field's bits.
   * @param {DatenField} rule
   * @param {string} hex - two digits per byte.
   * @param {Uint8Array|number[]} netto - mutated.
   * @returns {Uint8Array|number[]} the same `netto`.
   * @throws {Error} on a wrong width, a value that doesn't fit its mask, a
   *   field outside the image, or one whose bits cannot be told.
   */
  function encodeFieldHex(rule, hex, netto) {
    const width = rule.byte || 1;
    const at = rule.word || 0;
    const text = String(hex).replace(/^0x/i, '');
    if (!/^[0-9a-fA-F]*$/.test(text) || text.length !== width * 2)
      throw new Error(
        `${rule.name}: a value of ${text.length / 2} bytes for a ${width}-byte function`
      );
    if (at < 0 || at + width > netto.length)
      throw new Error(`${rule.name}: outside the coding image`);
    const bytes = [];
    for (let i = 0; i < width; i++)
      bytes.push(parseInt(text.substr(i * 2, 2), 16));
    placeBytes(rule, bytes, netto, true);
    return netto;
  }

  /**
   * Apply staged edits onto a copy of the image read from the ECU, never onto zeros.
   * @param {ArrayLike<number>} netto
   * @param {StagedEdit[]} edits
   * @returns {Uint8Array} a new image.
   */
  function spliceEdits(netto, edits) {
    const out = new Uint8Array(netto.length);
    out.set(netto);
    for (const e of edits || []) {
      if (e.hex != null) encodeFieldHex(e.rule, e.hex, out);
      else encodeField(e.rule, e.value, out);
    }
    return out;
  }

  // ---- central coding key and VIN check chars ----

  /**
   * Base-36 digit char code to value.
   * @param {number} code
   * @returns {number} -1 when invalid.
   */
  function mod36Decode(code) {
    if (code >= 0x30 && code <= 0x39) return code - 0x30;
    if (code >= 0x41 && code <= 0x5a) return code - 0x41 + 10;
    return -1;
  }
  /**
   * Value 0..35 to a base-36 digit char.
   * @param {number} v
   * @returns {string}
   */
  function mod36Encode(v) {
    if (v < 10) return String.fromCharCode(0x30 + v);
    return String.fromCharCode(0x41 + (v - 10));
  }

  /**
   * Weighted Mod-36 check char (even positions count triple).
   * @param {string} input - prefix + body.
   * @returns {string}
   * @throws {Error} on a char outside the alphabet.
   */
  function mod36Core(input) {
    let sum = 0;
    for (let i = 0; i < input.length; i++) {
      let v = mod36Decode(input.charCodeAt(i));
      if (v < 0)
        throw new Error('mod36: invalid char ' + JSON.stringify(input[i]));
      if ((i & 1) === 0) v = v * 3;
      sum = (sum + v) & 0xffff;
    }
    // Signed 16-bit sum, mod 36 into 0..35.
    let s = sum & 0xffff;
    if (s & 0x8000) s -= 0x10000;
    let r = s % MOD36_RADIX;
    if (r < 0) r += MOD36_RADIX;
    return mod36Encode(r);
  }

  /**
   * Check char of one central coding key.
   * @param {string} prefix - 'C1' = GM, 'C2' = SA, 'C3' = VN.
   * @param {string} body - hex chars.
   * @returns {string}
   */
  function mod36(prefix, body) {
    return mod36Core(prefix + body);
  }
  /**
   * GM body plus check char.
   * @param {string} body - 8 hex chars.
   * @returns {string}
   */
  const formatGm = (body) => body + mod36('C1', body);
  /**
   * SA body plus check char.
   * @param {string} body - 16 hex chars.
   * @returns {string}
   */
  const formatSa = (body) => body + mod36('C2', body);
  /**
   * VN body plus check char.
   * @param {string} body - 10 hex chars.
   * @returns {string}
   */
  const formatVn = (body) => body + mod36('C3', body);

  /**
   * The VIN's 18th (check) char.
   * @param {string} vin - 17 chars.
   * @returns {string}
   */
  function vinCheckChar(vin) {
    return mod36Core('FP' + vin);
  }
  /**
   * VIN plus check char, as FAHRGESTELL_NR wants it.
   * @param {string} vin - 17 chars.
   * @returns {string}
   */
  const formatFahrgestellNr = (vin) => vin + vinCheckChar(vin);

  // ---- ZCS region ----
  // GM, SA and VN bodies, nibble-packed, each followed by its ASCII check char.
  const ZCS_REGION_LEN = 20;
  const ZCS_GM_BYTES = 4;
  const ZCS_SA_BYTES = 8;
  const ZCS_VN_BYTES = 5;

  /**
   * Pack hex into bytes, high nibble first.
   * @param {string} hexBody
   * @param {number} byteLen
   * @returns {number[]}
   */
  function packNibbles(hexBody, byteLen) {
    const out = new Array(byteLen).fill(0);
    for (let i = 0; i < byteLen; i++) {
      const hi = hexBody.charCodeAt(2 * i);
      const lo = hexBody.charCodeAt(2 * i + 1);
      out[i] = ((hexNibble(hi) << 4) | hexNibble(lo)) & 0xff;
    }
    return out;
  }
  /**
   * Hex char code to nibble, 0 for non-hex.
   * @param {number} code
   * @returns {number}
   */
  function hexNibble(code) {
    if (code >= 0x30 && code <= 0x39) return code - 0x30;
    if (code >= 0x41 && code <= 0x46) return code - 0x41 + 10;
    if (code >= 0x61 && code <= 0x66) return code - 0x61 + 10;
    return 0;
  }

  /**
   * Build the 20-byte ZCS region and write it into an image.
   * @param {string} gmBody - 8 hex chars.
   * @param {string} saBody - 16 hex chars.
   * @param {string} vnBody - 10 hex chars.
   * @param {number} baseAddr
   * @param {Uint8Array|number[]} netto - mutated.
   * @returns {Uint8Array|number[]} the same `netto`.
   */
  function buildZcsRegion(gmBody, saBody, vnBody, baseAddr, netto) {
    const region = new Array(ZCS_REGION_LEN);
    let p = 0;
    const gm = packNibbles(gmBody, ZCS_GM_BYTES);
    for (let i = 0; i < ZCS_GM_BYTES; i++) region[p++] = gm[i];
    region[p++] = mod36('C1', gmBody).charCodeAt(0);
    const sa = packNibbles(saBody, ZCS_SA_BYTES);
    for (let i = 0; i < ZCS_SA_BYTES; i++) region[p++] = sa[i];
    region[p++] = mod36('C2', saBody).charCodeAt(0);
    const vn = packNibbles(vnBody, ZCS_VN_BYTES);
    for (let i = 0; i < ZCS_VN_BYTES; i++) region[p++] = vn[i];
    region[p] = mod36('C3', vnBody).charCodeAt(0);
    for (let i = 0; i < ZCS_REGION_LEN; i++)
      netto[baseAddr + i] = region[i] & 0xff;
    return netto;
  }

  const api = {
    encodeField,
    decodeField,
    fieldHex,
    encodeFieldHex,
    fieldProblem,
    maskAt,
    spliceEdits,
    applyOp,
    applyOpInverse,
    einheitDecode,
    einheitEncode,
    mod36,
    mod36Decode,
    mod36Encode,
    formatGm,
    formatSa,
    formatVn,
    vinCheckChar,
    formatFahrgestellNr,
    buildZcsRegion,
  };
  root.CodingEncode = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
