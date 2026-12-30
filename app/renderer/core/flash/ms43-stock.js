// MS43 over the stock DS2 server, as WinKFP does it: keyless reads, and
// seed/key, erase, block writes and checks for a flash.
// - Never erase or write the boot block (chip offsets below 0x10000).
// - Correct the calibration checksum before anything is sent.
/* exported ms43Stock */

/** Bytes per read telegram. */
const M43S_READ_CHUNK = 0x78;
const M43S_READ_TIMEOUT_MS = 3000;
const M43S_RETRIES = 3;
const M43S_RETRY_DELAY_MS = 100;

/**
 * The address the stock server reads for a chip offset: below 0xC000 and
 * the cal sector at their own address, the rest through the 0x080000 window.
 * @param {number} off
 * @returns {number}
 */
function m43sRaw(off) {
  return off < 0xc000 || off >= 0x70000 ? off : 0x080000 + off;
}

/** @param {number} n @returns {string} */
function m43sHex(n) {
  return '0x' + n.toString(16).toUpperCase().padStart(6, '0');
}

/**
 * Read flash through the stock server's memory read (job 06), no key needed.
 * @param {Ds2Wire} wire
 * @param {number} off - chip offset
 * @param {number} len
 * @param {(done: number) => void} [onBytes]
 * @returns {Promise<Uint8Array>}
 */
async function m43sRead(wire, off, len, onBytes) {
  const out = new Uint8Array(len);
  for (let at = 0; at < len;) {
    // A read stays inside one 4 KB page, so it never spans two address windows.
    const page = 0x1000 - ((off + at) % 0x1000);
    const n = Math.min(M43S_READ_CHUNK, len - at, page);
    const raw = m43sRaw(off + at);
    const payload = [
      0x06,
      0x00,
      (raw >> 16) & 255,
      (raw >> 8) & 255,
      raw & 255,
      n,
    ];
    let last = null;
    let got = null;
    for (let attempt = 0; attempt < M43S_RETRIES && !got; attempt++) {
      try {
        const r = await wire.transfer(
          DS2_ADDRESS.dme,
          payload,
          M43S_READ_TIMEOUT_MS
        );
        if (ds2Status(r) !== DS2_STATUS.ok)
          throw new Error(
            `the DME refused a read at ${m43sHex(off + at)}: ${busTrace.hex(r.slice(0, 8))}`
          );
        if (r.length - 4 < n)
          throw new Error(
            `a read at ${m43sHex(off + at)} returned ${Math.max(0, r.length - 4)} of ${n} bytes`
          );
        got = r.slice(3, 3 + n);
      } catch (e) {
        last = e;
        if (attempt + 1 < M43S_RETRIES) await bmwSleep(M43S_RETRY_DELAY_MS);
      }
    }
    if (!got) throw last;
    out.set(got, at);
    at += n;
    if (onBytes) onBytes(at);
  }
  return out;
}

// ---- writing ----
const M43S_TIMEOUT_MS = 1000;
const M43S_ERASE_TIMEOUT_MS = 60000;
const M43S_BUSY_MS = 100;
/** How long the DME may answer BUSY to the unlock after a restart. */
const M43S_UNLOCK_WAIT_MS = 20000;
/** Largest data block a write telegram carries. */
const M43S_BLOCK_MAX = 118;
/** Seed request length: the key needs a 0x2E-byte reply. */
const M43S_SEED_LEN = 0x2e;
/** Sub-statuses that mean the flash is not usable before an erase. */
const M43S_PRECHECK_FAULTS = [2, 3, 4, 5, 6, 9];
/** Raw start and length of each region; their last bytes are left to the DME. */
const M43S_PROGRAM = { raw: 0x090000, chip: 0x10000, len: 0x5fff0 };
const M43S_CAL = { raw: 0x070000, chip: 0x70000, len: 0xffef };

const m43sOk = (sub) => sub === 1 || (sub != null && sub >= 0x80);
const m43sCmd = (sub, raw) => [
  0x07,
  sub,
  (raw >> 16) & 255,
  (raw >> 8) & 255,
  raw & 255,
  0x00,
];

/**
 * One telegram, sent again while the DME answers BUSY.
 * @returns {Promise<number[]>}
 */
