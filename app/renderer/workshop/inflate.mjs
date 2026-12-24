// Inflates raw deflate data (RFC 1951) in one call, for database pieces read synchronously.

const LEN_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67,
  83, 99, 115, 131, 163, 195, 227, 258,
];
const LEN_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5,
  5, 5, 0,
];
const DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769,
  1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11,
  11, 12, 12, 13, 13,
];
const ORDER = [
  16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
];

/** A lookup from the next bits of input to (symbol << 4 | code length). */
function table(lengths) {
  let max = 0;
  for (const l of lengths) if (l > max) max = l;
  if (!max) return { t: new Uint16Array(1), bits: 0 };
  const count = new Uint16Array(max + 1),
    next = new Uint16Array(max + 2);
  for (const l of lengths) if (l) count[l]++;
  for (let b = 1, code = 0; b <= max; b++) {
    code = (code + count[b - 1]) << 1;
    next[b] = code;
  }
  const t = new Uint16Array(1 << max);
  for (let s = 0; s < lengths.length; s++) {
    const l = lengths[s];
    if (!l) continue;
    let c = next[l]++,
      r = 0;
    for (let i = 0; i < l; i++) {
      r = (r << 1) | (c & 1);
      c >>= 1;
    }
    for (let i = r; i < 1 << max; i += 1 << l) t[i] = (s << 4) | l;
  }
  return { t, bits: max };
}

const FIXED_LIT = table([
  ...Array(144).fill(8),
  ...Array(112).fill(9),
  ...Array(24).fill(7),
  ...Array(8).fill(8),
]);
const FIXED_DIST = table(Array(30).fill(5));

/**
 * Inflates src into a new array of the given size.
 * @param {Uint8Array} src raw deflate data
 * @param {number} size bytes it inflates to
 * @returns {Uint8Array}
 * @throws {Error} when src is cut short or holds more than size bytes
 */
export function inflate(src, size) {
  const out = new Uint8Array(size);
  let op = 0,
    ip = 0,
    bit = 0,
    buf = 0;
  const bits = (n) => {
    while (bit < n) {
      buf |= src[ip++] << bit;
      bit += 8;
    }
    const v = buf & ((1 << n) - 1);
    buf >>>= n;
    bit -= n;
    return v;
  };
  const sym = (h) => {
    while (bit < h.bits) {
      buf |= src[ip++] << bit;
      bit += 8;
    }
    const e = h.t[buf & ((1 << h.bits) - 1)],
      l = e & 15;
    buf >>>= l;
    bit -= l;
    return e >>> 4;
  };
  for (let last = 0; !last;) {
    last = bits(1);
    const type = bits(2);
    if (type === 0) {
      // stored: back to a byte boundary, giving back whole bytes read ahead
      ip -= bit >> 3;
      bit = 0;
      buf = 0;
      const len = src[ip] | (src[ip + 1] << 8);
      ip += 4;
      if (ip + len > src.length || op + len > size)
        throw new Error('inflate: data does not match its size');
      out.set(src.subarray(ip, ip + len), op);
      op += len;
      ip += len;
      continue;
    }
    let lit = FIXED_LIT,
      dist = FIXED_DIST;
    if (type === 2) {
      const hlit = bits(5) + 257,
        hdist = bits(5) + 1,
        hclen = bits(4) + 4;
      const cl = new Uint8Array(19);
      for (let i = 0; i < hclen; i++) cl[ORDER[i]] = bits(3);
      const code = table(cl),
        lengths = new Uint8Array(hlit + hdist);
      for (let i = 0; i < hlit + hdist;) {
        const s = sym(code);
        if (s < 16) lengths[i++] = s;
        else {
          const prev = s === 16 ? lengths[i - 1] : 0;
          let n =
            s === 16 ? 3 + bits(2) : s === 17 ? 3 + bits(3) : 11 + bits(7);
          while (n--) lengths[i++] = prev;
        }
      }
      lit = table(lengths.subarray(0, hlit));
      dist = table(lengths.subarray(hlit));
    }
    for (;;) {
      let s = sym(lit);
      if (op > size || ip > src.length + 4)
        throw new Error('inflate: data does not match its size');
      if (s < 256) {
        out[op++] = s;
        continue;
      }
      if (s === 256) break;
      s -= 257;
      let len = LEN_BASE[s] + bits(LEN_EXTRA[s]);
      const d = sym(dist);
      let from = op - (DIST_BASE[d] + bits(DIST_EXTRA[d]));
      while (len--) out[op++] = out[from++];
    }
  }
  // bits taken past the end of src
  if (ip - (bit >> 3) > src.length)
    throw new Error('inflate: data does not match its size');
  return out;
}
