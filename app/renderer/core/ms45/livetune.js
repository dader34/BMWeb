/**
 * @file Live tuning of an MS45 running the live-tune program: calibration
 * edits take effect while the engine runs (service 2C, local id 6C).
 *
 * Open tables are mirrored in DME RAM, or on the shelf (the calibration
 * sector's blank end) when RAM runs out. Key-off can save everything into
 * the calibration (`askSave`). Builds older than LT_VERSION_MIN are refused.
 */
/* exported LT_STATUS, LT_VERSION, LT_VERSION_MIN, LT_POOLS, LT_SHELF, LT_SINGLES, LtError, LiveTune */

const LT_LOCAL_ID = 0x6c;
const LT_ACK = [0x7f, 0x2c, 0x12]; // every op answers this, as does a DME without the build
const LT_CAL_BASE = 0xffe40000;
const LT_DESC_MAGIC = 0x6c690000;
const LT_PACKET = 0xf0; // the only id the stock define-by-address accepts
/** Current build, and the oldest still supported. */
const LT_VERSION = 7;
const LT_VERSION_MIN = 5;
/** First builds with the data breakpoint, and with ranges, close-one and pool edits. */
const LT_VERSION_WATCH = 6;
const LT_VERSION_SPAN = 7;
/** Descriptor table: magic, then (base,end,delta) per slot until a zero base. */
const LT_DESC = 0x3f9c48;
const LT_DESC_SLOTS = 36;
const LT_SAVE_ARMED = 0x3f9892; // 0x5A here saves at key-off
const LT_SAVE_ASKED = 0x5a;
const LT_STATE = 0x3f9e74;
const LT_STATE_SIZE = 0x30;
// RAM a mirror may use. Never place one in the 2C F0 value list (255 bytes
// from 0x3f9b43): the next define overwrites it.
const LT_POOLS = [
  [0x3f9ea4, 0x3fa0a0],
  [0x3f9e10, 0x3f9e74],
  [0x3f9894, 0x3f98b0],
];
const LT_SHELF = [0x1d000, 0x1ff80];
const LT_SINGLES = 0xfa800; // single-value table, in external flash
const LT_SINGLES_MAGIC = 0x53564c31; // "SVL1"
const LT_SHELF_MAX = 32; // bytes one shelf request programs
const LT_SHELF_PROBE = 16; // bytes read to tell used shelf from blank
const LT_STATE_MAGIC = 0x4c54554e;
const LT_READ_MAX = 250; // one read-by-address
const LT_WRITE_MAX = 64; // one write op's payload

const LT_STATUS = {
  OK: 0,
  OP: 1,
  FULL: 2,
  ROOM: 3,
  SLOT: 4,
  RANGE: 5,
  TURNING: 6,
  BIG: 7,
  FLASH: 8,
  USED: 9,
  SHELVED: 10,
};

const LT_STATUS_TEXT = {
  [LT_STATUS.OP]: 'the DME does not know this operation',
  [LT_STATUS.FULL]: 'all of the DME’s table slots are in use',
  [LT_STATUS.ROOM]: 'the DME has no room left for a table this size',
  [LT_STATUS.SLOT]: 'the table is no longer open on the DME',
  [LT_STATUS.RANGE]: 'the range runs outside the table or the calibration',
  [LT_STATUS.TURNING]: 'the engine is turning: a save needs it stopped',
  [LT_STATUS.BIG]:
    'the tune differs from the calibration by more than a save can hold',
  [LT_STATUS.FLASH]: 'the DME could not program its flash',
  [LT_STATUS.USED]: 'that part of the shelf is already written',
  [LT_STATUS.SHELVED]:
    'the table is on the shelf and cannot be written in place',
};

/**
 * A live-tune failure with a code: `silent`, `absent`, `refused`, `full`,
 * `room`, `verify`, `turning`, `big`, `lost` (DME restarted).
 */
class LtError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = 'LtError';
    this.code = code;
  }
}

