/**
 * @file XDF raw/engineering codec: reads and encodes scalars, flags, table
 * cells and axis points through each item's MATH. Never mutates the image;
 * encoders return bytes and an address for the caller to splice in.
 *
 * - Type flags are authoritative; header DEFAULTS only fill a missing size.
 * - Adds to `window.XDF`; needs math.js.
 */

(function (root) {
  'use strict';

  const XDF = root.XDF || (root.XDF = {});

  /**
   * @typedef {Object} XdfEmbed
   * Where an item's bytes live and how they are laid out.
   * @property {number} typeflags - 0x01 signed, 0x02 little-endian,
   *   0x04 column-major table, 0x10000 float.
   * @property {number} address - Before BASEOFFSET.
   * @property {number} elementsizebits - 0 defers to DEFAULTS.
   * @property {number} rowcount
   * @property {number} colcount
   * @property {number} majorstridebits - Between cells in a row; 0 = element size.
   * @property {number} minorstridebits - Row's last cell to next row; 0 = element size.
   * @property {boolean} addressed - False for a label-only axis.
   */

  /**
   * @typedef {Object} XdfBaseOffset
   * @property {number} offset
   * @property {boolean} subtract
   */

  /**
   * @typedef {Object} XdfDefaults
   * Header DEFAULTS; only datasizeinbits is used.
   * @property {number} datasizeinbits
   * @property {number} sigdigits
   * @property {number} outputtype
   * @property {boolean} signed
   * @property {boolean} lsbfirst
   * @property {boolean} float
   */

  /**
   * @typedef {Object} ScalarSpec
   * One scalar read or write.
   * @property {boolean} signed
   * @property {boolean} lsbfirst
   * @property {boolean} float
   * @property {number} sizeBits
   * @property {number} address - Absolute offset.
   */

  /**
   * @typedef {Object} EncodedWrite
   * @property {number} address
   * @property {Uint8Array} bytes
   * @property {number} raw
   */

  /**
   * @typedef {Object} DecodedTable
   * @property {number} rows
   * @property {number} cols
   * @property {(number|null)[][]} cells - null where unreadable.
   * @property {XdfAxis} z
   * @property {XdfAxis|undefined} x
   * @property {XdfAxis|undefined} y
   * @property {ScalarSpec} spec
   * @property {XdfEmbed} embed
   */

  const FLAG_SIGNED = 0x01;
  const FLAG_LSBFIRST = 0x02;
  const FLAG_COLUMN_MAJOR = 0x04;
  const FLAG_FLOAT = 0x10000;

  /**
   * Apply BASEOFFSET to an address.
   * @param {number} raw
   * @param {XdfBaseOffset} base
   * @returns {number}
   */
  function resolveAddress(raw, base) {
    return base.subtract ? raw - base.offset : raw + base.offset;
  }

  /**
   * Resolve an embed into a concrete scalar spec.
   * @param {XdfEmbed} embed
   * @param {XdfBaseOffset} base
   * @param {XdfDefaults} defaults
   * @returns {ScalarSpec}
   */
  function resolveEmbedded(embed, base, defaults) {
    const flags = embed.typeflags;
    return {
      signed: (flags & FLAG_SIGNED) !== 0,
      lsbfirst: (flags & FLAG_LSBFIRST) !== 0,
      float: (flags & FLAG_FLOAT) !== 0,
      sizeBits:
        embed.elementsizebits > 0
          ? embed.elementsizebits
          : defaults.datasizeinbits,
      address: resolveAddress(embed.address, base),
    };
  }

  /**
   * Bytes a spec occupies, at least one.
   * @param {ScalarSpec} spec
   * @returns {number}
   */
  function byteWidth(spec) {
    return Math.max(1, Math.ceil(spec.sizeBits / 8));
  }

  /**
   * Read a raw scalar.
   * @param {Uint8Array} buffer
   * @param {ScalarSpec} spec
   * @returns {number|null} null when out of range or an unsupported width.
   */
  function readScalar(buffer, spec) {
    const bytes = byteWidth(spec);
    if (spec.address < 0 || spec.address + bytes > buffer.length) return null;
    const view = new DataView(
      buffer.buffer,
      buffer.byteOffset + spec.address,
      bytes
    );
    const le = spec.lsbfirst;
    if (spec.float) {
      if (bytes === 4) return view.getFloat32(0, le);
      if (bytes === 8) return view.getFloat64(0, le);
      return null;
    }
    switch (bytes) {
      case 1:
        return spec.signed ? view.getInt8(0) : view.getUint8(0);
      case 2:
        return spec.signed ? view.getInt16(0, le) : view.getUint16(0, le);
      case 4:
        return spec.signed ? view.getInt32(0, le) : view.getUint32(0, le);
      case 8: {
        const big = spec.signed
          ? view.getBigInt64(0, le)
          : view.getBigUint64(0, le);
        return Number(big);
      }
      default:
        return null;
    }
  }

  /**
   * Encode a raw scalar.
   * @param {number} value - Truncated unless float.
   * @param {ScalarSpec} spec
   * @returns {Uint8Array|null} null when it does not fit.
   */
  function encodeScalar(value, spec) {
    const bytes = byteWidth(spec);
    const buf = new ArrayBuffer(bytes);
    const view = new DataView(buf);
    const le = spec.lsbfirst;
    if (spec.float) {
      if (!Number.isFinite(value)) return null;
      if (bytes === 4) view.setFloat32(0, value, le);
      else if (bytes === 8) view.setFloat64(0, value, le);
      else return null;
      return new Uint8Array(buf);
    }
    if (!Number.isFinite(value)) return null;
    const intVal = Math.trunc(value);
    const ranges = {
      1: spec.signed ? { lo: -0x80, hi: 0x7f } : { lo: 0, hi: 0xff },
      2: spec.signed ? { lo: -0x8000, hi: 0x7fff } : { lo: 0, hi: 0xffff },
      4: spec.signed
        ? { lo: -0x80000000, hi: 0x7fffffff }
        : { lo: 0, hi: 0xffffffff },
    };
    const r = ranges[bytes];
    if (r && (intVal < r.lo || intVal > r.hi)) return null;
    switch (bytes) {
      case 1:
        if (spec.signed) view.setInt8(0, intVal);
        else view.setUint8(0, intVal);
        break;
      case 2:
        if (spec.signed) view.setInt16(0, intVal, le);
        else view.setUint16(0, intVal, le);
        break;
      case 4:
        if (spec.signed) view.setInt32(0, intVal, le);
        else view.setUint32(0, intVal, le);
        break;
      case 8: {
        const big = BigInt(intVal);
        if (spec.signed) view.setBigInt64(0, big, le);
        else view.setBigUint64(0, big, le);
        break;
      }
      default:
        return null;
    }
    return new Uint8Array(buf);
  }

  /**
   * Masked bits set at `address`.
   * @param {Uint8Array} buffer
   * @param {number} address
   * @param {number} mask
   * @returns {boolean|null} null when out of range.
   */
  function readFlag(buffer, address, mask) {
    if (address < 0 || address >= buffer.length) return null;
    return (buffer[address] & mask) !== 0;
  }

  /**
   * Set or clear the masked bits of a byte.
   * @param {number} byte
   * @param {number} mask
   * @param {boolean} on
   * @returns {number}
   */
  function applyFlag(byte, mask, on) {
    return on ? (byte | mask) & 0xff : byte & ~mask & 0xff;
  }

  /**
   * Address of table cell (row, col).
   * @param {XdfEmbed} embed - Z axis, with its row and column counts filled in.
   * @param {number} row
   * @param {number} col
   * @returns {number|null} null when not byte-aligned.
   */
  function tableCellAddress(embed, row, col) {
    const ele = embed.elementsizebits;
    if (ele <= 0) return null;
    // A column-major table stores each column's cells together.
    const columnMajor = (embed.typeflags & FLAG_COLUMN_MAJOR) !== 0;
    const lineLength = Math.max(
      1,
      columnMajor ? embed.rowcount : embed.colcount
    );
    const line = columnMajor ? col : row;
    const within = columnMajor ? row : col;
    const withinLine =
      embed.majorstridebits !== 0 ? embed.majorstridebits : ele;
    const tail = embed.minorstridebits !== 0 ? embed.minorstridebits : ele;
    const linePitchBits = tail + (lineLength - 1) * withinLine;
    const cellBits = line * linePitchBits + within * withinLine;
    if (cellBits % 8 !== 0) return null;
    return embed.address + cellBits / 8;
  }

  /**
   * `data` matches the image at `address`.
   * @param {Uint8Array} buffer
   * @param {number} address
   * @param {Uint8Array} data
   * @returns {boolean}
   */
  function bytesMatchAt(buffer, address, data) {
    for (let k = 0; k < data.length; k++) {
      if (buffer[address + k] !== data[k]) return false;
    }
    return true;
  }

  /**
   * Which side of a patch entry the image currently holds.
   * @param {Uint8Array} buffer
   * @param {number} address
   * @param {Uint8Array} patchdata
   * @param {Uint8Array} basedata - Stock bytes; may be empty.
   * @returns {'applied'|'virgin'|'neither'}
   */
  function patchEntryState(buffer, address, patchdata, basedata) {
    if (address < 0 || address + patchdata.length > buffer.length)
      return 'neither';
    if (bytesMatchAt(buffer, address, patchdata)) return 'applied';
    if (basedata.length === patchdata.length && basedata.length > 0) {
      if (bytesMatchAt(buffer, address, basedata)) return 'virgin';
    }
    return 'neither';
  }

  /**
   * Compile MATH, or identity (counted as a miss) when it does not parse.
   * @param {string} equation
   * @returns {(x: number) => number}
   */
  function convertOrRaw(equation) {
    try {
      return XDF.compileMath(equation);
    } catch (e) {
      XDF.noteMathMiss(equation);
      return (v) => v;
    }
  }

  // ---- item values ----

  /**
   * The raw value to store: whole for integers, as is for floats.
   * @param {number} value
   * @param {ScalarSpec} spec
   * @returns {number}
   */
  function rawFor(value, spec) {
    return spec.float ? value : Math.round(value);
  }

  /**
   * A constant or axis scalar as an engineering value.
   * @param {XdfConstant|XdfAxis} item
   * @param {Uint8Array} buffer
   * @param {XdfHeader} header
   * @returns {number|null} null when out of range; raw when MATH fails.
   */
  function decodeConstant(item, buffer, header) {
    const spec = resolveEmbedded(
      item.embed,
      header.baseOffset,
      header.defaults
    );
    const raw = readScalar(buffer, spec);
    if (raw === null) return null;
    try {
      return XDF.compileMath(item.mathEquation)(raw);
    } catch (e) {
      XDF.noteMathMiss(item.mathEquation);
      return raw;
    }
  }

  /**
   * Encode a constant's engineering value.
   * @param {XdfConstant} item
   * @param {number} engValue
   * @param {XdfHeader} header
   * @returns {EncodedWrite|null} null when not invertible or it won't fit.
   */
  function encodeConstant(item, engValue, header) {
    const spec = resolveEmbedded(
      item.embed,
      header.baseOffset,
      header.defaults
    );
    const inv = XDF.invertLinear(item.mathEquation);
    if (!inv) return null;
    const raw = rawFor(inv(engValue), spec);
    const bytes = encodeScalar(raw, spec);
    if (!bytes) return null;
    return { address: spec.address, bytes, raw };
  }

  /**
   * A table's row and column counts; the x and y axes fill in what Z leaves out.
   * @param {XdfTable} table
   * @returns {{ rows: number, cols: number }}
   */
  function tableSize(table) {
    const z = table.axes.find((a) => a.id === 'z');
    const x = table.axes.find((a) => a.id === 'x');
    const y = table.axes.find((a) => a.id === 'y');
    const rows = (z && z.embed.rowcount) || (y ? y.indexcount : 0) || 1;
    const cols = (z && z.embed.colcount) || (x ? x.indexcount : 0) || 1;
    return { rows: Math.max(1, rows), cols: Math.max(1, cols) };
  }

  /**
   * Decode a table's geometry and engineering cell values.
   * @param {XdfTable} table
   * @param {Uint8Array} buffer
   * @param {XdfHeader} header
   * @returns {DecodedTable|null} null without a Z axis.
   */
  function decodeTable(table, buffer, header) {
    const z = table.axes.find((a) => a.id === 'z');
    const x = table.axes.find((a) => a.id === 'x');
    const y = table.axes.find((a) => a.id === 'y');
    if (!z) return null;
    const embed = z.embed;
    const { rows, cols } = tableSize(table);
    const spec = resolveEmbedded(embed, header.baseOffset, header.defaults);
    // Cell addresses need BASEOFFSET applied.
    const placed = Object.assign({}, embed, {
      address: spec.address,
      rowcount: rows,
      colcount: cols,
    });
    const convert = convertOrRaw(z.mathEquation);
    const cells = [];
    for (let r = 0; r < rows; r++) {
      const rowArr = [];
      for (let c = 0; c < cols; c++) {
        const addr = tableCellAddress(placed, r, c);
        let val = null;
        if (addr !== null) {
          const raw = readScalar(buffer, cellSpecAt(spec, addr));
          if (raw !== null) val = convert(raw);
        }
        rowArr.push(val);
      }
      cells.push(rowArr);
    }
    return { rows, cols, cells, z, x, y, spec, embed: placed };
  }

  /**
   * The spec at another address.
   * @param {ScalarSpec} spec
   * @param {number} address
   * @returns {ScalarSpec}
   */
  function cellSpecAt(spec, address) {
    return {
      signed: spec.signed,
      lsbfirst: spec.lsbfirst,
      float: spec.float,
      sizeBits: spec.sizeBits,
      address,
    };
  }

  /**
   * Encode one table cell's engineering value.
   * @param {XdfTable} table
   * @param {XdfHeader} header
   * @param {number} row
   * @param {number} col
   * @param {number} engValue
   * @returns {EncodedWrite|null}
   */
  function encodeTableCell(table, header, row, col, engValue) {
    const z = table.axes.find((a) => a.id === 'z');
    if (!z) return null;
    const embed = z.embed;
    const spec = resolveEmbedded(embed, header.baseOffset, header.defaults);
    const { rows, cols } = tableSize(table);
    const addr = tableCellAddress(
      Object.assign({}, embed, {
        address: spec.address,
        rowcount: rows,
        colcount: cols,
      }),
      row,
      col
    );
    if (addr === null) return null;
    const inv = XDF.invertLinear(z.mathEquation);
    if (!inv) return null;
    const raw = rawFor(inv(engValue), spec);
    const bytes = encodeScalar(raw, cellSpecAt(spec, addr));
    if (!bytes) return null;
    return { address: addr, bytes, raw };
  }

  /**
   * Encode one axis point; label-only axes are not editable.
   * @param {XdfAxis} axis
   * @param {XdfHeader} header
   * @param {number} index
   * @param {number} engValue
   * @returns {EncodedWrite|null}
   */
  function encodeAxisPoint(axis, header, index, engValue) {
    if (!axis || !axis.embed || !axis.embed.address) return null;
    const spec = resolveEmbedded(
      axis.embed,
      header.baseOffset,
      header.defaults
    );
    const inv = XDF.invertLinear(axis.mathEquation);
    if (!inv) return null;
    const addr = spec.address + index * byteWidth(spec);
    const raw = rawFor(inv(engValue), spec);
    const bytes = encodeScalar(raw, cellSpecAt(spec, addr));
    if (!bytes) return null;
    return { address: addr, bytes, raw };
  }

  /**
   * Read one axis point as an engineering value.
   * @param {XdfAxis} axis
   * @param {Uint8Array} buffer
   * @param {XdfHeader} header
   * @param {number} index
   * @returns {number|null}
   */
  function decodeAxisPoint(axis, buffer, header, index) {
    if (!axis || !axis.embed || !axis.embed.address) return null;
    const spec = resolveEmbedded(
      axis.embed,
      header.baseOffset,
      header.defaults
    );
    const raw = readScalar(
      buffer,
      Object.assign({}, spec, {
        address: spec.address + index * byteWidth(spec),
      })
    );
    if (raw === null) return null;
    return convertOrRaw(axis.mathEquation)(raw);
  }

  Object.assign(XDF, {
    resolveAddress,
    resolveEmbedded,
    readScalar,
    encodeScalar,
    readFlag,
    applyFlag,
    tableCellAddress,
    patchEntryState,
    decodeConstant,
    encodeConstant,
    decodeTable,
    encodeTableCell,
    encodeAxisPoint,
    decodeAxisPoint,
  });
})(typeof window !== 'undefined' ? window : this);
