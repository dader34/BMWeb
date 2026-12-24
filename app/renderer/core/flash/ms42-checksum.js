// MS42 checksums: the CRC-16 the DME keeps for its program and for its
// calibration. Offsets are chip offsets in the 512 KB flash, which are also
// the DME's own addresses. A calibration here is the 64 KB sector
// 0x40000-0x4FFFF; its data sits in the upper 32 KB at 0x48000.
// - Never write a calibration or program these do not hold for.
/* exported ms42Checksum */

const M42C_FLASH_LEN = 0x80000;
const M42C_CAL = 0x40000;
const M42C_CAL_LEN = 0x10000;

/** Calibration CRC: stored at 0x4FEE0, its range count and ranges after it, seed at 0x4800C. */
const M42C_CAL_CRC = 0xfee0;
const M42C_CAL_CRC_SEED = 0x800c;
/** Calibration finished word at 0x4FEFE: the DME rejects the calibration while it reads 0xFFFF. */
const M42C_CAL_DONE = 0xfefe;
/** The program's pointers to calibration start, CRC and seed, at 0x502EE. */
const M42C_CAL_REF = 0x502ee;
const M42C_CAL_REF_LEN = 16;
/** Program CRC: stored at 0x50306, its range count and ranges after it; where its seed sits is at 0x502D2. */
const M42C_PROG_CRC = 0x50306;
const M42C_PROG_CRC_SEED_PTR = 0x502d2;

const M42C_TABLE = (() => {
  const t = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let v = i;
    for (let k = 0; k < 8; k++) v = v & 1 ? (v >>> 1) ^ 0xa001 : v >>> 1;
    t[i] = v;
  }
  return t;
})();

