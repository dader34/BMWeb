/**
 * @file MS42 fast flasher, app side: each session uploads a loader and the
 * flasher into the DME's RAM, then reads, erases and writes flash through
 * them at 125000 baud. Nothing is installed. The DME side is built by
 * ms42-emu tools/ffbody.py.
 *
 * - Send unlock bytes only for a DME whose unlock is known and whose boot code is the known one.
 * - Never erase or write below 0x10000 (the boot block).
 * - A write keeps the program start mark and the calibration end mark, or the DME will not start.
 */
/* exported ms42Fast */

const M42_ADDR = 0x12;
const M42_BAUD = 9600;
/** Baud generator value for 125000 baud (16 MHz / (32 * 4)). */
const M42_FAST_BG = 3;
const M42_FAST_BAUD = 125000;

const M42_BOOT_END = 0x10000;
const M42_PROGRAM = 0x10000;
/** The calibration, and the 64 KB sector it is the upper half of. */
const M42_CAL = 0x48000;
const M42_CAL_LEN = 0x8000;
const M42_CAL_SECTOR = 0x40000;
const M42_FLASH_LEN = 0x80000;
const M42_SECTOR = 0x10000;
const M42_PROGRAM_MARK = 0x50000;
const M42_CAL_MARK = 0x4fff0;
const M42_MARKS = {
  [M42_PROGRAM_MARK]: [0x90, 0x48, 0x24, 0x42],
  [M42_CAL_MARK]: [0x42, 0x24, 0x48, 0x90],
};

const M42_READ_CHUNK = 2048;
const M42_WRITE_CHUNK = 240;
/** The sector that starts with the program's start mark; the boot block starts no program without it. */
const M42_MARK_SECTOR = 0x50000;

/**
 * The order to rewrite flash from `start` to its end.
 * The start-mark sector is erased first and written last, its first block
 * last of all, so a write cut short leaves the DME answering from its boot block.
 * @param {number} start - 0x10000 for the program and calibration, 0x40000 for the calibration sector alone
 * @returns {Array<{at: number, len: number, erase: boolean, write: boolean}>}
 */
function m42WriteOrder(start) {
  if (start === M42_CAL_SECTOR)
    return [{ at: start, len: M42_SECTOR, erase: true, write: true }];
  const steps = [
    { at: M42_MARK_SECTOR, len: M42_SECTOR, erase: true, write: false },
  ];
  for (let at = start; at < M42_FLASH_LEN; at += M42_SECTOR)
    if (at !== M42_MARK_SECTOR)
      steps.push({ at, len: M42_SECTOR, erase: true, write: true });
  steps.push({
    at: M42_MARK_SECTOR + M42_WRITE_CHUNK,
    len: M42_SECTOR - M42_WRITE_CHUNK,
    erase: false,
    write: true,
  });
  steps.push({
    at: M42_MARK_SECTOR,
    len: M42_WRITE_CHUNK,
    erase: false,
    write: true,
  });
  return steps;
}
const M42_VERIFY_CHUNK = 0x8000;
/** Largest RAM write per frame. */
const M42_IRAM_FRAME = 0x60;
const M42_IRAM_BLOCK = 0xc000;
/** Per-DME token bytes in the boot block (readable with job 06). */
const M42_TOKEN_AT = 0x3fe8;
const M42_TOKEN_LEN = 6;
const M42_HELLO = [0x34, 0x32, 0x51, 0x46]; // '42QF'

/** DMEs whose unlock is built in: serial, the service request's reply, unlock bytes. */
const M42_KNOWN_BOOT = [];
/** The DME's serial number in its boot block, 12 characters; reads give it out. */
/** The immobilizer number (ISN): two bytes kept three times, some copies inverted. */
const M42_ISN_AT = 0x3ede;
const M42_ISN_LEN = 6;
/** The boot block's first sector, which holds the ISN. */
const M42_ISN_SECTOR_LEN = 0x4000;
/** Bytes a rewrite of the ISN sector may change: the ISN. */
const M42_ISN_AREA = [M42_ISN_AT, M42_ISN_AT + M42_ISN_LEN];
/** Bytes a rewrite for the programming log (AIF) may change. */
const M42_AIF_AREA = [0x3c4a, 0x3ece];
/** Words at 0x0, 0x4, 0x8 and 0xC of a good boot block start with 0xFA. */
const M42_BOOT_JUMPS = [0x0, 0x4, 0x8, 0xc];

