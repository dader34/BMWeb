/**
 * @file App side of the fast flasher's wire protocol; the DME side
 * (ms45-emu) must match it.
 *
 * Frame: [n][tgt][src][svc][data...][cksum]; n = 0 means a u16 length
 * follows. One reply per command: ACK = svc | 0x40, NAK = 7F svc reason.
 * Offsets are external flash (0x80000000 | offset for the MPC); CRC-32/MPEG-2.
 *
 * - MARKS commits a flash: always send it last, just before RESET.
 */
/* exported fastFlashWire */

const ffWireBytes =
  typeof bytes !== 'undefined' ? bytes : require('../bytes/index.mjs');

const FF_SVC = {
  HELLO: 0x00,
  SECTOR_QUERY: 0x01,
  ERASE: 0x02,
  CHUNK: 0x03,
  VERIFY: 0x04,
  MARKS: 0x05,
  RESET: 0x06,
  SET_BAUD: 0x07, // v8+: answers at the old rate, then switches
  CHUNK_SET: 0x08, // v8+: MPC pages over several blocks
  AIF: 0x09, // AIF markers
  READ: 0x0a, // v13+
  ERASE_Q: 0x0c, // v23+: background erase of up to 8 sectors
  SETQ: 0x0d, // v24+: CHUNK_SET answered with the previous one's result
  SYNC: 0x0e, // v24+: last SETQ's result
  SET_TIMING: 0x0f, // v26+
  READX: 0x10, // v26+: READ that skips blank 4 KB pieces
  CHUNKQ: 0x11, // v26+: CHUNK answered before programming
};
/** SETQ / SYNC result: nothing pending. */
const FF_RESULT_NONE = 0xff;
/** Bytes per READ; wide from flasher v22. */
const FF_READ_MAX = 0x1000;
const FF_READ_MAX_WIDE = 0x4000;
const FF_READ_WIDE_VERSION = 22;
/** Piece size for re-reading a damaged wide READ. */
const FF_READ_PIECE = 0x1000;
/** First version with READX, CHUNKQ and SET_TIMING. */
const FF_V26 = 26;
/** First version that programs external chunks during MPC writes. */
const FF_INTERLEAVE_VERSION = 28;
const FF_NAK_BUSY = 8;
/** Extra cost of a chunk sent during an MPC write, ms. */
const FF_UNDER_PULSES_MS = 55;
/** Allowed overrun of an MPC write, as a share of a chunk's wire time. */
const FF_UNDER_PULSES_OVER = 0.8;
/**
 * Longest an MPC pageset write can take, ms.
 * @param {number} blocks @returns {number}
 */
function _ffPagesetMaxMs(blocks) {
  return 35 + 2.5 * blocks;
}
/** Every so many MPC writes, one goes alone to re-measure. */
const FF_PULSES_EVERY = 32;
const FF_BUSY_RETRY_MS = 500;
/**
 * Estimated sector erase time, ms.
 * @param {number} size @returns {number}
 */
function _ffEraseMs(size) {
  return 1300 + (700 * size) / 0x20000;
}
/** First version that reverts a failed SET_BAUD rate by itself. */
const FF_PROBATION_VERSION = 27;
const FF_PROBATION_WAIT_MS = 3500;
/** First version that keeps a new rate only after a second SET_BAUD. */
const FF_CONFIRM_VERSION = 30;
/** Hardware that stays at 115200: the MS45.0. */
const FF_BASE_LINE_HW = ['0044560'];
/** Reply pause (loop passes) and padding to a full FTDI packet. */
const FF_REPLY_GAP_PASSES = 2000;
const FF_REPLY_PAD = 62;
const FF_EXT_SIZE = 0x100000;

// A boot-sector erase is refused unless an AIF marker is armed.
const FF_AIF = { READ: 0, ARM: 1, DONE: 2 };
const FF_MARK = { FRESH: 0xffff, ARMED: 0xa55a, DONE: 0xa558 };
const FF_SVC_NAME = Object.fromEntries(
  Object.entries(FF_SVC).map(([k, v]) => [v, k])
);
const FF_NAK_REASON = {
  1: 'address not permitted',
  2: 'chunk CRC mismatch',
  3: 'chunk did not decompress',
  4: 'read-back mismatch',
  5: 'verify mismatch',
  6: 'malformed command',
  7: 'CMF driver missing or refused',
  8: 'the external chip is still erasing',
};
const FF_TGT = 0x12;
const FF_SRC = 0xf1;
const FF_HELLO_ACK = FF_SVC.HELLO | 0x40;
const FF_BAUD = 115200;

/** Per-command reply timeouts, ms. */
const FF_TIMEOUT = {
  HELLO: 2000,
  ERASE: 20000,
  CHUNK: 3000, // stretched on a slow line (_chunkMs)
  MARKS: 2000,
  RESET: 1000,
  SET_BAUD: 2000,
  ERASE_Q: 20000,
  SYNC: 3000,
  READ: 3000, // minimum (_readReplyMs)
};
/**
 * Faster line rates to try, in order. List only rates proven on a car: a
 * rate the line can't carry strands the flasher until the DME restarts.
 */
const FF_FAST_LINES = [
  // Don't add 416667 or 312500: both strand the flasher.
  [250000, 5],
  [208333, 6],
  [156250, 8],
];
/** Rates a running flasher may be on when a cut session resumes. */
const FF_RESUME_RATES = [
  625000,
  416667,
  312500,
  ...FF_FAST_LINES.map(([r]) => r),
];
/** Garbled replies before stepping down. */
const FF_LINE_ERRORS_STEP = 2;
/** Cost of one garbled reply, ms, weighed against the faster rate's savings. */
const FF_GARBLE_COST_MS = 400;
const FF_LINE_WINDOW = 24;
/** A READ reply that has not started by now was lost; ask again. */
const FF_READ_FIRST_BYTE_MS = 500;
/** Tries for a damaged reply; every service but RESET is safe to repeat. */
const FF_GARBLE_TRIES = 3;

/** Serial read errors treated as a damaged reply. */
const FF_SERIAL_LINE_ERRORS = new Set(['BufferOverrunError']);
/** Read errors after which nothing more is heard until the port is reopened. */
const FF_DEAF_ERRORS = new Set(['BreakError', 'FramingError', 'ParityError']);

/** Quiet time before resending after a serial line error. */
const FF_SETTLE_QUIET_MS = 400;
/** One 64-byte page per MPC block. */
const FF_PAGE = 64;
/** SECTOR_QUERY / VERIFY timeout: base plus per 64 KB. */
const FF_READ_BASE_MS = 2000;
const FF_READ_PER_64K_MS = 4000;
/** Timeout multiplier on the emulator. */
const FF_EMULATOR_SCALE = 20;
/** Break held across the DME's reboot, ms. */
const FF_BREAK_MS = 1500;
const FF_HELLO_ASKS = 2;
const FF_HELLO_GAP_MS = 250;
/** Wait per reply byte before the next command, while the flasher reads its echo. */
const FF_ECHO_DRAIN_MS = 150;
/** First body that reads each echo as it sends. */
const FF_ECHO_AS_SENT_VERSION = 6;
/** Line rate a body was last heard on, 0 for none. */
let ffLastHeardRate = 0;
/** Per-rate HELLO wait in a resume's quick first pass. */
const FF_HELLO_QUICK_MS = 150;

/** Cal sector and the part a calibration write fills. */
const FF_CAL_SECTOR = 0x40000;
const FF_CAL_SECTOR_SIZE = 0x20000;
const FF_CAL_LENGTH = 0x1d000;
/** Calibration valid marks, sector-relative. */
const FF_CAL_MARKS = [
  [0x1ff80, 0x48249042],
  [0x1ffc0, 0x90482442],
];

/** External program sectors, [start, size]. */
const FF_PROGRAM_SECTORS = [
  [0x60000, 0x20000],
  [0x80000, 0x40000],
  [0xc0000, 0x40000],
];
/** Range a program flash writes. */
const FF_PROGRAM_START = 0x60000;
const FF_PROGRAM_END = 0xfff40;
/** Program valid marks. */
const FF_PROGRAM_MARKS = [
  [0xfff80, 0x42902448],
  [0xfffc0, 0x42244890],
];

/** @param {number} v @returns {number[]} */
function _ffU32(v) {
  return [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
}

/** @param {number} v @returns {number[]} */
function _ffU16(v) {
  return [(v >>> 8) & 0xff, v & 0xff];
}

/** @param {number} v @returns {string} */
function _ffHex(v) {
  return `0x${v.toString(16).toUpperCase()}`;
}

/** Result byte of a pipelined ACK or SYNC. @param {Uint8Array} d */
function _ffResult(d) {
  return d.length ? d[0] : FF_RESULT_NONE;
}

/**
 * Build a frame.
 * @param {number} svc
 * @param {ArrayLike<number>} [data]
 * @param {number} [tgt]
 * @param {number} [src]
 * @returns {Uint8Array}
 */
function ffFrame(svc, data, tgt = FF_TGT, src = FF_SRC) {
  data = data || [];
  const span = data.length + 4;
  const head = span > 0xff ? [0x00, ..._ffU16(span)] : [span];
  const frame = new Uint8Array(head.length + span);
  frame.set([...head, tgt, src, svc]);
  frame.set(data, head.length + 3);
  let sum = 0;
  for (let i = head.length; i < frame.length - 1; i++) sum += frame[i];
  frame[frame.length - 1] = sum;
  return frame;
}

/**
 * Find a whole HELLO reply near the end of a stream.
 * @param {number[]} buf
 * @returns {{svc: number, data: Uint8Array}|null}
 */
function _ffHelloInTail(buf) {
  const from = Math.max(0, buf.length - 48);
  for (let i = from; i + 4 <= buf.length; i++) {
    if (
      buf[i] !== 16 + 4 || // 16-byte stamp
      buf[i + 1] !== FF_TGT ||
      buf[i + 2] !== FF_SRC ||
      buf[i + 3] !== FF_HELLO_ACK
    )
      continue;
    try {
      const f = ffParse(buf.slice(i));
      if (f) return f;
    } catch {
      // bad checksum: not the frame
    }
  }
  return null;
}

/**
 * Parse the first whole frame in a buffer.
 * @param {ArrayLike<number>} buf
 * @returns {{tgt: number, src: number, svc: number, data: Uint8Array,
 *   used: number}|null} null while incomplete.
 * @throws {Error} On a bad checksum.
 */
function ffParse(buf) {
  if (!buf.length) return null;
  let span = buf[0];
  let at = 1;
  if (span === 0) {
    if (buf.length < 3) return null;
    span = (buf[1] << 8) | buf[2];
    at = 3;
  }
  if (span < 4)
    throw new Error(`fast flasher: a ${span}-byte frame is not one`);
  if (buf.length < at + span) return null;
  let sum = 0;
  for (let i = at; i < at + span - 1; i++) sum = (sum + buf[i]) & 0xff;
  if (sum !== buf[at + span - 1])
    throw new Error('fast flasher: reply checksum does not add up');
  return {
    tgt: buf[at],
    src: buf[at + 1],
    svc: buf[at + 2],
    data: Uint8Array.from(
      Array.prototype.slice.call(buf, at + 3, at + span - 1)
    ),
    used: at + span,
  };
}

/** Session-log line for a command and its reply. */
function _ffTraceLine(svc, data, reply, ms) {
  const name = FF_SVC_NAME[svc] || `svc ${svc}`;
  const S = FF_SVC;
  const at = () => ` ${_ffHex(ffWireBytes.be32(data, 0))}`;
  const u16 = (i) => (data[i] << 8) | data[i + 1];
  let what = '';
  if (svc === S.SECTOR_QUERY || svc === S.VERIFY)
    what = `${at()} ${ffWireBytes.be32(data, 4)}B`;
  else if (svc === S.ERASE) what = at();
  else if (svc === S.CHUNK || svc === S.CHUNKQ)
    what = `${at()} ${u16(4)}B (${u16(6)}B packed)`;
  else if (svc === S.CHUNK_SET || svc === S.SETQ)
    what = ` ${_ffHex(u16(2))} ${u16(4)}B (${u16(6)}B packed)`;
  else if (svc === S.MARKS) what = data[0] ? ' program' : ' cal';
  else if (svc === S.READ || svc === S.READX) what = `${at()} ${u16(4)}B`;
  let got = 'no reply';
  if (reply && reply.svc === 0x7f)
    got = `NAK ${FF_NAK_REASON[reply.data[1]] || `reason ${reply.data[1]}`}`;
  else if (reply)
    got = `ACK${reply.data.length ? ` ${reply.data.length}B` : ''}`;
  return `FF ${name}${what} -> ${got} ${ms} ms`;
}

// ---- open boot-sector rewrites ----
// - Keep the image from erase until verify passes, and rewrite only from it.
// - Never send RESET while a rewrite is open.
// - One record per interrupted DME; another DME's session never drops one.
const FF_REWRITE_KEY = 'bmweb-boot-rewrite-open';
const FF_REWRITE_KEEP = 8;
/** Kept records, oldest first; undefined until loaded from storage. */
let _ffRewrites;
/** The record begun here or matched to the connected DME. */
let _ffRewrite = null;

/** @returns {{base: number, data: Uint8Array, what: string}[]} */
function _ffRewriteLoad() {
  if (_ffRewrites) return _ffRewrites;
  _ffRewrites = [];
  try {
    const kept = JSON.parse(localStorage.getItem(FF_REWRITE_KEY) || 'null');
    for (const k of Array.isArray(kept) ? kept : kept ? [kept] : []) {
      if (!k || !Number.isInteger(k.base) || typeof k.data !== 'string')
        continue;
      const raw = atob(k.data);
      const data = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) data[i] = raw.charCodeAt(i);
      if (data.length)
        _ffRewrites.push({ base: k.base, data, what: String(k.what || '') });
    }
  } catch (e) {
    // no storage or bad record
  }
  return _ffRewrites;
}

