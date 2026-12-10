/**
 * @file Flat 32-bit little-endian memory for the x86 engine: one buffer from
 * address 0, a heap allocator for the program's memory manager, and the
 * code-page marks that drop decoded instructions when their bytes change.
 */

/** Whether typed arrays here are little-endian, as x86 memory is. */
const X86_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/** Page size for code tracking. */
const X86_PAGE_SHIFT = 12;
const X86_PAGE_SIZE = 1 << X86_PAGE_SHIFT;

/**
 * A CPU or memory fault, with where it happened.
 */
class X86Fault extends Error {
  /**
   * @param {string} kind - 'memory', 'invalid-opcode', 'divide', 'privileged',
   *   'breakpoint', 'x87', 'unsupported', 'steps'
   * @param {string} message
   * @param {{eip?: number, addr?: number, bytes?: number[]}} [at]
   */
  constructor(kind, message, at = {}) {
    super(message);
    this.name = 'X86Fault';
    this.kind = kind;
    this.eip = at.eip;
    this.addr = at.addr;
    this.bytes = at.bytes;
  }
}

/**
 * Flat memory. Addresses are taken as unsigned; anything past the end faults.
 */
class X86Memory {
  /**
   * @param {number} size - bytes, a multiple of the page size
   * @param {ArrayBuffer} [buf] - bytes to use, at least `size` long (a
   *   WebAssembly memory's, for translated code)
   */
  constructor(size, buf) {
    if (size % X86_PAGE_SIZE)
      throw new Error('memory size must be page aligned');
    this.size = size;
    this.buf = buf || new ArrayBuffer(size);
    this.u8 = new Uint8Array(this.buf, 0, size);
    this.dv = new DataView(this.buf, 0, size);
    /** aligned 32-bit access; the host is little-endian like x86 */
    this.i32 = X86_LITTLE_ENDIAN
      ? new Int32Array(this.buf, 0, size >>> 2)
      : null;
    /** 1 where decoded code lives @type {Uint8Array} */
    this.codePage = new Uint8Array(size >>> X86_PAGE_SHIFT);
    /** Called with a page number when a write lands on decoded code. */
    this.onCodeWrite = null;
  }

  /** @private */
  fault(a, n, write) {
    throw new X86Fault(
      'memory',
      `${write ? 'write' : 'read'} of ${n} byte(s) at 0x${(a >>> 0).toString(16)} is outside memory`,
      { addr: a >>> 0 }
    );
  }

  /** @private */
  touched(a, n) {
    const p0 = a >>> X86_PAGE_SHIFT;
    const p1 = (a + n - 1) >>> X86_PAGE_SHIFT;
    for (let p = p0; p <= p1; p++)
      if (this.codePage[p]) {
        this.codePage[p] = 0;
        if (this.onCodeWrite) this.onCodeWrite(p, a, n);
      }
  }

  r8(a) {
    a >>>= 0;
    if (a >= this.size) this.fault(a, 1, false);
    return this.u8[a];
  }

  r16(a) {
    a >>>= 0;
    if (a > this.size - 2) this.fault(a, 2, false);
    return this.dv.getUint16(a, true);
  }

  /** @returns {number} signed 32-bit */
  r32(a) {
    a >>>= 0;
    if (a > this.size - 4) this.fault(a, 4, false);
    if ((a & 3) === 0 && this.i32 !== null) return this.i32[a >>> 2];
    return this.dv.getInt32(a, true);
  }

  w8(a, v) {
    a >>>= 0;
    if (a >= this.size) this.fault(a, 1, true);
    if (this.codePage[a >>> X86_PAGE_SHIFT]) this.touched(a, 1);
    this.u8[a] = v;
  }

  w16(a, v) {
    a >>>= 0;
    if (a > this.size - 2) this.fault(a, 2, true);
    if (
      this.codePage[a >>> X86_PAGE_SHIFT] ||
      this.codePage[(a + 1) >>> X86_PAGE_SHIFT]
    )
      this.touched(a, 2);
    this.dv.setUint16(a, v, true);
  }

