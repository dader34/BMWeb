/**
 * @file Tuning screen: where each definition item sits in the image, and the
 * per-byte colour map the hex view shades with.
 *
 * - Built once per (definition, BIN); the per-byte lookup must stay one array read.
 */

/* exported tnItemAddress, tnItemByteRange, tnBuildCoverage, tnOwnerRecordAt, tnRegionAt, tnOwnerTitleAt, tnNearestMapped */

/** How far the nearest-mapped-byte search goes each way. */
const TN_NEAREST_LIMIT = 1 << 18;

/**
 * The first byte an item occupies.
 * @param {XdfItem} item
 * @returns {number|null}
 */
function tnItemAddress(item) {
  const h = tuningState.def.header;
  if (item.kind === 'constant' || item.kind === 'flag') {
    return window.XDF.resolveEmbedded(item.embed, h.baseOffset, h.defaults)
      .address;
  }
  if (item.kind === 'table') {
    const z = item.axes.find((a) => a.id === 'z');
    if (z)
      return window.XDF.resolveEmbedded(z.embed, h.baseOffset, h.defaults)
        .address;
  }
  if (item.kind === 'patch' && item.entries.length)
    return item.entries[0].address;
  return null;
}

/**
 * The byte span an item occupies (best effort).
 * @param {XdfItem} item
 * @returns {ByteRange|null}
 */
function tnItemByteRange(item) {
  const h = tuningState.def.header;
  if (item.kind === 'constant') {
    const s = window.XDF.resolveEmbedded(item.embed, h.baseOffset, h.defaults);
    return {
      start: s.address,
      end: s.address + Math.max(1, Math.ceil(s.sizeBits / 8)),
    };
  }
  if (item.kind === 'flag') {
    const s = window.XDF.resolveEmbedded(item.embed, h.baseOffset, h.defaults);
    return { start: s.address, end: s.address + 1 };
  }
  if (item.kind === 'table') {
    const t = window.XDF.decodeTable(
      item,
      tuningState.bin || new Uint8Array(0),
      h
    );
    if (!t) return null;
    const first = window.XDF.tableCellAddress(t.embed, 0, 0);
    const last = window.XDF.tableCellAddress(t.embed, t.rows - 1, t.cols - 1);
    if (first == null || last == null) return null;
    const bytesPer = Math.max(1, Math.ceil(t.spec.sizeBits / 8));
    return {
      start: Math.min(first, last),
      end: Math.max(first, last) + bytesPer,
    };
  }
  if (item.kind === 'patch' && item.entries.length) {
    const e = item.entries[0];
    return { start: e.address, end: e.address + e.patchdata.length };
  }
  return null;
}

/**
 * Rebuild the coverage map for the current definition and image.
 * @returns {void}
 */
function tnBuildCoverage() {
  tuningState.cover = null;
  tuningState.owner = null;
  tuningState.owners = null;
  tuningState.coverInfo = null;
  const bin = tuningState.bin;
  const def = tuningState.def;
  if (!bin || !def) return;

  const cover = new Uint8Array(bin.length); // 0 = uncovered
  // Owner per byte: 0 = none, else index+1 into `owners`.
  const owner = new Int32Array(bin.length);
  /** @type {OwnerRecord[]} */
  const owners = [];
  let slot = 0;
  let described = 0;
  let placed = 0;

  // Address order, so adjacent regions get different colours.
  const ranges = [];
  for (const it of def.items) {
    let r;
    try {
      r = tnItemByteRange(it);
    } catch (e) {
      r = null;
    }
    if (!r || r.start == null || r.end == null) continue;
    const start = Math.max(0, r.start | 0);
    const end = Math.min(bin.length, r.end | 0);
    if (end <= start) continue;
    ranges.push([start, end, it]);
  }
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  for (const [start, end, it] of ranges) {
    slot = (slot % TN_COVER_SLOTS) + 1; // never 0
    placed++;
    owners.push({ item: it, start, end });
    const oid = owners.length;
    for (let i = start; i < end; i++) {
      if (cover[i] === 0) described++;
      cover[i] = slot;
      owner[i] = oid;
    }
  }

  tuningState.cover = cover;
  tuningState.owner = owner;
  tuningState.owners = owners;
  tuningState.coverInfo = { described, total: bin.length, items: placed };
}

/**
 * The record of the item owning byte `off`.
 * @param {number} off
 * @returns {OwnerRecord|null}
 */
function tnOwnerRecordAt(off) {
  const owner = tuningState.owner;
  const owners = tuningState.owners;
  if (!owner || !owners || off < 0 || off >= owner.length) return null;
  const oid = owner[off];
  return oid ? owners[oid - 1] || null : null;
}

/**
 * The byte span and name of the parameter owning `off`.
 * @param {number} off
 * @returns {{ start: number, end: number, title: string }|null}
 */
function tnRegionAt(off) {
  const rec = tnOwnerRecordAt(off);
  return rec
    ? { start: rec.start, end: rec.end, title: rec.item.title || '' }
    : null;
}

/**
 * The name of the parameter owning `off`.
 * @param {number} off
 * @returns {string|null}
 */
function tnOwnerTitleAt(off) {
  const rec = tnOwnerRecordAt(off);
  return rec && rec.item ? rec.item.title || null : null;
}

/**
 * Nearest described byte to `off`, within a bounded search.
 * @param {number} off
 * @returns {number|null}
 */
function tnNearestMapped(off) {
  const owner = tuningState.owner;
  if (!owner || !owner.length) return null;
  for (let d = 1; d <= TN_NEAREST_LIMIT; d++) {
    const a = off - d;
    if (a >= 0 && owner[a]) return a;
    const b = off + d;
    if (b < owner.length && owner[b]) return b;
    if (a < 0 && b >= owner.length) break;
  }
  return null;
}