/** Client for the live-tune service on one DME. */
class LiveTune {
  /**
   * @param {(data: number[]) => Promise<number[]|null>} send - One request; null when silent.
   */
  constructor(send) {
    this.send = send;
    /** @type {Array<{slot:number,offset:number,length:number,mirror:number,shadow:Uint8Array,used:number}>} */
    this.tables = [];
    this.version = 1; // until a state read says otherwise
    this.clock = 0; // orders the tables by last use
    /** @type {number|null} Start of the shelf's blank part; null until looked up. */
    this.shelfAt = null;
    /** @type {((text:string)=>void)|null} Progress text for slow steps. */
    this.onProgress = null;
    /**
     * Values with their own RAM, and calibration runs read only via mirrors.
     * @type {{pool:Map<number,{length:number,address:number}>,runs:number[][]}|null}
     */
    this.singles = null;
    /**
     * Range on the DME's data breakpoint; `slot` set when armed for one slot.
     * @type {{slot:number|null,offset:number,length:number}|null}
     */
    this.watching = null;
    /**
     * Pooled values as the DME holds them: calibration offset -> bytes.
     * @type {Map<number, Uint8Array>}
     */
    this.pokes = new Map();
  }

  pools() {
    return LT_POOLS;
  }

  supported() {
    return this.version >= LT_VERSION_MIN;
  }

  canWatch() {
    return this.version >= LT_VERSION_WATCH;
  }

  /** Breakpoint ranges, close-one-slot and in-place pool edits. */
  canSpan() {
    return this.version >= LT_VERSION_SPAN;
  }

  /**
   * Read external flash by file offset.
   * @param {number} at
   * @param {number} length
   * @returns {Promise<Uint8Array>}
   * @throws {LtError} `silent` or `refused`.
   */
  async readFlash(at, length) {
    const out = new Uint8Array(length);
    for (let done = 0; done < length;) {
      const n = Math.min(LT_READ_MAX, length - done);
      const a = at + done;
      const r = await this.send([
        0x23,
        (a >> 16) & 0xff,
        (a >> 8) & 0xff,
        a & 0xff,
        0x02,
        n,
      ]);
      if (!r) throw new LtError('silent', 'the DME did not answer a read');
      if (r[0] !== 0x63 || r.length < n + 1)
        throw new LtError(
          'refused',
          `the DME refused a flash read at 0x${a.toString(16)}`
        );
      out.set(r.slice(1, 1 + n), done);
      done += n;
    }
    return out;
  }

  /**
   * Read the DME's single-value table.
   * @returns {Promise<boolean>} Whether it has one.
   */
  async loadSingles() {
    this.singles = null;
    if (!this.supported()) return false;
    const head = await this.readFlash(LT_SINGLES, 16);
    const w16 = (b, i) => (b[i] << 8) | b[i + 1];
    const w32 = (b, i) =>
      ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
    if (w32(head, 0) !== LT_SINGLES_MAGIC) return false;
    const n = w16(head, 4);
    const runs = w16(head, 6);
    const base = w32(head, 8);
    const body = await this.readFlash(LT_SINGLES + 16, 4 * (n + runs));
    const pool = new Map();
    for (let i = 0; i < n; i++) {
      const v = w16(body, 4 * i + 2);
      pool.set(w16(body, 4 * i), {
        length: (v >> 12) + 1,
        address: base + (v & 0xfff),
      });
    }
    const out = [];
    for (let i = n; i < n + runs; i++)
      out.push([w16(body, 4 * i), w16(body, 4 * i) + w16(body, 4 * i + 2)]);
    this.singles = { pool, runs: out, base };
    return true;
  }

  /**
   * Every pooled value as the DME holds it.
   * @returns {Promise<Map<number, Uint8Array>>} Calibration offset -> bytes.
   */
  async readPool() {
    const out = new Map();
    if (!this.singles || !this.singles.pool.size) return out;
    let end = this.singles.base;
    for (const e of this.singles.pool.values())
      end = Math.max(end, e.address + e.length);
    const ram = await this.readMemory(
      this.singles.base,
      end - this.singles.base
    );
    for (const [off, e] of this.singles.pool) {
      const at = e.address - this.singles.base;
      out.set(off, ram.slice(at, at + e.length));
    }
    return out;
  }

  /**
   * The pooled value exactly matching a range, or null.
   * @param {number} offset
   * @param {number} length
   * @returns {{length:number,address:number}|null}
   */
  pooled(offset, length) {
    const e = this.singles && this.singles.pool.get(offset);
    return e && e.length === length ? e : null;
  }

  /**
   * Whether an edit of these single values takes effect at once.
   * @param {number} offset
   * @param {number} length
   * @returns {boolean}
   */
  liveSingle(offset, length) {
    if (this.watched(offset, length)) return true;
    if (!this.singles) return false;
    if (this.pooled(offset, length)) return true;
    for (const [lo, e] of this.singles.pool)
      if (lo < offset + length && offset < lo + e.length) return false;
    return this.singles.runs.some(
      ([lo, hi]) => lo <= offset && offset + length <= hi
    );
  }

