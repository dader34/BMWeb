// MEVD17.2.G engine DME over the car's Ethernet port: identity and memory reads.
// Read only: nothing here writes, unlocks or changes the DME's session.
/* exported mevd17 */

const MV_ADDRESS = 0x12;
const MV_TESTER = 0xf1;
/** Where the flash sits in the DME's memory. */
const MV_BASE = 0x80000000;
const MV_CAL_FROM = 0x180000;
const MV_CAL_LEN = 0x80000;
/** The end of what a stock DME gives out. Never read past it. */
const MV_CAL_READABLE_END = 0x1ffc04;
/** Bootloader ids of the MEVD17.2.G. */
const MV_BOOTLOADERS = [0x19dc, 0x19dd, 0x1a26, 0x1a83, 0x30bb, 0x5ba5, 0x5ba6];
/** Software part kinds in the identification read. */
const MV_KINDS = { 1: 'HWEL', 2: 'HWAP', 5: 'CAFD', 6: 'BTLD', 8: 'SWFL' };
const MV_READ_ID = 0x22;
const MV_READ_MEMORY = 0x23;
/** 4 address bytes, 2 length bytes. */
const MV_MEMORY_FORMAT = 0x24;
const MV_NEGATIVE = 0x7f;
/** Bytes per read. Keep it below 256: a longer read of a protected area hangs the DME. */
const MV_CHUNK = 0xf0;
const MV_TIMEOUT_MS = 2000;
const MV_REFUSALS = {
  0x11: 'not supported',
  0x13: 'wrong length',
  0x22: 'not possible right now',
  0x31: 'out of range',
  0x33: 'locked',
  0x7f: 'not in this session',
};

/** @param {number} n @returns {string} */
function mvHex(n) {
  return '0x' + n.toString(16).toUpperCase().padStart(6, '0');
}

/**
 * The data bytes of an answer telegram.
 * @param {number[]} frame - checksum included
 * @returns {number[]}
 */
function mvBody(frame) {
  // Length in the first byte, else in byte 3, else in bytes 4-5.
  const at = frame[0] & 0x3f ? 3 : frame[3] === 0 ? 6 : 4;
  return frame.slice(at, -1);
}

/**
 * One request to the DME.
 * @param {(out: number[], comm: object) => Promise<number[]>} exchange
 * @param {number[]} data - service and parameters, up to 63 bytes
 * @param {string} what - names the request in an error
 * @param {(text: string) => void} [trace]
 * @returns {Promise<number[]>} The answer past its service byte.
 * @throws {Error} With `nrc` set when the DME refuses.
 */
async function mvAsk(exchange, data, what, trace) {
  const out = [0x80 | data.length, MV_ADDRESS, MV_TESTER, ...data];
  const frame = await exchange(out, {
    concept: 0x10f,
    baud: 115200,
    timeout: MV_TIMEOUT_MS,
    repeats: 1,
  });
  const body = mvBody(frame);
  if (trace)
    trace(`${busTrace.hex(out)}  ->  ${busTrace.hex(frame.slice(0, 12))}`);
  if (body[0] === MV_NEGATIVE) {
    const code = body[2];
    const e = new Error(
      `the DME refused the ${what} (${MV_REFUSALS[code] || 'code 0x' + (code || 0).toString(16)})`
    );
    e.nrc = code;
    throw e;
  }
  if (body[0] !== data[0] + 0x40)
    throw new Error(`unexpected answer to the ${what}`);
  return body.slice(1);
}

/**
 * The parts named in a software identification read (22 F101).
 * @param {number[]} data - the answer past the identifier
 * @returns {{kind: string, id: number, version: string}[]}
 */
