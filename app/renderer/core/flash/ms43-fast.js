/**
 * @file MS43 fast flasher, app side: each session uploads a loader into the
 * DME's internal RAM and the flasher into its external RAM, then reads,
 * erases and writes flash through them at 125000 baud. Nothing is installed.
 * The DME side is built by ms43-emu tools/ffbody.py.
 *
 * - Send the unlock bytes only when the DME's first unlock reply is a known boot block.
 * - Never erase or write below 0x10000 (the boot block), except the ISN sector through writeIsnSector.
 * - A write keeps the program and calibration end marks, or the DME will not start.
 * - Never restart the DME while an ISN sector rewrite is open: the sector holds boot code.
 */
/* exported ms43Fast */

const M43_ADDR = 0x12;
const M43_BAUD = 9600;
/** Baud generator value for 125000 baud (24 MHz / (32 * 6)). */
const M43_FAST_BG = 5;
const M43_FAST_BAUD = 125000;

const M43_BOOT_END = 0x10000;
const M43_PROGRAM = 0x10000;
const M43_PROGRAM_LEN = 0x60000;
const M43_CAL = 0x70000;
const M43_CAL_LEN = 0x10000;
const M43_FLASH_LEN = 0x80000;
const M43_SECTOR = 0x10000;
/** The boot block's first sector, which holds the ISN. */
const M43_ISN_SECTOR_LEN = 0x4000;
/** Bytes a rewrite of the ISN sector may change: the immobilizer data. */
const M43_ISN_AREA = [0x3ed4, 0x3f20];
/** Words at 0x0, 0x4, 0x8 and 0xC of a good boot block start with 0xFA. */
const M43_BOOT_JUMPS = [0x0, 0x4, 0x8, 0xc];
const M43_PROGRAM_MARK = 0x6fff0;
const M43_CAL_MARK = 0x7fff0;
const M43_MARKS = {
  [M43_PROGRAM_MARK]: [0x90, 0x48, 0x24, 0x42],
  [M43_CAL_MARK]: [0x42, 0x24, 0x48, 0x90],
};

const M43_READ_CHUNK = 2048;
const M43_WRITE_CHUNK = 240;
const M43_VERIFY_CHUNK = 0x8000;
/** Largest internal-RAM write per frame. */
const M43_IRAM_FRAME = 0x76;
const M43_IRAM_BLOCK = 0xf980;
/** Per-DME token bytes in the boot block (readable with job 06). */
const M43_TOKEN_AT = 0x3fe8;
const M43_TOKEN_LEN = 6;
const M43_HELLO = [0x34, 0x33, 0x51, 0x46]; // '43QF'

/** Boot blocks whose unlock bytes are known: first unlock reply -> unlock bytes. */
const M43_KNOWN_BOOT = [
  { reply: [0xb4, 0x77, 0x4d, 0xc0], unlock: [0x54, 0x23, 0x7d, 0xb2] },
];

/** The unlock opens about 9 s after the DME's last reset. */
const M43_GATE_MS = 10000;
/** When this page last reset the DME, ms. */
let m43LastReset = 0;

// ---- open ISN sector rewrite ----
// - Keep the image from the erase until verify passes, and rewrite only from it.
const M43_REWRITE_KEY = 'bmweb-ms43-isn-rewrite-open';
const M43_REWRITE_TRIES = 3;
/** undefined until loaded from storage; null when none is open. */
let m43Rewrite;

/** The sector image of the open rewrite, or null. @returns {Uint8Array|null} */
function m43RewriteOpen() {
  if (m43Rewrite !== undefined) return m43Rewrite;
  m43Rewrite = null;
  try {
    const raw = atob(localStorage.getItem(M43_REWRITE_KEY) || '');
    if (raw.length === M43_ISN_SECTOR_LEN)
      m43Rewrite = Uint8Array.from(raw, (c) => c.charCodeAt(0));
  } catch (e) {
    // no storage or bad record
  }
  return m43Rewrite;
}

