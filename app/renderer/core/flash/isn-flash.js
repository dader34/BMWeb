// The DME's ISN in flash, which is what the DME presents to the EWS. Read
// anywhere; written on the bench only, by rewriting the whole boot sector.
// Stored as three transformed copies of the 16-bit ISN that must agree.

const ISN_FLASH_AT = 0x1fb00;
const ISN_FLASH_LEN = 6;
const ISN_BOOT = 0x8000;
const ISN_BOOT_LEN = 0x18000;

// bl.js loads after this file, so look it up lazily.
function isnFlashBl() {
  if (typeof bl !== 'undefined') return bl;
  return require('./bl.js').bl;
}

/**
 * The ISN the six bytes hold, or null when the copies disagree.
 * @param {ArrayLike<number>} six
 * @returns {number|null}
 */
function isnFromTriple(six) {
  if (!six || six.length < 6) return null;
  const V = (six[4] << 8) | six[3];
  const hi = (V >> 8) & 0xff;
  const lo = V & 0xff;
  const a = (~V & 0xffff) >>> 0 === ((six[0] << 8) | six[1]);
  const b = (((~hi & 0xff) << 8) | lo) === ((six[2] << 8) | six[3]);
  const c = ((hi << 8) | (~lo & 0xff)) === ((six[4] << 8) | six[5]);
  return a && b && c ? V : null;
}

/**
 * The six bytes that encode an ISN.
 * @param {number} isn - 0x0000..0xFFFF
 * @returns {Uint8Array}
 */
function isnToTriple(isn) {
  if (!Number.isInteger(isn) || isn < 0 || isn > 0xffff)
    throw new Error(`the ISN is two bytes (got ${isn})`);
  const hi = (isn >> 8) & 0xff;
  const lo = isn & 0xff;
  return new Uint8Array([
    (~isn >> 8) & 0xff,
    ~isn & 0xff, // ~V
    ~hi & 0xff,
    lo, // (~hi)<<8 | lo
    hi,
    ~lo & 0xff, // hi<<8 | (~lo)
  ]);
}

/** The ISN as four hex digits. @returns {string} */
function isnFlashText(isn) {
  return isn.toString(16).toUpperCase().padStart(4, '0');
}

/**
 * The boot sector with a new ISN and the boot CRC recomputed.
 * @param {Uint8Array} low - [0x0, 0x4000), for the CRC.
 * @param {Uint8Array} sect8k - [0x4000, 0x6000).
 * @param {Uint8Array} mid - [0x6000, 0x8000).
 * @param {Uint8Array} boot - [0x8000, 0x20000).
 * @param {number} isn
 * @returns {{boot: Uint8Array, was: number|null, changed: boolean}}
 */
function isnSpliceBoot(low, sect8k, mid, boot, isn) {
  if (boot.length !== ISN_BOOT_LEN)
    throw new Error('isn: the boot sector read is the wrong size');
  const at = ISN_FLASH_AT - ISN_BOOT;
  const was = isnFromTriple(boot.subarray(at, at + ISN_FLASH_LEN));
  const triple = isnToTriple(isn);
  const nb = Uint8Array.from(boot);
  nb.set(triple, at);
  const withCrc = isnFlashBl().withBootCrc(low, sect8k, mid, nb);
  const same = withCrc.every((x, i) => x === boot[i]);
  return { boot: withCrc, was, changed: !same };
}

/**
 * The boot sector with the ISN blanked to 0xFF; the EWS will not refill it.
 * @param {Uint8Array} low @param {Uint8Array} sect8k @param {Uint8Array} mid
 * @param {Uint8Array} boot
 * @returns {{boot: Uint8Array, was: number|null, changed: boolean}}
 */
function isnBlankBoot(low, sect8k, mid, boot) {
  if (boot.length !== ISN_BOOT_LEN)
    throw new Error('isn: the boot sector read is the wrong size');
  const at = ISN_FLASH_AT - ISN_BOOT;
  const was = isnFromTriple(boot.subarray(at, at + ISN_FLASH_LEN));
  const nb = Uint8Array.from(boot);
  nb.fill(0xff, at, at + ISN_FLASH_LEN);
  const withCrc = isnFlashBl().withBootCrc(low, sect8k, mid, nb);
  const same = withCrc.every((x, i) => x === boot[i]);
  return { boot: withCrc, was, changed: !same };
}

const isnFlash = {
  AT: ISN_FLASH_AT,
  LEN: ISN_FLASH_LEN,
  fromTriple: isnFromTriple,
  toTriple: isnToTriple,
  text: isnFlashText,
  spliceBoot: isnSpliceBoot,
  blankBoot: isnBlankBoot,
};

if (typeof window !== 'undefined') window.isnFlash = isnFlash;
if (typeof module !== 'undefined' && module.exports)
  module.exports = { isnFlash };
