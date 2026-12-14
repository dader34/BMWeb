// MS43 checksums: the CRC-16 and the 32-bit word sum the DME keeps for its
// program and its calibration. Offsets are chip offsets in the 512 KB flash.
// - Never write a calibration or program these do not hold for.
/* exported ms43Checksum */

const M43C_FLASH_LEN = 0x80000;
const M43C_CAL = 0x70000;
const M43C_CAL_LEN = 0x10000;

/** Calibration CRC: stored at cal+0x3FE0, its range count and ranges after it, seed at cal+0x0C. */
const M43C_CAL_CRC = 0x3fe0;
const M43C_CAL_CRC_SEED = 0x000c;
/** Calibration word sum: stored at cal+0x2FFC; seed and ranges in the program at 0x6FDB8. */
const M43C_CAL_SUM = 0x2ffc;
/** The program bytes the calibration word sum is defined by. */
const M43C_CAL_SUM_REF = 0x6fdb8;
const M43C_CAL_SUM_REF_LEN = 40;
/** Program word sum: stored at 0x6FDAE, seed at 0x6FDB2, two ranges at 0x6FDBE. */
const M43C_PROG_SUM = 0x6fdae;
const M43C_PROG_SUM_SEED = 0x6fdb2;
const M43C_PROG_SUM_RANGES = 0x6fdbe;
/** Program CRC: stored at 0x6FDE0; where its seed sits is at 0x6ED42. */
const M43C_PROG_CRC = 0x6fde0;
const M43C_PROG_CRC_SEED_PTR = 0x6ed42;

const M43C_TABLE = (() => {
  const t = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let v = i;
    for (let k = 0; k < 8; k++) v = v & 1 ? (v >>> 1) ^ 0xa001 : v >>> 1;
    t[i] = v;
  }
  return t;
})();