function _ffRewriteStore() {
  try {
    if (!_ffRewrites.length) return localStorage.removeItem(FF_REWRITE_KEY);
    localStorage.setItem(
      FF_REWRITE_KEY,
      JSON.stringify(
        _ffRewrites.map((r) => {
          let raw = '';
          for (let i = 0; i < r.data.length; i += 0x8000)
            raw += String.fromCharCode.apply(
              null,
              r.data.subarray(i, i + 0x8000)
            );
          return { base: r.base, what: r.what, data: btoa(raw) };
        })
      )
    );
  } catch (e) {
    // storage unavailable: kept in memory only
  }
}

const _ffSameBytes = (a, b) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * The open sector rewrite: the one begun here or matched to the connected
 * DME, else the newest kept one.
 * @returns {{base: number, data: Uint8Array, what: string}|null}
 */
function ffRewriteOpen() {
  const all = _ffRewriteLoad();
  return _ffRewrite || all[all.length - 1] || null;
}

/**
 * Record a sector rewrite; call right before its erase.
 * @param {number} base - Sector offset.
 * @param {Uint8Array} data - The whole sector as it will be written.
 * @param {string} what - Sector name for messages.
 */
function ffRewriteBegin(base, data, what) {
  const all = _ffRewriteLoad();
  _ffRewrite = { base, data: Uint8Array.from(data), what };
  _ffRewrites = all
    .filter((r) => !(r.base === base && _ffSameBytes(r.data, data)))
    .slice(1 - FF_REWRITE_KEEP);
  _ffRewrites.push(_ffRewrite);
  _ffRewriteStore();
}

/** Close the record ffRewriteOpen gives. */
function ffRewriteEnd() {
  const p = ffRewriteOpen();
  _ffRewrite = null;
  if (!p) return;
  _ffRewrites = _ffRewrites.filter((r) => r !== p);
  _ffRewriteStore();
}

/**
 * State of an open rewrite on this DME: 'none' (no kept record is this
 * DME's), 'whole' (already written) or 'open' (part-written). The matching
 * record becomes the one ffRewriteOpen gives.
 * @param {FastFlashClient} client
 * @returns {Promise<'none'|'whole'|'open'>}
 * @throws {Error} When kept images of several DMEs fit this one.
 */
async function ffRewriteState(client) {
  const all = _ffRewriteLoad();
  _ffRewrite = null;
  if (!all.length) return 'none';
  let mark;
  try {
    mark = await client.aifRead();
  } catch (e) {
    // An unanswered read says nothing: never treat it as no rewrite open.
    if (!(e instanceof FastFlashNak)) throw e;
    return 'none';
  }
  // No rewrite is open on this DME; the records are other DMEs'.
  if (mark !== FF_MARK.ARMED) return 'none';
  const areas = new Map();
  const fits = [];
  for (const p of all) {
    const key = `${p.base}:${p.data.length}`;
    if (!areas.has(key))
      areas.set(key, {
        crc: (await client.sectorQuery(p.base, p.data.length)) >>> 0,
        chip: null,
      });
    const area = areas.get(key);
    if (area.crc === ffWireBytes.crc32Mpeg2(p.data) >>> 0) {
      _ffRewrite = p;
      return 'whole';
    }
    if (!area.chip) area.chip = await ffReadArea(client, p.base, p.data.length);
    // Flash only clears bits: a part-written sector still holds every 1 of its image.
    if (area.chip.every((b, i) => (b & p.data[i]) === p.data[i])) fits.push(p);
  }
  if (!fits.length) return 'none';
  if (fits.some((p) => !_ffSameBytes(p.data, fits[0].data)))
    throw new Error(
      'fast flasher: interrupted writes of two DMEs cannot be told apart. The DME was not restarted; keep the ignition on.'
    );
  _ffRewrite = fits[fits.length - 1];
  return 'open';
}

/** A NAK from the flasher. */
class FastFlashNak extends Error {
  /** @param {number} svc @param {number} reason */
  constructor(svc, reason) {
    super(
      `the flasher refused ${FF_SVC_NAME[svc] || svc}: ${FF_NAK_REASON[reason] || `reason ${reason}`}`
    );
    this.svc = svc;
    this.reason = reason;
  }
}

/** Sends commands and reads replies over a link (Web Serial or a test double). */
class FastFlashClient {
  /**
   * @param {{exchange: (frame: Uint8Array, timeoutMs: number) =>
   *   Promise<Uint8Array>}} link
   * @param {{trace?: (line: string) => void}} [opts] - trace gets one log line per command.
   */
  constructor(link, opts = {}) {
    this.link = link;
    this.trace = opts.trace || null;
    this.codec =
      typeof nrv2b !== 'undefined' ? nrv2b : require('./nrv2b.js').nrv2b;
    this.lineErrors = 0;
    /** Why chunks no longer interleave with MPC writes ('' while they may). */
    this.interleaveOff = '';
    /** Recent frames {bad, wireMs}, for the step-down decision. */
    this._recent = [];
    this.readMax = FF_READ_MAX;
    this.baud = FF_BAUD;
    /** Set by the session: moves the line down one rate. */
    this.stepDown = null;
  }

  /** Count a damaged reply and step the line down when it pays. */
  async _lineError() {
    this.lineErrors++;
    this._note(true, 0);
    if (!this.stepDown) return;
    const lower = (FF_FAST_LINES.find(([r]) => r < this.baud) || [FF_BAUD])[0];
    const gain = this.baud > FF_BAUD ? 1 - lower / this.baud : 0;
    const bad = this._recent.filter((f) => f.bad).length;
    const kept = this._recent.reduce((n, f) => n + f.wireMs, 0) * gain;
    // Never step on a single garble.
    const step =
      bad >= FF_LINE_ERRORS_STEP && (!gain || bad * FF_GARBLE_COST_MS > kept);
    if (!step) return;
    const down = this.stepDown;
    this.stepDown = null;
    this.lineErrors = 0;
    this._recent = [];
    try {
      await down();
    } finally {
      this.stepDown = down;
    }
  }

  /**
   * Record one frame for the step-down window.
   * @param {boolean} bad - Garbled or lost.
   * @param {number} wireMs - Request plus reply wire time.
   */
  _note(bad, wireMs) {
    this._recent.push({ bad, wireMs });
    if (this._recent.length > FF_LINE_WINDOW) this._recent.shift();
  }

  /**
   * @param {number} svc
   * @param {number[]} data
   * @param {number} timeoutMs
   * @param {{firstByteMs?: number}} [opts] - firstByteMs: deadline for the
   *   reply's first byte.
   * @returns {Promise<Uint8Array>} The ACK's payload.
   */
  async call(svc, data, timeoutMs, opts = {}) {
    const frame = ffFrame(svc, data);
    let reply = null;
    for (let attempt = 1; ; attempt++) {
      const t0 = Date.now();
      let err = null;
      try {
        reply = ffParse(await this.link.exchange(frame, timeoutMs, opts));
        if (reply) this._note(false, this._wireMs(frame.length + reply.used));
      } catch (e) {
        err = e;
      }
      // Damaged in either direction; resend anything but RESET.
      const refusedAsDamaged =
        !err &&
        reply &&
        reply.svc === 0x7f &&
        (reply.data[1] === 6 ||
          (reply.data[1] === 2 &&
            (svc === FF_SVC.CHUNK ||
              svc === FF_SVC.CHUNK_SET ||
              svc === FF_SVC.SETQ)));
      const lineFault = !!err && FF_SERIAL_LINE_ERRORS.has(err.name);
      if (lineFault)
        this.interleaveOff = `the cable reported ${err.name} (${err.message})`;
      const garbled =
        (err &&
          /checksum|frame is not one|after the echo, \d+ byte/.test(
            err.message || ''
          )) ||
        refusedAsDamaged ||
        lineFault;
      const again =
        garbled && svc !== FF_SVC.RESET && attempt < FF_GARBLE_TRIES;
      if (this.trace)
        this.trace(
          _ffTraceLine(svc, data, reply, Date.now() - t0) +
            (again ? ' -- garbled, once more' : '')
        );
      if (!err && !again) break;
      if (!again) throw err;
      // Wait for quiet so the resend doesn't collide with the reply.
      if (lineFault && this.link.settle) await this.link.settle(timeoutMs);
      await this._lineError();
    }
    if (!reply)
      throw new Error(`fast flasher: no reply to ${FF_SVC_NAME[svc]}`);
    if (reply.svc === 0x7f)
      throw new FastFlashNak(reply.data[0], reply.data[1]);
    if (reply.svc !== (svc | 0x40))
      throw new Error(
        `fast flasher: ${FF_SVC_NAME[svc]} answered with service ${reply.svc.toString(16)}`
      );
    return reply.data;
  }