  /**
   * Whether a range is open and covered by the data breakpoint.
   * @param {number} offset
   * @param {number} length
   * @returns {boolean}
   */
  watched(offset, length) {
    const w = this.watching;
    if (!w || offset < w.offset || offset + length > w.offset + w.length)
      return false;
    return this.tables.some(
      (t) => t.offset <= offset && offset + length <= t.offset + t.length
    );
  }

  /**
   * Read the stored calibration.
   * @param {number} offset
   * @param {number} length
   * @returns {Promise<Uint8Array>}
   * @throws {LtError} `silent` or `refused`.
   */
  async readCal(offset, length) {
    return this.readFlash(0x40000 + offset, length);
  }

  /**
   * Whether a mirror sits on a single value's own RAM.
   * @param {{offset:number,length:number,mirror:number}} table
   * @returns {boolean}
   */
  isFixed(table) {
    const own = this.pooled(table.offset, table.length);
    return !!own && own.address === table.mirror;
  }

  /**
   * Whether a table's mirror is on the shelf rather than in RAM.
   * @param {{mirror:number}} table
   * @returns {boolean}
   */
  shelved(table) {
    return table.mirror >= LT_CAL_BASE;
  }

  /**
   * Read part of an open table from its mirror.
   * @param {{mirror:number}} table
   * @param {number} at - Offset inside the table.
   * @param {number} length
   * @returns {Promise<Uint8Array>}
   */
  async readTable(table, at, length) {
    return this.shelved(table)
      ? this.readCal(table.mirror - LT_CAL_BASE + at, length)
      : this.readMemory(table.mirror + at, length);
  }

  /**
   * Define the memory pieces `readPacket` fetches in one exchange (2C F0).
   * @param {Array<{address:number, size:number}>} pieces - Up to 42.
   * @returns {Promise<boolean>} False when refused.
   * @throws {LtError} `silent`.
   */
  async definePacket(pieces) {
    const req = [0x2c, LT_PACKET];
    let position = 1;
    for (const p of pieces) {
      req.push(
        0x03,
        position,
        p.size,
        (p.address >> 16) & 0xff,
        (p.address >> 8) & 0xff,
        p.address & 0xff
      );
      position += p.size;
    }
    const r = await this.send(req);
    if (!r)
      throw new LtError('silent', 'the DME did not answer a packet definition');
    return r[0] === 0x6c;
  }

  /**
   * Clear the packet definition (2C F0 04).
   * @returns {Promise<void>}
   */
  async clearPacket() {
    await this.send([0x2c, LT_PACKET, 0x04]);
  }

  /**
   * Read the packet `definePacket` described.
   * @returns {Promise<Uint8Array|null>} null when none is defined.
   * @throws {LtError} `silent`.
   */
  async readPacket() {
    const r = await this.send([0x21, LT_PACKET]);
    if (!r) throw new LtError('silent', 'the DME did not answer a packet read');
    if (r[0] !== 0x61 || r[1] !== LT_PACKET) return null;
    return Uint8Array.from(r.slice(2));
  }

  /**
   * Read RAM or internal flash with the stock read-by-address (23).
   * @param {number} address
   * @param {number} length
   * @returns {Promise<Uint8Array>}
   * @throws {LtError} `silent` or `refused`.
   */
  async readMemory(address, length) {
    const out = new Uint8Array(length);
    for (let done = 0; done < length;) {
      const n = Math.min(LT_READ_MAX, length - done);
      const at = address + done;
      const r = await this.send([
        0x23,
        (at >> 16) & 0xff,
        (at >> 8) & 0xff,
        at & 0xff,
        n,
      ]);
      if (!r) throw new LtError('silent', 'the DME did not answer a read');
      if (r[0] !== 0x63 || r.length < n + 1)
        throw new LtError(
          'refused',
          `the DME refused a read at 0x${at.toString(16)}`
        );
      out.set(r.slice(1, 1 + n), done);
      done += n;
    }
    return out;
  }

  /**
   * Read the state block; null without its magic (zero until the first op).
   * @returns {Promise<{status:number,count:number,version:number,mirror:number}|null>}
   */
  async readState() {
    const b = await this.readMemory(LT_STATE, LT_STATE_SIZE);
    const w = (i) =>
      ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
    if (w(0) !== LT_STATE_MAGIC) return null;
    // build 1 kept a RAM address in the version word
    const v = w(12);
    this.version = v >= 2 && v < 0x100 ? v : 1;
    return {
      status: w(4),
      count: w(8),
      version: this.version,
      mirror: w(28),
      // data breakpoint range [base, end), or null
      watch: this.canWatch() && w(40) ? [w(36), w(40)] : null,
    };
  }