/** Record the sector as it will be written; call right before its erase. */
function m43RewriteBegin(data) {
  m43Rewrite = Uint8Array.from(data);
  try {
    localStorage.setItem(
      M43_REWRITE_KEY,
      btoa(Array.from(data, (b) => String.fromCharCode(b)).join(''))
    );
  } catch (e) {
    // storage unavailable: kept in memory only
  }
}

/** Close the open rewrite record. */
function m43RewriteEnd() {
  m43Rewrite = null;
  try {
    localStorage.removeItem(M43_REWRITE_KEY);
  } catch (e) {
    // nothing was stored
  }
}

const M43_NAK = {
  1: 'that area may not be written',
  2: 'the data checksum did not match',
  3: 'the frame checksum did not match',
  4: 'the flash chip did not finish in time',
  5: 'unknown service',
};

const M43_SVC = {
  HELLO: 0x00,
  READ: 0x01,
  ERASE: 0x02,
  WRITE: 0x03,
  SET_BAUD: 0x04,
  RESET: 0x05,
  VERIFY: 0x06,
};

/**
 * Sum of little-endian words, as the flasher folds WRITE and VERIFY data.
 * @param {ArrayLike<number>} data - even length
 * @returns {number}
 */
function m43Sum16(data) {
  let s = 0;
  for (let i = 0; i + 1 < data.length; i += 2)
    s = (s + data[i] + (data[i + 1] << 8)) & 0xffff;
  return s;
}

/**
 * A DS2 request: address, whole length, payload, xor.
 * @param {ArrayLike<number>} payload
 * @returns {Uint8Array}
 */
function m43Frame(payload) {
  const out = new Uint8Array(payload.length + 3);
  out[0] = M43_ADDR;
  out[1] = payload.length + 3;
  out.set(payload, 2);
  let x = 0;
  for (let i = 0; i < out.length - 1; i++) x ^= out[i];
  out[out.length - 1] = x;
  return out;
}

/** @param {number} v @returns {number[]} 24-bit big-endian */
const m43Be24 = (v) => [(v >>> 16) & 255, (v >>> 8) & 255, v & 255];
/** @param {number} v @returns {number[]} 32-bit little-endian */
const m43Le32 = (v) => [
  v & 255,
  (v >>> 8) & 255,
  (v >>> 16) & 255,
  (v >>> 24) & 255,
];
/** @param {number} v @returns {number[]} 16-bit big-endian */
const m43Be16 = (v) => [(v >>> 8) & 255, v & 255];

/**
 * Whether an image keeps the end mark the boot block needs at `at`.
 * @param {Uint8Array} flash - the whole 512 KB
 * @param {number} at
 * @returns {boolean}
 */
function m43HasMark(flash, at) {
  return M43_MARKS[at].every((b, i) => flash[at + i] === b);
}

class Ms43Nak extends Error {}

/**
 * The fast flasher over the browser's cable (Web Serial or a gateway).
 * @param {object} bus - webBus
 * @param {{onStep?: (text: string) => void, onEnter?: (share: number) => void}} [opts] -
 *   onEnter: how far starting the flasher has got, 0 to 1
 */