  /** @param {number} len @returns {number} */
  _readMs(len) {
    return FF_READ_BASE_MS + Math.ceil(len / 0x10000) * FF_READ_PER_64K_MS;
  }

  /**
   * Wire time at the session's rate (8E1).
   * @param {number} bytes
   * @returns {number} ms
   */
  _wireMs(bytes) {
    return (bytes * 11 * 1000) / (this.baud || FF_BAUD);
  }

  /**
   * Packed write timeout; never below 3 s, or a late ACK answers the next command.
   * @param {number} packed - Compressed size.
   * @returns {number} ms
   */
  _chunkMs(packed) {
    return Math.max(
      FF_TIMEOUT.CHUNK,
      Math.round(1000 + 2 * this._wireMs(packed + 24))
    );
  }

  /**
   * One packed write (CHUNK, CHUNKQ, CHUNK_SET or SETQ).
   * @param {number} svc
   * @param {number[]} head
   * @param {Uint8Array} plain - Up to 4 KB.
   * @param {number[]} [tail]
   * @param {{packed?: Uint8Array, minMs?: number}} [opts] - packed: already
   *   compressed; minMs: minimum timeout.
   * @returns {Promise<{sent: number, prev: number}>} Packed size and the
   *   ACK's result byte.
   */
  async _write(svc, head, plain, tail = [], opts = {}) {
    const packed = opts.packed || this.codec.encode(plain);
    const d = await this.call(
      svc,
      [
        ...head,
        ..._ffU16(plain.length),
        ..._ffU16(packed.length),
        ..._ffU32(ffWireBytes.crc32Mpeg2(packed)),
        ...tail,
        ...packed,
      ],
      Math.max(this._chunkMs(packed.length), opts.minMs || 0)
    );
    return { sent: packed.length, prev: _ffResult(d) };
  }

  /** Send a READ or READX; returns the ACK's payload. */
  _readCall(svc, off, len) {
    return this.call(
      svc,
      [..._ffU32(off), ..._ffU16(len)],
      this._readReplyMs(len),
      { firstByteMs: FF_READ_FIRST_BYTE_MS }
    );
  }

  /**
   * READ timeout, at least 3 s.
   * @param {number} len
   * @returns {number} ms
   */
  _readReplyMs(len) {
    return Math.max(
      FF_TIMEOUT.READ,
      Math.round(1000 + 2 * this._wireMs(len + 32))
    );
  }

  /** @returns {Promise<Uint8Array>} The flasher's stamp. */
  async hello() {
    return this.call(FF_SVC.HELLO, [], FF_TIMEOUT.HELLO);
  }

  /** @param {number} off @param {number} len @returns {Promise<number>} */
  async sectorQuery(off, len) {
    const d = await this.call(
      FF_SVC.SECTOR_QUERY,
      [..._ffU32(off), ..._ffU32(len)],
      this._readMs(len)
    );
    return ffWireBytes.be32(d, 0);
  }

  /** @param {number} off */
  async erase(off) {
    await this.call(FF_SVC.ERASE, _ffU32(off), FF_TIMEOUT.ERASE);
  }

  /**
   * Compress and program one chunk.
   * @param {number} off
   * @param {Uint8Array} plain - Up to 4 KB.
   * @param {{packed?: Uint8Array, minMs?: number}} [opts] - See _write.
   * @returns {Promise<number>} The packed size sent.
   */
  async chunk(off, plain, opts) {
    return (await this._write(FF_SVC.CHUNK, _ffU32(off), plain, [], opts)).sent;
  }

  /** @param {number} off @param {number} len @param {number} crc */
  async verify(off, len, crc) {
    await this.call(
      FF_SVC.VERIFY,
      [..._ffU32(off), ..._ffU32(len), ..._ffU32(crc)],
      this._readMs(len)
    );
  }

  /** @param {0|1} which - 0 cal marks, 1 program marks. */
  async marks(which) {
    await this.call(FF_SVC.MARKS, [which], FF_TIMEOUT.MARKS);
  }

  async reset() {
    // Never reset while a loader sector is part-written.
    if (ffRewriteOpen() && (await ffRewriteState(this)) === 'open')
      // rewriteOpen lets callers tell this from an unanswered RESET.
      throw Object.assign(
        new Error(
          `${ffRewriteOpen().what || 'a boot sector'} is only part-written. Keep the ignition on and run the same write again to finish it.`
        ),
        { rewriteOpen: true }
      );
    await this.call(FF_SVC.RESET, [], FF_TIMEOUT.RESET);
  }

  /**
   * Switch the flasher's line rate (40 MHz / (32 x scbr)); the caller reopens its port.
   * @param {number} scbr
   */
  async setBaud(scbr) {
    await this.call(FF_SVC.SET_BAUD, _ffU16(scbr), FF_TIMEOUT.SET_BAUD);
  }

  /**
   * Pipelined MPC pageset write; the ACK carries the previous set's result.
   * Resend a failed set as a plain chunkSet.
   * @param {number} mask @param {number} offset @param {number} pagesets
   * @param {Uint8Array} plain
   * @returns {Promise<{sent: number, prev: number}>} prev: 0 ok, 4 page
   *   would not take, 7 driver missing, FF_RESULT_NONE none pending.
   */
  async chunkSetQ(mask, offset, pagesets, plain) {
    return this._write(
      FF_SVC.SETQ,
      [..._ffU16(mask), ..._ffU16(offset)],
      plain,
      [pagesets, 0, 0, 0]
    );
  }

  /**
   * Fetch and clear the last pipelined write's result.
   * @returns {Promise<number>}
   */
  async sync() {
    return _ffResult(await this.call(FF_SVC.SYNC, [], FF_TIMEOUT.SYNC));
  }

  /**
   * Set the reply pause and padding; the ACK uses the old settings.
   * @param {number} gapPasses - 1 or more.
   * @param {number} pad - Packet size, 0 for none.
   */
  async setTiming(gapPasses, pad) {
    // Let leftover padding clear the line.
    await new Promise((r) => setTimeout(r, 6));
    await this.call(
      FF_SVC.SET_TIMING,
      [..._ffU32(gapPasses), pad & 0xff],
      FF_TIMEOUT.SET_BAUD
    );
    if (this.link.setPad) this.link.setPad(pad & 0xff);
  }

  /**
   * Pipelined external chunk write; sync() gives the last result.
   * @param {number} off - External offset.
   * @param {Uint8Array} plain - Up to 4 KB.
   * @returns {Promise<{sent: number, prev: number}>}
   */
  async chunkQ(off, plain) {
    return this._write(FF_SVC.CHUNKQ, _ffU32(off), plain);
  }

  /**
   * READ that skips blank 4 KB pieces; falls back to a plain read on a bad reply.
   * @param {number} off @param {number} len
   * @returns {Promise<Uint8Array>}
   */
  async readX(off, len) {
    const d = await this._readCall(FF_SVC.READX, off, len);
    const P = FF_READ_PIECE;
    const mask = d.length > 4 ? d[4] : 0xff;
    const data = d.subarray(5);
    const sent = [];
    for (let i = 0; i < len / P; i++) if (!((mask >> i) & 1)) sent.push(i);
    if (
      d.length >= 5 &&
      data.length === sent.length * P &&
      ffWireBytes.crc32Mpeg2(data) === ffWireBytes.be32(d, 0)
    ) {
      const out = new Uint8Array(len).fill(0xff);
      sent.forEach((i, k) => out.set(data.subarray(k * P, (k + 1) * P), i * P));
      return out;
    }
    if (this.trace)
      this.trace(
        `FF READX ${_ffHex(off)} ${len}B -> did not check out; read plainly`
      );
    await this._lineError();
    return this.read(off, len);
  }

  /**
   * Erase external sectors in the background.
   * Erase the marks sector alone first so a cut flash stays recoverable.
   * @param {number[]} offsets - 1..8 sector offsets.
   */
  async eraseQueue(offsets) {
    await this.call(
      FF_SVC.ERASE_Q,
      offsets.flatMap((o) => _ffU32(o)),
      FF_TIMEOUT.ERASE_Q
    );
  }

  /**
   * Erase several MPC blocks in one job.
   * @param {number} mask - Bit n = block n, 14 bits.
   */
  async eraseBlocks(mask) {
    const first = Math.log2(mask & -mask);
    await this.call(
      FF_SVC.ERASE,
      [
        ..._ffU32((FF_MPC_WINDOW | (first * FF_MPC_BLOCK)) >>> 0),
        ..._ffU16(mask),
      ],
      FF_TIMEOUT.ERASE
    );
  }

  /**
   * Write MPC pagesets; a pageset is one 64-byte page per block in `mask`.
   * @param {number} mask - Bit n = block n.
   * @param {number} offset - Within the block, 64-aligned.
   * @param {number} pagesets
   * @param {Uint8Array} plain - pagesets x blocks x 64 bytes, <= 4 KB.
   * @returns {Promise<number>} The packed size sent.
   */
  async chunkSet(mask, offset, pagesets, plain) {
    const head = [..._ffU16(mask), ..._ffU16(offset)];
    const tail = [pagesets, 0, 0, 0];
    return (await this._write(FF_SVC.CHUNK_SET, head, plain, tail)).sent;
  }

  /**
   * Read the AIF marker.
   * @returns {Promise<number>} FF_MARK value.
   */
  async aifRead() {
    const d = await this.call(FF_SVC.AIF, [FF_AIF.READ], FF_TIMEOUT.MARKS);
    return ((d[0] << 8) | d[1]) & 0xffff;
  }

  /** Arm the marker; required before a boot-sector erase. */
  async aifArm() {
    await this.call(FF_SVC.AIF, [FF_AIF.ARM], FF_TIMEOUT.MARKS);
  }

  /** Mark the armed write done. */
  async aifDone() {
    await this.call(FF_SVC.AIF, [FF_AIF.DONE], FF_TIMEOUT.MARKS);
  }

  /**
   * Read raw bytes, CRC-checked and retried on mismatch.
   * @param {number} off - Ext offset, or FF_MPC_WINDOW | MPC offset.
   * @param {number} len - 1..readMax.
   * @returns {Promise<Uint8Array>}
   */
  async read(off, len) {
    for (let attempt = 1; ; attempt++) {
      const d = await this._readCall(FF_SVC.READ, off, len);
      const bytes = d.subarray(4);
      if (
        bytes.length === len &&
        ffWireBytes.crc32Mpeg2(bytes) === ffWireBytes.be32(d, 0)
      )
        return bytes;
      // Re-read a bad wide read in pieces.
      if (len > FF_READ_PIECE) {
        if (this.trace)
          this.trace(
            `FF READ ${_ffHex(off)} ${len}B -> CRC mismatch; in ${FF_READ_PIECE / 1024} KB pieces`
          );
        await this._lineError();
        const out = new Uint8Array(len);
        for (let at = 0; at < len; at += FF_READ_PIECE) {
          const n = Math.min(FF_READ_PIECE, len - at);
          out.set(await this.read((off + at) >>> 0, n), at);
        }
        return out;
      }
      if (this.trace)
        this.trace(
          `FF READ ${_ffHex(off)} ${len}B -> ${bytes.length}B, CRC mismatch${attempt < FF_GARBLE_TRIES ? ' -- once more' : ''}`
        );
      if (attempt >= FF_GARBLE_TRIES)
        throw new Error(
          `fast flasher: READ 0x${off.toString(16)} came back damaged ${attempt} times`
        );
      await this._lineError();
    }
  }
}