  /**
   * Probe for the live-tune build; null when absent.
   * @returns {Promise<{status:number,count:number,version:number,mirror:number}|null>}
   * @throws {LtError} `silent` or `refused`.
   */
  async ping() {
    const r = await this.send([0x2c, LT_LOCAL_ID, 0x04]);
    if (!r) throw new LtError('silent', 'the DME did not answer');
    if (
      r.length !== 3 ||
      r[0] !== LT_ACK[0] ||
      r[1] !== LT_ACK[1] ||
      r[2] !== LT_ACK[2]
    )
      throw new LtError(
        'refused',
        `the ping was not acknowledged (${r.map((x) => x.toString(16)).join(' ')})`
      );
    return this.readState();
  }

  /**
   * Send one 6C op and read the state back.
   * @param {number[]} args - Op byte and arguments.
   * @returns {Promise<{status:number,count:number,version:number,mirror:number}>}
   * @throws {LtError} `silent`, `absent`, or `refused`.
   */
  async op(args) {
    const r = await this.send([0x2c, LT_LOCAL_ID, ...args]);
    if (!r) throw new LtError('silent', 'the DME did not answer');
    if (
      r.length !== 3 ||
      r[0] !== LT_ACK[0] ||
      r[1] !== LT_ACK[1] ||
      r[2] !== LT_ACK[2]
    )
      throw new LtError(
        'refused',
        `the op was not acknowledged (${r.map((x) => x.toString(16)).join(' ')})`
      );
    const st = await this.readState();
    if (!st)
      throw new LtError(
        'absent',
        'this DME is not running the live-tune build'
      );
    return st;
  }

  /**
   * Tables the DME holds open, from its descriptor table.
   * @returns {Promise<Array<{slot:number,offset:number,length:number,mirror:number}>>}
   */
  async descriptors() {
    const desc = LT_DESC;
    const slots = LT_DESC_SLOTS;
    const b = await this.readMemory(desc, 4 + slots * 12);
    const w = (i) =>
      ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
    const out = [];
    if (w(0) !== LT_DESC_MAGIC) return out;
    for (let s = 0; s < slots; s++) {
      const base = w(4 + s * 12);
      if (base === 0) break;
      out.push({
        slot: s,
        offset: (base - LT_CAL_BASE) >>> 0,
        length: (w(8 + s * 12) - base) >>> 0,
        mirror: (base + w(12 + s * 12)) >>> 0,
      });
    }
    return out;
  }

  /**
   * Whether the DME still holds what we think is open (false after a restart).
   * @returns {Promise<boolean>}
   */
  async inSync() {
    if (!this.tables.length) return true;
    const st = await this.readState();
    return !!st && st.count >= this.tables.length;
  }

  /**
   * Forget local state and adopt what the DME holds.
   * @returns {Promise<number>} Tables tracked.
   */
  async resync() {
    this.tables = [];
    this.shelfAt = null;
    this.watching = null;
    this.pokes = new Map();
    await this.op([0x04]);
    return this.adopt();
  }

  /**
   * Track every table the DME already holds open; duplicates after the first are skipped.
   * @returns {Promise<number>} Tables tracked.
   */
  async adopt() {
    for (const d of await this.descriptors()) {
      if (
        this.tables.some((t) => t.offset === d.offset && t.length === d.length)
      )
        continue;
      const shadow = await this.readTable(d, 0, d.length);
      const t = {
        slot: d.slot,
        offset: d.offset,
        length: d.length,
        mirror: d.mirror,
        shadow,
        used: ++this.clock,
      };
      t.fixed = this.isFixed(t);
      this.tables.push(t);
    }
    const st = await this.readState();
    const w = st && st.watch;
    if (w) {
      const offset = (w[0] - LT_CAL_BASE) >>> 0;
      const on = this.tables.find(
        (t) => t.offset === offset && t.length === w[1] - w[0]
      );
      this.watching = {
        slot: on ? on.slot : null,
        offset,
        length: w[1] - w[0],
      };
    } else this.watching = null;
    if (this.canSpan()) this.pokes = await this.readPool();
    return this.tables.length;
  }