async function m43sAsk(
  wire,
  payload,
  what,
  timeoutMs = M43S_TIMEOUT_MS,
  busyMs = 60000
) {
  const until = Date.now() + busyMs;
  for (;;) {
    const r = await wire.transfer(DS2_ADDRESS.dme, payload, timeoutMs);
    const st = ds2Status(r);
    if (st === DS2_STATUS.ok) return r;
    if (st === DS2_STATUS.busy && Date.now() < until) {
      await bmwSleep(M43S_BUSY_MS);
      continue;
    }
    throw new Error(
      `the DME refused the ${what} (${busTrace.hex(r.slice(0, 10))})`
    );
  }
}

/** Seed and key; the DME answers BUSY for its first seconds after a restart. */
async function m43sUnlock(wire) {
  const z = new Date().getSeconds() % M43S_SEED_LEN;
  const r = await m43sAsk(
    wire,
    [0x90, 0x42, 0x4d, 0x57, z],
    'unlock request',
    M43S_TIMEOUT_MS,
    M43S_UNLOCK_WAIT_MS
  );
  if (r[1] === 5 && r[3] === 0) return;
  if (r[1] !== M43S_SEED_LEN)
    throw new Error(
      `unexpected reply to the unlock request (${busTrace.hex(r.slice(0, 10))})`
    );
  const key = [0, 1, 2, 3].map(
    (i) => (r[0x12 + i] + r[0x29 + i] + r[(z + i) % M43S_SEED_LEN]) & 0xff
  );
  const k = await m43sAsk(wire, [0x90, ...key], 'unlock key');
  if (k[1] !== 5 || k[3] !== 0)
    throw new Error(
      `the DME did not accept the key (${busTrace.hex(k.slice(0, 10))})`
    );
}

/** Data bytes per write, as the DME reports it. */
async function m43sBlockLength(wire) {
  try {
    const info = await m43sAsk(wire, [0x0d], 'block length');
    const r = await m43sAsk(
      wire,
      [0x06, 0x00, info[0x42], info[0x43], info[0x44], 0x01],
      'block length'
    );
    const v = r[3];
    const n = v > 9 ? v - 9 : v;
    return n > 0 && n < M43S_BLOCK_MAX ? n : M43S_BLOCK_MAX;
  } catch (e) {
    return M43S_BLOCK_MAX;
  }
}

/** Erase one region. */
async function m43sErase(wire, region) {
  const r = await m43sAsk(
    wire,
    m43sCmd(0x06, region.raw),
    'erase',
    M43S_ERASE_TIMEOUT_MS
  );
  if (!m43sOk(ds2SubStatus(r)))
    throw new Error(
      `the DME did not erase ${m43sHex(region.raw)}: ${ds2DescribeSubStatus(ds2SubStatus(r))}`
    );
}

/** Write one region from a full-flash image, skipping blank blocks. */
async function m43sWriteRegion(wire, region, image, block, onBytes) {
  for (let at = 0; at < region.len;) {
    const n = Math.min(block, region.len - at);
    const data = image.subarray(region.chip + at, region.chip + at + n);
    if (data.some((b) => b !== 0xff)) {
      const raw = region.raw + at;
      const r = await m43sAsk(
        wire,
        [
          0x07,
          0x02,
          (raw >> 16) & 255,
          (raw >> 8) & 255,
          raw & 255,
          n,
          ...data,
        ],
        'write'
      );
      if (!m43sOk(ds2SubStatus(r)) || r[7] !== n)
        throw new Error(
          `write rejected at ${m43sHex(raw)}: ${ds2DescribeSubStatus(ds2SubStatus(r))}`
        );
    }
    at += n;
    if (onBytes) onBytes(at);
  }
}

/** The DME's own check of a written region; it ends the write. */
async function m43sFinish(wire, region) {
  const r = await m43sAsk(
    wire,
    m43sCmd(0x0f, region.raw),
    'finish check',
    M43S_ERASE_TIMEOUT_MS
  );
  const sub = ds2SubStatus(r);
  if (sub !== 1)
    throw new Error(
      `the DME did not confirm ${m43sHex(region.raw)}: ${ds2DescribeSubStatus(sub)}`
    );
}

/** The DME's own checksum test after a write. */
async function m43sChecksumStatus(wire) {
  const r = await m43sAsk(wire, [0x0a], 'checksum check');
  if (r[3] !== 0)
    throw new Error(`the DME reports the checksum wrong (result ${r[3]})`);
}

