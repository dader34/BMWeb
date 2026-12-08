// NRV2B compression for the fast flasher; the DME decompresses. `decode` is
// for tests. Bit writer, codes and decoder ported from ucl-1.03's n2b_99.c
// and n2b_d.c (Oberhumer, GPL).
//
// - Output must stay byte-for-byte what ucl_nrv2b_decompress_8 reads.

const nrv2b = (() => {
  // a group byte is reserved where its first bit goes; data bytes follow it
  class BitWriter {
    constructor() {
      this.bytes = [];
      this.pend = -1; // index of the open group byte
      this.n = 0; // bits already in it
    }
    bit(b) {
      if (this.n === 0) {
        this.pend = this.bytes.length;
        this.bytes.push(0);
      }
      if (b) this.bytes[this.pend] |= 0x80 >> this.n;
      if (++this.n === 8) {
        this.n = 0;
        this.pend = -1;
      }
    }
    byte(v) {
      this.bytes.push(v & 0xff);
    }
  }

  // The ss11 variable-length number code.
  function ss11(w, i) {
    if (i >= 2) {
      let t = 4;
      i += 2;
      do {
        t <<= 1;
      } while (i >= t);
      t >>= 1;
      do {
        t >>= 1;
        w.bit(i & t ? 1 : 0);
        w.bit(0);
      } while (t > 2);
    }
    w.bit(i & 1);
    w.bit(1);
  }

  const MAX_MATCH = 2048;
  const MAX_OFFSET = 0xffff;
  const FAR = 0xd00; // offsets past this cost one length step
  const LITERAL_BITS = 9;
  const MAX_CHAIN = 128; // earlier positions tried per position

  // Bits of the length code, by reduced length.
  const LEN_BITS = new Uint8Array(MAX_MATCH);
  for (let m = 0; m < MAX_MATCH; m++)
    LEN_BITS[m] = m < 3 ? 2 : 2 + 2 * Math.max(1, 32 - Math.clz32(m - 3));

  /** Bits of a match before its length. */
  function offsetBits(off, rep) {
    return 1 + (rep ? 2 : 10 + 2 * (32 - Math.clz32((off - 1) >> 8)));
  }

  function codeMatch(w, len, off, state) {
    w.bit(0);
    if (off === state.lastOff) {
      w.bit(0);
      w.bit(1);
    } else {
      ss11(w, 1 + ((off - 1) >> 8));
      w.byte(off - 1);
    }
    const l = len - 1 - (off > FAR ? 1 : 0);
    if (l >= 4) {
      w.bit(0);
      w.bit(0);
      ss11(w, l - 4);
    } else {
      w.bit(l > 1 ? 1 : 0);
      w.bit(l & 1);
    }
    state.lastOff = off;
  }

  // Compress with the fewest bits; cost[i] is the fewest bits for data[0..i).
  function encode(data) {
    const n = data.length;
    const cost = new Int32Array(n + 1).fill(0x7fffffff);
    const stepLen = new Int32Array(n + 1);
    const stepOff = new Int32Array(n + 1); // 0: a literal
    const lastOff = new Int32Array(n + 1);
    const head = new Int32Array(0x10000).fill(-1);
    const prev = new Int32Array(n);
    cost[0] = 0;
    lastOff[0] = 1; // as the decoder starts

    const relax = (to, bits, len, off, last) => {
      if (bits > cost[to]) return; // a tie goes to the later offer
      cost[to] = bits;
      stepLen[to] = len;
      stepOff[to] = off;
      lastOff[to] = last;
    };
    let skipTo = 0; // inside a match taken whole
    for (let i = 0; i < n; i++) {
      const room = Math.min(n - i, MAX_MATCH);
      if (i >= skipTo) {
        const rep = lastOff[i];
        relax(i + 1, cost[i] + LITERAL_BITS, 1, 0, rep);
        let best = 1; // longest length offered so far
        // offer lengths above `best`; a maximal match only whole
        const offer = (off, l, same) => {
          const far = off > FAR ? 1 : 0;
          if (l < 2 + far) return; // a 2-byte match past FAR has no code
          const base = cost[i] + offsetBits(off, same);
          const whole = l === room;
          for (
            let len = whole ? l : Math.max(best + 1, 2 + far);
            len <= l;
            len++
          )
            relax(i + len, base + LEN_BITS[len - 2 - far], len, off, off);
          best = l;
          if (whole) skipTo = i + l;
        };
        if (room >= 2 && rep <= i) {
          // repeating the last offset is cheapest
          let l = 0;
          while (l < room && data[i - rep + l] === data[i + l]) l++;
          offer(rep, l, true);
        }
        for (
          let cand = room >= 2 ? head[(data[i] << 8) | data[i + 1]] : -1,
            left = MAX_CHAIN;
          cand >= 0 && left > 0 && best < room && i - cand <= MAX_OFFSET;
          cand = prev[cand], left--
        ) {
          if (data[cand + best] !== data[i + best]) continue; // no longer
          let l = 2;
          while (l < room && data[cand + l] === data[i + l]) l++;
          if (l > best) offer(i - cand, l, false);
        }
      }
      if (i + 1 < n) {
        const h = (data[i] << 8) | data[i + 1];
        prev[i] = head[h];
        head[h] = i;
      }
    }

    // walk back from the end, then emit in order
    const ends = [];
    for (let at = n; at > 0; at -= stepLen[at]) ends.push(at);
    const w = new BitWriter();
    const state = { lastOff: 1 };
    for (let k = ends.length - 1; k >= 0; k--) {
      const at = ends[k];
      if (stepOff[at]) codeMatch(w, stepLen[at], stepOff[at], state);
      else {
        w.bit(1);
        w.byte(data[at - 1]);
      }
    }

    // end marker
    w.bit(0);
    ss11(w, 0x1000000);
    w.byte(0xff);
    return Uint8Array.from(w.bytes);
  }

  // Decode until outLen bytes are written or the end marker arrives.
  function decode(src, outLen) {
    const out = new Uint8Array(outLen);
    let ilen = 0,
      olen = 0,
      bb = 0,
      lastOff = 1;
    const getbit = () => {
      if (bb & 0x7f) {
        bb *= 2;
      } else {
        if (ilen >= src.length) throw new Error('nrv2b: input overrun');
        bb = src[ilen++] * 2 + 1;
      }
      return (bb >> 8) & 1;
    };
    while (olen < outLen) {
      while (getbit()) {
        if (ilen >= src.length || olen >= outLen)
          throw new Error('nrv2b: input overrun');
        out[olen++] = src[ilen++];
      }
      let code = 1;
      do {
        code = code * 2 + getbit();
      } while (!getbit());
      let off;
      if (code === 2) {
        off = lastOff;
      } else {
        if (ilen >= src.length) throw new Error('nrv2b: input overrun');
        off = (code - 3) * 256 + src[ilen++];
        if (off === 0xffffffff) break;
        lastOff = ++off;
      }
      let mLen = getbit();
      mLen = mLen * 2 + getbit();
      if (mLen === 0) {
        mLen++;
        do {
          mLen = mLen * 2 + getbit();
        } while (!getbit());
        mLen += 2;
      }
      mLen += off > 0xd00 ? 1 : 0;
      if (off > olen) throw new Error('nrv2b: lookbehind overrun');
      if (olen + mLen + 1 > outLen) throw new Error('nrv2b: output overrun');
      let mPos = olen - off;
      out[olen++] = out[mPos++];
      do {
        out[olen++] = out[mPos++];
      } while (--mLen > 0);
    }
    if (olen !== outLen) throw new Error('nrv2b: stream ended early');
    return out;
  }

  return { encode, decode };
})();

if (typeof window !== 'undefined') {
  window.nrv2b = nrv2b;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { nrv2b };
}
