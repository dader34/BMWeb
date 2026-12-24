/**
 * @file The state and callbacks BMW's coding script (A_<cabd>) calls during
 * a coding write; published as `CodingDispatchHost`, run by dispatch.js.
 *
 * - Build coding packets only here (CDHGetApiJobData), never by hand.
 * - Authentication is a no-op: never fake an ECU into unlocking.
 */

/**
 * One word the script will send.
 * @typedef {Object} NettoSlot
 * @property {number} addr - byte address.
 * @property {number} value - unused.
 * @property {number} mask - mask of the first byte.
 * @property {number[]} masks - selected bits per byte.
 * @property {boolean[]} own - per byte: selected itself, or only riding along.
 * @property {number} flags - 0x2 = consumed.
 */

/**
 * The data organisation from the CABD's SPEICHERORG.
 * @typedef {Object} DataOrg
 * @property {number} wortBreite - word width in bytes.
 * @property {number} byteFolge - 0 = low byte first.
 * @property {number} [adrMode]
 */

/**
 * Runs one SGBD job and returns its result sets.
 * @callback CdhRunJob
 * @param {string} sgbd
 * @param {string} job
 * @param {string} argText - char codes are the bytes when `binary`.
 * @param {{allowWrites: boolean, binary?: boolean}} opts
 * @returns {Promise<Array<Record<string, string>>>}
 */

/**
 * One wire job issued, for the caller's log.
 * @typedef {Object} WireLogEntry
 * @property {string} job
 * @property {string} sgbd
 * @property {'text'|'data'} kind
 * @property {number} [bytes] - buffer length.
 * @property {number} [addr] - first word's byte address.
 * @property {number} [words]
 */

/**
 * Growable byte buffer behind a CDHBinBuf* handle.
 * @typedef {Object} BinBuf
 * @property {number[]} bytes - sparse until written.
 * @property {number} size - one past the highest written position.
 */

/**
 * An out-parameter reference; scope 0 = global, 2 = local.
 * @typedef {['slot', number, number]} SlotRef
 */