/**
 * The ISN from its six stored bytes.
 * @param {ArrayLike<number>} six
 * @returns {{text: string, blank: boolean, consistent: boolean}}
 */
function m42Isn(six) {
  const [a, b] = six;
  const inv = (x) => ~x & 0xff;
  return {
    text: Array.from(six, (x) =>
      x.toString(16).padStart(2, '0').toUpperCase()
    ).join(' '),
    blank: Array.from(six).every((x) => x === 0xff),
    consistent:
      six[2] === inv(a) && six[3] === b && six[4] === a && six[5] === inv(b),
  };
}

/**
 * The six bytes the DME stores for an ISN.
 * @param {number} a - first ISN byte
 * @param {number} b - second ISN byte
 * @returns {Uint8Array}
 */
function m42IsnStored(a, b) {
  return Uint8Array.from([a, b, ~a & 0xff, b, a, ~b & 0xff]);
}

/** The program's two-character software index, which the running program reports as its software. */
const M42_SOFTWARE_AT = 0x50030;
const M42_SERIAL_AT = 0x3f64;
const M42_SERIAL_LEN = 12;
/** A DME's own reply and unlock bytes, 4 each; the stock read job hides them. */
const M42_UNLOCK_AT = 0x3f5c;
/** The boot code the loader is built for, known by four samples of it and their SHA-256. */
const M42_BOOT_SAMPLES = [0x0000, 0x1000, 0x2000, 0x3000];
const M42_BOOT_SAMPLE_LEN = 0x78;
const M42_BOOT_SAMPLE_SHA256 =
  '9994f5efda46e5d418c36eb92888f61a08b777fd4c44af6a7ac8af049140d4fe';
/** The program's measurement telegram job: define, read and clear. */
const M42_TELEGRAM = 0x0b;
/** Bytes one telegram read returns. */
const M42_TELEGRAM_CELLS = 8;

const m42Be32 = (v) => [
  (v >>> 24) & 255,
  (v >> 16) & 255,
  (v >> 8) & 255,
  v & 255,
];

/** The unlock opens about 9 s after the DME's last reset. */
const M42_GATE_MS = 10000;
/** When this page last reset the DME, ms. */
let m42LastReset = 0;

const M42_NAK = {
  1: 'that area may not be written',
  2: 'the data checksum did not match',
  3: 'the frame checksum did not match',
  4: 'the flash chip did not finish in time',
  5: 'unknown service',
};

