/**
 * @file Decodes an .IPO's constant pool.
 *
 * Must match tools/decompile/ipo_disasm.py byte for byte, so a dropped
 * script decodes to the same tokens as the shipped dumps.
 */

/** Lowest byte allowed in a pool string. */
const IPOF_PRINTABLE_LO = 0x09;

/**
 * Whether a byte may appear inside a pool string.
 * @param {number} c
 * @returns {boolean}
 */
function ipofPrintable(c) {
  return c >= IPOF_PRINTABLE_LO && c !== 0x0a;
}

/**
 * Read a little-endian unsigned integer.
 * @param {Uint8Array} data
 * @param {number} at
 * @param {number} n Byte count (1..4).
 * @returns {number}
 */
function ipofUint(data, at, n) {
  let v = 0;
  for (let k = n - 1; k >= 0; k -= 1) v = v * 256 + data[at + k];
  return v;
}

/**
 * Decode bytes as Latin-1 text.
 * @param {Uint8Array} data
 * @param {number} lo
 * @param {number} hi Exclusive.
 * @returns {string}
 */
function ipofLatin1(data, lo, hi) {
  let s = '';
  for (let i = lo; i < hi; i += 1) s += String.fromCharCode(data[i]);
  return s;
}

/**
 * Offset of the next newline in a window, or -1.
 * @param {Uint8Array} data
 * @param {number} from
 * @param {number} to Exclusive.
 * @returns {number}
 */
function ipofFindNl(data, from, to) {
  const end = Math.min(to, data.length);
  for (let i = Math.max(0, from); i < end; i += 1)
    if (data[i] === 0x0a) return i;
  return -1;
}

/**
 * Read a little-endian double.
 * @param {Uint8Array} data
 * @param {number} at
 * @returns {number}
 */
function ipofFloat64(data, at) {
  const dv = new DataView(data.buffer, data.byteOffset + at, 8);
  return dv.getFloat64(0, true);
}

/**
 * Decode a byte range as pool entries, each `[typeLetter, value]`.
 * @param {Uint8Array} data
 * @param {number} start
 * @param {number} end Exclusive.
 * @returns {Array<Array>|null} null when the range is not a clean literal stream.
 */
function ipofTokPool(data, start, end) {
  const entries = [];
  let i = start;
  while (i < end) {
    const t = data[i];
    if (t === 0x06) {
      const j = ipofFindNl(data, i + 1, data.length);
      if (j < 0) return null;
      for (let k = i + 1; k < j; k += 1)
        if (!ipofPrintable(data[k])) return null;
      entries.push(['s', ipofLatin1(data, i + 1, j)]);
      i = j + 1;
    } else if (t === 0x03) {
      if (i + 3 > end) return null;
      entries.push(['i', ipofUint(data, i + 1, 2)]);
      i += 3;
    } else if (t === 0x05) {
      if (i + 9 > end) return null;
      entries.push(['d', ipofFloat64(data, i + 1)]);
      i += 9;
    } else if (t === 0x01) {
      if (i + 2 > end) return null;
      entries.push(['b', data[i + 1]]);
      i += 2;
    } else if (t === 0x02) {
      if (i + 2 > end) return null;
      entries.push(['y', data[i + 1]]);
      i += 2;
    } else if (t === 0x04) {
      if (i + 5 > end) return null;
      entries.push(['l', ipofUint(data, i + 1, 4)]);
      i += 5;
    } else {
      return null;
    }
  }
  return entries;
}

/**
 * Every offset where a byte pattern occurs.
 * @param {Uint8Array} data
 * @param {number[]} pat
 * @param {number} from
 * @param {number} to Exclusive.
 * @returns {number[]}
 */
function ipofFindAll(data, pat, from, to) {
  const out = [];
  const end = Math.min(to, data.length) - pat.length;
  for (let i = from; i <= end; i += 1) {
    let ok = true;
    for (let k = 0; k < pat.length; k += 1) {
      if (data[i + k] !== pat[k]) {
        ok = false;
        break;
      }
    }
    if (ok) out.push(i);
  }
  return out;
}

