/**
 * @file Talks to an MS42's processor in boot mode: the boot pin held low at
 * power-up, bench only. Uploads a small monitor into RAM and reads through
 * it. Nothing is installed. The monitor is the MS42's: both DMEs have the
 * same processor.
 *
 * - park() programs one word, in the program's start mark. Nothing else.
 * - The processor answers the start byte once per power-up.
 */
/* exported ms42BootMode */

const M42B_BAUD = 9600;
/** What a C167CR answers to the start byte. */
/** The faster rate for a whole-flash read, and its baud generator value at 16 MHz. */
const M42B_FAST_BAUD = 62500;
const M42B_FAST_S0BG = 7;
const M42B_S0BG = 0xfeb4;
const M42B_FLASH_LEN = 0x80000;
const M42B_CPU_ID = 0xc5;
const M42B_HELLO = 0x4d;
const M42B_DONE = 0xa5;

/** Registers, in segment 0. */
const M42B_ADDRSEL1 = 0xfe18;
const M42B_BUSCON0 = 0xff0c;
const M42B_SYSCON = 0xff12;
const M42B_BUSCON1 = 0xff14;
/** The DME's own bus setup. */
const M42B_BUS = [
  [M42B_ADDRSEL1, 0x1008],
  [M42B_BUSCON0, 0x44bf],
  [M42B_BUSCON1, 0x808e],
  [M42B_SYSCON, 0xe206],
];
/** BUSCON1 with the flash's write window on and off. */
const M42B_WRITE_ON = 0x848e;
const M42B_WRITE_OFF = 0x808e;
/** Flash is read at this segment and commanded at the write window's. */
const M42B_READ_SEG = 0x08;
const M42B_WRITE_SEG = 0x10;

/** The program's start mark: its 64 KB block in the flash, its offset there, and its bytes. */
const M42B_MARK_BLOCK = 5;
const M42B_MARK_SEG = M42B_READ_SEG + M42B_MARK_BLOCK;
const M42B_MARK_AT = 0x0000;
const M42B_MARK = [0x90, 0x48, 0x24, 0x42];

const m42bHex = (a) =>
  Array.from(a, (b) => b.toString(16).padStart(2, '0')).join(' ');
const m42bBytes = (hex) =>
  Uint8Array.from(hex.match(/../g).map((h) => parseInt(h, 16)));

/**
 * Opens a boot-mode session on a direct cable.
 * @param {object} bus - reopen, readSome and writer, as Web Serial gives
 * @param {(text: string) => void} [step]
 */