const M42_SVC = {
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
function m42Sum16(data) {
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
function m42Frame(payload) {
  const out = new Uint8Array(payload.length + 3);
  out[0] = M42_ADDR;
  out[1] = payload.length + 3;
  out.set(payload, 2);
  let x = 0;
  for (let i = 0; i < out.length - 1; i++) x ^= out[i];
  out[out.length - 1] = x;
  return out;
}

/** @param {number} v @returns {number[]} 24-bit big-endian */
const m42Be24 = (v) => [(v >>> 16) & 255, (v >>> 8) & 255, v & 255];
/** @param {number} v @returns {number[]} 32-bit little-endian */
const m42Le32 = (v) => [
  v & 255,
  (v >>> 8) & 255,
  (v >>> 16) & 255,
  (v >>> 24) & 255,
];
/** @param {number} v @returns {number[]} 16-bit big-endian */
const m42Be16 = (v) => [(v >>> 8) & 255, v & 255];

/**
 * Whether an image keeps the end mark the boot block needs at `at`.
 * @param {Uint8Array} flash - the whole 512 KB
 * @param {number} at
 * @returns {boolean}
 */
function m42HasMark(flash, at) {
  return M42_MARKS[at].every((b, i) => flash[at + i] === b);
}

class Ms42Nak extends Error {}
/** The DME's unlock is not known here: it has to be read once first. */
class Ms42NoUnlock extends Error {}

/** Settings key of the unlocks read from DMEs: [{reply, unlock}] as hex. */
const M42_UNLOCKS_KEY = 'ms42Unlocks';
const m42Hex8 = (a) =>
  Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
const m42Unhex = (t) =>
  (String(t).match(/[0-9a-f]{2}/gi) || []).map((x) => parseInt(x, 16));

/** @returns {Array<{serial: string, reply: number[], unlock: number[]}>} The saved unlocks. */
function m42SavedUnlocks() {
  if (typeof Settings === 'undefined') return [];
  const list = Settings.get(M42_UNLOCKS_KEY, []);
  return (Array.isArray(list) ? list : [])
    .map((u) => ({
      serial: String(u.serial || ''),
      reply: m42Unhex(u.reply),
      unlock: m42Unhex(u.unlock),
    }))
    .filter((u) => u.reply.length === 4 && u.unlock.length === 4);
}

/**
 * Keeps a DME's unlock for later sessions.
 * @param {{serial: string, reply: number[], unlock: number[]}} pair
 */
function m42SaveUnlock(pair) {
  if (typeof Settings === 'undefined') return;
  const reply = m42Hex8(pair.reply);
  const rest = (Settings.get(M42_UNLOCKS_KEY, []) || []).filter(
    (u) => u.reply !== reply
  );
  Settings.set(M42_UNLOCKS_KEY, [
    ...rest,
    { serial: pair.serial || '', reply, unlock: m42Hex8(pair.unlock) },
  ]);
}

/**
 * Whether the unlock of the DME with this serial is known here.
 * @param {ArrayLike<number>} serial - the 12 bytes at M42_SERIAL_AT
 * @returns {boolean}
 */
function m42UnlockKnown(serial) {
  const hex = m42Hex8(serial);
  return [...M42_KNOWN_BOOT, ...m42SavedUnlocks()].some(
    (u) => u.serial === hex
  );
}

/**
 * Reads bytes through the DME's measurement telegram, which also shows the
 * boot block bytes a stock read returns as FF. Reads only.
 * @param {{ask: (payload: number[]) => Promise<?ArrayLike<number>>}} io
 * @param {number} at - chip offset
 * @param {number} n - at most M42_TELEGRAM_CELLS
 * @returns {Promise<?number[]>} null when the DME refuses the telegram
 */
async function m42ReadCells(io, at, n) {
  const cells = [];
  for (let i = 0; i < n; i++) cells.push(0x00, ...m42Be32(at + i));
  if (!(await io.ask([M42_TELEGRAM, 0x01, n, ...cells]))) return null;
  let got;
  try {
    got = await io.ask([M42_TELEGRAM, 0x00]);
  } finally {
    await io.ask([M42_TELEGRAM, 0xff]);
  }
  return got && got.length === n ? Array.from(got) : null;
}

/**
 * The DME's own unlock, read through its measurement telegram. Checks the
 * boot code first. Reads only.
 * @param {{read: (at: number, n: number) => Promise<ArrayLike<number>>,
 *   ask: (payload: number[]) => Promise<?ArrayLike<number>>}} io - a stock
 *   read of boot block bytes, and a request whose answer is its data bytes
 *   or null when refused
 * @param {(text: string) => void} [step]
 * @returns {Promise<?{serial: string, reply: number[], unlock: number[]}>} null when the DME gives none
 */
async function m42ReadUnlock(io, step = () => {}) {
  const got = await m42ReadCells(io, M42_UNLOCK_AT, M42_TELEGRAM_CELLS);
  if (!got || got.every((b) => b === 0xff)) return null;
  step('Checking the boot code');
  const code = new Uint8Array(M42_BOOT_SAMPLES.length * M42_BOOT_SAMPLE_LEN);
  for (const [i, at] of M42_BOOT_SAMPLES.entries())
    code.set(await io.read(at, M42_BOOT_SAMPLE_LEN), i * M42_BOOT_SAMPLE_LEN);
  const sum = new Uint8Array(await crypto.subtle.digest('SHA-256', code));
  if (m42Hex8(sum) !== M42_BOOT_SAMPLE_SHA256)
    throw new Error(
      "This DME's boot code is not the one the fast flasher is built for, so it was left alone."
    );
  const serial = m42Hex8(await io.read(M42_SERIAL_AT, M42_SERIAL_LEN));
  return { serial, reply: got.slice(0, 4), unlock: got.slice(4, 8) };
}

/**
 * The fast flasher over the browser's cable (Web Serial or a gateway).
 * @param {object} bus - webBus
 * @param {{onStep?: (text: string) => void, onEnter?: (share: number) => void,
 *   onTrace?: (text: string) => void,
 *   unlocks?: () => Array<{reply: number[], unlock: number[]}>,
 *   onUnlock?: (pair: {reply: number[], unlock: number[]}) => void,
 *   parity?: string, wholeChip?: boolean}} [opts] -
 *   onEnter: how far starting the flasher has got, 0 to 1; unlocks and
 *   onUnlock replace the saved unlocks in Settings; parity: the line's
 *   while the flasher runs ('even'); wholeChip: the boot-mode flasher,
 *   which may erase and write the boot block
 */
function m42Link(bus, opts = {}) {
  const step = opts.onStep || (() => {});
  const entered = opts.onEnter || (() => {});
  if (!bus || !bus.reopen || !bus.readSome || !bus.writer)
    throw new Error(
      'The MS42 fast flasher needs a direct cable (Web Serial or a gateway)'
    );
  let rx = [];
  let wide = false;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const hex = (a) =>
    Array.from(a, (b) => b.toString(16).padStart(2, '0')).join(' ');

  const reopen = async (baudRate) => {
    await bus.reopen({
      baudRate,
      dataBits: 8,
      stopBits: 1,
      parity: (wide && opts.parity) || 'even',
    });
    rx = [];
  };

  /** What the session is doing, for error messages. */
  let phase = 'starting';

  /** Read until `done(rx)` gives a length, after the echo of `sent`. */
  async function collect(sent, timeoutMs, total) {
    const deadline = Date.now() + timeoutMs;
    let echo = Array.from(sent);
    for (;;) {
      if (echo) {
        const at = m42Find(rx, echo);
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
        const got = rx.length ? hex(rx.slice(0, 24)) : 'nothing';
        const what = echo
          ? `no echo from the cable (received ${got})`
          : rx.length
            ? `an incomplete answer: ${got}`
            : 'no answer';
        throw new Error(`MS42: ${what}, while ${phase}`);
      }
      const { value, done } = await bus.readSome(deadline);
      if (done) throw new Error('MS42: the port closed');
      if (value && value.length) rx.push(...value);
    }
  }

  const trace = opts.onTrace || (() => {});
  const head = (a) => hex(a.slice(0, 12)) + (a.length > 12 ? ' ..' : '');

  /** Sends a frame and collects its answer, tracing both. */
  async function exchange(f, timeoutMs, total) {
    rx = [];
    await bus.writer.write(f);
    try {
      const r = await collect(f, timeoutMs, total);
      trace(`${head(Array.from(f))}  ->  ${head(r)}`);
      return r;
    } catch (e) {
      trace(`${head(Array.from(f))}  ->  ${e.message}`);
      throw e;
    }
  }

  /** A stock DS2 job: status byte and data. */
  async function ds2(payload, timeoutMs = 1500) {
    const f = m42Frame(payload);
    const r = await exchange(f, timeoutMs, (b) => (b.length >= 2 ? b[1] : 0));
    return { status: r[2], data: r.slice(3, r.length - 1), raw: r };
  }

  /** Send without waiting for an answer. */
  async function blind(payload, ms = 300) {
    const f = m42Frame(payload);
    rx = [];
    await bus.writer.write(f);
    await sleep(ms);
    rx = [];
  }

  /** A flasher service; the reply payload after the ACK byte. */
  async function svc(payload, timeoutMs = 2000) {
    const f = m42Frame(payload);
    const r = await exchange(f, timeoutMs, (b) =>
      wide
        ? b.length >= 4 && b[1] === 0
          ? (b[2] << 8) | b[3]
          : 0
        : b.length >= 2
          ? b[1]
          : 0
    );
    if (r[0] !== M42_ADDR)
      throw new Error(`MS42: bad answer ${hex(r.slice(0, 8))}`);
    const body = r.slice(wide ? 4 : 2);
    if (body[0] === 0x7f)
      throw new Ms42Nak(
        `MS42 flasher refused: ${M42_NAK[body[1]] || `reason ${body[1]}`}`
      );
    // HELLO answers its stamp with no ACK byte in front.
    if (payload[0] === M42_SVC.HELLO) return body;
    if (body[0] !== (payload[0] | 0x40))
      throw new Error(`MS42: unexpected answer ${hex(body.slice(0, 8))}`);
    return body.slice(1);
  }

  /**
   * Keyless flash read with job 06 (stock software, 9600 baud).
   * @param {number} at - raw address
   * @param {number} n - at most 32
   */
  async function job06(at, n) {
    const r = await ds2([0x06, 0x00, ...m42Be24(at), n]);
    if (r.status !== 0xa0 || r.data.length < n)
      throw new Error(
        `MS42: the DME did not answer a read at 0x${at.toString(16)}`
      );
    return r.data.slice(0, n);
  }

  /** Sends WRITE frames; the callers check the address. */
  async function send(off, data, o = {}) {
    // Erase on its own: the DME cannot take data while a sector erases.
    if (o.eraseFirst) {
      phase = 'erasing a sector';
      await svc([M42_SVC.ERASE, ...m42Be24(off)], 30000);
    }
    phase = 'writing flash';
    for (let at = 0; at < data.length; at += M42_WRITE_CHUNK) {
      const k = data.subarray(at, at + M42_WRITE_CHUNK);
      const len = k.length;
      await svc(
        [
          M42_SVC.WRITE,
          ...m42Be24(off + at),
          ...m42Be16(len),
          ...k,
          ...m42Be16(m42Sum16(k)),
        ],
        3000
      );
      if (o.onBytes) o.onBytes(at + k.length);
    }
  }

  return {
    /**
     * Upload both bodies and switch to 125000 baud.
     * @param {object} blob - ms42FastBlob
     */
    async enter(blob) {
      await reopen(M42_BAUD);
      wide = false;
      const gateIn = m42LastReset + M42_GATE_MS - Date.now();
      if (gateIn > 0) {
        step(
          `Waiting ${Math.ceil(gateIn / 1000)} s for the DME to finish restarting`
        );
        await sleep(gateIn);
      }
      phase = 'reading the DME before the unlock';
      step('Reading the DME token');
      let token = null;
      for (let i = 0; !token; i++) {
        try {
          token = await job06(M42_TOKEN_AT, M42_TOKEN_LEN);
        } catch (e) {
          if (i >= 4) throw e;
          await sleep(1000);
        }
      }
      // Before the service request: nothing may come between it and the unlock.
      const known = [...M42_KNOWN_BOOT, ...(opts.unlocks || m42SavedUnlocks)()];
      const serial = await job06(M42_SERIAL_AT, M42_SERIAL_LEN);
      const own = known.some((k) => k.serial === m42Hex8(serial))
        ? null
        : await m42ReadUnlock(
            {
              read: job06,
              ask: async (p) => {
                const r = await ds2(p);
                return r.status === 0xa0 ? r.data : null;
              },
            },
            step
          );
      if (
        own &&
        !known.some((k) => k.reply.every((b, i) => own.reply[i] === b))
      ) {
        known.push(own);
        (opts.onUnlock || m42SaveUnlock)(own);
        step("Kept this DME's fast flasher unlock");
      }
      phase = 'asking for service mode';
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
          await sleep(M42_GATE_MS);
        }
      }
      const boot = known.find((k) => k.reply.every((b, i) => fc[i] === b));
      if (!boot)
        throw new Ms42NoUnlock(
          `The fast flasher's unlock for this DME (${hex(fc)}) is not known yet, so it was left alone.`
        );
      phase = 'sending the unlock';
      const unlock = await ds2([0x90, ...boot.unlock]);
      if (unlock.status !== 0xa0)
        throw new Error('The DME refused the service unlock');
      entered(0.2);
      phase = 'writing the loader to RAM';
      step('Uploading the loader');
      // Magic 'MT', a nonzero record, the token, 'MT': what the call checks.
      const mt = [0x4d, 0x54];
      const head = [...mt, 0, 0, ...m42Le32(1), ...m42Le32(0), ...token, ...mt];
      const iram = async (at, bytes) => {
        const r = await ds2([
          0x07,
          0x00,
          ...m42Be24(at),
          bytes.length,
          ...bytes,
        ]);
        if (r.status !== 0xa0)
          throw new Error(
            `MS42: the RAM write at 0x${at.toString(16)} was refused`
          );
      };
      await iram(M42_IRAM_BLOCK, head);
      const loader = m42Hex(blob.loader);
      for (let i = 0; i < loader.length; i += M42_IRAM_FRAME) {
        await iram(blob.loaderAt + i, loader.subarray(i, i + M42_IRAM_FRAME));
        entered(0.2 + (0.3 * (i + M42_IRAM_FRAME)) / loader.length);
      }
      await blind([0x53, 0xfc, 0, 0, 0, 0, 0, 0, 0, 0, 0], 300);
      phase = 'sending the flasher to the loader';
      step('Uploading the flasher');
      const flasher = m42Hex(blob.flasher);
      for (let i = 0; i < flasher.length; i += M42_WRITE_CHUNK) {
        entered(0.5 + (0.4 * i) / flasher.length);
        const k = flasher.subarray(i, i + M42_WRITE_CHUNK);
        await svc([
          M42_SVC.WRITE,
          ...m42Be24(blob.flasherAt + i),
          k.length,
          ...k,
        ]);
      }
      await blind([M42_SVC.RESET, ...m42Be24(blob.flasherAt)], 200);
      const hello = await this.attach();
      phase = 'checking that the flasher reads flash';
      const seen = await svc(
        [M42_SVC.READ, ...m42Be24(M42_TOKEN_AT), ...m42Be16(M42_TOKEN_LEN)],
        3000
      );
      if (!token.every((b, i) => seen[i] === b))
        throw new Error(
          `MS42: the flasher does not read this DME's flash (${hex(seen)}), so nothing was read or written`
        );
      phase = 'running at 125000 baud';
      entered(1);
      step(`Fast flasher running at ${M42_FAST_BAUD} baud`);
      return { version: hello[4] };
    },

    /**
     * Greets a flasher that is already running and moves it to 125000 baud.
     * @returns {Promise<Uint8Array>} Its hello: '42QF', version, flags.
     */
    async attach() {
      wide = true;
      if (opts.parity) await reopen(M42_BAUD);
      phase = 'greeting the flasher at 9600 baud';
      const hello = await svc([M42_SVC.HELLO, 0, 0, 0]);
      if (!M42_HELLO.every((b, i) => hello[i] === b))
        throw new Error(`MS42: the flasher did not start (${hex(hello)})`);
      phase = 'asking for 125000 baud';
      await svc([M42_SVC.SET_BAUD, 0, 0, 0, M42_FAST_BG]);
      await reopen(M42_FAST_BAUD);
      phase = 'greeting the flasher at 125000 baud';
      await svc([M42_SVC.HELLO, 0, 0, 0]);
      phase = 'running at 125000 baud';
      return hello;
    },

    /**
     * Greets a flasher left running at 125000 baud.
     * @returns {Promise<?Uint8Array>} Its hello, or null when none answers.
     */
    async resume() {
      wide = true;
      await reopen(M42_FAST_BAUD);
      phase = 'looking for the flasher left running';
      for (let i = 0; i < 3; i++) {
        try {
          const hello = await svc([M42_SVC.HELLO, 0, 0, 0], 500);
          if (M42_HELLO.every((b, k) => hello[k] === b)) return hello;
        } catch (e) {
          // no answer, or the end of a broken request: ask again
        }
      }
      return null;
    },

    /** Read flash. @param {number} off @param {number} n @param {(done: number) => void} [onBytes] */
    async read(off, n, onBytes) {
      const out = new Uint8Array(n);
      phase = 'reading flash';
      for (let at = 0; at < n; at += M42_READ_CHUNK) {
        const k = Math.min(M42_READ_CHUNK, n - at);
        const r = await svc(
          [M42_SVC.READ, ...m42Be24(off + at), ...m42Be16(k)],
          3000
        );
        if (r.length !== k) throw new Error('MS42: a read came back short');
        out.set(r, at);
        if (onBytes) onBytes(at + k);
      }
      return out;
    },

    /** Erase the 64 KB sector at `off`. */
    async erase(off) {
      if (off < M42_BOOT_END && !opts.wholeChip)
        throw new Error('MS42: the boot block is never erased');
      await svc([M42_SVC.ERASE, ...m42Be24(off)], 30000);
    },

    /**
     * Write data, erasing its first sector first when asked.
     * @param {number} off
     * @param {Uint8Array} data - even length
     * @param {{eraseFirst?: boolean, onBytes?: (done: number) => void}} [o]
     */
    async write(off, data, o = {}) {
      if (off < M42_BOOT_END && !opts.wholeChip)
        throw new Error('MS42: the boot block is never written');
      await send(off, data, o);
    },

    /**
     * Rewrites the ISN sector: only bytes in `area` may differ, the ISN unless given.
     * Erases only when a bit has to go from 0 to 1.
     * @param {Uint8Array} cur - the sector as read, 16 KB
     * @param {Uint8Array} next - the sector wanted, 16 KB
     * @param {(done: number, total: number) => void} [onBytes]
     * @param {number[]} [area] - start and end of the bytes that may differ
     * @returns {Promise<boolean>} Whether the sector was erased.
     */
    async writeIsnSector(cur, next, onBytes, area) {
      const why = m42IsnSectorBlocked(cur, next, area);
      if (why) throw new Error(`MS42: ${why}`);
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
        await send(0, next, {
          eraseFirst: true,
          onBytes: (n) => onBytes && onBytes(n, next.length),
        });
      } else {
        lo &= ~1;
        hi = (hi + 2) & ~1;
        await send(lo, next.subarray(lo, hi), {
          onBytes: (n) => onBytes && onBytes(n, hi - lo),
        });
      }
      await this.verify(0, next);
      return erase;
    },

    /** Check flash against data by its word sum. */
    async verify(off, data) {
      for (let at = 0; at < data.length; at += M42_VERIFY_CHUNK) {
        const k = data.subarray(at, at + M42_VERIFY_CHUNK);
        await svc(
          [
            M42_SVC.VERIFY,
            ...m42Be24(off + at),
            ...m42Be16(k.length),
            ...m42Be16(m42Sum16(k)),
          ],
          5000
        );
      }
    },

    /** Restart the DME's own software and hand the cable back. */
    async leave() {
      try {
        if (wide) {
          await svc([M42_SVC.RESET, 0, 0, 0], 1500);
          m42LastReset = Date.now();
        }
      } finally {
        wide = false;
        await reopen(M42_BAUD);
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
 * @param {number[]} [area] - start and end of the bytes that may differ
 */
function m42IsnSectorBlocked(cur, next, area = M42_ISN_AREA) {
  if (cur.length !== M42_ISN_SECTOR_LEN || next.length !== M42_ISN_SECTOR_LEN)
    return 'the ISN sector is 16 KB';
  if (!M42_BOOT_JUMPS.every((at) => cur[at] === 0xfa && next[at] === 0xfa))
    return 'the boot block read back wrong, so it was left alone';
  for (let i = 0; i < next.length; i++)
    if (cur[i] !== next[i] && (i < area[0] || i >= area[1]))
      return `a change outside the allowed bytes (0x${i.toString(16)}) was refused`;
  return null;
}

/** @param {string} h @returns {Uint8Array} */
function m42Hex(h) {
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++)
    out[i] = parseInt(h.substr(2 * i, 2), 16);
  return out;
}

/** @param {number[]} hay @param {number[]} needle @returns {number} */
function m42Find(hay, needle) {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let k = 0; k < needle.length; k++)
      if (hay[i + k] !== needle[k]) continue outer;
    return i;
  }
  return -1;
}