  w32(a, v) {
    a >>>= 0;
    if (a > this.size - 4) this.fault(a, 4, true);
    if ((a & 3) === 0 && this.i32 !== null) {
      if (this.codePage[a >>> X86_PAGE_SHIFT]) this.touched(a, 4);
      this.i32[a >>> 2] = v;
      return;
    }
    if (
      this.codePage[a >>> X86_PAGE_SHIFT] ||
      this.codePage[(a + 3) >>> X86_PAGE_SHIFT]
    )
      this.touched(a, 4);
    this.dv.setInt32(a, v, true);
  }

  /**
   * Copy bytes out.
   * @param {number} a
   * @param {number} n
   * @returns {Uint8Array}
   */
  read(a, n) {
    a >>>= 0;
    if (n < 0 || a + n > this.size) this.fault(a, n, false);
    return this.u8.slice(a, a + n);
  }

  /**
   * Copy bytes in.
   * @param {number} a
   * @param {ArrayLike<number>} bytes
   */
  write(a, bytes) {
    a >>>= 0;
    const n = bytes.length;
    if (a + n > this.size) this.fault(a, n, true);
    if (n) this.touched(a, n);
    this.u8.set(bytes, a);
  }

  /**
   * Fill a range with one byte value.
   * @param {number} a
   * @param {number} n
   * @param {number} v
   */
  fill(a, n, v) {
    a >>>= 0;
    if (a + n > this.size) this.fault(a, n, true);
    if (n) this.touched(a, n);
    this.u8.fill(v, a, a + n);
  }

  /**
   * Overlap-safe forward byte copy with x86 `rep movsb` semantics: a
   * destination just above the source repeats the source pattern.
   * @param {number} dst
   * @param {number} src
   * @param {number} n
   */
  copyForward(dst, src, n) {
    dst >>>= 0;
    src >>>= 0;
    if (dst + n > this.size) this.fault(dst, n, true);
    if (src + n > this.size) this.fault(src, n, false);
    if (!n) return;
    this.touched(dst, n);
    if (dst <= src || dst >= src + n) this.u8.copyWithin(dst, src, src + n);
    else for (let i = 0; i < n; i++) this.u8[dst + i] = this.u8[src + i];
  }

  /**
   * memmove: copy as if through a temporary buffer.
   * @param {number} dst
   * @param {number} src
   * @param {number} n
   */
  move(dst, src, n) {
    dst >>>= 0;
    src >>>= 0;
    if (dst + n > this.size) this.fault(dst, n, true);
    if (src + n > this.size) this.fault(src, n, false);
    if (!n) return;
    this.touched(dst, n);
    this.u8.copyWithin(dst, src, src + n);
  }

  /**
   * A zero-terminated single-byte string.
   * @param {number} a
   * @param {number} [max]
   * @returns {string}
   */
  cstring(a, max = 65536) {
    a >>>= 0;
    let s = '';
    for (let i = 0; i < max; i++) {
      const c = this.r8(a + i);
      if (!c) break;
      s += String.fromCharCode(c);
    }
    return s;
  }

  /**
   * Mark pages as holding decoded code.
   * @param {number} a
   */
  markCode(a) {
    this.codePage[(a >>> 0) >>> X86_PAGE_SHIFT] = 1;
  }
}

/**
 * Heap over one memory range: size classes for small blocks, best fit with
 * merging for large ones. Blocks are 16-byte aligned and zeroed on
 * allocation. Bookkeeping lives outside emulated memory.
 */
class X86Heap {
  /**
   * @param {X86Memory} mem
   * @param {number} base
   * @param {number} size
   */
  constructor(mem, base, size) {
    this.mem = mem;
    this.base = base >>> 0;
    this.end = (base + size) >>> 0;
    this.reset();
  }