function m42bSession(bus, step = () => {}) {
  if (!bus || !bus.reopen || !bus.readSome || !bus.writer)
    throw new Error('Boot mode needs a direct cable (Web Serial or a gateway)');
  let rx = [];
  let phase = 'starting';

  /** Sends bytes, drops their echo and returns the n bytes that follow. */
  async function say(bytes, n, timeoutMs = 1500) {
    rx = [];
    await bus.writer.write(Uint8Array.from(bytes));
    const want = bytes.length + n;
    const deadline = Date.now() + timeoutMs;
    while (rx.length < want) {
      if (Date.now() >= deadline) {
        const got = rx.length ? m42bHex(rx.slice(0, 24)) : 'nothing';
        throw new Error(
          rx.length < bytes.length
            ? `Boot mode: no echo from the cable (received ${got}), while ${phase}`
            : `Boot mode: no answer, while ${phase}`
        );
      }
      const { value, done } = await bus.readSome(deadline);
      if (done) throw new Error('Boot mode: the port closed');
      if (value && value.length) rx.push(...value);
    }
    for (let i = 0; i < bytes.length; i++)
      if (rx[i] !== bytes[i])
        throw new Error(
          `Boot mode: the cable echoed ${m42bHex(rx.slice(0, 24))}, while ${phase}`
        );
    return rx.slice(bytes.length, want);
  }

  const at = (seg, off) => [seg, off & 0xff, (off >> 8) & 0xff];

  return {
    /** Set the cable up for boot mode. Do this before the DME is powered. */
    async open() {
      await bus.reopen({
        baudRate: M42B_BAUD,
        dataBits: 8,
        stopBits: 1,
        parity: 'none',
      });
    },

    /** Start the processor's loader and the monitor. */
    async enter(blob) {
      // Drop anything the line picked up while the DME was powered on.
      const quiet = Date.now() + 200;
      for (;;) {
        const { done } = await bus.readSome(quiet);
        if (done || Date.now() >= quiet) break;
      }
      phase = 'sending the start byte';
      step('Asking the processor for boot mode');
      let id;
      try {
        [id] = await say([0x00], 1, 1000);
      } catch (e) {
        if (!/no answer/.test(e.message)) throw e;
        throw new Error(
          'Boot mode: the processor did not answer the start byte. Hold the boot pin low, switch the power off and on, and try once.',
          { cause: e }
        );
      }
      if (id !== M42B_CPU_ID)
        throw new Error(
          `Boot mode: the processor answered 0x${id.toString(16)}, not a C167CR's 0xc5, so nothing more was sent`
        );
      phase = 'uploading the loader';
      step('Uploading the monitor');
      await say(m42bBytes(blob.primary), 0, 2000);
      phase = 'uploading the monitor';
      const [hello] = await say(m42bBytes(blob.monitor), 1, 3000);
      if (hello !== M42B_HELLO)
        throw new Error(
          `Boot mode: the monitor answered 0x${hello.toString(16)}`
        );
      phase = 'talking to the monitor';
    },

    /** Read n bytes at seg:off. */
    async read(seg, off, n) {
      const out = [];
      for (let i = 0; i < n; i += 128) {
        const k = Math.min(128, n - i);
        out.push(...(await say([0x52, ...at(seg, off + i), k], k, 3000)));
      }
      return Uint8Array.from(out);
    },

    /** Write one word at seg:off, as a bus write. */
    async poke(seg, off, word) {
      const [r] = await say(
        [0x57, ...at(seg, off), word & 0xff, (word >> 8) & 0xff],
        1
      );
      if (r !== M42B_DONE)
        throw new Error(`Boot mode: a write answered 0x${r.toString(16)}`);
    },

    /** Move the monitor and the cable to the faster rate. */
    async faster() {
      phase = 'changing the baud rate';
      const probe = await this.read(M42B_READ_SEG, 0, 4);
      // The monitor's answer to this write goes out at the new rate, unheard.
      await bus.writer.write(
        Uint8Array.from([0x57, ...at(0, M42B_S0BG), M42B_FAST_S0BG, 0])
      );
      await new Promise((r) => setTimeout(r, 150));
      await bus.reopen({
        baudRate: M42B_FAST_BAUD,
        dataBits: 8,
        stopBits: 1,
        parity: 'none',
      });
      const quiet = Date.now() + 200;
      for (;;) {
        const { done } = await bus.readSome(quiet);
        if (done || Date.now() >= quiet) break;
      }
      phase = `talking to the monitor at ${M42B_FAST_BAUD} baud`;
      const again = await this.read(M42B_READ_SEG, 0, 4);
      if (!probe.every((b, i) => again[i] === b))
        throw new Error(
          `Boot mode: reads differ after the baud change (${m42bHex(again)})`
        );
    },

    /** Back to the DME's own 9600 8E1. */
    async leave() {
      await bus.reopen({
        baudRate: M42B_BAUD,
        dataBits: 8,
        stopBits: 1,
        parity: 'even',
      });
    },
  };
}

/** One flash command, through the write window. */
async function m42bCommand(s, code) {
  await s.poke(0, M42B_BUSCON1, M42B_WRITE_ON);
  await s.poke(M42B_WRITE_SEG, 0xaaaa, 0xaa);
  await s.poke(M42B_WRITE_SEG, 0x5554, 0x55);
  await s.poke(M42B_WRITE_SEG, 0xaaaa, code);
}