const m42cU16 = (b, at) => b[at] | (b[at + 1] << 8);
const m42cU32 = (b, at) =>
  (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;
function m42cPut(b, at, v, size) {
  for (let i = 0; i < size; i++) b[at + i] = (v >>> (8 * i)) & 0xff;
}

/**
 * CRC-16 (reflected, polynomial 0xA001) over the stored list of inclusive ranges.
 * @param {Uint8Array} img - the image the ranges point into
 * @param {number} base - chip offset of img[0]
 * @param {number} store - offset in img of the stored CRC
 * @param {number} seed
 * @returns {?number} null when the list is not usable
 */
function m42cCrc(img, base, store, seed) {
  const n = m42cU16(img, store + 2);
  if (n < 1 || n > 8) return null;
  let crc = seed;
  for (let i = 0; i < n; i++) {
    const a = m42cU32(img, store + 4 + 8 * i) - base;
    const z = m42cU32(img, store + 8 + 8 * i) - base;
    if (a < 0 || z < a || z >= img.length) return null;
    if (a <= store + 3 + 8 * n && z >= store) return null;
    for (let j = a; j <= z; j++)
      crc = (crc >>> 8) ^ M42C_TABLE[(crc ^ img[j]) & 0xff];
  }
  return crc;
}

/**
 * Whether the program's calibration pointers match the layout this file handles.
 * @param {?Uint8Array} ref - the 16 program bytes at 0x502EE, or null to skip
 */
function m42cRefOk(ref) {
  if (!ref) return true;
  return (
    ref.length >= M42C_CAL_REF_LEN &&
    m42cU32(ref, 0) === 0x48000 &&
    m42cU32(ref, 4) === M42C_CAL + M42C_CAL_CRC &&
    m42cU32(ref, 8) === M42C_CAL + M42C_CAL_CRC_SEED
  );
}

/**
 * The calibration's CRC as it should be.
 * @param {Uint8Array} cal - 64 KB
 * @param {?Uint8Array} ref
 * @returns {?number} null when the layout is not recognised
 */
function m42cCalWanted(cal, ref) {
  if (!cal || cal.length !== M42C_CAL_LEN || !m42cRefOk(ref)) return null;
  return m42cCrc(cal, M42C_CAL, M42C_CAL_CRC, m42cU16(cal, M42C_CAL_CRC_SEED));
}

/**
 * The program's CRC as it should be.
 * @param {Uint8Array} flash - 512 KB
 * @returns {?number}
 */
function m42cProgWanted(flash) {
  if (!flash || flash.length !== M42C_FLASH_LEN) return null;
  const seedAt = m42cU32(flash, M42C_PROG_CRC_SEED_PTR);
  if (seedAt < 0x50000 || seedAt + 2 > M42C_PROG_CRC) return null;
  return m42cCrc(flash, 0, M42C_PROG_CRC, m42cU16(flash, seedAt));
}

const ms42Checksum = {
  CAL: M42C_CAL,
  CAL_LEN: M42C_CAL_LEN,
  CAL_REF: M42C_CAL_REF,
  CAL_REF_LEN: M42C_CAL_REF_LEN,
  /**
   * The program's calibration pointers from a full flash.
   * @param {Uint8Array} flash
   * @returns {Uint8Array}
   */
  calRef(flash) {
    return flash.subarray(M42C_CAL_REF, M42C_CAL_REF + M42C_CAL_REF_LEN);
  },
  /**
   * Whether a calibration holds its CRC and is marked finished.
   * @param {Uint8Array} cal - the 64 KB sector at 0x40000
   * @param {?Uint8Array} [ref] - calRef of the program it goes with, checked when given
   * @returns {?boolean} null when the layout is not recognised
   */
  calValid(cal, ref = null) {
    const crc = m42cCalWanted(cal, ref);
    if (crc == null) return null;
    return (
      m42cU16(cal, M42C_CAL_CRC) === crc &&
      m42cU16(cal, M42C_CAL_DONE) !== 0xffff
    );
  },
  /**
   * A copy of the calibration with its CRC set and marked finished.
   * @param {Uint8Array} cal - the 64 KB sector at 0x40000
   * @param {?Uint8Array} [ref] - calRef of the program it goes with, checked when given
   * @returns {Uint8Array}
   * @throws {Error} when the layout is not recognised
   */
  fixCal(cal, ref = null) {
    if (!cal || cal.length !== M42C_CAL_LEN)
      throw new Error('an MS42 calibration is the 64 KB from 0x40000');
    const crc = m42cCalWanted(cal, ref);
    if (crc == null)
      throw new Error('the calibration checksum layout is not recognised');
    const out = Uint8Array.from(cal);
    m42cPut(out, M42C_CAL_CRC, crc, 2);
    if (m42cU16(out, M42C_CAL_DONE) === 0xffff)
      m42cPut(out, M42C_CAL_DONE, 0, 2);
    return out;
  },
  /**
   * Whether the program in a full flash holds its CRC.
   * @param {Uint8Array} flash
   * @returns {?boolean}
   */
  programValid(flash) {
    const crc = m42cProgWanted(flash);
    if (crc == null) return null;
    return m42cU16(flash, M42C_PROG_CRC) === crc;
  },
  /**
   * A copy of a full flash with program and calibration checksums set.
   * @param {Uint8Array} flash
   * @returns {Uint8Array}
   * @throws {Error} when a layout is not recognised
   */
  fixFull(flash) {
    if (!flash || flash.length !== M42C_FLASH_LEN)
      throw new Error('an MS42 full flash is 512 KB');
    const crc = m42cProgWanted(flash);
    if (crc == null)
      throw new Error('the program checksum layout is not recognised');
    const out = Uint8Array.from(flash);
    m42cPut(out, M42C_PROG_CRC, crc, 2);
    out.set(
      ms42Checksum.fixCal(
        out.subarray(M42C_CAL, M42C_CAL + M42C_CAL_LEN),
        ms42Checksum.calRef(out)
      ),
      M42C_CAL
    );
    return out;
  },
};

if (typeof module !== 'undefined' && module.exports)
  module.exports = { ms42Checksum };
