// Finds and rewrites the three-copy voting fields (straight, inverted,
// straight) in a DME serial-EEPROM dump. Bench only; no screen uses it.
// - Carry no password material.

const ISN_BYTES = 2;

/**
 * @param {number} val - 16-bit
 * @returns {Uint8Array} big-endian
 */
function isnBytes(val) {
  return new Uint8Array([(val >> 8) & 0xff, val & 0xff]);
}

/** Big-endian 16-bit word. @returns {number} */
function word16(img, at) {
  return ((img[at] << 8) | img[at + 1]) & 0xffff;
}

/**
 * Every voting field in a dump, skipping blank and zero words.
 * @param {Uint8Array} img
 * @param {number} [maxStride=32] - how far apart the copies may sit
 * @returns {{at: number, straight: number[], inverted: number, val: number}[]}
 */
function votingTriples(img, maxStride = 32) {
  const out = [];
  const notAField = (v) => v === 0xffff || v === 0x0000;
  for (let p = 0; p + 1 < img.length; p += 2) {
    const v = word16(img, p);
    if (notAField(v)) continue;
    // nearest second straight copy, with an inverted one between
    for (let q = p + 4; q <= p + maxStride && q + 1 < img.length; q += 2) {
      if (word16(img, q) !== v) continue;
      let m = -1;
      for (let t = p + 2; t < q; t += 2)
        if (word16(img, t) === (v ^ 0xffff)) {
          m = t;
          break;
        }
      if (m >= 0) out.push({ at: p, straight: [p, q], inverted: m, val: v });
      break;
    }
  }
  return out;
}

/**
 * Which voting field in the dump holds the EWS's ISN, and what the others hold.
 * @param {Uint8Array|null} img
 * @param {number|null} ewsIsn
 * @returns {{state: 'unknown'|'match'|'mismatch', triple: object|null,
 *     others: object[], text: string}}
 */
function isnMatchState(img, ewsIsn) {
  if (!img || ewsIsn === null || ewsIsn === undefined)
    return {
      state: 'unknown',
      triple: null,
      others: [],
      text: 'one side is not read yet',
    };
  const triples = votingTriples(img);
  const hit = triples.find((t) => t.val === ewsIsn) || null;
  const others = triples.filter((t) => t !== hit);
  const hex = (v) => v.toString(16).toUpperCase().padStart(4, '0');
  if (hit)
    return {
      state: 'match',
      triple: hit,
      others,
      text: `EWS and DME agree: ${hex(ewsIsn)} (voting at 0x${hit.at.toString(16)})`,
    };
  const seen = others.map((t) => hex(t.val)).join(', ');
  return {
    state: 'mismatch',
    triple: null,
    others,
    text:
      `the DME's EEPROM does not hold the EWS ISN ${hex(ewsIsn)}` +
      (seen ? ` -- voting fields found: ${seen}` : ' -- no voting field found'),
  };
}

/**
 * The three word writes that set one voting field to a new ISN.
 * @param {object} triple - a votingTriples entry
 * @param {number} newIsn
 * @returns {{at: number, bytes: Uint8Array, vote: 'straight'|'inverted'}[]}
 */
function tripleOps(triple, newIsn) {
  const inv = newIsn ^ 0xffff;
  return [
    { at: triple.straight[0], bytes: isnBytes(newIsn), vote: 'straight' },
    { at: triple.inverted, bytes: isnBytes(inv), vote: 'inverted' },
    { at: triple.straight[1], bytes: isnBytes(newIsn), vote: 'straight' },
  ];
}

const isnPair = {
  ISN_BYTES,
  isnBytes,
  votingTriples,
  matchState: isnMatchState,
  tripleOps,
};

if (typeof window !== 'undefined') {
  window.isnPair = isnPair;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { isnPair };
}