/**
 * Programs the first word of the program's start mark to zero, so the boot
 * block stays in its own flashing server instead of starting the program.
 * @param {object} bus
 * @param {{primary: string, monitor: string}} blob
 * @param {(text: string) => void} [step]
 * @param {() => Promise<void>} [powerOn]
 * @returns {Promise<{was: Uint8Array, now: Uint8Array, changed: boolean}>}
 */
async function m42bPark(bus, blob, step = () => {}, powerOn = async () => {}) {
  const s = m42bSession(bus, step);
  const same = (a, b) => b.every((v, i) => a[i] === v);
  try {
    await s.open();
    await powerOn();
    await s.enter(blob);
    for (const [reg, value] of M42B_BUS) await s.poke(0, reg, value);
    step('Reading the start mark');
    const was = await s.read(M42B_MARK_SEG, M42B_MARK_AT, 4);
    const parked = [0, 0, M42B_MARK[2], M42B_MARK[3]];
    if (same(was, parked)) return { was, now: was, changed: false };
    if (!same(was, M42B_MARK))
      throw new Error(
        `Boot mode: the start mark reads ${m42bHex(was)}, not ${m42bHex(M42B_MARK)}, so nothing was written`
      );
    // The flash chip must answer its id command before it is given a write.
    const data = await s.read(M42B_READ_SEG, 0, 4);
    await m42bCommand(s, 0x90);
    await s.poke(0, M42B_BUSCON1, M42B_WRITE_OFF);
    const chip = await s.read(M42B_READ_SEG, 0, 4);
    await m42bCommand(s, 0xf0);
    await s.poke(0, M42B_BUSCON1, M42B_WRITE_OFF);
    if (same(chip, data))
      throw new Error(
        'Boot mode: the flash chip did not answer its id command, so nothing was written'
      );
    step('Programming the start mark');
    await m42bCommand(s, 0xa0);
    await s.poke(M42B_WRITE_SEG + M42B_MARK_BLOCK, M42B_MARK_AT, 0x0000);
    await s.poke(0, M42B_BUSCON1, M42B_WRITE_OFF);
    const now = await s.read(M42B_MARK_SEG, M42B_MARK_AT, 4);
    if (!same(now, parked))
      throw new Error(
        `Boot mode: the start mark reads ${m42bHex(now)} after the write`
      );
    return { was, now, changed: true };
  } finally {
    await s.leave();
  }
}

/**
 * Reads the whole flash chip. Read only.
 * @param {object} bus
 * @param {{primary: string, monitor: string}} blob
 * @param {(text: string) => void} [step]
 * @param {() => Promise<void>} [powerOn]
 * @param {(done: number, total: number) => void} [onBytes]
 * @returns {Promise<Uint8Array>}
 */
async function m42bReadAll(
  bus,
  blob,
  step = () => {},
  powerOn = async () => {},
  onBytes = () => {}
) {
  const s = m42bSession(bus, step);
  try {
    await s.open();
    await powerOn();
    await s.enter(blob);
    for (const [reg, value] of M42B_BUS) await s.poke(0, reg, value);
    await s.faster();
    step('Reading the flash');
    const out = new Uint8Array(M42B_FLASH_LEN);
    const chunk = 0x800;
    for (let at = 0; at < M42B_FLASH_LEN; at += chunk) {
      out.set(await s.read(M42B_READ_SEG + (at >> 16), at & 0xffff, chunk), at);
      onBytes(at + chunk, M42B_FLASH_LEN);
    }
    return out;
  } finally {
    await s.leave();
  }
}

const ms42BootMode = {
  readAll: m42bReadAll,
  session: m42bSession,
  park: m42bPark,
  hex: m42bHex,
};

if (typeof module !== 'undefined' && module.exports)
  module.exports = { ms42BootMode };
