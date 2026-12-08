// Installs live tune (editing calibration values in RAM while running) into
// the stock 0044570 MS45 program, plus a copy of the calibration and a pool
// of RAM for picked single values.
//
// - Refuses unless the program is stock or a known live tune build.
// - Make it the last change to the pair: it redoes the ROM-test sum.
/* exported liveTunePatch */

const LT_FLASH_LENGTH = 0x100000;
const LT_MPC_LENGTH = 0x70000;
const LT_CAL_START = 0x40000;
const LT_CAL_LENGTH = 0x1d000;
const LT_CAL_MARKS = 0x5ff80; // loader's valid marks
const LT_ROMTEST_SUM = 0x60600;
const LT_ROMTEST_RANGES = 0x60608;
const LT_ROMTEST_SEED = 0x0123456789abcdefn;
const LT_EXT = 0xfff00000;
const LT_LOAD_SIZE = { 32: 4, 34: 1, 40: 2, 42: 2 }; // lwz lbz lhz lha
const LT_TWI = 3;

const ltData =
  typeof liveTuneBlob !== 'undefined'
    ? liveTuneBlob
    : require('../generated/livetune-blob.js').liveTuneBlob;
const ltChecksums =
  typeof ms45Checksums !== 'undefined'
    ? ms45Checksums
    : require('../ms45/ms45.js').ms45Checksums;
const ltBytes =
  typeof bytes !== 'undefined' ? bytes : require('../bytes/index.mjs');

/** The patch as [offset, bytes] runs. */
let _ltRuns = null;
function _ltFootprint() {
  if (!_ltRuns)
    _ltRuns = {
      ext: ltData.ext.map(([at, hex]) => [at, ltBytes.hexToBytes(hex)]),
      mpc: ltData.mpc.map(([at, hex]) => [at, ltBytes.hexToBytes(hex)]),
    };
  return _ltRuns;
}

/**
 * The single-value load sites and the calibration bytes each reads.
 * @returns {Array<{ext:boolean, at:number, stock:number, op:number, rd:number, offset:number, size:number}>}
 */
let _ltSiteList = null;
function _ltSites() {
  if (_ltSiteList) return _ltSiteList;
  const hex = ltData.sites;
  const p = ltData.pool;
  _ltSiteList = [];
  for (let i = 0; i < hex.length; i += 16) {
    const loc = parseInt(hex.slice(i, i + 8), 16);
    const stock = parseInt(hex.slice(i + 8, i + 16), 16) >>> 0;
    const d = ((stock & 0xffff) << 16) >> 16;
    _ltSiteList.push({
      ext: loc >= 0x80000000,
      at: loc & 0x7fffffff,
      stock,
      op: stock >>> 26,
      rd: (stock >>> 21) & 31,
      offset: (p.r2 + d - p.calBase) >>> 0,
      size: LT_LOAD_SIZE[stock >>> 26],
    });
  }
  return _ltSiteList;
}

/**
 * The calibration ranges the single-value loads read, merged where they overlap.
 * @returns {Array<[number, number]>} [start, end) pairs.
 */
let _ltRangeList = null;
function liveTuneRanges() {
  if (_ltRangeList) return _ltRangeList;
  const spans = _ltSites()
    .map((s) => [s.offset, s.offset + s.size])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out = [];
  for (const [lo, hi] of spans) {
    const last = out[out.length - 1];
    if (last && lo < last[1]) last[1] = Math.max(last[1], hi);
    else out.push([lo, hi]);
  }
  _ltRangeList = out;
  return out;
}

/** Range starts pooled by default. */
function liveTuneDefaultPool() {
  const out = [];
  for (let i = 0; i < ltData.defaultPool.length; i += 4)
    out.push(parseInt(ltData.defaultPool.slice(i, i + 4), 16));
  return out;
}

/**
 * The range starts a pair's pool lists, or null.
 * @param {Uint8Array} flash
 * @returns {number[]|null}
 */
function liveTunePoolOf(flash) {
  const t = ltData.pool.table;
  if (
    flash.length !== LT_FLASH_LENGTH ||
    ltBytes.be32(flash, t) !== ltData.pool.magic
  )
    return null;
  const n = (flash[t + 4] << 8) | flash[t + 5];
  const out = [];
  for (let i = 0; i < n; i++)
    out.push((flash[t + 16 + 4 * i] << 8) | flash[t + 17 + 4 * i]);
  return out;
}

/**
 * Place each chosen range in the pool, in calibration order.
 * @param {number[]} starts - Range starts.
 * @returns {Map<number, {end:number, at:number}>} start -> end and pool offset.
 * @throws {Error} An unknown start, or too much for the pool.
 */
