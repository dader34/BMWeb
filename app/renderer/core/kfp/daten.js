/**
 * @file Reads a module's SP-Daten: the ZB table (.DAT) naming the program
 * and data file per assembly number, and the Intel HEX flash files (.0PA,
 * .0DA). Published as `kfpDaten`.
 *
 * - Record type 10 carries data like 00; linear and segment bases add up.
 * - Block addresses are the module's own, unchanged.
 *
 * Browser global, no imports; also exported for require() so a headless
 * test can drive it.
 */

/**
 * One data record, at the module's address.
 * @typedef {Object} KfpRecord
 * @property {number} address
 * @property {Uint8Array} bytes
 */

/**
 * A parsed flash file.
 * @typedef {Object} KfpFile
 * @property {string|null} reference - $REFERENZ header value
 * @property {KfpRecord[]} records - non-empty data records in file order
 */

/**
 * One row of a module's ZB table.
 * @typedef {Object} KfpZbRow
 * @property {string} zb - assembly number
 * @property {string} hw - hardware number (names the program file)
 * @property {string} ix - hardware index
 * @property {string} typ - approval number
 * @property {string} sw - software number (names the data file), '' if none
 * @property {string} swIndex - change index after it ("DA" of "7561533DA")
 */

(function (root) {
  'use strict';

  /**
   * Parse a .0PA / .0DA file.
   * @param {string} text
   * @returns {KfpFile}
   * @throws {Error} on a bad record or checksum, no data, or no end record
   */
  function parseFile(text) {
    if (text == null) throw new Error('no file text');
    const out = { reference: null, records: [] };
    let linear = 0;
    let segment = 0;
    let ended = false;
    let lineNumber = 0;
    for (const raw of String(text).split(/\r?\n/)) {
      lineNumber++;
      const line = raw.trim();
      if (!line) continue;
      if (line[0] === '$') {
        const parts = line.split(/\s+/);
        if (parts[0] === '$REFERENZ' && parts.length >= 2)
          out.reference = parts[1];
        continue;
      }
      if (line[0] !== ':') continue;
      if (ended)
        throw new Error(`line ${lineNumber}: data after the end record`);
      const hex = line.slice(1);
      if (hex.length < 10 || hex.length % 2 || !/^[0-9a-fA-F]+$/.test(hex))
        throw new Error(`line ${lineNumber}: not a well-formed record`);
      const record = new Uint8Array(hex.length / 2);
      for (let i = 0; i < record.length; i++)
        record[i] = parseInt(hex.substr(2 * i, 2), 16);
      if (record[0] + 5 !== record.length)
        throw new Error(`line ${lineNumber}: record length does not match`);
      let sum = 0;
      for (const b of record) sum += b;
      if (sum & 0xff)
        throw new Error(`line ${lineNumber}: record checksum is wrong`);
      const count = record[0];
      const offset = (record[1] << 8) | record[2];
      switch (record[3]) {
        case 0x00:
        case 0x10:
          // the linear and segment bases add up; neither clears the other
          if (count)
            out.records.push({
              address: linear + segment + offset,
              bytes: record.slice(4, 4 + count),
            });
          break;
        case 0x01:
          ended = true;
          break;
        case 0x02:
          if (count !== 2)
            throw new Error(`line ${lineNumber}: bad segment record`);
          segment = ((record[4] << 8) | record[5]) << 4;
          break;
        case 0x04:
          if (count !== 2)
            throw new Error(`line ${lineNumber}: bad linear address record`);
          linear = ((record[4] << 8) | record[5]) * 0x10000;
          break;
        default:
          throw new Error(
            `line ${lineNumber}: unknown record type 0x${record[3].toString(16).toUpperCase().padStart(2, '0')}`
          );
      }
    }
    if (!out.records.length) throw new Error('the file has no data records');
    if (!ended) throw new Error('the file is cut short: it has no end record');
    return out;
  }

  /**
   * The file's runs of consecutive addresses, in file order.
   * @param {KfpFile} file
   * @returns {KfpRecord[]}
   */
  function runs(file) {
    const out = [];
    let start = null;
    let parts = [];
    let length = 0;
    const close = () => {
      if (start === null) return;
      const bytes = new Uint8Array(length);
      let at = 0;
      for (const p of parts) {
        bytes.set(p, at);
        at += p.length;
      }
      out.push({ address: start, bytes });
      start = null;
      parts = [];
      length = 0;
    };
    for (const r of file.records) {
      if (start !== null && start + length !== r.address) close();
      if (start === null) start = r.address;
      parts.push(r.bytes);
      length += r.bytes.length;
    }
    close();
    return out;
  }

  /**
   * The file's runs cut into blocks of at most `maxData` bytes.
   * @param {KfpFile} file
   * @param {number} maxData
   * @returns {KfpRecord[]}
   */
  function blocks(file, maxData) {
    const cap = Math.max(1, maxData | 0);
    const out = [];
    for (const run of runs(file))
      for (let at = 0; at < run.bytes.length; at += cap)
        out.push({
          address: run.address + at,
          bytes: run.bytes.subarray(at, at + cap),
        });
    return out;
  }

  /**
   * Read a module's ZB table from its .DAT.
   * @param {string} text
   * @returns {KfpZbRow[]}
   */
  function parseZbTable(text) {
    const rows = [];
    for (const raw of String(text || '').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line[0] === ';' || line[0] === '$') continue;
      const cols = line.split(',').map((c) => c.trim());
      if (cols.length < 5 || !/^\d{7}$/.test(cols[0])) continue;
      rows.push({
        zb: cols[0],
        typ: cols[1],
        hw: cols[2],
        ix: cols[3],
        // "7561533DA": number, then index
        sw: /^(\d{7})/.test(cols[4]) ? cols[4].slice(0, 7) : '',
        swIndex: /^(\d{7})/.test(cols[4]) ? cols[4].slice(7) : '',
      });
    }
    return rows;
  }

  /**
   * The program and data files a ZB row names, from the folder's files.
   * @param {KfpZbRow} row
   * @param {string[]} names
   * @returns {{program: string|null, data: string|null}}
   */
  function filesFor(row, names) {
    const upper = new Map(names.map((n) => [n.toUpperCase(), n]));
    const program = upper.get(`${row.hw}${row.ix}.0PA`.toUpperCase()) || null;
    let data = null;
    if (row.sw) {
      const want = new RegExp(`^[A-Z]?${row.sw}\\.0DA$`, 'i');
      data = names.find((n) => want.test(n)) || null;
    }
    return { program, data };
  }

  /**
   * Read a family's ZB history (.HIS).
   * @param {string} text
   * @returns {Map<string, string>} old ZB -> new ZB
   */
  function parseHistory(text) {
    const next = new Map();
    for (const raw of String(text || '').split(/\r?\n/)) {
      const m = /^\s*(\d{7})\s*,\s*(\d{7})\s*,/.exec(raw);
      if (m) next.set(m[1], m[2]);
    }
    return next;
  }

  /**
   * The newest listed ZB the history leads to from the current one.
   * @param {Map<string, string>} history
   * @param {string} zb - current ZB
   * @param {KfpZbRow[]} rows
   * @returns {KfpZbRow|null}
   */
  function latestZb(history, zb, rows) {
    const byZb = new Map(rows.map((r) => [r.zb, r]));
    let best = byZb.get(zb) || null;
    const seen = new Set([zb]);
    for (let at = history.get(zb); at && !seen.has(at); at = history.get(at)) {
      seen.add(at);
      if (byZb.has(at)) best = byZb.get(at);
    }
    return best;
  }

  /**
   * Merge per-chassis ZB tables; the first row for a ZB wins.
   * @param {string[]} texts
   * @returns {KfpZbRow[]}
   */
  function mergeZbTables(texts) {
    const byZb = new Map();
    for (const text of texts)
      for (const row of parseZbTable(text))
        if (!byZb.has(row.zb)) byZb.set(row.zb, row);
    return [...byZb.values()];
  }

  /**
   * Merge per-chassis histories; the first successor for a ZB wins.
   * @param {string[]} texts
   * @returns {Map<string, string>} old ZB -> new ZB
   */
  function mergeHistories(texts) {
    const next = new Map();
    for (const text of texts)
      for (const [from, to] of parseHistory(text))
        if (!next.has(from)) next.set(from, to);
    return next;
  }

  /** @type {Uint32Array|null} */
  let crcTable = null;
  /**
   * zlib CRC-32.
   * @param {Uint8Array} bytes
   * @returns {number} unsigned
   */
  function crc32(bytes) {
    if (!crcTable) {
      crcTable = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++)
          c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        crcTable[n] = c >>> 0;
      }
    }
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++)
      c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  const SPK_MAGIC = 'BSPK2\n';
  const HEX_DIGITS = new TextEncoder().encode('0123456789ABCDEF');

  /**
   * Open an SP-Daten pack (format: tools/export/kfp_spdaten_pack.py).
   * Never pass on a file whose length or CRC-32 differs from the pack's record.
   * @param {Uint8Array} pack
   * @param {(z: Uint8Array) => Uint8Array} decompress - zstd
   * @returns {{files: {name: string, size: number}[],
   *   read: (place: number) => {name: string, bytes: Uint8Array}}}
   * @throws {Error} on a bad pack
   */
  function openPack(pack, decompress) {
    for (let i = 0; i < SPK_MAGIC.length; i++)
      if (pack[i] !== SPK_MAGIC.charCodeAt(i))
        throw new Error('not an SP-Daten pack');
    let at = SPK_MAGIC.length;
    const hlen =
      (pack[at] |
        (pack[at + 1] << 8) |
        (pack[at + 2] << 16) |
        (pack[at + 3] << 24)) >>>
      0;
    at += 4;
    const header = JSON.parse(
      new TextDecoder().decode(pack.subarray(at, at + hlen))
    );
    at += hlen;
    const skel = decompress(pack.subarray(at, at + header.skel[0]));
    at += header.skel[0];
    const pay = decompress(pack.subarray(at, at + header.pay[0]));
    if (skel.length !== header.skel[1] || pay.length !== header.pay[1])
      throw new Error('the SP-Daten pack did not unpack to its own length');

    const read = (place) => {
      const file = header.files[place];
      if (!file) throw new Error(`the pack has no file ${place}`);
      const bad = () => new Error(`${file.name}: bad pack`);
      const out = new Uint8Array(file.size);
      let o = 0;
      let i = file.sk[0];
      const end = i + file.sk[1];
      let p = file.pay[0];
      const payEnd = p + file.pay[1];
      if (end > skel.length || payEnd > pay.length) throw bad();
      if (file.sk[1] === 1 && skel[i] === 3) {
        // not a hex file: stored as is
        if (file.pay[1] !== file.size) throw bad();
        out.set(pay.subarray(p, payEnd));
        o = file.size;
      } else {
        const hex = (v) => {
          out[o++] = HEX_DIGITS[v >> 4];
          out[o++] = HEX_DIGITS[v & 15];
        };
        let len = -1;
        let addr = -1;
        let kind = -1;
        let cr = -1;
        let first = true;
        while (i < end) {
          const op = skel[i++];
          if (!first) out[o++] = 10;
          first = false;
          if (op === 0 || op === 1) {
            if (op === 1) {
              len = skel[i];
              addr = (skel[i + 1] << 8) | skel[i + 2];
              kind = skel[i + 3];
              cr = skel[i + 4];
              i += 5;
            } else {
              if (len < 0) throw bad();
              addr = (addr + len) & 0xffff;
            }
            if (p + len > payEnd || o + 11 + len * 2 + cr > out.length)
              throw bad();
            out[o++] = 58;
            hex(len);
            hex(addr >> 8);
            hex(addr & 0xff);
            hex(kind);
            let sum = len + (addr >> 8) + (addr & 0xff) + kind;
            for (let k = 0; k < len; k++) {
              const v = pay[p++];
              sum += v;
              hex(v);
            }
            hex(-sum & 0xff);
            if (cr) out[o++] = 13;
          } else if (op === 2) {
            let n = 0;
            let shift = 0;
            let b;
            do {
              b = skel[i++];
              n += (b & 127) * 2 ** shift;
              shift += 7;
            } while (b & 128);
            if (i + n > end || o + n > out.length) throw bad();
            out.set(skel.subarray(i, i + n), o);
            o += n;
            i += n;
          } else throw bad();
        }
      }
      if (o !== file.size || crc32(out) !== file.crc)
        throw new Error(
          `${file.name} did not unpack to the file that was packed; it was not used`
        );
      return { name: file.name, bytes: out };
    };
    return {
      files: header.files.map((f) => ({ name: f.name, size: f.size })),
      read,
    };
  }

  const api = {
    openPack,
    crc32,
    parseFile,
    runs,
    blocks,
    parseZbTable,
    filesFor,
    parseHistory,
    latestZb,
    mergeZbTables,
    mergeHistories,
  };
  if (typeof root !== 'undefined') root.kfpDaten = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