const m43cU16 = (b, at) => b[at] | (b[at + 1] << 8);
const m43cU32 = (b, at) =>
  (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;
function m43cPut(b, at, v, size) {
  for (let i = 0; i < size; i++) b[at + i] = (v >>> (8 * i)) & 0xff;
}

/**
 * A CPU address as an offset into `image`: the program window 0x090000-0x0EFFFF
 * maps to chip 0x10000-0x6FFFF, and a calibration image starts at 0x70000.
 * @returns {number} -1 when the address is outside the image
 */
function m43cOff(addr, base, len) {
  const chip = addr >= 0x90000 && addr < 0xf0000 ? addr - 0x80000 : addr;
  const off = chip - base;
  return off >= 0 && off < len ? off : -1;
}

/**
 * CRC-16 over the stored list of inclusive ranges.
 * @returns {?number} null when the list is not usable
 */
function m43cCrc(img, base, store, seed) {
  const n = m43cU16(img, store + 2);
  if (n < 1 || n > 8) return null;
  let crc = seed;
  for (let i = 0; i < n; i++) {
    const a = m43cOff(m43cU32(img, store + 4 + 8 * i), base, img.length);
    const z = m43cOff(m43cU32(img, store + 8 + 8 * i), base, img.length);
    if (a < 0 || z < a || (a <= store + 1 && z >= store)) return null;
    for (let j = a; j <= z; j++)
      crc = (crc >>> 8) ^ M43C_TABLE[(crc ^ img[j]) & 0xff];
  }
  return crc;
}

/**
 * 32-bit sum of little-endian words over two ranges (end exclusive).
 * @returns {?number} null when a range is not usable
 */
function m43cSum(img, base, store, seed, ranges, rangesAt) {
  let sum = seed;
  for (const k of [0, 8]) {
    const sa = m43cU32(ranges, rangesAt + k);
    const ea = m43cU32(ranges, rangesAt + k + 4);
    if (sa % 2 || ea % 2 || ea < sa) return null;
    if (sa === ea) continue;
    const a = m43cOff(sa, base, img.length);
    const z = m43cOff(ea - 2, base, img.length);
    if (a < 0 || z < a || (a < store + 4 && z + 2 > store)) return null;
    for (let j = a; j <= z; j += 2) sum += m43cU16(img, j);
  }
  return sum >>> 0;
}

/**
 * The calibration's word sum and CRC as they should be.
 * @param {Uint8Array} cal - 64 KB
 * @param {Uint8Array} ref - the 40 program bytes at 0x6FDB8
 * @returns {?{sum: number, crc: number}} null when the layout is not recognised
 */
function m43cCalWanted(cal, ref) {
  const sum = m43cSum(cal, M43C_CAL, M43C_CAL_SUM, m43cU32(ref, 0), ref, 22);
  if (sum == null) return null;
  const img = Uint8Array.from(cal);
  m43cPut(img, M43C_CAL_SUM, sum, 4);
  const crc = m43cCrc(
    img,
    M43C_CAL,
    M43C_CAL_CRC,
    m43cU16(img, M43C_CAL_CRC_SEED)
  );
  return crc == null ? null : { sum, crc };
}

/**
 * The program's word sum and CRC as they should be.
 * @param {Uint8Array} flash - 512 KB
 * @returns {?{sum: number, crc: number}}
 */
function m43cProgWanted(flash) {
  const sum = m43cSum(
    flash,
    0,
    M43C_PROG_SUM,
    m43cU32(flash, M43C_PROG_SUM_SEED),
    flash,
    M43C_PROG_SUM_RANGES
  );
  if (sum == null) return null;
  const img = Uint8Array.from(flash);
  m43cPut(img, M43C_PROG_SUM, sum, 4);
  const seedAt = m43cOff(m43cU32(img, M43C_PROG_CRC_SEED_PTR), 0, img.length);
  if (seedAt < 0) return null;
  const crc = m43cCrc(img, 0, M43C_PROG_CRC, m43cU16(img, seedAt));
  return crc == null ? null : { sum, crc };
}

const ms43Checksum = {
  CAL_SUM_REF: M43C_CAL_SUM_REF,
  CAL_SUM_REF_LEN: M43C_CAL_SUM_REF_LEN,
  /**
   * The calibration word-sum definition from a full flash.
   * @param {Uint8Array} flash
   * @returns {Uint8Array}
   */
  calRef(flash) {
    return flash.subarray(
      M43C_CAL_SUM_REF,
      M43C_CAL_SUM_REF + M43C_CAL_SUM_REF_LEN
    );
  },
  /**
   * Whether a calibration holds its word sum and CRC.
   * @param {Uint8Array} cal
   * @param {Uint8Array} ref
   * @returns {?boolean} null when the layout is not recognised
   */
  calValid(cal, ref) {
    const w = m43cCalWanted(cal, ref);
    if (!w) return null;
    return (
      m43cU32(cal, M43C_CAL_SUM) === w.sum &&
      m43cU16(cal, M43C_CAL_CRC) === w.crc
    );
  },
  /**
   * A copy of the calibration with its word sum and CRC set.
   * @param {Uint8Array} cal
   * @param {Uint8Array} ref
   * @returns {Uint8Array}
   * @throws {Error} when the layout is not recognised
   */
  fixCal(cal, ref) {
    if (!cal || cal.length !== M43C_CAL_LEN)
      throw new Error('an MS43 calibration is 64 KB');
    const w = m43cCalWanted(cal, ref);
    if (!w)
      throw new Error('the calibration checksum layout is not recognised');
    const out = Uint8Array.from(cal);
    m43cPut(out, M43C_CAL_SUM, w.sum, 4);
    m43cPut(out, M43C_CAL_CRC, w.crc, 2);
    return out;
  },
  /**
   * Whether the program in a full flash holds its word sum and CRC.
   * @param {Uint8Array} flash
   * @returns {?boolean}
   */
  programValid(flash) {
    const w = m43cProgWanted(flash);
    if (!w) return null;
    return (
      m43cU32(flash, M43C_PROG_SUM) === w.sum &&
      m43cU16(flash, M43C_PROG_CRC) === w.crc
    );
  },
  /**
   * A copy of a full flash with program and calibration checksums set.
   * @param {Uint8Array} flash
   * @returns {Uint8Array}
   * @throws {Error} when a layout is not recognised
   */
  fixFull(flash) {
    if (!flash || flash.length !== M43C_FLASH_LEN)
      throw new Error('an MS43 full flash is 512 KB');
    const w = m43cProgWanted(flash);
    if (!w) throw new Error('the program checksum layout is not recognised');
    const out = Uint8Array.from(flash);
    m43cPut(out, M43C_PROG_SUM, w.sum, 4);
    m43cPut(out, M43C_PROG_CRC, w.crc, 2);
    out.set(
      ms43Checksum.fixCal(
        out.subarray(M43C_CAL, M43C_CAL + M43C_CAL_LEN),
        ms43Checksum.calRef(out)
      ),
      M43C_CAL
    );
    return out;
  },
};

if (typeof module !== 'undefined' && module.exports)
  module.exports = { ms43Checksum };