/**
 * Read an area in readMax requests.
 * @param {FastFlashClient} client
 * @param {number} base - Ext offset, or FF_MPC_WINDOW | MPC offset.
 * @param {number} size
 * @param {(done: number) => void} [progress] - Bytes read so far.
 * @param {{out?: Uint8Array, at?: number}} [keep] - Resume state across attempts.
 * @returns {Promise<Uint8Array>}
 */
async function ffReadArea(
  client,
  base,
  size,
  progress = () => {},
  keep = null
) {
  if (keep && !(keep.out && keep.out.length === size)) {
    keep.out = new Uint8Array(size);
    keep.at = 0;
  }
  const out = keep ? keep.out : new Uint8Array(size);
  const max = client.readMax || FF_READ_MAX;
  for (let at = keep ? keep.at : 0; at < size; at += max) {
    const n = Math.min(max, size - at);
    const off = (base + at) >>> 0;
    // Skip blank pieces when the read is piece-aligned.
    const whole =
      !!client.readBlank &&
      !!client.readX &&
      !(off & 0x40000000) &&
      off % FF_READ_PIECE === 0 &&
      n % FF_READ_PIECE === 0;
    out.set(await (whole ? client.readX(off, n) : client.read(off, n)), at);
    if (keep) keep.at = at + n;
    progress(at + n);
  }
  return out;
}

/**
 * Fast Read: the external flash and optionally the MPC.
 * @param {FastFlashClient} client
 * @param {{mpc?: boolean, stage?: (s: string) => void,
 *   progress?: (pct: number) => void,
 *   resume?: {ext?: object, mpc?: object}}} [cb] - Pass the same `resume`
 *   on every attempt.
 * @returns {Promise<{flash: Uint8Array, mpc: Uint8Array|null}>}
 */
async function ffReadImage(client, cb = {}) {
  const stage = cb.stage || (() => {});
  const progress = cb.progress || (() => {});
  const total = FF_EXT_SIZE + (cb.mpc ? FF_MPC_SIZE : 0);
  const resume = cb.resume || {};
  const area = async (name, key, base, size, before) => {
    const keep = (resume[key] = resume[key] || {});
    if (keep.at === size && keep.out) return keep.out;
    stage(
      `Reading ${name}${keep.at ? `, carrying on at 0x${keep.at.toString(16)}` : ''}`
    );
    return ffReadArea(
      client,
      base,
      size,
      (n) => progress(Math.floor(((before + n) * 100) / total)),
      keep
    );
  };
  const flash = await area('the external flash', 'ext', 0, FF_EXT_SIZE, 0);
  const mpc = cb.mpc
    ? await area('the MPC', 'mpc', FF_MPC_WINDOW, FF_MPC_SIZE, FF_EXT_SIZE)
    : null;
  return { flash, mpc };
}

/**
 * Whether a faster line may be tried on this DME.
 * @param {string} hwRef - Hardware reference.
 * @returns {boolean}
 */
function ffFasterLineAllowed(hwRef) {
  return !FF_BASE_LINE_HW.includes(hwRef);
}

/**
 * Move a session to the fastest working rate, or stay at 115200.
 * @param {FastFlashClient} client
 * @param {{rebaud?: (baudRate: number) => Promise<Uint8Array>}} link
 * @param {(s: string) => void} [note]
 * @returns {Promise<number>} The rate in use.
 */
async function ffFasterLine(client, link, note = () => {}, preferred = 0) {
  if (!link || !link.rebaud) return FF_BAUD;
  // Try the preferred rate first.
  const lines = FF_FAST_LINES.filter(([r]) => r === preferred).concat(
    FF_FAST_LINES.filter(([r]) => r !== preferred)
  );
  for (const [rate, scbr] of lines) {
    try {
      await client.setBaud(scbr);
    } catch (e) {
      note(
        `The body refused SET_BAUD ${scbr} (${e.message}); staying at ${FF_BAUD}`
      );
      return FF_BAUD;
    }
    try {
      await link.rebaud(rate);
      await client.setBaud(scbr); // confirm so the body keeps the rate
      client.baud = rate;
      note(`Line at ${rate} baud (SCBR ${scbr})`);
      return rate;
    } catch (e) {
      note(`No HELLO at ${rate} baud (${e.message}); back to ${FF_BAUD}`);
      const goBack = ffFrame(FF_SVC.SET_BAUD, _ffU16(11));
      let back = false;
      // Newer flashers revert by themselves.
      if (client.bodyVersion >= FF_PROBATION_VERSION) {
        note(`Waiting for the flasher to return to ${FF_BAUD} baud by itself`);
        await new Promise((r) => setTimeout(r, FF_PROBATION_WAIT_MS));
        try {
          await link.rebaud(FF_BAUD);
          back = true;
        } catch (e2) {
          note(`No HELLO at ${FF_BAUD} baud either (${e2.message})`);
        }
      }
      // One still at the failed rate is told there to come back.
      for (let round = 0; round < 6 && !back; round++) {
        if (link.sendBlind) await link.sendBlind(rate, goBack, 3, 220);
        else if (link.exchange)
          try {
            await link.exchange(goBack, FF_TIMEOUT.SET_BAUD);
          } catch {
            // expected on a failed rate
          }
        try {
          await link.rebaud(FF_BAUD, { patience: 800 });
          back = true;
        } catch {
          note(
            `The body is not back at ${FF_BAUD} yet (round ${round + 1} of 6)`
          );
        }
      }
      if (!back)
        throw new Error(
          `fast flasher: the flasher took ${rate} baud and could not be brought back to ${FF_BAUD}. ` +
            'Disconnect the battery for a minute to clear it.',
          { cause: e }
        );
      await client.setBaud(11);
    }
  }
  note(`Line stays at ${FF_BAUD} baud`);
  return FF_BAUD;
}

/**
 * Cal sector as it should read after a push, marks included.
 * @param {Uint8Array} signedCal - FF_CAL_LENGTH bytes, signed.
 * @returns {Uint8Array}
 */
function ffCalSectorImage(signedCal) {
  const s = new Uint8Array(FF_CAL_SECTOR_SIZE).fill(0xff);
  s.set(signedCal, 0);
  for (const [at, word] of FF_CAL_MARKS) s.set(_ffU32(word), at);
  return s;
}

/**
 * Push a calibration: compare, erase, write, verify, mark, reset.
 * @param {FastFlashClient} client
 * @param {Uint8Array} signedCal
 * @param {{stage?: (s: string) => void, progress?: (pct: number, what: string) => void,
 *   note?: (s: string) => void}} [cb]
 * @param {{reset?: boolean, compared?: boolean}} [opts] - reset: false skips
 *   RESET; compared: skip the compare.
 * @returns {Promise<{ok: true, skipped: boolean, sent: number, chunks: number}>}
 */
async function ffPushCal(client, signedCal, cb = {}, opts = {}) {
  const reset = opts.reset !== false;
  const stage = cb.stage || (() => {});
  const note = cb.note || (() => {});
  if (!signedCal || signedCal.length !== FF_CAL_LENGTH)
    throw new Error('fast flasher: the calibration is not 0x1D000 bytes');
  const target = ffCalSectorImage(signedCal);
  const slots = Math.ceil(FF_CAL_LENGTH / 0x1000);
  const U = FF_UNITS;
  const track = _ffTracker(
    cb.progress || (() => {}),
    U.QUERY + U.ERASE + slots * U.CHUNK + U.VERIFY + U.MARKS + U.RESET
  );
  stage('Comparing the calibration on the DME');
  const onChip = opts.compared
    ? -1
    : await client.sectorQuery(FF_CAL_SECTOR, FF_CAL_SECTOR_SIZE);
  if (onChip === ffWireBytes.crc32Mpeg2(target)) {
    note('The DME already holds exactly this calibration; nothing written');
    track.setTotal(U.QUERY + U.RESET);
    track.add(U.QUERY, 'Compared');
    if (reset) {
      stage('Restarting the DME');
      await client.reset();
    }
    track.add(U.RESET, 'Done');
    return { ok: true, skipped: true, sent: 0, chunks: 0 };
  }
  track.add(U.QUERY, 'Compared');
  stage('Erasing the calibration sector');
  await client.erase(FF_CAL_SECTOR);
  track.add(U.ERASE, 'Erased');
  stage('Writing the calibration');
  let sent = 0;
  let chunks = 0;
  const q = _ffExtQueue(client);
  for (let i = 0; i < slots; i++) {
    const at = i * 0x1000;
    const plain = signedCal.subarray(at, Math.min(FF_CAL_LENGTH, at + 0x1000));
    if (!plain.every((b) => b === 0xff)) {
      sent += await q.chunk(FF_CAL_SECTOR + at, plain);
      chunks++;
    }
    track.add(U.CHUNK, `Writing chunk ${i + 1} of ${slots}`);
  }
  await q.sync();
  stage('Verifying');
  await client.verify(
    FF_CAL_SECTOR,
    FF_CAL_LENGTH,
    ffWireBytes.crc32Mpeg2(signedCal)
  );
  track.add(U.VERIFY, 'Verified');
  if (cb.beforeMarks) await cb.beforeMarks();
  stage('Marking the calibration valid');
  await client.marks(0);
  track.add(U.MARKS, 'Marked valid');
  if (reset) {
    stage('Restarting the DME');
    await client.reset();
  }
  track.add(U.RESET, 'Done');
  note(
    `Fast flash: ${chunks} chunks, ${sent} bytes on the wire for ${FF_CAL_LENGTH} (${Math.round((sent * 100) / FF_CAL_LENGTH)}%)`
  );
  return { ok: true, skipped: false, sent, chunks };
}

/** Rough progress units per step. */
const FF_UNITS = {
  QUERY: 2,
  ERASE: 6,
  CHUNK: 1,
  VERIFY: 2,
  MARKS: 1,
  RESET: 1,
};

/**
 * Progress counter in units.
 * @param {(pct: number, what: string) => void} progress
 * @param {number} total - Units expected.
 */
function _ffTracker(progress, total) {
  let done = 0;
  return {
    setTotal(t) {
      total = t;
    },
    add(units, what) {
      done += units;
      progress(
        Math.min(100, Math.round((done * 100) / Math.max(1, total))),
        what
      );
    },
  };
}

/**
 * Whether the chip holds exactly `bytes` at `at`.
 * @param {FastFlashClient} client @param {number} at @param {Uint8Array} bytes
 * @returns {Promise<boolean>}
 */
async function _ffHolds(client, at, bytes) {
  return (
    (await client.sectorQuery(at >>> 0, bytes.length)) >>> 0 ===
    ffWireBytes.crc32Mpeg2(bytes) >>> 0
  );
}

/** @param {number} n @returns {Uint8Array} n erased bytes. */
function _ffBlank(n) {
  return new Uint8Array(n).fill(0xff);
}

/**
 * Index of the first chunk that differs from the target, found by CRC search.
 * @param {FastFlashClient} client
 * @param {number} base
 * @param {Uint8Array} data - Target span.
 * @param {number} chunk - Step size.
 * @returns {Promise<number>} Chunk count when all match.
 */