/**
 * Flash regions in WinKFP's order: unlock, pre-check, then erase, write and
 * finish each region, then the checksum check.
 * @param {Uint8Array} image - 512 KB with checksums set
 * @param {Array<'program'|'cal'>} which
 * @param {{stage: (s: string) => void, progress: (pct: number, what: string) => void, note: (s: string) => void}} c
 */
async function m43sFlash(wire, image, which, c) {
  const regions = which.map((w) => (w === 'program' ? M43S_PROGRAM : M43S_CAL));
  c.stage('Requesting Security Access');
  await m43sUnlock(wire);
  const block = await m43sBlockLength(wire);
  c.note(`Write blocks of ${block} bytes`);
  const pre = await m43sAsk(
    wire,
    m43sCmd(0x0f, regions[0].raw),
    'flash status'
  );
  if (M43S_PRECHECK_FAULTS.includes(ds2SubStatus(pre)))
    throw new Error(
      `the DME reports a flash fault before the erase (${ds2DescribeSubStatus(ds2SubStatus(pre))}); nothing was erased`
    );
  for (const region of regions) {
    const isCal = region === M43S_CAL;
    const label = regions.length > 1 ? (isCal ? 'Calibration' : 'Program') : '';
    c.note(`PHASE: erase ${m43sHex(region.raw)}`);
    c.stage(label && isCal ? 'Erasing Calibration' : 'Erasing Flash');
    await m43sErase(wire, region);
    c.note(
      `PHASE: write ${m43sHex(region.raw)}..${m43sHex(region.raw + region.len - 1)}`
    );
    c.stage(label ? `Flashing ${label}` : 'Flashing ECU');
    const what = label ? `Flashing ${label.toLowerCase()}` : 'Flashing';
    await m43sWriteRegion(wire, region, image, block, (n) =>
      c.progress(Math.floor((n * 100) / region.len), what)
    );
    await m43sFinish(wire, region);
  }
  c.stage('Checking checksum');
  await m43sChecksumStatus(wire);
}

const ms43Stock = {
  READ_CHUNK: M43S_READ_CHUNK,
  raw: m43sRaw,
  /**
   * Read flash off the car.
   * @param {number} off - chip offset
   * @param {number} len
   * @param {{onBytes?: (done: number) => void, onTrace?: (t: string) => void}} [opts]
   * @returns {Promise<Uint8Array>}
   */
  read(off, len, opts = {}) {
    return ds2WireSession((wire) => m43sRead(wire, off, len, opts.onBytes), {
      trace: opts.onTrace,
    });
  },
  /**
   * Stock reads and plain requests in one session on the cable.
   * @param {(io: {read: (at: number, n: number) => Promise<Uint8Array>,
   *   ask: (payload: number[]) => Promise<?number[]>}) => Promise<T>} fn -
   *   ask answers a request's data bytes, or null when the DME refuses it
   * @param {{onTrace?: (t: string) => void}} [opts]
   * @returns {Promise<T>}
   * @template T
   */
  session(fn, opts = {}) {
    return ds2WireSession(
      (wire) =>
        fn({
          read: (at, n) => m43sRead(wire, at, n),
          ask: async (payload) => {
            const r = await wire.transfer(
              DS2_ADDRESS.dme,
              payload,
              M43S_TIMEOUT_MS
            );
            return ds2Status(r) === DS2_STATUS.ok
              ? Array.from(r.slice(3, -1))
              : null;
          },
        }),
      { trace: opts.onTrace }
    );
  },
  /**
   * Write the program and calibration, or the calibration alone.
   * @param {Uint8Array} image - 512 KB with checksums set; only the chosen regions are sent
   * @param {Array<'program'|'cal'>} which
   * @param {{stage?: Function, progress?: Function, note?: Function, onTrace?: Function}} c
   * @returns {Promise<void>}
   */
  flash(image, which, c = {}) {
    if (!image || image.length !== 0x80000)
      throw new Error('the image is not 512 KB');
    const cb = {
      stage: c.stage || (() => {}),
      progress: c.progress || (() => {}),
      note: c.note || (() => {}),
    };
    return ds2WireSession((wire) => m43sFlash(wire, image, which, cb), {
      trace: c.onTrace,
    });
  },
};

if (typeof module !== 'undefined' && module.exports)
  module.exports = { ms43Stock, m43sRaw };
