/**
 * @file XDF checksums: verify and apply <XDFCHECKSUM> regions. Only
 * calctype 0 (16-bit big-endian byte sum) is supported; others are reported
 * as unsupported, never guessed. Adds to `window.XDF`.
 */

(function (root) {
  'use strict';

  const XDF = root.XDF || (root.XDF = {});

  /**
   * @typedef {Object} ChecksumReport
   * @property {boolean} supported - False for an unknown calctype; not a pass.
   * @property {number} storeaddress
   * @property {number|null} stored
   * @property {number|null} computed
   * @property {boolean} ok
   * @property {boolean} [written]
   */

  /** 16-bit big-endian sum. */
  const CHECKSUM_SUM16 = 0;

  /**
   * Sum a region.
   * @param {XdfChecksumRegion} region
   * @param {Uint8Array} buffer
   * @returns {{ value: number, start: number, end: number }|null} null when
   *   empty or out of range.
   */
  function computeChecksumRegion(region, buffer) {
    const start = region.datastart;
    const size = region.datasize;
    if (!(size > 0)) return null;
    const end = start + size; // exclusive
    if (start < 0 || end > buffer.length) return null;
    let sum = 0;
    for (let i = start; i < end; i++) sum = (sum + buffer[i]) & 0xffff;
    return { value: sum, start, end };
  }

  /**
   * Compare a region's stored and computed checksum.
   * @param {XdfChecksumRegion} region
   * @param {Uint8Array} buffer
   * @returns {ChecksumReport}
   */
  function verifyChecksumRegion(region, buffer) {
    const base = {
      supported: region.calctype === CHECKSUM_SUM16,
      storeaddress: region.storeaddress,
      stored: null,
      computed: null,
      ok: false,
    };
    if (!base.supported) return base;
    const c = computeChecksumRegion(region, buffer);
    if (!c) return base;
    const at = region.storeaddress;
    if (at < 0 || at + 2 > buffer.length) return base;
    base.computed = c.value;
    base.stored = (buffer[at] << 8) | buffer[at + 1];
    base.ok = base.stored === base.computed;
    return base;
  }

  /**
   * Verify every region of a checksum item.
   * @param {XdfChecksum} item
   * @param {Uint8Array} buffer
   * @returns {ChecksumReport[]}
   */
  function verifyChecksum(item, buffer) {
    return (item.regions || []).map((r) => verifyChecksumRegion(r, buffer));
  }

  /**
   * Write the computed checksum into `buffer`; unsupported regions are left alone.
   * @param {XdfChecksumRegion} region
   * @param {Uint8Array} buffer
   * @returns {ChecksumReport}
   */
  function applyChecksumRegion(region, buffer) {
    const before = verifyChecksumRegion(region, buffer);
    if (!before.supported || before.computed === null) return before;
    const at = region.storeaddress;
    buffer[at] = (before.computed >> 8) & 0xff;
    buffer[at + 1] = before.computed & 0xff;
    return Object.assign({}, before, {
      stored: before.computed,
      ok: true,
      written: true,
    });
  }

  /**
   * Apply every region of a checksum item.
   * @param {XdfChecksum} item
   * @param {Uint8Array} buffer
   * @returns {ChecksumReport[]}
   */
  function applyChecksum(item, buffer) {
    return (item.regions || []).map((r) => applyChecksumRegion(r, buffer));
  }

  Object.assign(XDF, {
    computeChecksumRegion,
    verifyChecksumRegion,
    verifyChecksum,
    applyChecksumRegion,
    applyChecksum,
    CHECKSUM_SUM16,
  });
})(typeof window !== 'undefined' ? window : this);