function liveTunePoolLayout(starts) {
  const ends = new Map(liveTuneRanges());
  const layout = new Map();
  let at = 0;
  for (const lo of [...new Set(starts)].sort((a, b) => a - b)) {
    const hi = ends.get(lo);
    if (hi === undefined)
      throw new Error(
        `0x${lo.toString(16)} is not a value live tune can give RAM. Nothing was written.`
      );
    layout.set(lo, { end: hi, at });
    at += hi - lo;
  }
  if (at > ltData.pool.to - ltData.pool.from)
    throw new Error(
      `The values picked need ${at} bytes; the pool holds ${ltData.pool.to - ltData.pool.from}. Nothing was written.`
    );
  return layout;
}

function _ltSiteWord(flash, mpc, s) {
  return ltBytes.be32(s.ext ? flash : mpc, s.at);
}

/** Whether a site holds its stock load, a re-pointed one, or its trap. */
function _ltSiteKnown(w, s) {
  if (w === s.stock) return true;
  if (
    w >>> 26 === s.op &&
    ((w >>> 21) & 31) === s.rd &&
    ((w >>> 16) & 31) === 13
  )
    return true;
  return (
    w >>> 26 === LT_TWI &&
    ((w >>> 21) & 31) >= 28 &&
    ((w >>> 16) & 31) === s.rd &&
    (w & 0xffff) === (s.stock & 0xffff)
  );
}

/**
 * What the pair holds: 'stock', a live tune build name, or null.
 * @param {Uint8Array} flash - External image.
 * @param {Uint8Array} mpc - MPC image.
 * @returns {string|null}
 */
function liveTuneSurvey(flash, mpc) {
  if (flash.length !== LT_FLASH_LENGTH || mpc.length !== LT_MPC_LENGTH)
    return null;
  const fp = _ltFootprint();
  const crc = ltBytes.crc32Zlib([
    ...fp.ext.map(([at, b]) => flash.subarray(at, at + b.length)),
    ...fp.mpc.map(([at, b]) => mpc.subarray(at, at + b.length)),
  ]);
  const names = Object.keys(ltData.known).filter(
    (k) => ltData.known[k] === crc
  );
  if (!names.length) return null;
  const sites = _ltSites();
  const words = sites.map((s) => _ltSiteWord(flash, mpc, s));
  if (words.some((w, i) => !_ltSiteKnown(w, sites[i]))) return null;
  if (names.length === 1) return names[0];
  // builds with and without traps differ only in their sites
  const traps = words.some((w) => w >>> 26 === LT_TWI);
  return names.find((n) => n.endsWith('-notraps') !== traps) || names[0];
}

/** The safety monitor's 64-bit ROM-test sum. */
function _ltRomTestSum(flash, mpc) {
  let total = LT_ROMTEST_SEED;
  for (let i = 0; i < 3; i++) {
    const start = ltBytes.be32(flash, LT_ROMTEST_RANGES + 8 * i);
    const end = ltBytes.be32(flash, LT_ROMTEST_RANGES + 8 * i + 4);
    const img = start < LT_EXT ? mpc : flash;
    const base = start < LT_EXT ? 0 : LT_EXT;
    for (let a = start; a < end; a += 4)
      total =
        (total + BigInt(ltBytes.be32(img, a - base))) & 0xffffffffffffffffn;
  }
  return total;
}

/** A calibration's monitor sum, 8 bytes big-endian. */
function _ltMonitorSum(cal) {
  const m = ltData.monitor;
  let total = LT_ROMTEST_SEED;
  for (let a = m.from; a < m.to; a += 4)
    total = (total + BigInt(ltBytes.be32(cal, a))) & 0xffffffffffffffffn;
  const out = new Uint8Array(8);
  for (let i = 7; i >= 0; i--) {
    out[i] = Number(total & 0xffn);
    total >>= 8n;
  }
  return out;
}

function _ltPut32(img, at, v) {
  img[at] = (v >>> 24) & 0xff;
  img[at + 1] = (v >>> 16) & 0xff;
  img[at + 2] = (v >>> 8) & 0xff;
  img[at + 3] = v & 0xff;
}

/**
 * Re-point pooled loads into the pool, reset the rest, and write the pool table.
 * @param {Uint8Array} f - External image, changed in place.
 * @param {Uint8Array} m - MPC image, changed in place.
 * @param {Map<number, {end:number, at:number}>} layout
 */