async function _ffFirstDiffering(client, base, data, chunk) {
  const n = Math.ceil(data.length / chunk);
  const same = (k) => _ffHolds(client, base, data.subarray(0, k * chunk));
  let done = 0;
  let miss = n + 1;
  for (let step = 1; done < n; step *= 2) {
    const k = Math.min(done + step, n);
    if (await same(k)) done = k;
    else {
      miss = k;
      break;
    }
  }
  if (done >= n) return n;
  while (miss - done > 1) {
    const mid = (done + miss) >> 1;
    if (await same(mid)) done = mid;
    else miss = mid;
  }
  return done;
}

/** Whether `have` can become `want` by programming alone (bits only clear). */
function _ffReachable(have, want) {
  return want.every((w, i) => !(w & ~have[i] & 0xff));
}

/**
 * Whether writing `data` at `base` can carry on at `at` without an erase.
 * @returns {Promise<boolean>}
 */
async function _ffCarriesOn(client, base, data, at, len) {
  const end = Math.min(at + len, data.length);
  const have = await client.read((base + at) >>> 0, end - at);
  if (!_ffReachable(have, data.subarray(at, end))) return false;
  return (
    end >= data.length ||
    _ffHolds(client, base + end, _ffBlank(data.length - end))
  );
}

/**
 * Plan one unit: 'complete', 'resume' from `from` without erase, or 'erase'.
 * @param {FastFlashClient} client
 * @param {number} base
 * @param {Uint8Array} data - Unit's write span.
 * @returns {Promise<{mode: 'complete'|'resume'|'erase', from: number}>}
 */
async function _ffPlanUnit(client, base, data) {
  const C = 0x1000;
  const crc = (b) => ffWireBytes.crc32Mpeg2(b) >>> 0;
  const n = Math.ceil(data.length / C);
  const erase = { mode: 'erase', from: 0 };
  const complete = { mode: 'complete', from: n };
  const tailAt = (n - 1) * C;
  const tail = data.subarray(tailAt);
  const tailHave = (await client.sectorQuery(base + tailAt, tail.length)) >>> 0;
  if (tailHave !== crc(_ffBlank(tail.length)))
    // Written tail: complete, or old content.
    return tailHave === crc(tail) && (await _ffHolds(client, base, data))
      ? complete
      : erase;
  const k = await _ffFirstDiffering(client, base, data, C);
  if (k >= n) return complete;
  return (await _ffCarriesOn(client, base, data, k * C, C))
    ? { mode: 'resume', from: k }
    : erase;
}

/**
 * Plan the MPC pagesets across blocks; `view(b)` is block b's target.
 * @returns {Promise<{mode: 'complete'|'resume'|'erase', from: number}>}
 */
async function _ffPlanSets(client, blocks, view, span) {
  const steps = Math.ceil(FF_MPC_BLOCK / span);
  const base = (b) => (FF_MPC_WINDOW | (b * FF_MPC_BLOCK)) >>> 0;
  const erase = { mode: 'erase', from: 0 };
  const ref = blocks[blocks.length - 1];
  const k = await _ffFirstDiffering(client, base(ref), view(ref), span);
  const at = k * span;
  for (const b of blocks) {
    const v = view(b);
    if (k >= steps) {
      if (!(await _ffHolds(client, base(b), v))) return erase;
    } else if (
      (at && !(await _ffHolds(client, base(b), v.subarray(0, at)))) ||
      !(await _ffCarriesOn(client, base(b), v, at, span))
    )
      return erase;
  }
  return { mode: k >= steps ? 'complete' : 'resume', from: k };
}

/**
 * External chunk sender, pipelined when the client allows.
 * @param {FastFlashClient} client
 * @param {boolean} [allow] - false: plain CHUNKs only.
 * @returns {{chunk: (off: number, plain: Uint8Array) => Promise<number>,
 *   sync: () => Promise<void>}}
 */
function _ffExtQueue(client, allow = true) {
  const on = !!(allow && client.pipelineExt && client.chunkQ);
  let pending = false;
  const told = (result) => {
    if (result === 4 || result === 7) throw new FastFlashNak(FF_SVC.CHUNK, 4);
  };
  return {
    async chunk(off, plain) {
      if (!on) return client.chunk(off, plain);
      const r = await client.chunkQ(off, plain);
      pending = true;
      told(r.prev);
      return r.sent;
    },
    async sync() {
      if (!on || !pending) return;
      pending = false;
      told(await client.sync());
    },
  };
}

/**
 * External program area as it should read after a program flash.
 * @param {Uint8Array} signedFull - Signed 1 MB external image.
 * @returns {Uint8Array} From FF_PROGRAM_START to the end.
 */
function ffProgramAreaImage(signedFull) {
  const area = new Uint8Array(0x100000 - FF_PROGRAM_START).fill(0xff);
  area.set(signedFull.subarray(FF_PROGRAM_START, FF_PROGRAM_END), 0);
  for (const [at, word] of FF_PROGRAM_MARKS)
    area.set(_ffU32(word), at - FF_PROGRAM_START);
  return area;
}

/** MPC address window on the wire; 14 blocks of 32 KB. */
const FF_MPC_WINDOW = 0x80000000;
const FF_MPC_BLOCK = 0x8000;
const FF_MPC_SIZE = 0x70000;

/**
 * Write units of a program push in send order: external sectors, then MPC
 * blocks top down. Keep block 0 (the reset word) last.
 * @param {Uint8Array} signedFull - Signed 1 MB external image.
 * @param {Uint8Array|null} mpc
 * @returns {Array<{name: string, addr: number, bytes: Uint8Array}>}
 */
function ffProgramUnits(signedFull, mpc) {
  const area = ffProgramAreaImage(signedFull);
  // Leave the valid marks blank; only MARKS writes them, last.
  const written = Uint8Array.from(area);
  for (const [at] of FF_PROGRAM_MARKS)
    written.fill(0xff, at - FF_PROGRAM_START, at - FF_PROGRAM_START + 4);
  const units = FF_PROGRAM_SECTORS.map(([start, size]) => {
    const from = start - FF_PROGRAM_START;
    return {
      name: `program sector ${_ffHex(start)}`,
      addr: start,
      bytes: area.subarray(from, from + size),
      write: written.subarray(from, from + size),
      holdsMarks: FF_PROGRAM_MARKS.some(
        ([at]) => at >= start && at < start + size
      ),
    };
  });
  if (mpc) {
    if (mpc.length !== FF_MPC_SIZE)
      throw new Error('fast flasher: the MPC image is not 448 KB');
    for (let at = FF_MPC_SIZE - FF_MPC_BLOCK; at >= 0; at -= FF_MPC_BLOCK)
      units.push({
        name: `MPC block ${at / FF_MPC_BLOCK}`,
        addr: (FF_MPC_WINDOW | at) >>> 0,
        bytes: mpc.subarray(at, at + FF_MPC_BLOCK),
        write: mpc.subarray(at, at + FF_MPC_BLOCK),
        holdsMarks: false,
      });
  }
  return units;
}

/**
 * Estimated push write time, s.
 * @param {number} baud
 * @param {Array<{addr: number, bytes: Uint8Array}>} sequential - Units written one by one.
 * @param {number} pagesets - Pagesets per set; 0 for none.
 * @returns {number}
 */
function _ffWriteSeconds(baud, sequential, pagesets) {
  const slow = FF_BAUD / baud;
  const extChunk = 0.06 + 0.29 * slow;
  const setChunk = 0.187 + 0.163 * slow;
  const unit = (u) =>
    u.addr >= FF_MPC_WINDOW
      ? 1 + 8 * 1.9
      : 2.5 + extChunk * Math.ceil(u.bytes.length / 0x1000);
  return (
    sequential.reduce((n, u) => n + unit(u), 0) +
    (pagesets
      ? 1 + (FF_MPC_BLOCK / FF_PAGE / pagesets) * (setChunk + 0.025 * pagesets)
      : 0)
  );
}

/**
 * Write MPC blocks as pipelined pagesets, optionally feeding external chunks
 * in between. Block 0's first page (the reset word) goes last, alone.
 * @param {FastFlashClient} client
 * @param {Uint8Array} mpc
 * @param {number[]} blocks - Ascending.
 * @param {number} pagesets - Pages per write.
 * @param {{from: number, pipeline: boolean, which: string, stage: Function,
 *   note: Function, track: {add: Function}, now?: () => number,
 *   cold?: boolean, onStaged?: () => Promise<void>,
 *   feed?: {next: () => ({addr: number, plain: Uint8Array}|null),
 *     done: (job: object, sent: number) => void, busy: () => void}|null}} io
 *   - `from`: resume point. `cold`: send the first write alone, then `onStaged`.
 * @returns {Promise<{sent: number, chunks: number}>}
 */
async function _ffWriteSets(client, mpc, blocks, pagesets, io) {
  const mask = blocks.reduce((m, b) => m | (1 << b), 0);
  const span = pagesets * FF_PAGE;
  const steps = Math.ceil(FF_MPC_BLOCK / span);
  const units = (bytes) => (FF_UNITS.CHUNK * bytes * blocks.length) / 0x1000;
  let sent = 0;
  let chunks = 0;
  io.stage(`Writing ${io.which}`);
  if (io.from)
    io.track.add(
      units(Math.min(io.from * span, FF_MPC_BLOCK)),
      'Already on the DME'
    );
  const now = io.now || Date.now;
  let answeredAt = 0; // last SETQ answer time
  let alone = false; // nothing sent since
  let pulsing = 0; // pagesets it started
  let pagesetMs = 0; // measured time per pageset
  let measured = 0; // sets since measuring
  let noted = false;
  const plainly = async (set) => {
    alone = false;
    sent += await client.chunkSet(mask, set.off, set.ps, set.plain);
    chunks++;
  };
  // Send the external chunks that fit while `ps` pagesets write.
  const under = async (t, setWire, ps, clean) => {
    // Two answers with nothing between them measure one write.
    if (alone && clean && pulsing) {
      pagesetMs = Math.min(
        (t - answeredAt) / pulsing,
        _ffPagesetMaxMs(blocks.length)
      );
      measured = 0;
    }
    answeredAt = t;
    alone = true;
    pulsing = ps;
    if (!io.feed || !pagesetMs || ++measured >= FF_PULSES_EVERY) return;
    if (client.interleaveOff) {
      if (!noted) {
        noted = true;
        io.note(
          `No more chunks under the pulses: ${client.interleaveOff}. The rest goes one request at a time.`
        );
      }
      return;
    }
    for (;;) {
      const job = io.feed.next();
      if (!job) return;
      const packed = client.codec.encode(job.plain);
      const wire = client._wireMs(packed.length + 24);
      const over =
        now() - t + wire + FF_UNDER_PULSES_MS + setWire - pagesetMs * ps;
      if (over > wire * FF_UNDER_PULSES_OVER) return;
      alone = false;
      try {
        // Erase timeout: the chunk may wait behind the chip.
        await client.chunk(job.addr, job.plain, {
          packed,
          minMs: FF_TIMEOUT.ERASE,
        });
      } catch (e) {
        if (!(e instanceof FastFlashNak) || e.reason !== FF_NAK_BUSY) {
          // Resume without interleaving.
          if (!client.interleaveOff)
            client.interleaveOff = `a chunk under the pulses failed (${e.message})`;
          throw e;
        }
        io.feed.busy();
        return;
      }
      io.feed.done(job, packed.length);
    }
  };
  // The flasher is deaf while loading its MPC driver: when cold, send the
  // first set alone, then io.onStaged queues the background erases.
  let staged = !io.cold;
  let inFlight = null; // set being written, for a resend
  // Handle the previous set's result; `next` is the one now writing.
  const told = async (svc, result, next) => {
    if (result === 7) throw new FastFlashNak(svc, 7);
    const failed = result !== 0 && result !== FF_RESULT_NONE && inFlight;
    inFlight = next;
    if (!failed) return false;
    io.note(
      `pageset at 0x${failed.off.toString(16)} did not take: sent again on its own`
    );
    await plainly(failed);
    return true;
  };
  for (let i = io.from; i < steps; i++) {
    const off = i * span;
    const ps = Math.min(pagesets, (FF_MPC_BLOCK - off) / FF_PAGE);
    const plain = new Uint8Array(ps * FF_PAGE * blocks.length).fill(0xff);
    let at = 0;
    for (let p = 0; p < ps; p++)
      for (const b of blocks) {
        const from = b * FF_MPC_BLOCK + off + p * FF_PAGE;
        if (from) plain.set(mpc.subarray(from, from + FF_PAGE), at);
        at += FF_PAGE;
      }
    const set = { off, ps, plain };
    const blank = plain.every((x) => x === 0xff);
    if (!blank && io.pipeline && staged) {
      const errors = client.lineErrors;
      const r = await client.chunkSetQ(mask, off, ps, plain);
      const answered = now();
      sent += r.sent;
      chunks++;
      // No interleaving after a resend.
      if (!(await told(FF_SVC.SETQ, r.prev, set)))
        await under(
          answered,
          client._wireMs ? client._wireMs(r.sent + 28) : 0,
          ps,
          client.lineErrors === errors
        );
    } else if (!blank) {
      await plainly(set);
      if (!staged) {
        staged = true;
        if (io.onStaged) await io.onStaged();
      }
    }
    io.track.add(
      units(ps * FF_PAGE),
      `Writing ${io.which}, pageset ${i + 1} of ${steps}`
    );
  }
  if (inFlight) await told(FF_SVC.SYNC, await client.sync(), null);
  const held = blocks.includes(0) ? mpc.subarray(0, FF_PAGE) : null;
  if (held && !held.every((x) => x === 0xff)) {
    io.stage('Writing MPC block 0, first page (the reset word), last');
    sent += await client.chunkSet(1, 0, 1, held);
    chunks++;
  }
  return { sent, chunks };
}