const ms42Fast = {
  readCells: m42ReadCells,
  writeOrder: m42WriteOrder,
  PROGRAM: M42_PROGRAM,
  CAL: M42_CAL,
  CAL_LEN: M42_CAL_LEN,
  CAL_SECTOR: M42_CAL_SECTOR,
  FLASH_LEN: M42_FLASH_LEN,
  SECTOR: M42_SECTOR,
  PROGRAM_MARK: M42_PROGRAM_MARK,
  CAL_MARK: M42_CAL_MARK,
  MARKS: M42_MARKS,
  BAUD: M42_FAST_BAUD,
  sum16: m42Sum16,
  frame: m42Frame,
  hasMark: m42HasMark,
  BOOT_END: M42_BOOT_END,
  BOOT_JUMPS: M42_BOOT_JUMPS,
  UNLOCK_AT: M42_UNLOCK_AT,
  link: m42Link,
  NoUnlock: Ms42NoUnlock,
  ISN_AT: M42_ISN_AT,
  ISN_LEN: M42_ISN_LEN,
  isn: m42Isn,
  isnStored: m42IsnStored,
  ISN_SECTOR_LEN: M42_ISN_SECTOR_LEN,
  ISN_AREA: M42_ISN_AREA,
  AIF_AREA: M42_AIF_AREA,
  isnSectorBlocked: m42IsnSectorBlocked,
  SOFTWARE_AT: M42_SOFTWARE_AT,
  SERIAL_AT: M42_SERIAL_AT,
  SERIAL_LEN: M42_SERIAL_LEN,
  unlockKnown: m42UnlockKnown,
  readUnlock: m42ReadUnlock,
  saveUnlock: m42SaveUnlock,
  Nak: Ms42Nak,
};

if (typeof module !== 'undefined' && module.exports)
  module.exports = { ms42Fast };