function m43Link(bus, opts = {}) {
  const step = opts.onStep || (() => {});
  const entered = opts.onEnter || (() => {});
  if (!bus || !bus.reopen || !bus.readSome || !bus.writer)
    throw new Error(
      'The MS43 fast flasher needs a direct cable (Web Serial or a gateway)'
    );
  let rx = [];
  let wide = false;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const hex = (a) =>
    Array.from(a, (b) => b.toString(16).padStart(2, '0')).join(' ');

  const reopen = async (baudRate) => {
    await bus.reopen({ baudRate, dataBits: 8, stopBits: 1, parity: 'even' });
    rx = [];
  };

  /** Read until `done(rx)` gives a length, after the echo of `sent`. */
  async function collect(sent, timeoutMs, total) {
    const deadline = Date.now() + timeoutMs;
    let echo = Array.from(sent);
    for (;;) {
      if (echo) {
        const at = m43Find(rx, echo);
        if (at >= 0) {
          rx = rx.slice(at + echo.length);
          echo = null;
        }
      }
      if (!echo) {
        const n = total(rx);
        if (n && rx.length >= n) {
          const out = rx.slice(0, n);
          rx = rx.slice(n);
          return out;
        }
      }
      if (Date.now() >= deadline) {
        const what = echo
          ? 'no echo from the cable'
          : rx.length
            ? `an incomplete answer: ${hex(rx.slice(0, 24))}`
            : 'no answer';
        throw new Error(`MS43: ${what}`);
      }
      const { value, done } = await bus.readSome(deadline);
      if (done) throw new Error('MS43: the port closed');
      if (value && value.length) rx.push(...value);
    }
  }

  /** A stock DS2 job: status byte and data. */
  async function ds2(payload, timeoutMs = 1500) {
    const f = m43Frame(payload);
    rx = [];
    await bus.writer.write(f);
    const r = await collect(f, timeoutMs, (b) => (b.length >= 2 ? b[1] : 0));
    return { status: r[2], data: r.slice(3, r.length - 1), raw: r };
  }

  /** Send without waiting for an answer. */
  async function blind(payload, ms = 300) {
    const f = m43Frame(payload);
    rx = [];
    await bus.writer.write(f);
    await sleep(ms);
    rx = [];
  }

  /** A flasher service; the reply payload after the ACK byte. */
  async function svc(payload, timeoutMs = 2000) {
    const f = m43Frame(payload);
    rx = [];
    await bus.writer.write(f);
    const r = await collect(f, timeoutMs, (b) =>
      wide
        ? b.length >= 4 && b[1] === 0
          ? (b[2] << 8) | b[3]
          : 0
        : b.length >= 2
          ? b[1]
          : 0
    );
    if (r[0] !== M43_ADDR)
      throw new Error(`MS43: bad answer ${hex(r.slice(0, 8))}`);
    const body = r.slice(wide ? 4 : 2);
    if (body[0] === 0x7f)
      throw new Ms43Nak(
        `MS43 flasher refused: ${M43_NAK[body[1]] || `reason ${body[1]}`}`
      );
    // HELLO answers its stamp with no ACK byte in front.
    if (payload[0] === M43_SVC.HELLO) return body;
    if (body[0] !== (payload[0] | 0x40))
      throw new Error(`MS43: unexpected answer ${hex(body.slice(0, 8))}`);
    return body.slice(1);
  }

  /**
   * Keyless flash read with job 06 (stock software, 9600 baud).
   * @param {number} at - raw address
   * @param {number} n - at most 32
   */
  async function job06(at, n) {
    const r = await ds2([0x06, 0x00, ...m43Be24(at), n]);
    if (r.status !== 0xa0 || r.data.length < n)
      throw new Error(
        `MS43: the DME did not answer a read at 0x${at.toString(16)}`
      );
    return r.data.slice(0, n);
  }

  /** Sends WRITE frames; the callers check the address. */
  async function send(off, data, o = {}) {
    for (let at = 0; at < data.length; at += M43_WRITE_CHUNK) {
      const k = data.subarray(at, at + M43_WRITE_CHUNK);
      const len = k.length | (o.eraseFirst && at === 0 ? 0x8000 : 0);
      await svc(
        [
          M43_SVC.WRITE,
          ...m43Be24(off + at),
          ...m43Be16(len),
          ...k,
          ...m43Be16(m43Sum16(k)),
        ],
        o.eraseFirst && at === 0 ? 15000 : 3000
      );
      if (o.onBytes) o.onBytes(at + k.length);
    }
  }

  /** Read flash. @param {number} off @param {number} n @param {(done: number) => void} [onBytes] */
  async function read(off, n, onBytes) {
    const out = new Uint8Array(n);
    for (let at = 0; at < n; at += M43_READ_CHUNK) {
      const k = Math.min(M43_READ_CHUNK, n - at);
      const r = await svc(
        [M43_SVC.READ, ...m43Be24(off + at), ...m43Be16(k)],
        3000
      );
      if (r.length !== k) throw new Error('MS43: a read came back short');
      out.set(r, at);
      if (onBytes) onBytes(at + k);
    }
    return out;
  }

  /** Check flash against data by its word sum. */
  async function verify(off, data) {
    for (let at = 0; at < data.length; at += M43_VERIFY_CHUNK) {
      const k = data.subarray(at, at + M43_VERIFY_CHUNK);
      await svc(
        [
          M43_SVC.VERIFY,
          ...m43Be24(off + at),
          ...m43Be16(k.length),
          ...m43Be16(m43Sum16(k)),
        ],
        5000
      );
    }
  }

  /**
   * Erase and write the whole ISN sector from the kept image until it verifies.
   * @throws {Error} With `rewriteOpen` set when the sector is left part-written.
   */
  async function rewriteIsnSector(image, onBytes) {
    m43RewriteBegin(image);
    let last = null;
    for (let attempt = 1; attempt <= M43_REWRITE_TRIES; attempt++) {
      try {
        await send(0, image, {
          eraseFirst: true,
          onBytes: (n) => onBytes && onBytes(n, image.length),
        });
        await verify(0, image);
        m43RewriteEnd();
        return;
      } catch (e) {
        last = e;
        step(
          `The ISN sector write did not finish (${e.message}); try ${attempt} of ${M43_REWRITE_TRIES}`
        );
      }
    }
    throw Object.assign(
      new Error(
        `The DME's ISN sector, which also holds its boot code, is only part-written (${last.message}). The DME was not restarted and waits in the flasher: keep the ignition on and run the same write again; it finishes from the image it kept.`
      ),
      { rewriteOpen: true }
    );
  }

  return {
    /**
     * Upload both bodies and switch to 125000 baud.
     * @param {object} blob - ms43FastBlob
     */
    async enter(blob) {
      // A flasher left running holds a part-written ISN sector: finish that first.
      if (m43RewriteOpen()) {
        step('Looking for the flasher left running');
        await reopen(M43_FAST_BAUD);
        wide = true;
        let hello = null;
        try {
          hello = await svc([M43_SVC.HELLO, 0, 0, 0], 1000);
        } catch (e) {
          // not running: the DME is entered from its own software below
        }
        if (hello && M43_HELLO.every((b, i) => hello[i] === b)) {
          const image = m43RewriteOpen();
          // Flash only clears bits: this DME's part-written sector still holds every 1 of its image.
          const chip = await read(0, image.length);
          if (!chip.every((b, i) => (b & image[i]) === image[i]))
            throw Object.assign(
              new Error(
                "A DME is waiting in the fast flasher, but the ISN sector image kept from the interrupted write is not this DME's. Nothing was written and the DME was not restarted."
              ),
              { rewriteOpen: true }
            );
          step('Finishing the interrupted ISN sector write');
          await rewriteIsnSector(image);
          entered(1);
          return { version: hello[4], resumed: true };
        }
      }
      await reopen(M43_BAUD);
      wide = false;
      const gateIn = m43LastReset + M43_GATE_MS - Date.now();
      if (gateIn > 0) {
        step(
          `Waiting ${Math.ceil(gateIn / 1000)} s for the DME to finish restarting`
        );
        await sleep(gateIn);
      }
      step('Reading the DME token');
      let token = null;
      for (let i = 0; !token; i++) {
        try {
          token = await job06(M43_TOKEN_AT, M43_TOKEN_LEN);
        } catch (e) {
          if (i >= 4) throw e;
          await sleep(1000);
        }
      }
      let fc = null;
      for (let attempt = 1; attempt <= 2 && !fc; attempt++) {
        const r = await ds2([0x90, 0xfc, 0, 0, 0]).catch(() => null);
        if (r && r.status === 0xa0 && r.data.length >= 4)
          fc = r.data.slice(0, 4);
        else {
          if (attempt === 2)
            throw new Error(
              'The DME did not open its service mode. Switch the ignition off and on, wait 10 seconds and try again.'
            );
          step('The DME is not ready yet: waiting 10 s');
          await sleep(M43_GATE_MS);
        }
      }
      const boot = M43_KNOWN_BOOT.find((k) =>
        k.reply.every((b, i) => fc[i] === b)
      );
      if (!boot)
        throw new Error(
          `This DME's boot block (${hex(fc)}) is not one the fast flasher knows, so it was left alone.`
        );
      const unlock = await ds2([0x90, ...boot.unlock]);
      if (unlock.status !== 0xa0)
        throw new Error('The DME refused the service unlock');
      entered(0.2);
      step('Uploading the loader');
      // Magic 'MT', a nonzero record, the token, 'MT': what the call checks.
      const mt = [0x4d, 0x54];
      const head = [
        ...mt,
        0,
        0,
        ...m43Le32(0xf9c0),
        ...m43Le32(0),
        ...token,
        ...mt,
      ];
      const iram = async (at, bytes) => {
        const r = await ds2([
          0x07,
          0x00,
          ...m43Be24(at),
          bytes.length,
          ...bytes,
        ]);
        if (r.status !== 0xa0)
          throw new Error(
            `MS43: the RAM write at 0x${at.toString(16)} was refused`
          );
      };
      await iram(M43_IRAM_BLOCK, head);
      const loader = m43Hex(blob.loader);
      for (let i = 0; i < loader.length; i += M43_IRAM_FRAME) {
        await iram(blob.loaderAt + i, loader.subarray(i, i + M43_IRAM_FRAME));
        entered(0.2 + (0.3 * (i + M43_IRAM_FRAME)) / loader.length);
      }
      await blind([0x53, 0xfc, 0, 0, 0, 0, 0, 0, 0, 0, 0], 300);
      step('Uploading the flasher');
      const flasher = m43Hex(blob.flasher);
      for (let i = 0; i < flasher.length; i += M43_WRITE_CHUNK) {
        entered(0.5 + (0.4 * i) / flasher.length);
        const k = flasher.subarray(i, i + M43_WRITE_CHUNK);
        await svc([
          M43_SVC.WRITE,
          ...m43Be24(blob.flasherAt + i),
          k.length,
          ...k,
        ]);
      }
      await blind([M43_SVC.RESET, ...m43Be24(blob.flasherAt)], 200);
      wide = true;
      const hello = await svc([M43_SVC.HELLO, 0, 0, 0]);
      if (!M43_HELLO.every((b, i) => hello[i] === b))
        throw new Error(`MS43: the flasher did not start (${hex(hello)})`);
      await svc([M43_SVC.SET_BAUD, 0, 0, 0, M43_FAST_BG]);
      await reopen(M43_FAST_BAUD);
      await svc([M43_SVC.HELLO, 0, 0, 0]);
      // The kept image is done with once a DME holds it whole; another DME's is kept.
      const kept = m43RewriteOpen();
      if (kept) {
        const chip = await read(0, kept.length);
        if (chip.every((b, i) => b === kept[i])) m43RewriteEnd();
      }
      entered(1);
      step(`Fast flasher running at ${M43_FAST_BAUD} baud`);
      return { version: hello[4] };
    },

    read,

    /** Erase the 64 KB sector at `off`. */
    async erase(off) {
      if (off < M43_BOOT_END)
        throw new Error('MS43: the boot block is never erased');
      await svc([M43_SVC.ERASE, ...m43Be24(off)], 15000);
    },

    /**
     * Write data, erasing its first sector first when asked.
     * @param {number} off
     * @param {Uint8Array} data - even length
     * @param {{eraseFirst?: boolean, onBytes?: (done: number) => void}} [o]
     */
    async write(off, data, o = {}) {
      if (off < M43_BOOT_END)
        throw new Error('MS43: the boot block is never written');
      await send(off, data, o);
    },

    /**
     * Rewrites the ISN sector: only bytes in the immobilizer area may differ.
     * Erases only when a bit has to go from 0 to 1.
     * @param {Uint8Array} cur - the sector as read, 16 KB
     * @param {Uint8Array} next - the sector wanted, 16 KB
     * @param {(done: number, total: number) => void} [onBytes]
     * @returns {Promise<boolean>} Whether the sector was erased.
     */
    async writeIsnSector(cur, next, onBytes) {
      const why = m43IsnSectorBlocked(cur, next);
      if (why) throw new Error(`MS43: ${why}`);
      let lo = -1;
      let hi = -1;
      let erase = false;
      for (let i = 0; i < next.length; i++) {
        if (cur[i] === next[i]) continue;
        if (lo < 0) lo = i;
        hi = i;
        if ((cur[i] & next[i]) !== next[i]) erase = true;
      }
      if (lo < 0) return false;
      if (erase) {
        await rewriteIsnSector(next, onBytes);
        return true;
      }
      lo &= ~1;
      hi = (hi + 2) & ~1;
      await send(lo, next.subarray(lo, hi), {
        onBytes: (n) => onBytes && onBytes(n, hi - lo),
      });
      await verify(0, next);
      return false;
    },

    verify,

    /** Restart the DME's own software and hand the cable back. */
    async leave() {
      try {
        // Never restart a DME whose ISN sector is part-written.
        if (wide && m43RewriteOpen())
          step('The DME stays in the flasher: its ISN sector is part-written');
        else if (wide) {
          await svc([M43_SVC.RESET, 0, 0, 0], 1500);
          m43LastReset = Date.now();
        }
      } finally {
        wide = false;
        await reopen(M43_BAUD);
        if (bus._resetWireState) bus._resetWireState();
        bus.config = null;
      }
    },
  };
}