/**
 * Push the program: rewrite each differing unit, then write the valid marks.
 * - Without `opts.mpc`, first check the DME's MPC is the one `signedFull` was signed against.
 * - Write the marks last; they commit the flash.
 * @param {FastFlashClient} client
 * @param {Uint8Array} signedFull - Signed 1 MB external image.
 * @param {{stage?: Function, progress?: Function, note?: Function}} [cb]
 * @param {{mpc?: Uint8Array, pagesets?: boolean, block0InSets?: boolean,
 *   interleave?: boolean, clock?: () => number}} [opts]
 *   mpc: also write the MPC. pagesets: write blocks other than 0 as pagesets.
 *   block0InSets: include block 0 (reset word still last); only for a DME the
 *   bootloader can always reach. interleave: external chunks during MPC
 *   writes. clock: for tests.
 * @returns {Promise<{ok: true, skipped: boolean, sent: number,
 *   chunks: number, sectorsWritten: number, mpcBlocksWritten: number}>}
 */
async function ffPushProgram(client, signedFull, cb = {}, opts = {}) {
  const stage = cb.stage || (() => {});
  const note = cb.note || (() => {});
  if (!signedFull || signedFull.length !== 0x100000)
    throw new Error('fast flasher: the external image is not 1 MB');
  const units = ffProgramUnits(signedFull, opts.mpc || null);
  const U = FF_UNITS;
  const slotsOf = (size) => Math.ceil(size / 0x1000);
  // No VERIFY per unit: the flasher reads back every write.
  const work = (list) =>
    units.length * U.QUERY +
    list.reduce((n, u) => n + U.ERASE + slotsOf(u.bytes.length) * U.CHUNK, 0) +
    U.MARKS +
    U.RESET;
  const track = _ffTracker(cb.progress || (() => {}), work(units));

  const todo = [];
  // opts.cal: a signed calibration to write in this push too.
  let calUnit = null;
  if (opts.cal) {
    if (opts.cal.length !== FF_CAL_LENGTH)
      throw new Error('fast flasher: the calibration is not 0x1D000 bytes');
    const target = ffCalSectorImage(opts.cal);
    stage('Comparing the calibration');
    const have = await client.sectorQuery(FF_CAL_SECTOR, FF_CAL_SECTOR_SIZE);
    if (have !== ffWireBytes.crc32Mpeg2(target))
      calUnit = {
        name: 'the calibration',
        addr: FF_CAL_SECTOR,
        bytes: target,
        write: opts.cal,
        cal: true,
      };
    else note('The DME already holds exactly this calibration');
  }
  for (const [i, u] of units.entries()) {
    stage(`Comparing ${u.name} (${i + 1} of ${units.length})`);
    const have = await client.sectorQuery(u.addr, u.bytes.length);
    if (have !== ffWireBytes.crc32Mpeg2(u.bytes)) todo.push(u);
    track.add(U.QUERY, `Compared ${u.name}`);
  }
  if (!todo.length && calUnit) {
    // Program matches: write the calibration alone.
    await ffPushCal(client, opts.cal, cb, { reset: false, compared: true });
    calUnit = null;
  }
  if (!todo.length) {
    note('The DME already holds exactly this program; nothing written');
    track.setTotal(units.length * U.QUERY + U.RESET);
    stage('Restarting the DME');
    await client.reset();
    track.add(U.RESET, 'Done');
    return {
      ok: true,
      skipped: true,
      sent: 0,
      chunks: 0,
      sectorsWritten: 0,
      mpcBlocksWritten: 0,
    };
  }
  note(
    `${todo.length} of ${units.length} units differ: ${todo.map((u) => u.name).join(', ')}`
  );
  // Erase the marks' sector first and write it last; never write the marks early.
  const marksUnit = units.find((u) => u.holdsMarks);
  if (marksUnit && !todo.includes(marksUnit)) todo.push(marksUnit);
  track.setTotal(work(todo));
  const order = todo.filter((u) => u !== marksUnit);
  let sent = 0;
  let chunks = 0;
  // MPC blocks other than 0 go as pagesets; block 0 goes last alone unless
  // block0InSets, which still holds its first page back.
  const blockOf = (u) => (u.addr - FF_MPC_WINDOW) / FF_MPC_BLOCK;
  const block0InSets = !!(opts.pagesets && opts.mpc && opts.block0InSets);
  const parallel =
    opts.pagesets && opts.mpc
      ? order.filter(
          (u) => u.addr >= FF_MPC_WINDOW && (block0InSets || blockOf(u) !== 0)
        )
      : [];
  const sequential = order.filter((u) => !parallel.includes(u));
  const pagesets = parallel.length
    ? Math.max(1, Math.min(64, Math.floor(4096 / (FF_PAGE * parallel.length))))
    : 0;
  const baud = client.baud || FF_BAUD;
  note(
    `Estimated write time ~${Math.round(_ffWriteSeconds(baud, sequential, pagesets))} s at ${baud} baud (the car's measured rates${parallel.length ? `; ${parallel.length} MPC blocks as pagesets` : ''})`
  );
  // Per-unit plan from what the chip holds, so a rerun carries on.
  const plans = new Map();
  const planOf = async (u) => {
    if (plans.has(u)) return plans.get(u);
    const p = await _ffPlanUnit(client, u.addr, u.write);
    plans.set(u, p);
    if (p.mode !== 'erase')
      note(
        p.mode === 'complete'
          ? `${u.name}: already written (the DME holds it); nothing to send`
          : `${u.name}: resumes at chunk ${p.from + 1} of ${slotsOf(u.write.length)} (the DME holds the rest of it); no erase`
      );
    return p;
  };
  const eraseIfPlanned = async (u, what) => {
    if ((await planOf(u)).mode !== 'erase') {
      track.add(U.ERASE, `${what}: no erase needed`);
      return false;
    }
    stage(`Erasing ${what}`);
    await client.erase(u.addr);
    track.add(U.ERASE, `Erased ${what}`);
    return true;
  };
  const writeUnit = async (u, which) => {
    stage(`Writing ${which}`);
    const slots = slotsOf(u.write.length);
    const plan = await planOf(u);
    const held = plan.mode === 'erase' ? 0 : plan.from;
    if (held) track.add(U.CHUNK * Math.min(held, slots), `Already on the DME`);
    // Skip chunks already sent during the MPC writes.
    const from = Math.max(held, fed.get(u) || 0);
    const q = _ffExtQueue(client, u.addr < FF_MPC_WINDOW);
    for (let i = from; i < slots; i++) {
      const plain = u.write.subarray(i * 0x1000, (i + 1) * 0x1000);
      if (!plain.every((b) => b === 0xff)) {
        sent += await q.chunk((u.addr + i * 0x1000) >>> 0, plain);
        chunks++;
      }
      track.add(U.CHUNK, `Writing ${which}, chunk ${i + 1} of ${slots}`);
    }
    await q.sync();
  };
  const total = todo.length;
  /** Chunks per external unit already written during the MPC writes. */
  const fed = new Map();
  const now = opts.clock || Date.now;
  // Background erase: marks sector alone first, MPC erase next (its driver
  // can't load while the chip erases), other sectors queued during the MPC phase.
  const background =
    !!opts.backgroundErase && parallel.length > 0 && !!client.eraseQueue;
  const calBehind = !!calUnit && background;
  const closeCal = async () => {
    stage('Verifying the calibration');
    await client.verify(
      FF_CAL_SECTOR,
      FF_CAL_LENGTH,
      ffWireBytes.crc32Mpeg2(opts.cal)
    );
    stage('Marking the calibration valid');
    await client.marks(0);
  };
  if (calUnit && !calBehind) {
    await eraseIfPlanned(calUnit, 'the calibration sector');
    await writeUnit(calUnit, calUnit.name);
    await closeCal();
    calUnit = null;
  }
  if (marksUnit) {
    await eraseIfPlanned(
      marksUnit,
      `${marksUnit.name} first: the program's valid marks go until the end`
    );
  }
  let n = 0;
  const deferred = background
    ? sequential.filter((u) => u.addr < FF_MPC_WINDOW)
    : [];
  if (calBehind) deferred.unshift(calUnit);
  for (const u of sequential) {
    if (parallel.length && u.addr >= FF_MPC_WINDOW && blockOf(u) === 0) break;
    if (deferred.includes(u)) continue;
    n++;
    const which = `${u.name} (${n} of ${total})`;
    await eraseIfPlanned(u, which);
    await writeUnit(u, which);
  }
  if (parallel.length) {
    const blocks = parallel.map(blockOf).sort((a, b) => a - b);
    const which = `MPC blocks ${blocks.join(', ')} (${n + 1}-${n + blocks.length} of ${total}, as pagesets)`;
    const span = pagesets * FF_PAGE;
    const steps = Math.ceil(FF_MPC_BLOCK / span);
    // Block 0's first page is written last, alone.
    const view = (b) => {
      const v = opts.mpc.subarray(b * FF_MPC_BLOCK, (b + 1) * FF_MPC_BLOCK);
      if (b !== 0) return v;
      const c = Uint8Array.from(v);
      c.fill(0xff, 0, FF_PAGE);
      return c;
    };
    const setPlan = await _ffPlanSets(client, blocks, view, span);
    if (setPlan.mode === 'erase') {
      stage(`Erasing ${which}`);
      await client.eraseBlocks(blocks.reduce((m, b) => m | (1 << b), 0));
    } else
      note(
        setPlan.mode === 'complete'
          ? `${which}: every pageset already on the DME; no erase`
          : `${which}: resumes at pageset ${setPlan.from + 1} of ${steps} (the DME holds the ones before); no erase`
      );
    track.add(U.ERASE * blocks.length, `Erased ${which}`);
    const toQueue = [];
    for (const u of deferred)
      if ((await planOf(u)).mode === 'erase') toQueue.push(u);
    // Interleave external chunks once the chip has finished erasing.
    const pipeline = !!opts.pipeline && !!client.chunkSetQ;
    let idleAt = 0;
    let queued = false;
    const queueErases = async (say) => {
      queued = true;
      if (!toQueue.length) return;
      say(`Erasing ${toQueue.map((u) => u.name).join(', ')} in the background`);
      for (let i = 0; i < toQueue.length; i += 8)
        await client.eraseQueue(toQueue.slice(i, i + 8).map((u) => u.addr));
      idleAt =
        now() + toQueue.reduce((ms, u) => ms + _ffEraseMs(u.bytes.length), 0);
    };
    // Without an MPC erase the driver may not be loaded yet.
    const cold = setPlan.mode !== 'erase';
    if (!cold) await queueErases(stage);
    let under = 0;
    const feed = pipeline &&
      opts.interleave && {
        next() {
          if (now() < idleAt) return null;
          for (const u of [...deferred, ...(marksUnit ? [marksUnit] : [])]) {
            const plan = plans.get(u);
            if (!plan || plan.mode === 'complete') continue;
            const slots = slotsOf(u.write.length);
            let i = fed.has(u)
              ? fed.get(u)
              : plan.mode === 'erase'
                ? 0
                : plan.from;
            for (; i < slots; i++) {
              const plain = u.write.subarray(i * 0x1000, (i + 1) * 0x1000);
              if (!plain.every((b) => b === 0xff))
                return { u, i, addr: (u.addr + i * 0x1000) >>> 0, plain };
              fed.set(u, i + 1); // blank: nothing to send
              track.add(
                U.CHUNK,
                `Writing ${u.name}, chunk ${i + 1} of ${slots}`
              );
            }
            fed.set(u, slots);
          }
          return null;
        },
        done(job, size) {
          fed.set(job.u, job.i + 1);
          sent += size;
          chunks++;
          under++;
          track.add(
            U.CHUNK,
            `Writing ${job.u.name}, chunk ${job.i + 1} of ${slotsOf(job.u.write.length)} (under the MPC's pulses)`
          );
        },
        busy() {
          idleAt = now() + FF_BUSY_RETRY_MS;
        },
      };
    const wrote = await _ffWriteSets(client, opts.mpc, blocks, pagesets, {
      from: setPlan.from,
      pipeline,
      which,
      stage,
      note,
      track,
      now,
      feed: feed || null,
      cold,
      onStaged: () => queueErases(note),
    });
    if (!queued) await queueErases(stage);
    sent += wrote.sent;
    chunks += wrote.chunks;
    if (under)
      note(`${under} external chunks were written under the MPC's pulses`);
    n += blocks.length;
    for (const u of sequential) {
      if (!(u.addr >= FF_MPC_WINDOW && blockOf(u) === 0)) continue;
      n++;
      const last = `${u.name} (${n} of ${total})`;
      await eraseIfPlanned(u, last);
      await writeUnit(u, last);
    }
  }
  // External units erased in the background.
  for (const u of deferred) {
    if (u.cal) {
      await writeUnit(u, u.name);
      await closeCal();
      continue;
    }
    n++;
    const which = `${u.name} (${n} of ${total})`;
    track.add(U.ERASE, `Erased ${which} (in the background)`);
    await writeUnit(u, which);
  }
  if (cb.beforeMarks) await cb.beforeMarks();
  if (marksUnit)
    await writeUnit(
      marksUnit,
      `${marksUnit.name} (${total} of ${total}, last)`
    );
  // Never mark a program valid unless every written unit reads back whole.
  stage('Checking what was written');
  for (const u of todo)
    if (!(await _ffHolds(client, u.addr, u.write)))
      throw new Error(
        `fast flasher: ${u.name} does not read back as written. Keep the ignition on and run the flash again.`
      );
  stage('Marking the program valid');
  await client.marks(1);
  track.add(U.MARKS, 'Marked valid');
  stage('Restarting the DME');
  await client.reset();
  track.add(U.RESET, 'Done');
  const mpcBlocksWritten = todo.filter((u) => u.addr >= FF_MPC_WINDOW).length;
  note(
    `Fast flash (program): ${todo.length - mpcBlocksWritten} external sectors, ${mpcBlocksWritten} MPC blocks, ${chunks} chunks, ${sent} bytes on the wire`
  );
  return {
    ok: true,
    skipped: false,
    sent,
    chunks,
    sectorsWritten: todo.length - mpcBlocksWritten,
    mpcBlocksWritten,
  };
}