/** The pool declaration's name bytes. */
const IPOF_POOL_NAME = Array.from('Constant Data').map((c) => c.charCodeAt(0));

/**
 * Match the pool declaration header at a name offset.
 * @param {Uint8Array} data
 * @param {number} nameAt Offset of "Constant Data".
 * @returns {{start: number, declared: number}|null} Body start and entry count.
 */
function ipofPoolHeader(data, nameAt) {
  let i = nameAt + IPOF_POOL_NAME.length;
  if (data[i] !== 0x0a) return null;
  i += 1;
  if (i + 4 > data.length) return null;
  i += 4; // the u32 id
  if (data[i] !== 0x0a) return null;
  i += 1;
  // optional version string
  let j = i;
  const cap = Math.min(data.length, i + 33);
  while (j < cap && data[j] !== 0x0a) {
    if (data[j] < 0x20 || data[j] > 0x7e) return null;
    j += 1;
  }
  if (j >= cap || data[j] !== 0x0a) return null;
  i = j + 1;
  if (data[i] !== 0x00 || i + 3 > data.length) return null;
  return { start: i + 3, declared: ipofUint(data, i + 1, 2) };
}

/**
 * Find the constant pool; the last "Constant Data" declaration wins.
 * @param {Uint8Array} data
 * @returns {{start: number|null, entries: Array<Array>}} start is null when none.
 */
function ipofFindPool(data) {
  const hits = ipofFindAll(data, IPOF_POOL_NAME, 0, data.length);
  for (let k = hits.length - 1; k >= 0; k -= 1) {
    const hdr = ipofPoolHeader(data, hits[k]);
    if (!hdr) continue;
    const entries = ipofTokPool(data, hdr.start, data.length);
    if (entries && (entries.length & 0xffff) === hdr.declared) {
      return { start: hdr.start, entries };
    }
    break; // the last declaration is the pool
  }
  return ipofFindPoolSuffix(data);
}

/**
 * Fallback: the literal suffix of the file whose start best matches the
 * code's `text(row, col, str)` calls (int, int, string).
 * @param {Uint8Array} data
 * @returns {{start: number|null, entries: Array<Array>}}
 */
