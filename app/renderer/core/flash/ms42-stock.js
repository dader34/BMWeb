// MS42 over the stock DS2 server, as WinKFP does it: keyless reads, and
// seed/key, erase, block writes and checks for a flash.
// - Never erase or write the boot block (chip offsets below 0x10000).
// - Correct the checksums before anything is sent.
/* exported ms42Stock */

/** Bytes per read telegram. */
const M42S_READ_CHUNK = 0x78;
const M42S_READ_TIMEOUT_MS = 3000;
const M42S_RETRIES = 3;
const M42S_RETRY_DELAY_MS = 100;

/** Flash the stock read cannot reach: these addresses answer with RAM and registers. */
const M42S_UNREADABLE = [0xc000, 0x10000];

/** @param {number} n @returns {string} */
function m42sHex(n) {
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
async function m42sRead(wire, off, len, onBytes) {
  const out = new Uint8Array(len).fill(0xff);
  for (let at = 0; at < len;) {
    // A read stays inside one 4 KB page, so it never spans the unreadable area's edge.
    const page = 0x1000 - ((off + at) % 0x1000);
    const n = Math.min(M42S_READ_CHUNK, len - at, page);
    if (off + at >= M42S_UNREADABLE[0] && off + at < M42S_UNREADABLE[1]) {
      at += n;
      if (onBytes) onBytes(at);
      continue;
    }
    const raw = off + at;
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
    for (let attempt = 0; attempt < M42S_RETRIES && !got; attempt++) {
      try {
        const r = await wire.transfer(
          DS2_ADDRESS.dme,
          payload,
          M42S_READ_TIMEOUT_MS
        );
        if (ds2Status(r) !== DS2_STATUS.ok)
          throw new Error(
            `the DME refused a read at ${m42sHex(off + at)}: ${busTrace.hex(r.slice(0, 8))}`
          );
        if (r.length - 4 < n)
          throw new Error(
            `a read at ${m42sHex(off + at)} returned ${Math.max(0, r.length - 4)} of ${n} bytes`
          );
        got = r.slice(3, 3 + n);
      } catch (e) {
        last = e;
        if (attempt + 1 < M42S_RETRIES) await bmwSleep(M42S_RETRY_DELAY_MS);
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
const M42S_TIMEOUT_MS = 1000;
const M42S_ERASE_TIMEOUT_MS = 60000;
const M42S_BUSY_MS = 100;
/** How long the DME may answer BUSY to the unlock after a restart. */
const M42S_UNLOCK_WAIT_MS = 20000;
/** Largest data block a write telegram carries. */
const M42S_BLOCK_MAX = 118;
/** Seed request length: the key needs a 0x2E-byte reply. */
const M42S_SEED_LEN = 0x2e;
/** Sub-statuses that mean the flash is not usable before an erase. */
const M42S_PRECHECK_FAULTS = [2, 3, 4, 5, 6, 9];
/** Check result of a good program whose calibration is not written yet. */
const M42S_PROGRAM_ALONE = 14;
/**
 * Each region: the address its erase and check take, and the [start, end)
 * runs written. The bytes between and after the runs are left to the DME.
 */
const M42S_PROGRAM = {
  at: 0x011000,
  runs: [
    [0x11000, 0x40000],
    [0x5002c, 0x80000],
  ],
};
const M42S_CAL = { at: 0x048000, runs: [[0x48000, 0x4ff00]] };
const m42sLen = (region) => region.runs.reduce((n, [a, z]) => n + z - a, 0);

const m42sOk = (sub) => sub === 1 || (sub != null && sub >= 0x80);
const m42sCmd = (sub, raw) => [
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
async function m42sAsk(
  wire,
  payload,
  what,
  timeoutMs = M42S_TIMEOUT_MS,
  busyMs = 60000
) {
  const until = Date.now() + busyMs;
  for (;;) {
    const r = await wire.transfer(DS2_ADDRESS.dme, payload, timeoutMs);
    const st = ds2Status(r);
    if (st === DS2_STATUS.ok) return r;
    if (st === DS2_STATUS.busy && Date.now() < until) {
      await bmwSleep(M42S_BUSY_MS);
      continue;
    }
    throw new Error(
      `the DME refused the ${what} (${busTrace.hex(r.slice(0, 10))})`
    );
  }
}

/** Seed and key; the DME answers BUSY for its first seconds after a restart. */
async function m42sUnlock(wire) {
  const z = new Date().getSeconds() % M42S_SEED_LEN;
  const r = await m42sAsk(
    wire,
    [0x90, 0x42, 0x4d, 0x57, z],
    'unlock request',
    M42S_TIMEOUT_MS,
    M42S_UNLOCK_WAIT_MS
  );
  if (r[1] === 5 && r[3] === 0) return;
  if (r[1] !== M42S_SEED_LEN)
    throw new Error(
      `unexpected reply to the unlock request (${busTrace.hex(r.slice(0, 10))})`
    );
  const key = [0, 1, 2, 3].map(
    (i) => (r[0x12 + i] + r[0x29 + i] + r[(z + i) % M42S_SEED_LEN]) & 0xff
  );
  const k = await m42sAsk(wire, [0x90, ...key], 'unlock key');
  if (k[1] !== 5 || k[3] !== 0)
    throw new Error(
      `the DME did not accept the key (${busTrace.hex(k.slice(0, 10))})`
    );
}

/** Data bytes per write, as the DME reports it. */
async function m42sBlockLength(wire) {
  try {
    const info = await m42sAsk(wire, [0x0d], 'block length');
    const r = await m42sAsk(
      wire,
      [0x06, 0x00, info[0x42], info[0x43], info[0x44], 0x01],
      'block length'
    );
    const v = r[3];
    const n = v > 9 ? v - 9 : v;
    return n > 0 && n < M42S_BLOCK_MAX ? n : M42S_BLOCK_MAX;
  } catch (e) {
    return M42S_BLOCK_MAX;
  }
}

/** Erase one region. */
async function m42sErase(wire, region) {
  const r = await m42sAsk(
    wire,
    m42sCmd(0x06, region.at),
    'erase',
    M42S_ERASE_TIMEOUT_MS
  );
  if (!m42sOk(ds2SubStatus(r)))
    throw new Error(
      `the DME did not erase ${m42sHex(region.at)}: ${ds2DescribeSubStatus(ds2SubStatus(r))}`
    );
}

/** Write one region from a full-flash image, skipping blank blocks. */
async function m42sWriteRegion(wire, region, image, block, onBytes) {
  let done = 0;
  for (const [start, end] of region.runs) {
    for (let raw = start; raw < end;) {
      const n = Math.min(block, end - raw);
      const data = image.subarray(raw, raw + n);
      if (data.some((b) => b !== 0xff)) {
        const r = await m42sAsk(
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
        if (!m42sOk(ds2SubStatus(r)) || r[7] !== n)
          throw new Error(
            `write rejected at ${m42sHex(raw)}: ${ds2DescribeSubStatus(ds2SubStatus(r))}`
          );
      }
      raw += n;
      done += n;
      if (onBytes) onBytes(done);
    }
  }
}

/**
 * The DME's own check of a written region; it ends the write.
 * @param {boolean} [alone] - accept a program whose calibration is still to come
 */
async function m42sFinish(wire, region, alone) {
  const r = await m42sAsk(
    wire,
    m42sCmd(0x0f, region.at),
    'finish check',
    M42S_ERASE_TIMEOUT_MS
  );
  const sub = ds2SubStatus(r);
  if (sub !== 1 && !(alone && sub === M42S_PROGRAM_ALONE))
    throw new Error(
      `the DME did not confirm ${m42sHex(region.at)}: ${ds2DescribeSubStatus(sub)}`
    );
}

/** The DME's own checksum test after a write. */
async function m42sChecksumStatus(wire) {
  const r = await m42sAsk(wire, [0x0a], 'checksum check');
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
async function m42sFlash(wire, image, which, c) {
  const regions = which.map((w) => (w === 'program' ? M42S_PROGRAM : M42S_CAL));
  c.stage('Requesting Security Access');
  await m42sUnlock(wire);
  const block = await m42sBlockLength(wire);
  c.note(`Write blocks of ${block} bytes`);
  const pre = await m42sAsk(wire, m42sCmd(0x0f, regions[0].at), 'flash status');
  if (M42S_PRECHECK_FAULTS.includes(ds2SubStatus(pre)))
    throw new Error(
      `the DME reports a flash fault before the erase (${ds2DescribeSubStatus(ds2SubStatus(pre))}); nothing was erased`
    );
  for (const region of regions) {
    const isCal = region === M42S_CAL;
    const label = regions.length > 1 ? (isCal ? 'Calibration' : 'Program') : '';
    c.note(`PHASE: erase ${m42sHex(region.at)}`);
    c.stage(label && isCal ? 'Erasing Calibration' : 'Erasing Flash');
    await m42sErase(wire, region);
    c.note(
      `PHASE: write ${region.runs.map(([a, z]) => `${m42sHex(a)}..${m42sHex(z - 1)}`).join(', ')}`
    );
    c.stage(label ? `Flashing ${label}` : 'Flashing ECU');
    const what = label ? `Flashing ${label.toLowerCase()}` : 'Flashing';
    const len = m42sLen(region);
    await m42sWriteRegion(wire, region, image, block, (n) =>
      c.progress(Math.floor((n * 100) / len), what)
    );
    await m42sFinish(wire, region, !isCal && regions.length > 1);
  }
  if (regions.length > 1) await m42sFinish(wire, M42S_PROGRAM);
  c.stage('Checking checksum');
  await m42sChecksumStatus(wire);
}

const ms42Stock = {
  READ_CHUNK: M42S_READ_CHUNK,
  UNREADABLE: M42S_UNREADABLE,
  /**
   * Read flash off the car.
   * @param {number} off - chip offset
   * @param {number} len
   * @param {{onBytes?: (done: number) => void, onTrace?: (t: string) => void}} [opts]
   * @returns {Promise<Uint8Array>}
   */
  read(off, len, opts = {}) {
    return ds2WireSession((wire) => m42sRead(wire, off, len, opts.onBytes), {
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
          read: (at, n) => m42sRead(wire, at, n),
          ask: async (payload) => {
            const r = await wire.transfer(
              DS2_ADDRESS.dme,
              payload,
              M42S_TIMEOUT_MS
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
    return ds2WireSession((wire) => m42sFlash(wire, image, which, cb), {
      trace: c.onTrace,
    });
  },
};

if (typeof module !== 'undefined' && module.exports)
  module.exports = { ms42Stock };