/**
 * Link over the browser's serial cable (needs break support).
 * @param {object} bus - webBus.
 * @param {{onStep?: (what: string) => void}} [opts] - onStep names each entry step.
 * @returns {{enter: () => Promise<Uint8Array>,
 *   exchange: (frame: Uint8Array, timeoutMs: number) => Promise<Uint8Array>,
 *   leave: () => Promise<void>}}
 */
function ffWebLink(bus, opts = {}) {
  const step = opts.onStep || (() => {});
  if (!bus || !bus.port || !bus.port.setSignals || !bus.readSome)
    throw new Error(
      'Fast flash needs a cable with a break line (Web Serial or a gateway)'
    );
  let rx = [];
  // Reply padding size and when the last padding clears.
  let pad = 0;
  let padKnown = false;
  let quietAt = 0;
  // Pause per reply byte until HELLO shows v6+.
  let drainMs = bus.port.device === 'ms45-emu' ? 0 : FF_ECHO_DRAIN_MS;
  const learn = (hello) => {
    if (hello && hello.data && hello.data[6] >= FF_ECHO_AS_SENT_VERSION)
      drainMs = 0;
    // Assume padding from an earlier session until timing is set.
    if (!padKnown && hello && hello.data && hello.data[6] >= FF_V26)
      pad = FF_REPLY_PAD;
    if (hello && bus.config && bus.config.baudRate)
      ffLastHeardRate = bus.config.baudRate;
  };
  // Bytes heard since the last reopen, for error messages.
  let heard = [];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const heardText = () =>
    heard.length
      ? `${heard.length} byte(s) heard: ${heard
          .slice(0, 32)
          .map((b) => b.toString(16).padStart(2, '0'))
          .join(' ')}${heard.length > 32 ? ' …' : ''}`
      : 'nothing heard';
  const scale = bus.port.device === 'ms45-emu' ? FF_EMULATOR_SCALE : 1;
  // Set by a read error that only reopening the port clears.
  let deaf = false;
  /** Reopen the port at a rate, 8E1, clearing buffers. */
  const reopen = async (baudRate) => {
    await bus.reopen({ baudRate, dataBits: 8, stopBits: 1, parity: 'even' });
    rx = [];
    heard = [];
    deaf = false;
  };
  const isHello = (f) => !!f && f.svc === FF_HELLO_ACK;
  /** bus.readSome, noting an error that leaves the port deaf. */
  const readSome = async (deadline) => {
    try {
      return await bus.readSome(deadline);
    } catch (e) {
      if (e && FF_DEAF_ERRORS.has(e.name)) deaf = true;
      throw e;
    }
  };

  /** Read one whole frame after the echo; firstByteMs fails a reply that hasn't started. */
  async function readFrame(timeoutMs, echo, firstByteMs = 0) {
    const deadline = Date.now() + timeoutMs * scale;
    let replyBy = !echo && firstByteMs ? Date.now() + firstByteMs * scale : 0;
    for (;;) {
      if (echo) {
        // Drop anything before the echo.
        const at = _ffFind(rx, echo);
        if (at >= 0) {
          rx = rx.slice(at + echo.length);
          echo = null;
          if (firstByteMs) replyBy = Date.now() + firstByteMs * scale;
        }
      }
      if (!echo && replyBy && !rx.length && Date.now() >= replyBy)
        throw new Error(
          'fast flasher: the DME did not answer (nothing after the echo)'
        );
      if (!echo) {
        const f = ffParse(rx);
        if (f) {
          const bytes = rx.slice(0, f.used);
          rx = rx.slice(f.used);
          return Uint8Array.from(bytes);
        }
      }
      if (Date.now() >= deadline)
        throw new Error(
          echo
            ? 'fast flasher: no echo from the cable'
            : `fast flasher: the DME did not answer (${
                rx.length
                  ? `after the echo, ${rx.length} byte(s)${_ffFrameTotal(rx) ? ` of ${_ffFrameTotal(rx)}` : ''}: ${rx
                      .slice(0, 32)
                      .map((b) => b.toString(16).padStart(2, '0'))
                      .join(' ')}`
                  : 'nothing after the echo'
              })`
        );
      const { value, done } = await readSome(
        !echo && replyBy && !rx.length ? Math.min(deadline, replyBy) : deadline
      );
      if (done) throw new Error('fast flasher: the port closed');
      if (value && value.length) {
        rx.push(...value);
        if (heard.length < 256) heard.push(...value);
      }
    }
  }

  /** Ask for HELLO up to `asks` times. */
  async function askHello(
    self,
    asks = FF_HELLO_ASKS,
    timeoutMs = FF_TIMEOUT.HELLO
  ) {
    let last = null;
    for (let i = 1; i <= asks; i++) {
      step(`Asking the flasher for its HELLO${i > 1 ? ` (try ${i})` : ''}`);
      try {
        const hello = ffParse(
          await self.exchange(ffFrame(FF_SVC.HELLO, []), timeoutMs)
        );
        if (isHello(hello)) return hello;
        // A late answer from a cut session: the flasher is alive, ask again.
        last = new Error(
          `fast flasher: an answer that was not a HELLO (service ${hello ? hello.svc.toString(16) : '?'})`
        );
        if (i === asks) asks++;
      } catch (e) {
        last = e;
      }
      rx = [];
      if (i < asks) await sleep(FF_HELLO_GAP_MS);
    }
    throw new Error(`${last ? last.message : 'no HELLO'} (${heardText()})`);
  }

  /**
   * Hold the K line low until `until` settles, checking it really went low.
   * @param {Promise<unknown>} until
   * @returns {Promise<{low: boolean, text: string}>}
   */
  async function holdLow(until) {
    // Break first on its own: the DME's listening window is too short for two USB calls.
    await bus.port.setSignals({ break: true });
    await bus.port.setSignals({ dataTerminalReady: true });
    let over = false;
    const settled = until.then(
      () => (over = true),
      () => (over = true)
    );
    let bytes = 0;
    let zeros = 0;
    let error = null;
    while (!over && !error) {
      try {
        const { value, done } = await readSome(Date.now() + 50);
        if (done) break;
        if (value && value.length) {
          bytes += value.length;
          zeros += value.filter((b) => b === 0).length;
        }
      } catch (e) {
        // Reader gone until reopen; keep holding.
        error = (e && (e.name || e.message)) || 'read error';
      }
    }
    await settled;
    await until;
    const low = error === 'BreakError' || zeros > 0;
    const text = error
      ? `the cable reported ${error}${bytes ? ` after ${bytes} byte(s)` : ''}`
      : bytes
        ? `${bytes} byte(s) heard, ${zeros} of them zero`
        : 'nothing heard';
    return { low, text };
  }

  return {
    /**
     * Hold the line low across the DME's reboot and take the flasher's HELLO.
     * @param {{holdUntil?: Promise<unknown>,
     *   onLine?: (line: {low: boolean, text: string}) => void}} [opts] -
     *   holdUntil: hold while the ignition is cycled.
     * @returns {Promise<Uint8Array>} The stamp.
     */
    async enter(opts = {}) {
      step('Holding the K-line low across the reboot');
      const line = await holdLow(opts.holdUntil || sleep(FF_BREAK_MS));
      if (opts.onLine) opts.onLine(line);
      step('Switching the cable to 115200');
      // Switch while the break is held: the flasher answers right after release.
      await reopen(FF_BAUD);
      await bus.port.setSignals({ break: false, dataTerminalReady: false });
      step('Waiting for the flasher to answer');
      let hello;
      try {
        const unprompted = await readFrame(FF_TIMEOUT.HELLO, null);
        hello = ffParse(unprompted);
        learn(hello);
        await sleep(unprompted.length * drainMs);
      } catch (e) {
        rx = [];
        hello = await askHello(this);
      }
      learn(hello);
      if (!isHello(hello))
        throw new Error(`fast flasher: no HELLO from the DME (${heardText()})`);
      return hello.data;
    },
    /**
     * Reconnect to a flasher still running from a cut session.
     * @returns {Promise<Uint8Array>} The stamp.
     */
    async resume(opts = {}) {
      // Quick pass over likely rates, then a patient pass unless opts.quick.
      let last = null;
      const likely = [
        ...new Set([
          ...(ffLastHeardRate ? [ffLastHeardRate] : []),
          ...FF_FAST_LINES.map(([r]) => r),
          FF_BAUD,
          ...FF_RESUME_RATES,
        ]),
      ];
      const passes = opts.quick
        ? [[1, FF_HELLO_QUICK_MS]]
        : [
            [1, FF_HELLO_QUICK_MS],
            [FF_HELLO_ASKS, FF_TIMEOUT.HELLO],
          ];
      for (const [asks, timeoutMs] of passes) {
        for (const rate of likely) {
          await reopen(rate);
          try {
            const hello = await askHello(this, asks, timeoutMs);
            learn(hello);
            step(`The flasher answered at ${rate} baud`);
            return hello.data;
          } catch (e) {
            last = e;
          }
        }
      }
      throw last || new Error('fast flasher: no HELLO at any rate');
    },
    /**
     * Upload the flasher body to the waiting receiver and take its HELLO.
     * @param {Uint8Array} frame
     * @param {{within?: number}} [opts] - within: total time limit, ms.
     * @returns {Promise<Uint8Array>} The stamp.
     * @throws {Error} With `timedOut` set when `within` ran out.
     */
    async upload(frame, opts = {}) {
      const stopAt = opts.within ? Date.now() + opts.within : Infinity;
      const left = () => stopAt - Date.now();
      const outOfTime = () =>
        Object.assign(
          new Error(
            `fast flasher: no HELLO within ${Math.round(opts.within / 1000)} s of the upload`
          ),
          { timedOut: true }
        );
      // Cap a wait to the time left.
      const capped = (ms) => Math.max(1, Math.min(ms, left() / scale));
      const answered = (hello) => {
        learn(hello);
        step(`The flasher answered at ${FF_BAUD} baud`);
        return hello.data;
      };
      await reopen(FF_BAUD);
      let last = null;
      for (let attempt = 1; attempt <= 2; attempt++) {
        if (left() <= 0) throw outOfTime();
        rx = [];
        heard = [];
        step(`Uploading the fast flasher${attempt > 1 ? ' (try 2)' : ''}`);
        await bus.writer.write(frame);
        const txMs = Math.ceil((frame.length * 11 * 1000) / FF_BAUD);
        const deadline = Math.min(Date.now() + (txMs + 1500) * scale, stopAt);
        // Take the HELLO as soon as it appears; the cable can drop echo bytes.
        let got = 0;
        let hello = null;
        while (!hello && Date.now() < deadline) {
          const { value, done } = await readSome(deadline);
          if (done) throw new Error('fast flasher: the port closed');
          if (value && value.length) {
            got += value.length;
            rx.push(...value);
          }
          hello = _ffHelloInTail(rx);
          if (!hello && got >= frame.length && rx.length > frame.length + 64)
            break;
        }
        if (hello) {
          rx = [];
          return answered(hello);
        }
        rx = got >= frame.length ? rx.slice(frame.length) : [];
        if (left() <= 0) throw outOfTime();
        try {
          hello = ffParse(await readFrame(capped(FF_TIMEOUT.HELLO), null));
          if (isHello(hello)) return answered(hello);
        } catch {
          // reported by the asked-for HELLO below
        }
        // Ask for a HELLO before sending the frame again.
        rx = [];
        if (left() <= 0) throw outOfTime();
        try {
          return answered(
            await askHello(this, FF_HELLO_ASKS, capped(FF_TIMEOUT.HELLO))
          );
        } catch (e) {
          last = e;
        }
      }
      if (left() <= 0) throw outOfTime();
      throw last || new Error('fast flasher: no HELLO after the upload');
    },
    /**
     * Reopen at another rate and ask for HELLO there.
     * @param {number} baudRate
     * @param {{settle?: number, patience?: number}} [opts] - settle: wait
     *   first; patience: keep asking this long.
     * @returns {Promise<Uint8Array>} The stamp.
     */
    async rebaud(baudRate, opts = {}) {
      await reopen(baudRate);
      if (opts.settle) await sleep(opts.settle);
      const deadline = Date.now() + (opts.patience || 0);
      for (;;) {
        try {
          const hello = await askHello(this);
          learn(hello);
          return hello.data;
        } catch (e) {
          if (Date.now() >= deadline) throw e;
          rx = [];
          heard = [];
          await sleep(500);
        }
      }
    },
    async exchange(frame, timeoutMs, opts = {}) {
      // Keep DTR low; toggling it per write loses replies.
      const wait = quietAt - Date.now();
      if (wait > 0) await sleep(wait);
      if (deaf) {
        // Same rate; what was heard stays for the error text.
        await bus.reopen({ ...bus.config });
        rx = [];
        deaf = false;
      }
      await bus.writer.write(frame);
      const reply = await readFrame(
        timeoutMs,
        Array.from(frame),
        opts.firstByteMs || 0
      );
      if (drainMs) await sleep(reply.length * drainMs);
      if (pad) {
        const filler = (pad - (reply.length % pad)) % pad;
        const rate = (bus.config && bus.config.baudRate) || FF_BAUD;
        if (filler)
          quietAt = Date.now() + Math.ceil((filler * 11 * 1000) / rate) + 1;
      }
      return reply;
    },
    /** Send a frame several times at `rate` without reading replies. */
    async sendBlind(rate, frame, copies = 3, gapMs = 200) {
      await reopen(rate);
      for (let i = 0; i < copies; i++) {
        rx = [];
        await bus.writer.write(frame);
        await sleep(gapMs);
      }
      rx = [];
    },
    /** Drain the line until it has been quiet, at most `maxMs`. */
    async settle(maxMs) {
      const quiet = FF_SETTLE_QUIET_MS * scale;
      const until = Date.now() + Math.max(quiet, maxMs * scale);
      let since = Date.now();
      while (Date.now() < until && Date.now() - since < quiet) {
        let r;
        try {
          r = await readSome(Math.min(until, since + quiet));
        } catch (e) {
          since = Date.now();
          await sleep(5);
          continue;
        }
        if (r.done) break;
        if (r.value && r.value.length) {
          since = Date.now();
          if (heard.length < 256) heard.push(...r.value);
        }
      }
      rx = [];
      quietAt = 0;
    },
    /** Set the reply padding size (0: none). */
    setPad(size) {
      pad = size | 0;
      padKnown = true;
    },
    /** Hand the cable back to the job runner. */
    async leave() {
      rx = [];
      if (bus._resetWireState) bus._resetWireState();
      bus.config = null;
    },
  };
}