function mvParts(data) {
  const count = (data[2] << 8) | data[3];
  const at = data.length - count * 8;
  if (!count || at < 4)
    throw new Error('the software identification could not be read');
  const parts = [];
  for (let i = at; i < data.length; i += 8)
    parts.push({
      kind: MV_KINDS[data[i]] || `0x${data[i].toString(16)}`,
      id:
        ((data[i + 1] << 24) |
          (data[i + 2] << 16) |
          (data[i + 3] << 8) |
          data[i + 4]) >>>
        0,
      version: `${data[i + 5]}.${data[i + 6]}.${data[i + 7]}`,
    });
  return parts;
}

/** @returns {string} A part as text, e.g. "19DC 1.69.1". */
function mvPartText(part) {
  return part ? `${part.id.toString(16).toUpperCase()} ${part.version}` : '';
}

/**
 * Reads the DME's identity.
 * @param {Function} exchange
 * @param {(text: string) => void} [trace]
 * @returns {Promise<{supported: boolean, vin: string, hardware: string,
 *   bootloader: string, program: string, calibration: string}>}
 */
async function mvIdentify(exchange, trace) {
  const parts = mvParts(
    (
      await mvAsk(exchange, [MV_READ_ID, 0xf1, 0x01], 'identification', trace)
    ).slice(2)
  );
  const vin = await mvAsk(exchange, [MV_READ_ID, 0xf1, 0x90], 'VIN', trace)
    .then((d) => String.fromCharCode(...d.slice(2)).trim())
    .catch(() => '');
  const first = (kind) => parts.find((p) => p.kind === kind);
  const software = parts.filter((p) => p.kind === 'SWFL');
  const boot = first('BTLD');
  return {
    supported: !!boot && MV_BOOTLOADERS.includes(boot.id),
    vin,
    hardware: mvPartText(first('HWEL')),
    bootloader: mvPartText(boot),
    program: mvPartText(software[0]),
    calibration: mvPartText(software[1]),
  };
}

/**
 * Reads the calibration through the DME's memory read.
 * @param {Function} exchange
 * @param {{onBytes?: (done: number) => void, onTrace?: (t: string) => void}} [opts]
 * @returns {Promise<Uint8Array>} 512 KB, FF past what the DME gives out.
 */
async function mvReadCalibration(exchange, opts = {}) {
  const out = new Uint8Array(MV_CAL_LEN).fill(0xff);
  const len = MV_CAL_READABLE_END - MV_CAL_FROM;
  for (let at = 0; at < len;) {
    const n = Math.min(MV_CHUNK, len - at);
    const addr = MV_BASE + MV_CAL_FROM + at;
    const got = await mvAsk(
      exchange,
      [
        MV_READ_MEMORY,
        MV_MEMORY_FORMAT,
        addr >>> 24,
        (addr >>> 16) & 255,
        (addr >>> 8) & 255,
        addr & 255,
        n >> 8,
        n & 255,
      ],
      `read at ${mvHex(MV_CAL_FROM + at)}`,
      opts.onTrace
    );
    if (got.length !== n)
      throw new Error(
        `a read at ${mvHex(MV_CAL_FROM + at)} returned ${got.length} of ${n} bytes`
      );
    out.set(got, at);
    at += n;
    if (opts.onBytes) opts.onBytes(at, len);
  }
  if (out.subarray(0, len).every((b) => b === 0xff))
    throw new Error('the DME did not give out its calibration');
  return out;
}

/** Runs fn with the cable held for its requests. */
function mvSession(fn) {
  if (!webBus.connected) throw new Error('no cable connected');
  return withBusLock(() => fn((out, comm) => webBusRawExchange(out, comm)));
}

const mevd17 = {
  /** @param {{onTrace?: (t: string) => void}} [opts] */
  identify: (opts = {}) => mvSession((x) => mvIdentify(x, opts.onTrace)),
  /** Reads the calibration from the car; see mvReadCalibration. */
  readCalibration: (opts) => mvSession((x) => mvReadCalibration(x, opts)),
};

if (typeof module !== 'undefined' && module.exports)
  module.exports = { mevd17, mvIdentify, mvReadCalibration, mvParts };
