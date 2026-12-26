// MS43 immobilizer: the EWS delete for programs 430066 and 430069, and where the ISN sits.
// Offsets are chip offsets in the 512 KB flash.
// - Patch only a program whose bytes are all stock or all deleted.
// - Fix the checksums after patching.
/* exported ms43Ews */

/** The program version string, as ASCII. */
const M43E_VERSION_AT = 0x6ffba;

/** The delete per program: a call swapped for a short stub, a timeout byte, and the fault-128 read. */
const M43E_PROGRAMS = {
  430066: [
    { at: 0x600d8, stock: 'da0a64dd', deleted: 'da0df83b' },
    { at: 0x53bf8, stock: '0000ffffffffffff', deleted: 'da0adcfc0e1adb00' },
    { at: 0x70a77, stock: '02', deleted: '00' },
    { at: 0x2e2e8, stock: 'c2fec10a', deleted: 'c2fe770a' },
  ],
  430069: [
    { at: 0x600d8, stock: 'da0a6cdd', deleted: 'da0df83b' },
    { at: 0x53bf8, stock: '0000ffffffffffff', deleted: 'da0ae4fc0e1adb00' },
    { at: 0x70a6e, stock: '02', deleted: '00' },
    { at: 0x2e2f0, stock: 'c2feb90a', deleted: 'c2fe6e0a' },
  ],
};

/** The DME's ISN: 6 bytes in the boot block; all FF when unpaired. */
const M43E_ISN_AT = 0x3ed4;
const M43E_ISN_LEN = 6;

const m43eHex = (b, at, n) =>
  Array.from(b.subarray(at, at + n), (x) =>
    x.toString(16).padStart(2, '0')
  ).join('');

/** @returns {string} The program version in a 512 KB image. */
function m43eVersion(image) {
  return String.fromCharCode(
    ...image.subarray(M43E_VERSION_AT, M43E_VERSION_AT + 6)
  );
}

/** @returns {'stock'|'deleted'|'other'} The immobilizer bytes' state. */
function m43eState(image) {
  const sites = M43E_PROGRAMS[m43eVersion(image)] || [];
  if (!sites.length) return 'other';
  const at = (s) => m43eHex(image, s.at, s.stock.length / 2);
  if (sites.every((s) => at(s) === s.stock)) return 'stock';
  if (sites.every((s) => at(s) === s.deleted)) return 'deleted';
  return 'other';
}

/**
 * Why the delete cannot go into this image, or null.
 * @param {Uint8Array} image - 512 KB
 */
function m43eBlocked(image) {
  const version = m43eVersion(image);
  if (!M43E_PROGRAMS[version])
    return `EWS delete is only for programs ${Object.keys(M43E_PROGRAMS).join(' and ')}; this file holds ${version.replace(/[^\x20-\x7e]/g, '?')}.`;
  if (m43eState(image) === 'other')
    return 'This program’s immobilizer bytes are neither stock nor deleted: it may be modified some other way.';
  return null;
}

/**
 * A copy of the image with the delete applied; checksums still to fix.
 * @param {Uint8Array} image - 512 KB
 */
function m43eApply(image) {
  const why = m43eBlocked(image);
  if (why) throw new Error(why);
  const out = new Uint8Array(image);
  for (const s of M43E_PROGRAMS[m43eVersion(image)])
    for (let i = 0; i < s.deleted.length / 2; i++)
      out[s.at + i] = parseInt(s.deleted.substr(i * 2, 2), 16);
  return out;
}

/** @returns {string} The ISN as spaced hex, or '' when blank. */
function m43eIsnText(six) {
  if (six.every((b) => b === 0xff)) return '';
  return Array.from(six, (b) =>
    b.toString(16).padStart(2, '0').toUpperCase()
  ).join(' ');
}

const ms43Ews = {
  PROGRAMS: M43E_PROGRAMS,
  ISN_AT: M43E_ISN_AT,
  ISN_LEN: M43E_ISN_LEN,
  version: m43eVersion,
  state: m43eState,
  blocked: m43eBlocked,
  apply: m43eApply,
  isnText: m43eIsnText,
};

if (typeof module !== 'undefined' && module.exports)
  module.exports = { ms43Ews };