(function (root) {
  'use strict';

  // ---- values ----
  // An unset out-parameter slot reads as ''.
  /**
   * Is this an out-parameter slot reference?
   * @param {unknown} x
   * @returns {x is SlotRef}
   */
  function isRef(x) {
    return Array.isArray(x) && x[0] === 'slot';
  }
  /**
   * Build a slot reference.
   * @param {number} sc - 0 global, 2 local.
   * @param {number} n
   * @returns {SlotRef}
   */
  function mkRef(sc, n) {
    return ['slot', sc, n];
  }
  /**
   * A `procref` token as a slot reference.
   * @param {number} kind - 2 = local.
   * @param {number} n
   * @returns {SlotRef}
   */
  function procrefToSlot(kind, n) {
    return mkRef(kind === 2 ? 2 : 0, n);
  }
  /**
   * Null, '', false and 0 are false.
   * @param {unknown} v
   * @returns {boolean}
   */
  function truthy(v) {
    if (v == null || v === '' || v === false) return false;
    if (v === 0) return false;
    return true;
  }
  /**
   * To integer: decimal, then bare hex, else 0.
   * @param {unknown} v
   * @returns {number}
   */
  function asInt(v) {
    if (typeof v === 'number') return v | 0;
    if (typeof v === 'string') {
      const s = v.trim();
      if (/^-?\d+$/.test(s)) return parseInt(s, 10);
      if (/^[0-9a-fA-F]+$/.test(s)) return parseInt(s, 16);
    }
    return 0;
  }
  /**
   * To string; null and unwritten refs read as ''.
   * @param {unknown} v
   * @returns {string}
   */
  function asStr(v) {
    if (v == null) return '';
    if (isRef(v)) return '';
    return String(v);
  }

  // ---- binary buffer ----
  /**
   * An empty BinBuf.
   * @returns {BinBuf}
   */
  function makeBinBuf() {
    return { bytes: [], size: 0 };
  }
  /**
   * Write one byte, growing the size.
   * @param {BinBuf} buf
   * @param {number} pos
   * @param {number} val
   * @returns {void}
   */
  function binWriteByte(buf, pos, val) {
    buf.bytes[pos] = val & 0xff;
    if (pos + 1 > buf.size) buf.size = pos + 1;
  }
  /**
   * Write one 16-bit word.
   * @param {BinBuf} buf
   * @param {number} pos
   * @param {number} val
   * @param {boolean} lowFirst
   * @returns {void}
   */
  function binWriteWord(buf, pos, val, lowFirst) {
    const lo = val & 0xff,
      hi = (val >> 8) & 0xff;
    if (lowFirst) {
      binWriteByte(buf, pos, lo);
      binWriteByte(buf, pos + 1, hi);
    } else {
      binWriteByte(buf, pos, hi);
      binWriteByte(buf, pos + 1, lo);
    }
  }
  /**
   * Read one byte (0 when unwritten).
   * @param {BinBuf} buf
   * @param {number} pos
   * @returns {number}
   */
  function binReadByte(buf, pos) {
    return buf.bytes[pos] | 0;
  }
  /**
   * Read one 16-bit word.
   * @param {BinBuf} buf
   * @param {number} pos
   * @param {boolean} lowFirst
   * @returns {number}
   */
  function binReadWord(buf, pos, lowFirst) {
    const a = buf.bytes[pos] | 0,
      b = buf.bytes[pos + 1] | 0;
    return lowFirst ? a | (b << 8) : (a << 8) | b;
  }
  /**
   * The buffer as a dense byte array.
   * @param {BinBuf} buf
   * @returns {number[]}
   */
  function binToBytes(buf) {
    const out = [];
    for (let i = 0; i < buf.size; i++) out.push(buf.bytes[i] | 0);
    return out;
  }

  /**
   * Bytes to an argument string whose char codes are the bytes.
   * @param {ArrayLike<number>} bytes
   * @returns {string}
   */
  function bytesToArgString(bytes) {
    let s = '';
    for (const b of bytes) s += String.fromCharCode(b & 0xff);
    return s;
  }
  /**
   * Hex field text to bytes, separators ignored.
   * @param {string} v
   * @returns {number[]|null} null when not an even run of hex.
   */
  function decodeHexField(v) {
    const hex = String(v).replace(/[^0-9a-fA-F]/g, '');
    if (hex.length < 2 || hex.length % 2) return null;
    const out = [];
    for (let i = 0; i < hex.length; i += 2)
      out.push(parseInt(hex.slice(i, i + 2), 16));
    return out;
  }

  // ---- wire packet ----
  // A coding request: 21 header bytes, the data, and a closing 0x03.
  const PACKET_DATA = 21;
  const PACKET_OVERHEAD = 22;
  const PACKET_END = 0x03;
  /** Header offset of the per-byte bit mask. */
  const HDR_MASK = 9;
  /** u16 LE. */
  const HDR_BYTE_COUNT = 13;
  /** u16 LE. */
  const HDR_WORD_COUNT = 15;
  /** Address in word units (u32 LE); a block number rides in the upper bytes. */
  const HDR_ADDR = 17;
  /** Records per request when the script names no limit. */
  const RECORD_CAP = 32;
  const SLOT_CONSUMED = 2;
  const CDH_OK = 0;
  /** The coding description does not know that name. */
  const CDH_UNKNOWN_NAME = 1;
  /** The module's coding index is not this description's. */
  const CDH_WRONG_INDEX = 2;
  /** Run error: no vehicle order known. */
  const FA_UNKNOWN = 0x11a3;
  /** Run error: CDHGetInfo asked for something nobody read. */
  const INFO_UNKNOWN = 0x1001;
  /** Run error: the script tried to move to another module. */
  const OTHER_MODULE = 0x1002;
  /** Separators in a vehicle order. */
  const FA_MARKS = '*$#%&-+|';
  /** Jobs that read or check, never write. */
  const NOT_A_WRITE = /LESEN|CHECKSUM|IDENT|STATUS/i;

  /**
   * The parts of a coding description (.Cxx) the script selects by name.
   * @typedef {Object} CabdLayout
   * @property {Array<{name: string, word: number, byte: number, block?: number}>} fields -
   *   byte address and length per function.
   * @property {Array<{name: string, start: number, length: number, block?: number}>} [groups] -
   *   named blocks.
   * @property {number[]} [codingIndex]
   * @property {'FREI'|'BLOCK'} [typ] - one address space, or numbered blocks.
   */

  // ---- CDH host ----

  /**
   * Host state and the CDH_* callbacks the script calls by name.
   *
   * The script switches functions and groups on and off, then CDHGetApiJobData
   * deals out the data a request at a time from the module's image.
   * - A write sends only the coding blocks, never manufacturer or reserved ones.
   * - A function asked for by name is sent as it stands, changed or not.
   */
  class CdhHost {
    /**
     * @param {{sgbd?: string, runJob: CdhRunJob, netto?: ArrayLike<number>,
     *   cabd?: CabdLayout, changed?: ArrayLike<number>, readAddrs?: ArrayLike<number>,
     *   systemData?: Record<string, string>, mode?: 'write'|'read'}} opts -
     *   `changed` = addresses a write may send; `readAddrs` = what a read wants.
     */
    constructor(opts) {
      /** @type {string} */
      this.sgbd = opts.sgbd || '';
      /** @type {CdhRunJob} */
      this.runJob = opts.runJob;
      /** @type {boolean} armed only for the write steps */
      this.allowWrites = false;
      /** @type {'write'|'read'} */
      this.mode = opts.mode === 'read' ? 'read' : 'write';
      /** @type {Uint8Array} the module's image */
      this.netto = Uint8Array.from(opts.netto || []);
      /** @type {Uint8Array|null} what the module holds; sent for ride-along bytes */
      this.held = opts.held ? Uint8Array.from(opts.held) : null;
      const size = this.netto.length;
      /** @type {CabdLayout} */
      this.cabd = opts.cabd || { fields: [] };
      /** @type {number} bytes per block, 0 when not block-addressed */
      this.blockStride = this.cabd.blockStride | 0;
      /** @type {Map<string, Array<[number, number]>>} function -> [start, end) ranges */
      this.fieldRanges = new Map();
      /** @type {Map<string, Array<{start: number, masks: number[]}>>} function -> bit masks per byte */
      this.fieldMasks = new Map();
      for (const f of this.cabd.fields || []) {
        const key = String(f.name).toUpperCase();
        if (!this.fieldRanges.has(key)) {
          this.fieldRanges.set(key, []);
          this.fieldMasks.set(key, []);
        }
        const width = Math.max(1, f.byte | 0);
        this.fieldRanges.get(key).push([f.word | 0, (f.word | 0) + width]);
        // a mask list repeats along the function
        const list =
          Array.isArray(f.masks) && f.masks.length
            ? f.masks
            : [f.mask == null ? 0xff : f.mask];
        const masks = [];
        for (let i = 0; i < width; i++)
          masks.push(list[i % list.length] & 0xff);
        this.fieldMasks.get(key).push({ start: f.word | 0, masks });
      }
      /** @type {Map<string, Array<[number, number]>>} group -> [start, end) ranges */
      this.groupRanges = new Map();
      for (const g of this.cabd.groups || []) {
        const key = String(g.name).toUpperCase();
        if (!this.groupRanges.has(key)) this.groupRanges.set(key, []);
        this.groupRanges
          .get(key)
          .push([g.start | 0, (g.start | 0) + Math.max(0, g.length | 0)]);
      }
      /** @type {Uint8Array} the bytes "everything" selects */
      this.everything = new Uint8Array(size);
      const all = this.mode === 'read' ? opts.readAddrs : opts.changed;
      for (const a of all || []) if (a >= 0 && a < size) this.everything[a] = 1;
      /** @type {Uint8Array} per byte: switched on? */
      this.on = Uint8Array.from(this.everything);
      /** @type {NettoSlot[]} the current selection, one slot per word */
      this.slots = [];
      /** @type {number} */
      this.wortBreite = 1;
      /** @type {number} 0 = low byte first */
      this.byteFolge = 0;
      /** @type {number} */
      this.adrMode = 0;
      /** @type {Map<number, BinBuf>} */
      this.bufs = new Map();
      this._nextBuf = 1;
      /** @type {Map<string, string>} system data */
      this.sys = new Map();
      for (const [k, v] of Object.entries(opts.systemData || {}))
        this.sys.set(k, String(v));
      /** @type {string} the car's module families, each closed by a comma */
      this.sget = (opts.sget || [])
        .map((f) => String(f).trim().toUpperCase())
        .filter(Boolean)
        .map((f) => `${f},`)
        .join('');
      /** @type {string} the vehicle order (FA) as text, '' unknown */
      this.fa = String(opts.fa || '').trim();
      /** @type {number} read position in `fa` */
      this._faPos = 0;
      /** @type {string} set when a callback can't serve the script; ends the run */
      this.hostFault = '';
      /** @type {Map<number, number>} deadlines by timer */
      this._timers = new Map();
      /** @type {number} write telegrams started */
      this.writesTried = 0;
      /** @type {Set<string>} what the caller supplied about this car */
      this._given = new Set(this.sys.keys());
      /** @type {Map<string, string|number>} */
      this.cabdPar = new Map();
      /** @type {Array<Record<string, unknown>>} last runJob result sets */
      this.lastSets = [];
      /** @type {number} */
      this.err = 0;
      /** @type {string} */
      this.errInfo = '';
      /** @type {number} */
      this.ret = 0;
      /** @type {WireLogEntry[]} */
      this.log = [];
      /** @type {number} slot cursor for CDHGetApiJobData */
      this.cursor = 0;
      /** @type {{start: number, n: number}|undefined} the chunk in flight */
      this._pending = undefined;
      /** @type {Set<number>} byte addresses a write carried */
      this._written = new Set();
      /** @type {Set<number>} byte addresses a read filled in */
      this._read = new Set();
    }

    /**
     * Low byte first?
     * @returns {boolean}
     */
    lowFirst() {
      return this.byteFolge === 0;
    }
    /** @returns {number[]} byte addresses a write carried, ascending. */
    writtenAddrs() {
      return Array.from(this._written).sort((x, y) => x - y);
    }
    /** @returns {number[]} byte addresses a read filled in, ascending. */
    readAddrs() {
      return Array.from(this._read).sort((x, y) => x - y);
    }

    // --- errors ---
    /** @returns {void} */
    CDHResetError() {
      this.err = 0;
      this.errInfo = '';
    }
    /**
     * Record an error.
     * @param {unknown} errNr
     * @param {unknown} [file]
     * @param {unknown} [proc]
     * @param {unknown} [line]
     * @param {unknown} [info]
     * @returns {void}
     */
    CDHSetError(errNr, file, proc, line, info) {
      // An unset number still counts as an error.
      this.err = asInt(errNr) || -1;
      this.errInfo = [asStr(proc), asStr(info)].filter(Boolean).join(': ');
    }
    /** @returns {number} 0 = none. */
    CDHTestError() {
      return this.err;
    }
    /**
     * Record the script's return value.
     * @param {unknown} v
     * @returns {void}
     */
    CDHSetReturnVal(v) {
      // An unset variable is not a 0.
      this.ret = isRef(v) ? -1 : asInt(v);
    }

    // --- param stores ---
    /**
     * @param {unknown} name
     * @param {unknown} val
     * @returns {number} 0.
     */
    CDHSetSystemData(name, val) {
      const key = asStr(name);
      // Caller-supplied values beat the script's placeholders.
      if (!this._given.has(key)) this.sys.set(key, asStr(val));
      return CDH_OK;
    }
    /**
     * @param {unknown} name
     * @returns {string} '' when unset.
     */
    CDHGetSystemData(name) {
      return this.sys.get(asStr(name)) || '';
    }
    /**
     * @param {unknown} name
     * @param {unknown} val
     * @returns {number} 0.
     */
    CDHSetCabdPar(name, val) {
      this.cabdPar.set(asStr(name), asStr(val));
      return CDH_OK;
    }
    /**
     * @param {unknown} name
     * @returns {string|number} '' when unset.
     */
    CDHGetCabdPar(name) {
      return this.cabdPar.get(asStr(name)) || '';
    }
    /**
     * @param {unknown} name
     * @param {unknown} val
     * @returns {number} 0.
     */
    CDHSetCabdWordPar(name, val) {
      this.cabdPar.set(asStr(name), asInt(val));
      return CDH_OK;
    }
    /**
     * @param {unknown} name
     * @returns {number} 0 when unset.
     */
    CDHGetCabdWordPar(name) {
      return asInt(this.cabdPar.get(asStr(name)));
    }

    // --- module / data org ---
    /** @returns {string} */
    CDHGetSgbdName() {
      return this.sgbd;
    }
    /** @returns {string} module families, comma-terminated. */
    CDHReadSget() {
      return this.sget;
    }
    /**
     * Next vehicle-order element with a given marker; no order ends the run.
     * @param {unknown} marker - '' for any.
     * @param {unknown} first - 1 to start over.
     * @returns {string} the element with its marker, or ''.
     */
    CDHGetFaElement(marker, first) {
      if (!this.fa) {
        this.err = FA_UNKNOWN;
        this.errInfo =
          "the coding script needs the car's vehicle order (FA), and none was read";
        this.hostFault = this.errInfo;
        return '';
      }
      const want = asStr(marker).charAt(0);
      if (asInt(first) === 1) this._faPos = 0;
      const text = this.fa;
      const isMark = (c) => FA_MARKS.includes(c);
      let i = this._faPos;
      while (i < text.length) {
        while (i < text.length && !isMark(text[i])) i++;
        if (i >= text.length) break;
        let j = i + 1;
        while (j < text.length && !isMark(text[j])) j++;
        const el = text.slice(i, j);
        i = j;
        if (el.length > 1 && (!want || el[0] === want)) {
          this._faPos = i;
          return el.trim();
        }
      }
      this._faPos = text.length;
      return '';
    }
    /**
     * Start a timer.
     * @param {unknown} timer
     * @param {unknown} ms - from now.
     * @returns {void}
     */
    settimer(timer, ms) {
      this._timers.set(asInt(timer), Date.now() + Math.max(0, asInt(ms)));
    }
    /**
     * Has the timer expired? Sleeps briefly so a wait loop doesn't burn the step budget.
     * @param {unknown} timer
     * @returns {Promise<number>} 1 once expired (or never set).
     */
    async testtimer(timer) {
      const due = this._timers.get(asInt(timer));
      if (due == null) return 1;
      const left = due - Date.now();
      if (left > 0) await new Promise((r) => setTimeout(r, Math.min(left, 50)));
      return Date.now() >= due ? 1 : 0;
    }
    /**
     * Trace-file dump: a no-op.
     * @returns {number} 0.
     */
    CDHGetFswPswFromNettoData() {
      return CDH_OK;
    }
    /**
     * A comma list the caller supplied (CODIERINDEX, HARDWARE_NUMMER,
     * SOFTWARE_NUMMER); a missing one ends the run.
     * @param {unknown} name
     * @param {unknown} index - 0 for all, else 1-based.
     * @returns {{text: string, count: number, retVal: number}}
     */
    CDHGetInfo(name, index) {
      const key = asStr(name).toUpperCase();
      const known = ['CODIERINDEX', 'HARDWARE_NUMMER', 'SOFTWARE_NUMMER'];
      const list = this.sys.get(key);
      if (!known.includes(key) || !list) {
        this.err = INFO_UNKNOWN;
        this.errInfo = `the coding script asks for the module's ${key}, which was not read`;
        this.hostFault = this.errInfo;
        return { text: '', count: 0, retVal: 1 };
      }
      const items = String(list).split(',');
      const n = asInt(index);
      if (n === 0) return { text: list, count: items.length, retVal: 0 };
      if (n < 1 || n > items.length) {
        this.err = INFO_UNKNOWN;
        this.errInfo = `the module's ${key} has no entry ${n}`;
        this.hostFault = this.errInfo;
        return { text: '', count: items.length, retVal: 1 };
      }
      return { text: items[n - 1], count: items.length, retVal: 0 };
    }
    /**
     * Switch to another module: refused, the run ends.
     * @param {unknown} name
     * @returns {number} 1.
     */
    CDHSetSgName(name) {
      this.err = OTHER_MODULE;
      this.errInfo = `the coding script goes on to code another module (${asStr(name)}), which a run here does not do`;
      this.hostFault = this.errInfo;
      return 1;
    }
    /**
     * Set the data organisation.
     * @param {unknown} wb - word width, default 1.
     * @param {unknown} bf - byte order.
     * @param {unknown} am - address mode.
     * @returns {number} 0.
     */
    CDHSetDataOrg(wb, bf, am) {
      this.wortBreite = asInt(wb) || 1;
      this.byteFolge = asInt(bf);
      this.adrMode = asInt(am);
      return CDH_OK;
    }

    // --- BinBuf ---
    // BinBuf words are little-endian whatever the module's byte order.
    /** @returns {number} a new handle. */
    CDHBinBufCreate() {
      const h = this._nextBuf++;
      this.bufs.set(h, makeBinBuf());
      return h;
    }
    /**
     * @param {unknown} h
     * @returns {number} 0.
     */
    CDHBinBufDelete(h) {
      this.bufs.delete(asInt(h));
      return CDH_OK;
    }
    /**
     * @param {unknown} h
     * @param {unknown} val
     * @param {unknown} pos
     * @returns {number} 0, or 1 for a bad handle.
     */
    CDHBinBufWriteByte(h, val, pos) {
      const buf = this.bufs.get(asInt(h));
      if (!buf) return CDH_UNKNOWN_NAME;
      binWriteByte(buf, asInt(pos), asInt(val));
      return CDH_OK;
    }
    /**
     * @param {unknown} h
     * @param {unknown} val
     * @param {unknown} pos
     * @returns {number} 0, or 1 for a bad handle.
     */
    CDHBinBufWriteWord(h, val, pos) {
      const buf = this.bufs.get(asInt(h));
      if (!buf) return CDH_UNKNOWN_NAME;
      binWriteWord(buf, asInt(pos), asInt(val), true);
      return CDH_OK;
    }
    /**
     * Copy bytes between buffers (builtin_64).
     * @param {unknown} src
     * @param {unknown} dst
     * @param {unknown} srcPos
     * @param {unknown} dstPos
     * @param {unknown} len
     * @returns {number} 0, or 1 for a bad handle.
     */
    CDHBinBufCopy(src, dst, srcPos, dstPos, len) {
      const s = this.bufs.get(asInt(src));
      const d = this.bufs.get(asInt(dst));
      if (!s || !d) return CDH_UNKNOWN_NAME;
      const from = asInt(srcPos);
      const to = asInt(dstPos);
      // Read first: they may be the same buffer.
      const bytes = [];
      for (let k = 0; k < asInt(len); k++) bytes.push(binReadByte(s, from + k));
      bytes.forEach((b, k) => binWriteByte(d, to + k, b));
      return CDH_OK;
    }
    /**
     * Append bytes of one buffer to another (builtin_63).
     * @param {unknown} src
     * @param {unknown} dst
     * @param {unknown} srcPos
     * @param {unknown} len
     * @returns {number} 0, or 1 for a bad handle.
     */
    CDHBinBufAppend(src, dst, srcPos, len) {
      const s = this.bufs.get(asInt(src));
      const d = this.bufs.get(asInt(dst));
      if (!s || !d) return CDH_UNKNOWN_NAME;
      const from = asInt(srcPos);
      const bytes = [];
      for (let k = 0; k < asInt(len); k++) bytes.push(binReadByte(s, from + k));
      const to = d.size;
      bytes.forEach((b, k) => binWriteByte(d, to + k, b));
      return CDH_OK;
    }
    /**
     * @param {unknown} h
     * @param {unknown} pos
     * @returns {number}
     */
    CDHBinBufReadByte(h, pos) {
      const buf = this.bufs.get(asInt(h));
      return buf ? binReadByte(buf, asInt(pos)) : 0;
    }
    /**
     * @param {unknown} h
     * @param {unknown} pos
     * @returns {number}
     */
    CDHBinBufReadWord(h, pos) {
      const buf = this.bufs.get(asInt(h));
      return buf ? binReadWord(buf, asInt(pos), true) : 0;
    }
    /**
     * @param {unknown} h
     * @returns {string} uppercase hex, '' for a bad handle.
     */
    CDHBinBufToStr(h) {
      const b = this.bufs.get(asInt(h));
      return b
        ? binToBytes(b)
            .map((x) => x.toString(16).padStart(2, '0'))
            .join('')
            .toUpperCase()
        : '';
    }

    // --- selection ---
    /**
     * Switch byte ranges on or off.
     * @param {Array<[number, number]>|undefined} ranges - [start, end).
     * @param {boolean} on
     * @param {boolean} [whole] - send as it stands, not only where it differs.
     * @returns {void}
     */
    _switch(ranges, on, whole) {
      for (const [start, end] of ranges || []) {
        for (let a = Math.max(0, start); a < end && a < this.on.length; a++)
          this.on[a] = on ? (whole ? 1 : this.everything[a]) : 0;
      }
    }
    /** Everything on. @returns {number} 0. */
    CDHActivateAllFsw() {
      this.on = Uint8Array.from(this.everything);
      return CDH_OK;
    }
    /** Everything off. @returns {number} 0. */
    CDHInactivateAllFsw() {
      this.on = new Uint8Array(this.on.length);
      return CDH_OK;
    }
    // An unknown name is not an error: one script serves every coding index.
    /**
     * @param {unknown} name
     * @returns {number} 0.
     */
    CDHActivateFsw(name) {
      for (const r of this._fswRanges(name)) this._switch(r, true);
      return CDH_OK;
    }
    /**
     * A function's ranges by name, falling back to its indexed copies (NAME[1] ...).
     * @param {unknown} name
     * @returns {Array<Array<[number, number]>>}
     */
    _fswRanges(name) {
      const key = asStr(name).toUpperCase();
      if (this.fieldRanges.has(key)) return [this.fieldRanges.get(key)];
      const out = [];
      for (let i = 1; this.fieldRanges.has(`${key}[${i}]`); i++)
        out.push(this.fieldRanges.get(`${key}[${i}]`));
      return out;
    }
    /**
     * @param {unknown} name
     * @returns {number} 0.
     */
    CDHInactivateFsw(name) {
      for (const r of this._fswRanges(name)) this._switch(r, false);
      return CDH_OK;
    }
    /**
     * @param {unknown} name
     * @returns {number} 0.
     */
    CDHActivateGrp(name) {
      this._switch(this.groupRanges.get(asStr(name).toUpperCase()), true);
      return CDH_OK;
    }
    /**
     * @param {unknown} name
     * @returns {number} 0.
     */
    CDHInactivateGrp(name) {
      this._switch(this.groupRanges.get(asStr(name).toUpperCase()), false);
      return CDH_OK;
    }

    // --- loading a selection ---
    /**
     * Build the slot table: one slot per word with a selected byte, in address order.
     * @param {Uint8Array} map - per byte: wanted?
     * @param {Uint8Array} [bits] - selected bits per byte; default FF.
     * @returns {void}
     */
    _select(map, bits) {
      const wb = this.wortBreite;
      // Block mode: a touched block goes whole.
      if (this.blockStride) {
        const stride = this.blockStride;
        const touched = new Set();
        for (let a = 0; a < map.length; a++)
          if (map[a]) touched.add((a / stride) | 0);
        const whole = new Uint8Array(map.length);
        for (let a = 0; a < map.length; a++)
          if (map[a] || (touched.has((a / stride) | 0) && this.everything[a]))
            whole[a] = 1;
        const own = map;
        map = whole;
        bits = bits || null;
        const words = new Set();
        for (let a = 0; a < map.length; a++) if (map[a]) words.add(a);
        this.slots = Array.from(words)
          .sort((x, y) => x - y)
          .map((a) => ({
            addr: a,
            value: 0,
            mask: bits ? bits[a] : 0xff,
            masks: [bits ? bits[a] : 0xff],
            own: [!!own[a]],
            flags: 0,
          }));
        this.cursor = 0;
        this._pending = undefined;
        return;
      }
      const words = new Set();
      for (let a = 0; a < map.length; a++) if (map[a]) words.add((a / wb) | 0);
      this.slots = Array.from(words)
        .sort((x, y) => x - y)
        .filter((w) => (w + 1) * wb <= this.netto.length)
        .map((w) => {
          const masks = [];
          const own = [];
          for (let k = 0; k < wb; k++) {
            masks.push(bits ? bits[w * wb + k] : 0xff);
            own.push(!!map[w * wb + k]);
          }
          return {
            addr: w * wb,
            value: 0,
            mask: masks[0],
            masks,
            own,
            flags: 0,
          };
        });
      this.cursor = 0;
      this._pending = undefined;
    }
    /**
     * Load everything switched on.
     * @returns {number} 0.
     */
    CDHGetNettoDataFromCbd() {
      this._select(this.on);
      return CDH_OK;
    }
    /**
     * Load everything switched on, to be read.
     * @returns {number} 0.
     */
    CDHGetNettoMaskFromCbd() {
      this._select(this.on);
      return CDH_OK;
    }
    /**
     * Load one function by name, as it stands.
     * @param {unknown} name
     * @returns {number} 0, or 1 when there is no such function.
     */
    CDHGetFswDataFromCbd(name) {
      if (!this.fieldMasks.has(asStr(name).toUpperCase())) {
        this.errInfo = `no function ${asStr(name)} in this coding description`;
        return CDH_UNKNOWN_NAME;
      }
      // Send only this function's bits, so neighbouring flags in its word are kept.
      const map = new Uint8Array(this.netto.length);
      const bits = new Uint8Array(this.netto.length);
      for (const { start, masks } of this.fieldMasks.get(
        asStr(name).toUpperCase()
      )) {
        for (let i = 0; i < masks.length && start + i < map.length; i++) {
          map[start + i] = 1;
          bits[start + i] |= masks[i];
        }
      }
      this._select(map, bits);
      return CDH_OK;
    }
    /**
     * Load the selected part of one group by name.
     * @param {unknown} name
     * @returns {number} 0, or 1 when there is no such group.
     */
    CDHGetGrpDataFromCbd(name) {
      const group = asStr(name).toUpperCase();
      const ranges = this.groupRanges.get(group);
      if (!ranges) {
        this.errInfo = `no group ${asStr(name)} in this coding description`;
        return CDH_UNKNOWN_NAME;
      }
      // The ZCS group holds the car's central coding key, not the module's.
      if (group === 'ZCS') this._fillZcs(ranges);
      const map = new Uint8Array(this.netto.length);
      for (const [start, end] of ranges)
        for (let a = start; a < end && a < map.length; a++)
          map[a] = this.everything[a];
      this._select(map);
      return CDH_OK;
    }
    /**
     * Write the central coding key from system data into the 20-byte ZCS
     * group; a no-op unless all three keys are set.
     * @param {Array<[number, number]>} ranges
     * @returns {void}
     */
    _fillZcs(ranges) {
      const gm = this.sys.get('GM_SCHLUESSEL');
      const sa = this.sys.get('SA_SCHLUESSEL');
      const vn = this.sys.get('VN_SCHLUESSEL');
      if (!gm || !sa || !vn || !ranges.length) return;
      const [start, end] = ranges[0];
      if (ranges.length !== 1 || end - start !== 20) return;
      if (end > this.netto.length) return;
      const Encode =
        typeof root !== 'undefined' && root.CodingEncode
          ? root.CodingEncode
          : typeof require !== 'undefined'
            ? require('./encode.js')
            : null;
      if (!Encode || typeof Encode.buildZcsRegion !== 'function') return;
      const body = (s, n) =>
        String(s)
          .replace(/[^0-9A-Fa-f]/g, '')
          .slice(0, n);
      Encode.buildZcsRegion(
        body(gm, 8),
        body(sa, 16),
        body(vn, 10),
        start,
        this.netto
      );
    }
    /**
     * Check the module's coding index against the description's list.
     * @param {unknown} what - only 'CODIERINDEX' is checked.
     * @param {unknown} value - what the module answered.
     * @returns {number} 0, or 2 for another index.
     */
    CDHCheckIdent(what, value) {
      const list = this.cabd.codingIndex;
      if (asStr(what).toUpperCase() !== 'CODIERINDEX' || !list || !list.length)
        return CDH_OK;
      // The digits name the coding file (34 = C34), so read them as hex.
      const text = asStr(value).trim();
      const index = /^[0-9a-f]{1,2}$/i.test(text) ? parseInt(text, 16) : NaN;
      if (list.includes(index)) return CDH_OK;
      const files = list
        .map((n) => `C${n.toString(16).padStart(2, '0').toUpperCase()}`)
        .join(', ');
      this.errInfo = `the module's coding index is ${text || '(none)'}, this description is for ${files}`;
      return CDH_WRONG_INDEX;
    }

    // --- data pump ---
    /** Rewind the slot cursor. @returns {void} */
    CDHResetApiJobData() {
      this.cursor = 0;
      for (const s of this.slots) s.flags &= ~SLOT_CONSUMED;
    }
    /**
     * Build the next request: a run of consecutive words, at most `maxData`.
     * @param {unknown} maxData - in words.
     * @param {unknown} bufHandle
     * @returns {{bufSize: number, nrOfData: number}} both 0 when used up.
     */
    CDHGetApiJobData(maxData, bufHandle) {
      const buf = this.bufs.get(asInt(bufHandle));
      this._pending = undefined;
      if (!buf) return { bufSize: 0, nrOfData: 0 };
      const wb = this.blockStride ? 1 : this.wortBreite; // block mode deals bytes
      const cap = Math.max(1, asInt(maxData) || RECORD_CAP);
      const start = this.cursor;
      const stride = this.blockStride;
      let n = 0;
      if (stride) {
        // Block mode: one whole block per request, never split.
        const block =
          ((this.slots[start] ? this.slots[start].addr : 0) / stride) | 0;
        while (
          start + n < this.slots.length &&
          !(this.slots[start + n].flags & SLOT_CONSUMED) &&
          this.slots[start + n].addr === this.slots[start].addr + n &&
          ((this.slots[start + n].addr / stride) | 0) === block
        )
          n++;
      } else {
        while (
          n < cap &&
          start + n < this.slots.length &&
          !(this.slots[start + n].flags & SLOT_CONSUMED) &&
          this.slots[start + n].addr === this.slots[start].addr + n * wb &&
          // one mask per request: a run ends where the mask changes
          String(this.slots[start + n].masks) ===
            String(this.slots[start].masks)
        )
          n++;
      }
      if (n === 0) return { bufSize: 0, nrOfData: 0 };
      const startAddr = this.slots[start].addr;
      const payloadLen = n * wb;
      buf.bytes = [];
      buf.size = 0;
      for (let k = 0; k < PACKET_DATA; k++) binWriteByte(buf, k, 0);
      binWriteByte(buf, 0, 1); // data type
      binWriteByte(buf, 1, wb);
      binWriteByte(buf, 2, this.byteFolge);
      binWriteByte(buf, 3, this.adrMode);
      for (let k = 0; k < wb; k++)
        binWriteByte(buf, HDR_MASK + k, this.slots[start].masks[k]);
      binWriteWord(buf, HDR_BYTE_COUNT, payloadLen, true);
      binWriteWord(buf, HDR_WORD_COUNT, n, true);
      const wireAddr = (startAddr / wb) | 0; // WORD units
      binWriteWord(buf, HDR_ADDR, wireAddr & 0xffff, true);
      binWriteWord(buf, HDR_ADDR + 2, (wireAddr >>> 16) & 0xffff, true);
      // A ride-along byte goes as the module holds it.
      for (let k = 0; k < payloadLen; k++) {
        const slot = this.slots[start + ((k / wb) | 0)];
        const a = startAddr + k;
        binWriteByte(
          buf,
          PACKET_DATA + k,
          slot.own[k % wb] || !this.held ? this.netto[a] : this.held[a]
        );
      }
      binWriteByte(buf, PACKET_DATA + payloadLen, PACKET_END);
      // The answer must carry this header back unchanged.
      const header = [];
      for (let k = 0; k < PACKET_DATA; k++) header.push(binReadByte(buf, k));
      this._pending = { start, n, header };
      for (let k = 0; k < n; k++) this.slots[start + k].flags |= SLOT_CONSUMED;
      this.cursor = start + n;
      return { bufSize: PACKET_OVERHEAD + payloadLen, nrOfData: n };
    }
    /** @returns {number} 0 when the selection is used up, else 1. */
    CDHCheckDataUsed() {
      return this.slots.every((s) => s.flags & SLOT_CONSUMED) ? CDH_OK : 1;
    }
    /**
     * Copy a read answer into the image for the request in flight.
     * @param {unknown} bufHandle
     * @returns {number} 0, or 1 when the answer doesn't match the request.
     */
    CDHBinBufToNettoData(bufHandle) {
      const buf = this.bufs.get(asInt(bufHandle));
      const pend = this._pending;
      if (!buf || !pend) return 1;
      const wb = this.blockStride ? 1 : this.wortBreite;
      const want = pend.n * wb;
      if (buf.size < PACKET_DATA + want) {
        this.errInfo = `the answer holds ${Math.max(0, buf.size - PACKET_DATA)} data bytes, the request asked for ${want}`;
        return 1;
      }
      // The header must match the request's and the data end with 0x03.
      for (let k = 0; k < PACKET_DATA; k++) {
        if (binReadByte(buf, k) !== pend.header[k]) {
          this.errInfo = `the answer's header differs from the request's at byte ${k}`;
          return 1;
        }
      }
      if (binReadByte(buf, PACKET_DATA + want) !== PACKET_END) {
        this.errInfo = 'the answer does not end with 0x03 after its data';
        return 1;
      }
      const startAddr = this.slots[pend.start].addr;
      for (let k = 0; k < want; k++) {
        this.netto[startAddr + k] = binReadByte(buf, PACKET_DATA + k);
        this._read.add(startAddr + k);
      }
      return CDH_OK;
    }

    // --- jobs ---
    /** @returns {number} 0. */
    CDHapiInit() {
      return CDH_OK;
    }
    /** @returns {number} 0. */
    CDHapiEnd() {
      return CDH_OK;
    }
    /**
     * Run a text-argument job.
     * @param {unknown} ecu - '' = the coding SGBD.
     * @param {unknown} job
     * @param {unknown} para
     * @returns {Promise<number>} 0.
     */
    async CDHapiJob(ecu, job, para) {
      const sg = asStr(ecu) || this.sgbd;
      this.lastSets = await this.runJob(sg, asStr(job), asStr(para), {
        allowWrites: this.allowWrites,
      });
      this.log.push({ job: asStr(job), sgbd: sg, kind: 'text' });
      return CDH_OK;
    }
    /**
     * Run a job whose argument is the first `bufSize` bytes of a BinBuf.
     * @param {unknown} ecu - '' = the coding SGBD.
     * @param {unknown} job
     * @param {unknown} bufHandle
     * @param {unknown} bufSize
     * @returns {Promise<number>} 0.
     */
    async CDHapiJobData(ecu, job, bufHandle, bufSize) {
      const sg = asStr(ecu) || this.sgbd;
      const name = asStr(job);
      const buf = this.bufs.get(asInt(bufHandle));
      let bytes = buf ? binToBytes(buf) : [];
      const size = isRef(bufSize) ? 0 : asInt(bufSize);
      if (size > 0) {
        bytes = bytes.slice(0, size);
        while (bytes.length < size) bytes.push(0);
      }
      const pend = this._pending;
      const carries = pend && !NOT_A_WRITE.test(name);
      // Count before sending: a failed job may still have reached the module.
      if (carries && this.allowWrites) this.writesTried++;
      this.lastSets = await this.runJob(sg, name, bytesToArgString(bytes), {
        allowWrites: this.allowWrites,
        binary: true,
      });
      if (carries) {
        // Only selected bytes count as written, not ride-along ones.
        const wb = this.blockStride ? 1 : this.wortBreite;
        for (let i = 0; i < pend.n; i++) {
          const slot = this.slots[pend.start + i];
          for (let k = 0; k < wb; k++)
            if (slot.own[k]) this._written.add(slot.addr + k);
        }
      }
      this.log.push({
        job: name,
        sgbd: sg,
        kind: 'data',
        bytes: bytes.length,
        addr: pend ? this.slots[pend.start].addr : undefined,
        words: pend ? pend.n : undefined,
      });
      return CDH_OK;
    }
    /** @returns {number} result sets of the last job. */
    CDHapiResultSets() {
      return this.lastSets.length;
    }
    /**
     * A result of the last job.
     * @param {unknown} res
     * @param {unknown} set - 1-based; falls back to any set.
     * @returns {unknown} undefined when absent.
     */
    _result(res, set) {
      const key = asStr(res);
      const at = this.lastSets[asInt(set) - 1];
      if (at && at[key] != null) return at[key];
      for (const s of this.lastSets) if (s && s[key] != null) return s[key];
      return undefined;
    }
    /**
     * @param {unknown} res
     * @param {unknown} set - 1-based.
     * @returns {string} '' when absent.
     */
    CDHapiResultText(res, set) {
      return asStr(this._result(res, set));
    }
    /**
     * @param {unknown} res
     * @param {unknown} set - 1-based.
     * @returns {number}
     */
    CDHapiResultInt(res, set) {
      const v = this._result(res, set);
      return typeof v === 'number' ? v | 0 : asInt(asStr(v));
    }
    /**
     * Copy a binary result into a buffer.
     * @param {unknown} bufHandle
     * @param {unknown} res
     * @param {unknown} set - 1-based.
     * @returns {number} 0, or 1 for a bad handle or missing result.
     */
    CDHapiResultBinary(bufHandle, res, set) {
      const buf = this.bufs.get(asInt(bufHandle));
      if (!buf) return 1;
      const v = this._result(res, set);
      // Bytes, or hex text.
      const bytes =
        v && typeof v === 'object' && typeof v.length === 'number'
          ? Array.from(/** @type {ArrayLike<number>} */ (v), (b) => b & 0xff)
          : decodeHexField(asStr(v));
      if (!bytes) {
        this.errInfo = `the job returned no ${asStr(res)}`;
        return 1;
      }
      buf.bytes = bytes.slice();
      buf.size = bytes.length;
      return CDH_OK;
    }

    // --- authentication: no-op ---
    /** @returns {{responseLen: number, retVal: number}} */
    CDHCallAuthenticate() {
      return { responseLen: 0, retVal: 0 };
    }
    /** @returns {{rndBin: string, rndAsc: string}} empty seeds. */
    CDHAuthGetRandom() {
      return { rndBin: '', rndAsc: '' };
    }
  }

  // ---- out-parameter routing ----

  /**
   * Callbacks whose result object is spread across their out refs, in order.
   * @type {Record<string, string[]>}
   */
  const OUT_MULTI = {
    CDHGetApiJobData: ['bufSize', 'nrOfData'], // dataType/retVal ignored
    CDHGetApiJobByteData: ['bufSize', 'nrOfData', 'retVal'],
    // A key that could not be made must read as a failure.
    CDHCallAuthenticate: ['responseLen', 'retVal'],
    CDHAuthGetRandom: ['rndBin', 'rndAsc'],
    CDHGetInfo: ['text', 'count', 'retVal'],
    apiResultText: ['rc', 'text'],
    apiResultInt: ['rc', 'value'],
    fileread: ['line', 'eof'],
  };

  // Callbacks whose first out-ref takes the value; later ones read 0.
  /** @type {Set<string>} */
  const OUT_FIRST = new Set([
    'CDHGetSystemData',
    'CDHGetCabdPar',
    'CDHGetCabdWordPar',
    'CDHapiResultText',
    'CDHapiResultInt',
    'CDHapiResultSets',
    'CDHGetSgbdName',
    'CDHTestError',
    'CDHBinBufReadByte',
    'CDHBinBufReadWord',
    'CDHBinBufToStr',
    'CDHCheckDataUsed',
    'CDHBinBufCreate',
    'testtimer',
    'apiErrorText',
    'apiErrorCode',
  ]);

  // Argument directions per callback; unlisted ones are all in.
  /** @type {Record<string, Array<'in'|'out'>>} */
  const CDH_SIG = {
    CDHapiInit: [],
    CDHapiEnd: [],
    CDHapiJob: ['in', 'in', 'in', 'in'],
    CDHapiJobData: ['in', 'in', 'in', 'in', 'in'],
    CDHapiResultText: ['out', 'in', 'in', 'in'],
    CDHapiResultInt: ['out', 'in', 'in'],
    CDHapiResultSets: ['out'],
    CDHapiResultBinary: ['in', 'in', 'in', 'out'],
    CDHSetReturnVal: ['in'],
    CDHSetSystemData: ['in', 'in', 'out'],
    CDHGetSystemData: ['in', 'out', 'out'],
    CDHSetCabdPar: ['in', 'in', 'out'],
    CDHGetCabdPar: ['in', 'out', 'out'],
    CDHSetCabdWordPar: ['in', 'in', 'out'],
    CDHGetCabdWordPar: ['in', 'out', 'out'],
    CDHGetSgbdName: ['out', 'out'],
    CDHReadSget: ['out', 'out'],
    CDHGetFaElement: ['in', 'in', 'out'],
    CDHGetFswPswFromNettoData: ['in', 'out'],
    CDHGetInfo: ['in', 'in', 'out', 'out', 'out'],
    CDHSetSgName: ['in', 'out'],
    CDHSetDataOrg: ['in', 'in', 'in', 'out'],
    CDHResetApiJobData: [],
    CDHGetApiJobData: ['in', 'in', 'out', 'out', 'out', 'out'],
    CDHCheckDataUsed: ['out'],
    CDHBinBufToNettoData: ['in', 'out'],
    CDHBinBufCreate: ['out', 'out'],
    CDHBinBufDelete: ['in', 'out'],
    CDHBinBufWriteByte: ['in', 'in', 'in', 'out'],
    CDHBinBufWriteWord: ['in', 'in', 'in', 'out'],
    CDHBinBufCopy: ['in', 'in', 'in', 'in', 'in', 'out'],
    CDHBinBufAppend: ['in', 'in', 'in', 'in', 'out'],
    CDHBinBufReadByte: ['in', 'out', 'in', 'out'],
    CDHBinBufReadWord: ['in', 'out', 'in', 'out'],
    CDHBinBufToStr: ['in', 'out', 'out'],
    CDHResetError: [],
    CDHSetError: ['in', 'in', 'in', 'in', 'in'],
    CDHTestError: ['out'],
    CDHCheckIdent: ['in', 'in', 'in', 'out'],
    CDHGetNettoDataFromCbd: ['out'],
    CDHGetNettoMaskFromCbd: ['out'],
    CDHGetFswDataFromCbd: ['in', 'out'],
    CDHGetGrpDataFromCbd: ['in', 'out'],
    CDHActivateFsw: ['in', 'out'],
    CDHInactivateFsw: ['in', 'out'],
    CDHActivateGrp: ['in', 'out'],
    CDHInactivateGrp: ['in', 'out'],
    CDHActivateAllFsw: [],
    CDHInactivateAllFsw: [],
    CDHCallAuthenticate: [
      'in',
      'in',
      'in',
      'in',
      'in',
      'in',
      'in',
      'out',
      'out',
    ],
    CDHAuthGetRandom: ['out', 'out'],
    // flash programming calls (core/kfp/host.js)
    CDHGetApiJobByteData: ['in', 'in', 'out', 'out', 'out'],
    CDHDelay: ['in'],
    settimer: ['in', 'in'],
    testtimer: ['in', 'out'],
    apiResultText: ['out', 'out', 'in', 'in', 'in'],
    apiErrorText: ['out'],
    apiErrorCode: ['out'],
    apiJob: ['in', 'in', 'in', 'in'],
    apiResultInt: ['out', 'out', 'in', 'in'],
    fileopen: ['in', 'in'],
    fileclose: [],
    filewrite: ['in'],
    fileread: ['out', 'out'],
  };

  const api = {
    CdhHost,
    isRef,
    mkRef,
    procrefToSlot,
    truthy,
    asInt,
    asStr,
    makeBinBuf,
    binWriteByte,
    binWriteWord,
    binReadByte,
    binReadWord,
    binToBytes,
    bytesToArgString,
    decodeHexField,
    OUT_MULTI,
    OUT_FIRST,
    CDH_SIG,
    PACKET_DATA,
    PACKET_OVERHEAD,
    PACKET_END,
  };
  if (typeof root !== 'undefined') root.CodingDispatchHost = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
