// MS42 immobilizer: the EWS delete for programs 0110C6 and 0110C7.
// Offsets are chip offsets in the 512 KB flash.
// - Patch only a program whose bytes are all stock or all deleted.
// - Fix the checksums after patching.
/* exported ms42Ews */

const M42E_VERSIONS = ['0110C6', '0110C7'];
/** The program version string, as ASCII. */
const M42E_VERSION_AT = 0x50036;

/** The delete: the immobilizer check returns unlocked, a timeout byte, and the fault's timeout read. */
const M42E_SITES = [
  {
    at: 0x283ba,
    stock: '889088608a0e02f0ea00',
    deleted: 'da07c859fe0e2e0fdb00',
  },
  { at: 0x481a4, stock: '02', deleted: '00' },
  { at: 0x29e8a, stock: 'c2fee901', deleted: 'c2fea401' },
];

/** @returns {string} The program version in a 512 KB image. */
function m42eVersion(image) {
  return String.fromCharCode(
    ...image.subarray(M42E_VERSION_AT, M42E_VERSION_AT + 6)
  );
}

/** @returns {'stock'|'deleted'|'other'} The immobilizer bytes' state. */
function m42eState(image) {
  const holds = (key) =>
    M42E_SITES.every((s) =>
      s[key].match(/../g).every((h, i) => image[s.at + i] === parseInt(h, 16))
    );
  if (holds('stock')) return 'stock';
  return holds('deleted') ? 'deleted' : 'other';
}

/**
 * Why the delete cannot go into this image, or null.
 * @param {Uint8Array} image - 512 KB
 */
function m42eBlocked(image) {
  const version = m42eVersion(image);
  if (!M42E_VERSIONS.includes(version))
    return `EWS delete is only for programs ${M42E_VERSIONS.join(' and ')}; this file holds ${version.replace(/[^\x20-\x7e]/g, '?')}.`;
  if (m42eState(image) === 'other')
    return 'This program’s immobilizer bytes are neither stock nor deleted: it may be modified some other way.';
  return null;
}

/**
 * A copy of the image with the delete applied; checksums still to fix.
 * @param {Uint8Array} image - 512 KB
 */
function m42eApply(image) {
  const why = m42eBlocked(image);
  if (why) throw new Error(why);
  const out = new Uint8Array(image);
  for (const s of M42E_SITES)
    out.set(
      s.deleted.match(/../g).map((h) => parseInt(h, 16)),
      s.at
    );
  return out;
}

const ms42Ews = {
  VERSIONS: M42E_VERSIONS,
  VERSION_AT: M42E_VERSION_AT,
  SITES: M42E_SITES,
  version: m42eVersion,
  state: m42eState,
  blocked: m42eBlocked,
  apply: m42eApply,
};

if (typeof module !== 'undefined' && module.exports)
  module.exports = { ms42Ews };