/**
 * Why an ISN sector rewrite may not run, or null.
 * @param {Uint8Array} cur - the sector as read
 * @param {Uint8Array} next - the sector wanted
 */
function m43IsnSectorBlocked(cur, next) {
  if (cur.length !== M43_ISN_SECTOR_LEN || next.length !== M43_ISN_SECTOR_LEN)
    return 'the ISN sector is 16 KB';
  if (!M43_BOOT_JUMPS.every((at) => cur[at] === 0xfa && next[at] === 0xfa))
    return 'the boot block read back wrong, so it was left alone';
  for (let i = 0; i < next.length; i++)
    if (cur[i] !== next[i] && (i < M43_ISN_AREA[0] || i >= M43_ISN_AREA[1]))
      return `a change outside the immobilizer data (0x${i.toString(16)}) was refused`;
  return null;
}

/** @param {string} h @returns {Uint8Array} */
function m43Hex(h) {
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++)
    out[i] = parseInt(h.substr(2 * i, 2), 16);
  return out;
}

/** @param {number[]} hay @param {number[]} needle @returns {number} */
function m43Find(hay, needle) {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let k = 0; k < needle.length; k++)
      if (hay[i + k] !== needle[k]) continue outer;
    return i;
  }
  return -1;
}

const ms43Fast = {
  PROGRAM: M43_PROGRAM,
  PROGRAM_LEN: M43_PROGRAM_LEN,
  CAL: M43_CAL,
  CAL_LEN: M43_CAL_LEN,
  FLASH_LEN: M43_FLASH_LEN,
  SECTOR: M43_SECTOR,
  ISN_SECTOR_LEN: M43_ISN_SECTOR_LEN,
  ISN_AREA: M43_ISN_AREA,
  isnSectorBlocked: m43IsnSectorBlocked,
  PROGRAM_MARK: M43_PROGRAM_MARK,
  CAL_MARK: M43_CAL_MARK,
  MARKS: M43_MARKS,
  BAUD: M43_FAST_BAUD,
  sum16: m43Sum16,
  frame: m43Frame,
  hasMark: m43HasMark,
  link: m43Link,
  rewriteOpen: m43RewriteOpen,
  SVC: M43_SVC,
  Nak: Ms43Nak,
};

if (typeof module !== 'undefined' && module.exports)
  module.exports = { ms43Fast };