function ipofFindPoolSuffix(data) {
  const n = data.length;
  // ok[i]: data[i:] decodes cleanly to the end
  const ok = new Uint8Array(n + 1);
  ok[n] = 1;
  for (let i = n - 1; i >= 0; i -= 1) {
    const t = data[i];
    if (t === 0x06) {
      const j = ipofFindNl(data, i + 1, i + 221);
      if (j >= 0) {
        let clean = true;
        for (let k = i + 1; k < j; k += 1)
          if (!ipofPrintable(data[k])) {
            clean = false;
            break;
          }
        if (clean) ok[i] = ok[j + 1];
      }
    } else if (t === 0x03 && i + 3 <= n) ok[i] = ok[i + 3];
    else if (t === 0x05 && i + 9 <= n) ok[i] = ok[i + 9];
    else if ((t === 0x01 || t === 0x02) && i + 2 <= n) ok[i] = ok[i + 2];
    else if (t === 0x04 && i + 5 <= n) ok[i] = ok[i + 5];
  }
  let good = null;
  let run = 0;
  for (let i = n - 1; i >= 0; i -= 1) {
    if (ok[i]) {
      good = i;
      run = 0;
    } else {
      run += 1;
      if (good !== null && run > 6000) break;
    }
  }
  if (good === null) return { start: null, entries: [] };
  // candidate boundaries: the offset of every entry from `good` forward
  const offs = [];
  let i = good;
  while (i < n) {
    offs.push(i);
    const t = data[i];
    if (t === 0x06) i = ipofFindNl(data, i + 1, n) + 1;
    else if (t === 0x03) i += 3;
    else if (t === 0x05) i += 9;
    else if (t === 0x01 || t === 0x02) i += 2;
    else if (t === 0x04) i += 5;
    else break;
  }
  // sample text-call anchors in the code region [0, good)
  const anchors = [];
  for (let p = 0; p + 15 <= good; p += 1) {
    if (data[p] !== 0x01 || data[p + 1] !== 0x01) continue;
    if (data[p + 4] !== 0x01 || data[p + 5] !== 0x01) continue;
    if (data[p + 8] !== 0x01 || data[p + 9] !== 0x01) continue;
    if (data[p + 12] !== 0x0c || data[p + 13] !== 0x81) continue;
    if (data[p + 14] !== 0x48 || data[p + 15] !== 0x00) continue;
    const r0 = ipofUint(data, p + 2, 2);
    const r1 = ipofUint(data, p + 6, 2);
    const r2 = ipofUint(data, p + 10, 2);
    if (r1 === r0 + 1 && r2 === r0 + 2) anchors.push(r0);
  }
  const entries = ipofTokPool(data, good, n);
  if (!entries) return { start: null, entries: [] };
  const sample = anchors.slice(0, 40);
  let best = null;
  for (let k = 0; k < entries.length; k += 1) {
    let score = 0;
    for (const r of sample) {
      const j = k + r;
      if (
        j + 2 < entries.length &&
        entries[j][0] === 'i' &&
        entries[j + 1][0] === 'i' &&
        entries[j + 2][0] === 's'
      )
        score += 1;
    }
    if (best === null || score > best.score) best = { score, k };
    if (best.score === sample.length && best.score > 0) break;
  }
  const k = best.k;
  return { start: k < offs.length ? offs[k] : good, entries: entries.slice(k) };
}

/**
 * Where proc code ends: at the "Global Data" block if present, else the pool.
 * @param {Uint8Array} data
 * @param {number|null} ps The pool start, or null.
 * @returns {number}
 */
function ipofCodeEnd(data, ps) {
  const end = ps || data.length;
  const pat = [0x11].concat(
    Array.from('Global Data').map((c) => c.charCodeAt(0)),
    [0x0a]
  );
  const hits = ipofFindAll(data, pat, 0, end);
  return hits.length ? hits[0] : end;
}

/**
 * The constant list of a coding dispatcher (`A_<cabd>`), which uses other
 * type tags; null when the file is not one.
 * @param {Uint8Array} data
 * @returns {Array<Array>|null}
 */
function ipofAPool(data) {
  const marker = [0x12].concat(
    Array.from('Constant Data').map((c) => c.charCodeAt(0)),
    [0x0a]
  );
  const hits = ipofFindAll(data, marker, 0, data.length);
  if (!hits.length) return null;
  let p = hits[0] + marker.length;
  if (p + 9 > data.length) return null;
  p += 4; // the u32 id
  while (p < data.length && data[p] === 0x0a) p += 1;
  if (p < data.length && data[p] === 0x00) p += 1;
  p += 2; // the declared count, not relied on
  const pool = [];
  while (p < data.length) {
    const t = data[p];
    if (t === 0x0a) {
      p += 1;
      continue;
    } // a separator, not a slot
    if (t === 0x04) {
      const e = ipofFindNl(data, p + 1, data.length);
      if (e < 0) break;
      pool.push(['s', ipofLatin1(data, p + 1, e)]);
      p = e + 1;
    } else if (t === 0x02) {
      pool.push(['i', ipofUint(data, p + 1, 2)]);
      p += 3;
    } else if (t === 0x01) {
      pool.push(['b', data[p + 1]]);
      p += 2;
    } else {
      break; // the trailing DLL signature table
    }
  }
  return pool;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ipofFindPool,
    ipofCodeEnd,
    ipofTokPool,
    ipofUint,
    ipofLatin1,
    ipofFindNl,
    ipofFindAll,
    ipofAPool,
  };
}