  /** Forget every block. */
  reset() {
    this.top = this.base;
    /** rounded size of the live block starting at each 16-byte slot, 0 where none */
    this.sizes = new Uint32Array(Math.ceil((this.end - this.base) / 16));
    /** free starts of small blocks, by rounded size / 16 @type {number[][]} */
    this.small = Array.from({ length: 4096 / 16 + 1 }, () => []);
    /** live blocks */
    this.count = 0;
    /** free large blocks, sorted by start @type {{at: number, n: number}[]} */
    this.large = [];
    this.inUse = 0;
  }

  /** @private */
  static round(n) {
    return Math.max(16, (n + 15) & ~15);
  }

  /**
   * @param {number} n - bytes
   * @returns {number} address
   */
  alloc(n) {
    if (n < 0 || n > 0x40000000)
      throw new X86Fault('memory', `heap request of ${n} bytes`);
    const r = X86Heap.round(n);
    let at = 0;
    if (r <= 4096) {
      const list = this.small[r >> 4];
      if (list.length) at = list.pop();
    } else {
      let best = -1;
      for (let i = 0; i < this.large.length; i++) {
        const b = this.large[i];
        if (b.n >= r && (best < 0 || b.n < this.large[best].n)) best = i;
      }
      if (best >= 0) {
        const b = this.large[best];
        at = b.at;
        if (b.n - r >= 4096 + 16) {
          b.at += r;
          b.n -= r;
        } else {
          this.large.splice(best, 1);
          this.sizes[(at - this.base) >>> 4] = b.n;
          this.count++;
          this.inUse += b.n;
          this.mem.fill(at, b.n, 0);
          return at;
        }
      }
    }
    if (!at) {
      if (this.top + r > this.end)
        throw new X86Fault('memory', `heap exhausted asking for ${n} bytes`);
      at = this.top;
      this.top += r;
    }
    this.sizes[(at - this.base) >>> 4] = r;
    this.count++;
    this.inUse += r;
    this.mem.fill(at, r, 0);
    return at;
  }

  /**
   * @param {number} at
   * @returns {boolean} false when the address is not a live block
   */
  free(at) {
    at >>>= 0;
    const r = this.sizeOf(at);
    if (r === undefined) return false;
    this.sizes[(at - this.base) >>> 4] = 0;
    this.count--;
    this.inUse -= r;
    if (r <= 4096) {
      this.small[r >> 4].push(at);
      return true;
    }
    // insert sorted and merge with neighbours
    const L = this.large;
    let lo = 0;
    let hi = L.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (L[mid].at < at) lo = mid + 1;
      else hi = mid;
    }
    L.splice(lo, 0, { at, n: r });
    if (lo + 1 < L.length && L[lo].at + L[lo].n === L[lo + 1].at) {
      L[lo].n += L[lo + 1].n;
      L.splice(lo + 1, 1);
    }
    if (lo > 0 && L[lo - 1].at + L[lo - 1].n === L[lo].at) {
      L[lo - 1].n += L[lo].n;
      L.splice(lo, 1);
    }
    return true;
  }

  /**
   * @param {number} at - 0 allocates
   * @param {number} n - new size
   * @returns {number} new address
   */
  realloc(at, n) {
    at >>>= 0;
    if (!at) return this.alloc(n);
    const r = this.sizeOf(at);
    if (r === undefined)
      throw new X86Fault(
        'memory',
        `realloc of unknown block 0x${at.toString(16)}`
      );
    if (X86Heap.round(n) <= r) return at;
    const to = this.alloc(n);
    this.mem.copyForward(to, at, Math.min(r, n));
    this.free(at);
    return to;
  }

  /**
   * @param {number} at
   * @returns {number|undefined} the block's usable size
   */
  sizeOf(at) {
    const a = at >>> 0;
    if (a < this.base || a >= this.end || (a - this.base) & 15)
      return undefined;
    return this.sizes[(a - this.base) >>> 4] || undefined;
  }
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = {
    X86_PAGE_SHIFT,
    X86_PAGE_SIZE,
    X86Fault,
    X86Memory,
    X86Heap,
  };