/**
 * Total length of the frame at the head of `rx`, or 0 while unknown.
 * @param {number[]} rx @returns {number}
 */
function _ffFrameTotal(rx) {
  if (!rx.length) return 0;
  if (rx[0]) return 1 + rx[0];
  return rx.length >= 3 ? 3 + ((rx[1] << 8) | rx[2]) : 0;
}

/** @param {number[]} hay @param {number[]} needle @returns {number} */
function _ffFind(hay, needle) {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let k = 0; k < needle.length; k++)
      if (hay[i + k] !== needle[k]) continue outer;
    return i;
  }
  return -1;
}

const fastFlashWire = {
  SVC: FF_SVC,
  AIF: FF_AIF,
  MARK: FF_MARK,
  BAUD: FF_BAUD,
  CAL_SECTOR: FF_CAL_SECTOR,
  CAL_LENGTH: FF_CAL_LENGTH,
  crc32: ffWireBytes.crc32Mpeg2,
  frame: ffFrame,
  parse: ffParse,
  Client: FastFlashClient,
  Nak: FastFlashNak,
  calSectorImage: ffCalSectorImage,
  programAreaImage: ffProgramAreaImage,
  pushCal: ffPushCal,
  programUnits: ffProgramUnits,
  MPC_WINDOW: FF_MPC_WINDOW,
  pushProgram: ffPushProgram,
  readArea: ffReadArea,
  readImage: ffReadImage,
  READ_MAX: FF_READ_MAX,
  READ_MAX_WIDE: FF_READ_MAX_WIDE,
  READ_WIDE_VERSION: FF_READ_WIDE_VERSION,
  V26: FF_V26,
  INTERLEAVE_VERSION: FF_INTERLEAVE_VERSION,
  PROBATION_VERSION: FF_PROBATION_VERSION,
  REPLY_GAP_PASSES: FF_REPLY_GAP_PASSES,
  REPLY_PAD: FF_REPLY_PAD,
  RESULT_NONE: FF_RESULT_NONE,
  fasterLine: ffFasterLine,
  fasterLineAllowed: ffFasterLineAllowed,
  CONFIRM_VERSION: FF_CONFIRM_VERSION,
  FAST_LINES: FF_FAST_LINES,
  webLink: ffWebLink,
  rewriteOpen: ffRewriteOpen,
  rewriteBegin: ffRewriteBegin,
  rewriteEnd: ffRewriteEnd,
  rewriteState: ffRewriteState,
};

if (typeof window !== 'undefined') {
  window.fastFlashWire = fastFlashWire;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { fastFlashWire };
}