  /**
   * First free RAM address for a mirror of `length` bytes, or -1.
   * @param {number} length
   * @returns {number}
   */
  freeRam(length) {
    const taken = this.tables
      .filter((t) => !this.shelved(t) && !t.fixed)
      .map((t) => [t.mirror, t.length]);
    for (const [lo, hi] of this.pools()) {
      let at = lo;
      for (const [m, n] of taken
        .filter((t) => t[0] >= lo && t[0] < hi)
        .sort((x, y) => x[0] - y[0])) {
        if (m - at >= length) break;
        at = Math.max(at, m + n);
      }
      if (
        at + length <= hi &&
        taken.every(([m, n]) => at + length <= m || m + n <= at)
      )
        return at;
    }
    return -1;
  }

  /**
   * Point a slot's range at `mirror` (RAM address or shelf offset).
   * @param {number} slot
   * @param {number} offset
   * @param {number} length
   * @param {number} mirror
   * @returns {Promise<void>}
   * @throws {LtError} `full`, `room` or `refused`.
   */
  async place(slot, offset, length, mirror) {
    const b3 = (v) => [(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];
    const st = await this.op([
      0x07,
      slot,
      ...b3(offset),
      (length >> 8) & 0xff,
      length & 0xff,
      ...b3(mirror),
    ]);
    if (st.status === LT_STATUS.OK) {
      // build 6 needs the breakpoint re-armed after a watched table moves
      if (!this.canSpan() && this.watching && this.watching.slot === slot)
        await this.op([0x09, slot]);
      return;
    }
    const code =
      { [LT_STATUS.FULL]: 'full', [LT_STATUS.ROOM]: 'room' }[st.status] ||
      'refused';
    throw new LtError(
      code,
      LT_STATUS_TEXT[st.status] ||
        `the DME refused to place the table (status ${st.status})`
    );
  }

  /**
   * Start of the shelf's blank part, found by binary search.
   * @returns {Promise<number>}
   */
  async shelfStart() {
    if (this.shelfAt !== null) return this.shelfAt;
    const blank = async (at) =>
      (
        await this.readCal(at, Math.min(LT_SHELF_PROBE, LT_SHELF[1] - at))
      ).every((v) => v === 0xff);
    let lo = LT_SHELF[0];
    let hi = LT_SHELF[1];
    if (!(await blank(lo))) {
      lo += LT_SHELF_PROBE;
      while (hi - lo > LT_SHELF_PROBE) {
        const mid = lo + (((hi - lo) / 2) & ~(LT_SHELF_PROBE - 1));
        if (await blank(mid)) hi = mid;
        else lo = mid + LT_SHELF_PROBE;
      }
      if (lo < hi && !(await blank(lo))) lo = hi;
    }
    for (const t of this.tables)
      if (this.shelved(t)) lo = Math.max(lo, t.mirror - LT_CAL_BASE + t.length);
    this.shelfAt = lo + (lo & 1);
    return this.shelfAt;
  }

  /**
   * Move a table's mirror from RAM to the shelf.
   * @param {{slot:number,offset:number,length:number,mirror:number,shadow:Uint8Array}} table
   * @returns {Promise<void>}
   * @throws {LtError} `room` when the shelf is full, `refused`.
   */
  async park(table) {
    if (this.shelved(table)) return;
    if (this.onProgress) this.onProgress('making room on the ECU…');
    const data = Array.from(await this.readMemory(table.mirror, table.length));
    if (data.length & 1) data.push(0xff);
    const b3 = (v) => [(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];
    let at = await this.shelfStart();
    for (let done = 0; done < data.length;) {
      if (at + data.length > LT_SHELF[1])
        throw new LtError(
          'room',
          'the ECU’s shelf is full until the next save (ignition off)'
        );
      const chunk = data.slice(done, done + LT_SHELF_MAX);
      const st = await this.op([
        0x06,
        ...b3(at + done),
        chunk.length,
        ...chunk,
      ]);
      if (st.status === LT_STATUS.USED) {
        // not blank: retry past it
        at += done + chunk.length;
        done = 0;
        continue;
      }
      if (st.status !== LT_STATUS.OK)
        throw new LtError(
          'refused',
          LT_STATUS_TEXT[st.status] ||
            `the DME refused a shelf write (status ${st.status})`
        );
      done += chunk.length;
    }
    this.shelfAt = at + data.length;
    await this.place(table.slot, table.offset, table.length, at);
    table.mirror = (LT_CAL_BASE + at) >>> 0;
  }

  /**
   * RAM for a mirror, parking least recently used tables until it fits.
   * @param {number} length
   * @param {object} [keep] - Table not to park.
   * @returns {Promise<number>} The address.
   * @throws {LtError} `room`.
   */
  async room(length, keep) {
    if (!this.pools().some(([lo, hi]) => length <= hi - lo))
      throw new LtError(
        'room',
        'the table is bigger than the DME can hold in RAM'
      );
    for (;;) {
      const at = this.freeRam(length);
      if (at >= 0) return at;
      const oldest = this.tables
        .filter((t) => t !== keep && !this.shelved(t) && !t.fixed)
        .sort((x, y) => x.used - y.used)[0];
      if (!oldest) throw new LtError('room', LT_STATUS_TEXT[LT_STATUS.ROOM]);
      await this.park(oldest);
    }
  }

  /**
   * Open a calibration range for live editing, with its mirror in RAM.
   * Never open a range twice: lookups only read the first mirror.
   * @param {number} offset - Calibration offset.
   * @param {number} length
   * @returns {Promise<{slot:number,offset:number,length:number,mirror:number,shadow:Uint8Array}>}
   * @throws {LtError} `absent`, `full`, `room` or `refused`.
   */
  async open(offset, length) {
    const match = (t) => t.offset === offset && t.length === length;
    let entry = this.tables.find(match);
    if (!entry) {
      if (!(await this.readState())) await this.op([0x04]); // brings the block up, or says absent
      const open = await this.descriptors();
      let d = open.find(match);
      if (!d && !this.supported())
        throw new LtError(
          'refused',
          'This DME has an older live tune program. Install live tune again to edit it live.'
        );
      if (!d && open.length >= LT_DESC_SLOTS && (await this.reclaim())) {
        const left = await this.descriptors();
        open.splice(0, open.length, ...left);
      }
      if (!d) {
        if (open.length >= LT_DESC_SLOTS)
          throw new LtError(
            'full',
            this.canSpan()
              ? 'all of the DME’s table slots hold edits: save them (ignition off with Save ticked) or discard some'
              : LT_STATUS_TEXT[LT_STATUS.FULL]
          );
        // pooled values are edited in their own RAM
        const own = this.pooled(offset, length);
        const mirror = own ? own.address : await this.room(length);
        await this.place(open.length, offset, length, mirror);
        d = { slot: open.length, mirror };
      }
      entry = {
        slot: d.slot,
        offset,
        length,
        mirror: d.mirror,
        shadow: new Uint8Array(0),
        used: 0,
      };
      entry.fixed = this.isFixed(entry);
      entry.shadow = await this.readTable(entry, 0, length);
      this.tables.push(entry);
    }
    entry.used = ++this.clock;
    if (this.shelved(entry)) {
      const mirror = await this.room(length, entry);
      await this.place(entry.slot, offset, length, mirror); // seeded from the shelf
      entry.mirror = mirror;
    }
    return entry;
  }

  /**
   * Close one open table; the DME moves its last slot into the freed one.
   * @param {{slot:number}} table
   * @returns {Promise<void>}
   * @throws {LtError} `refused`.
   */
  async closeOne(table) {
    const had = await this.readState();
    if (!had)
      throw new LtError(
        'lost',
        'the ECU restarted: what was open on it is gone'
      );
    const st = await this.op([0x0c, table.slot]);
    if (st.status !== LT_STATUS.OK)
      throw new LtError(
        'refused',
        LT_STATUS_TEXT[st.status] ||
          `the DME refused to close the table (status ${st.status})`
      );
    this.tables = this.tables.filter((t) => t !== table);
    const w = this.watching;
    if (w && w.slot === table.slot) w.slot = null; // range stays watched
    if (table.fixed) this.pokes.delete(table.offset);
    // A close the line sent twice closes a second table: follow what the DME holds.
    if (st.count !== had.count - 1) return this._retrack();
    const moved = this.tables.find((t) => t.slot === st.count);
    if (moved) {
      if (w && w.slot === moved.slot) w.slot = table.slot;
      moved.slot = table.slot;
    }
  }

  /**
   * Match the tracked tables to the DME's own list of open ones.
   * @returns {Promise<void>}
   * @throws {LtError} `refused` when the DME no longer holds a tracked table.
   */
  async _retrack() {
    const held = await this.descriptors();
    const gone = [];
    for (const t of this.tables) {
      const d = held.find(
        (x) => x.offset === t.offset && x.length === t.length
      );
      if (d) {
        t.slot = d.slot;
        t.mirror = d.mirror;
      } else gone.push(t);
    }
    this.tables = this.tables.filter((t) => !gone.includes(t));
    for (const t of gone) if (t.fixed) this.pokes.delete(t.offset);
    const w = this.watching;
    if (w) {
      const on = this.tables.find(
        (t) => t.offset === w.offset && t.length === w.length
      );
      w.slot = on ? on.slot : null;
    }
    if (gone.length)
      throw new LtError(
        'refused',
        `the DME closed ${gone.length} more live table${gone.length > 1 ? 's' : ''} than asked, so ${gone.length > 1 ? 'their' : 'its'} values are the stored ones again: make the edit again`
      );
  }

  /**
   * Free slots whose values equal the calibration, least recently used first.
   * @param {number} [want] - Slots to free.
   * @returns {Promise<number>} Slots freed.
   */
  async reclaim(want = 1) {
    if (!this.canSpan()) return 0;
    let freed = 0;
    for (const t of [...this.tables].sort((x, y) => x.used - y.used)) {
      if (freed >= want) break;
      const cal = await this.readCal(t.offset, t.length);
      const now =
        t.shadow && t.shadow.length === t.length
          ? t.shadow
          : await this.readTable(t, 0, t.length);
      if (cal.every((v, i) => v === now[i])) {
        await this.closeOne(t);
        freed++;
      }
    }
    return freed;
  }

  /**
   * Write a pooled value into its own RAM, taking no slot.
   * @param {number} offset - Calibration offset.
   * @param {Uint8Array} want
   * @returns {Promise<number>} Bytes sent.
   * @throws {LtError} `lost`, `refused`.
   */
  async poke(offset, want) {
    const own = this.pooled(offset, want.length);
    if (!own || !this.canSpan())
      throw new LtError(
        'refused',
        'this value has no RAM of its own on the DME'
      );
    let cur = this.pokes.get(offset);
    if (!cur) {
      cur = await this.readMemory(own.address, own.length);
      this.pokes.set(offset, cur);
    }
    if (cur.every((v, i) => v === want[i])) return 0;
    // detect a restart before writing
    if (!(await this.readState()))
      throw new LtError(
        'lost',
        'the ECU restarted: what was open on it is gone'
      );
    const at = own.address - this.singles.base;
    const st = await this.op([0x0d, at >> 8, at & 0xff, want.length, ...want]);
    if (st.status !== LT_STATUS.OK)
      throw new LtError(
        'refused',
        LT_STATUS_TEXT[st.status] ||
          `the DME refused the write (status ${st.status})`
      );
    this.pokes.set(offset, Uint8Array.from(want));
    return want.length;
  }

  /**
   * Write bytes into an open table's mirror.
   * @param {{slot:number,length:number,shadow:Uint8Array}} table
   * @param {number} at - Offset inside the table.
   * @param {Uint8Array|number[]} bytes
   * @returns {Promise<void>}
   * @throws {LtError} `refused`.
   */
  async writeRun(table, at, bytes) {
    const data = Array.from(bytes);
    table.used = ++this.clock;
    for (let done = 0; done < data.length;) {
      const chunk = data.slice(done, done + LT_WRITE_MAX);
      const off = at + done;
      const st = await this.op([
        0x02,
        table.slot,
        (off >> 8) & 0xff,
        off & 0xff,
        chunk.length,
        ...chunk,
      ]);
      // fewer tables open than we track: the DME restarted
      if (st.status === LT_STATUS.SLOT || st.count < this.tables.length)
        throw new LtError(
          'lost',
          'the ECU restarted: what was open on it is gone'
        );
      if (st.status !== LT_STATUS.OK)
        throw new LtError(
          'refused',
          LT_STATUS_TEXT[st.status] ||
            `the DME refused the write (status ${st.status})`
        );
      for (let i = 0; i < chunk.length; i++) table.shadow[off + i] = chunk[i];
      done += chunk.length;
    }
  }

  /**
   * Make the open table hold `want`, sending only the differing cells.
   * @param {{slot:number,length:number,shadow:Uint8Array}} table
   * @param {Uint8Array} want - The whole table.
   * @param {number} [cell] - Bytes per cell; writes align to it.
   * @returns {Promise<number>} Bytes sent.
   */
  async sync(table, want, cell = 1) {
    const cur = table.shadow;
    const n = table.length;
    const runs = [];
    let start = -1;
    const gap = Math.max(cell, 8);
    for (let i = 0; i <= n; i++) {
      const diff = i < n && cur[i] !== want[i];
      if (diff && start < 0) start = i;
      else if (!diff && start >= 0) {
        if (runs.length && start - runs[runs.length - 1].end <= gap)
          runs[runs.length - 1].end = i;
        else runs.push({ start, end: i });
        start = -1;
      }
    }
    let sent = 0;
    for (const run of runs) {
      let lo = cell > 1 ? run.start - (run.start % cell) : run.start;
      let hi =
        cell > 1 ? run.end + ((cell - (run.end % cell)) % cell) : run.end;
      lo = Math.max(0, lo);
      hi = Math.min(n, hi);
      await this.writeRun(table, lo, want.slice(lo, hi));
      sent += hi - lo;
    }
    return sent;
  }

  /**
   * Ask for (or cancel) a save into the calibration at key-off.
   * @param {boolean} on
   * @returns {Promise<void>}
   * @throws {LtError} `refused`.
   */
  async askSave(on) {
    const st = await this.op([0x08, on ? LT_SAVE_ASKED : 0]);
    if (st.status !== LT_STATUS.OK)
      throw new LtError(
        'refused',
        LT_STATUS_TEXT[st.status] || 'the DME refused the save request'
      );
  }

  /**
   * Whether a key-off save is armed on the DME.
   * @returns {Promise<boolean>}
   */
  async saveAsked() {
    return (await this.readMemory(LT_SAVE_ARMED, 1))[0] === LT_SAVE_ASKED;
  }

  /**
   * Close every open table; local state is cleared even if this fails.
   * @returns {Promise<void>}
   */
  async closeAll() {
    this.tables = [];
    this.watching = null; // the DME clears the breakpoint too
    this.pokes = new Map(); // and refills the pool
    await this.op([0x03]);
  }

  /**
   * Put one open single value on the data breakpoint.
   * @param {{slot:number,offset:number,length:number}} table
   * @returns {Promise<void>}
   * @throws {LtError} `refused`.
   */
  async watch(table) {
    const st = await this.op([0x09, table.slot]);
    if (st.status !== LT_STATUS.OK)
      throw new LtError(
        'refused',
        LT_STATUS_TEXT[st.status] ||
          `the DME refused to watch the value (status ${st.status})`
      );
    this.watching = {
      slot: table.slot,
      offset: table.offset,
      length: table.length,
    };
  }

  /**
   * Put a calibration range on the data breakpoint, replacing the last.
   * @param {number} offset
   * @param {number} end - Exclusive.
   * @returns {Promise<void>}
   * @throws {LtError} `refused`.
   */
  async watchRange(offset, end) {
    const b3 = (v) => [(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];
    const st = await this.op([0x0b, ...b3(offset), ...b3(end)]);
    if (st.status !== LT_STATUS.OK)
      throw new LtError(
        'refused',
        LT_STATUS_TEXT[st.status] ||
          `the DME refused to watch the range (status ${st.status})`
      );
    this.watching = { slot: null, offset, length: end - offset };
  }

  /** Clear the data breakpoint; tables stay open. */
  async unwatch() {
    await this.op([0x09, 0xff]);
    this.watching = null;
  }

  /**
   * Save the open tables into the calibration, engine stopped. Silence means
   * saved (the DME resets); the caller reads back to confirm.
   * @returns {Promise<void>}
   * @throws {LtError} `turning`, `big`, `verify` (nothing open), or `refused`.
   */
  async save() {
    let r;
    try {
      r = await this.send([0x2c, LT_LOCAL_ID, 0x05]);
    } catch (e) {
      // the reset dropped the exchange: saved
      this.tables = [];
      this.shelfAt = null;
      return;
    }
    if (!r) {
      this.tables = [];
      this.shelfAt = null; // the save erased the shelf
      return;
    }
    if (r.length !== 3 || r[0] !== LT_ACK[0])
      throw new LtError('refused', 'the save was not acknowledged');
    // not saved: the state block says why
    let st;
    try {
      st = await this.readState();
    } catch (e) {
      throw new LtError('silent', 'the DME stopped answering after the save');
    }
    if (!st)
      throw new LtError(
        'absent',
        'this DME is not running the live-tune build'
      );
    if (st.status === LT_STATUS.TURNING)
      throw new LtError('turning', LT_STATUS_TEXT[LT_STATUS.TURNING]);
    if (st.status === LT_STATUS.BIG)
      throw new LtError('big', LT_STATUS_TEXT[LT_STATUS.BIG]);
    // answered OK: nothing differed from the calibration
    throw new LtError('verify', 'nothing was open to save');
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    LT_STATUS,
    LT_VERSION,
    LT_VERSION_MIN,
    LT_POOLS,
    LT_SHELF,
    LT_SINGLES,
    LtError,
    LiveTune,
  };
}