function _ltLayPool(f, m, layout) {
  const p = ltData.pool;
  const starts = [...layout.keys()];
  const home = (off) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (starts[mid] <= off) lo = mid + 1;
      else hi = mid - 1;
    }
    const s = starts[hi];
    return s !== undefined && off < layout.get(s).end ? s : null;
  };
  for (const s of _ltSites()) {
    const h = home(s.offset);
    let w = s.stock;
    if (h !== null) {
      const d = p.from + layout.get(h).at + (s.offset - h) - p.r13;
      w = ((s.op << 26) | (s.rd << 21) | (13 << 16) | (d & 0xffff)) >>> 0;
    }
    _ltPut32(s.ext ? f : m, s.at, w);
  }
  const body = new Uint8Array(4 * layout.size);
  let i = 0;
  for (const [lo, e] of layout) {
    const v = ((e.end - lo - 1) << 12) | e.at;
    body.set([lo >> 8, lo & 0xff, v >> 8, v & 0xff], 4 * i++);
  }
  f.fill(0xff, p.table, p.tableEnd);
  _ltPut32(f, p.table, p.magic);
  f.set([layout.size >> 8, layout.size & 0xff, 0, 0], p.table + 4);
  _ltPut32(f, p.table + 8, p.from);
  _ltPut32(f, p.table + 12, ltBytes.crc32Zlib(body));
  f.set(body, p.table + 16);
}

/**
 * The pair with live tune installed; throws, changing nothing, on a pair it can't take.
 * @param {Uint8Array} flash - External image, every other edit made.
 * @param {Uint8Array} mpc - MPC image.
 * @param {{pool?: number[]}} [opts] - Range starts to pool.
 * @returns {{flash: Uint8Array, mpc: Uint8Array, from: string, pooled: number}}
 */
function liveTuneSplice(flash, mpc, opts = {}) {
  const from = liveTuneSurvey(flash, mpc);
  if (!from)
    throw new Error(
      'The loaded program is not the stock 0044570 program. Nothing was written.'
    );
  const layout = liveTunePoolLayout(opts.pool || liveTuneDefaultPool());
  const f = Uint8Array.from(flash);
  const m = Uint8Array.from(mpc);
  // the calibration exactly as flashed, so the copy matches it
  const cal = ltChecksums.signParameters(
    ltChecksums.correctParameterChecksums(
      f.slice(LT_CAL_START, LT_CAL_START + LT_CAL_LENGTH)
    )
  );
  const gl = ltData.goldLength;
  if (
    cal.subarray(gl).some((x) => x !== 0xff) ||
    f
      .subarray(LT_CAL_START + LT_CAL_LENGTH, LT_CAL_MARKS)
      .some((x) => x !== 0xff)
  )
    throw new Error(
      'The tune has data past 0x18000, which a live tune save would not keep. Nothing was written.'
    );
  const mon = ltData.monitor;
  const want = _ltMonitorSum(cal);
  if (cal.subarray(mon.at, mon.at + 8).some((x, i) => x !== want[i]))
    throw new Error(
      "The tune's safety-monitor sum is not right. Nothing was written."
    );
  if (
    ltBytes.be32(f, mon.table) !== (0xffe40000 + mon.from) >>> 0 ||
    ltBytes.be32(f, mon.table + 4) !== (0xffe40000 + mon.to) >>> 0
  )
    throw new Error(
      'The safety monitor does not sum the range a live tune save keeps in step. Nothing was written.'
    );
  const room = f.subarray(ltData.goldAt, ltData.goldAt + gl);
  if (
    room.some((x) => x !== 0xff) &&
    room.subarray(0, 0x40).some((x, i) => x !== cal[i])
  )
    throw new Error(
      `ext 0x${ltData.goldAt.toString(16)} holds neither a calibration copy nor nothing. Nothing was written.`
    );
  const fp = _ltFootprint();
  for (const [at, b] of fp.ext) f.set(b, at);
  for (const [at, b] of fp.mpc) m.set(b, at);
  _ltLayPool(f, m, layout);
  f.set(cal, LT_CAL_START);
  f.set(cal.subarray(0, gl), ltData.goldAt);
  let sum = _ltRomTestSum(f, m);
  for (let i = 7; i >= 0; i--) {
    f[LT_ROMTEST_SUM + i] = Number(sum & 0xffn);
    sum >>= 8n;
  }
  return { flash: f, mpc: m, from, pooled: layout.size };
}

const liveTunePatch = {
  VERSION: ltData.version,
  NAME: ltData.name,
  POOL_BYTES: ltData.pool.to - ltData.pool.from,
  survey: liveTuneSurvey,
  splice: liveTuneSplice,
  ranges: liveTuneRanges,
  defaultPool: liveTuneDefaultPool,
  poolOf: liveTunePoolOf,
  poolLayout: liveTunePoolLayout,
  /** A survey result in words. */
  describe(from) {
    if (from === 'stock') return 'the stock program';
    const m = /^livetune(\d+)(-notraps)?$/.exec(from || '');
    return m ? `live tune ${m[1]}${m[2] ? ' (no traps)' : ''}` : 'unknown';
  },
};

if (typeof window !== 'undefined') window.liveTunePatch = liveTunePatch;
if (typeof module !== 'undefined' && module.exports)
  module.exports = { liveTunePatch };
