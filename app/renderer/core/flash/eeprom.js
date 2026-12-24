// Reads and writes the DME's 4 KB serial EEPROM (identity blocks and the
// DME's ISN copy) through the fast flasher. Bench only. Reading needs
// flasher v14+, writing v15+.
// - Writes must stay inside the part, within one queue, and not cross a 32-byte page.

/** EEPROM address space in the flasher's READ offsets. */
const EE_WINDOW = 0x40000000;
/** Part size; addresses wrap, so never write past it. */
const EE_SIZE = 0x1000;
/** Largest single read. */
const EE_PAGE = 0x1000;
/** Flasher EEPROM write service. */
const S_EEWRITE = 0x0b;
/** Most bytes in one write (one SPI queue). */
const EE_WMAX = 25;
/** Write page; a write may not cross it. */
const EE_WPAGE = 32;
const EE_WRITE_MS = 3000;

/**
 * Read the whole serial EEPROM.
 * @param {object} client - fastFlashWire.Client (v14+ body).
 * @param {{progress?: (done: number) => void}} [opts]
 * @returns {Promise<Uint8Array>} 4 KB
 */
async function dumpEeprom(client, opts = {}) {
  const out = new Uint8Array(EE_SIZE);
  for (let at = 0; at < EE_SIZE; at += EE_PAGE) {
    out.set(await client.read((EE_WINDOW | at) >>> 0, EE_PAGE), at);
    if (opts.progress) opts.progress(at + EE_PAGE);
  }
  return out;
}

/**
 * Throw unless the write fits one queue, the part and one page.
 * @param {number} at
 * @param {number[]|Uint8Array} bytes
 */
function checkWrite(at, bytes) {
  const n = bytes ? bytes.length : 0;
  if (n < 1 || n > EE_WMAX)
    throw new Error(
      `EEPROM write of ${n} bytes: the one-queue cap is 1..${EE_WMAX}`
    );
  if (at < 0 || at + n > EE_SIZE)
    throw new Error(`EEPROM write at ${at}+${n}: past the part's end`);
  if ((at % EE_WPAGE) + n > EE_WPAGE)
    throw new Error(`EEPROM write at ${at}+${n}: would cross the 32-byte page`);
}

/**
 * Write bytes to the EEPROM and verify by reading back.
 * @param {object} client - fastFlashWire.Client (v15+ body).
 * @param {number} at - 0..0xFFF
 * @param {number[]|Uint8Array} bytes - 1..25
 * @returns {Promise<void>}
 */
async function writeEeprom(client, at, bytes) {
  checkWrite(at, bytes);
  const n = bytes.length;
  const off = (EE_WINDOW | at) >>> 0;
  const payload = [
    (off >>> 24) & 0xff,
    (off >>> 16) & 0xff,
    (off >>> 8) & 0xff,
    off & 0xff,
    (n >> 8) & 0xff,
    n & 0xff,
    ...bytes,
  ];
  await client.call(S_EEWRITE, payload, EE_WRITE_MS);
  const back = await client.read(off, n);
  for (let i = 0; i < n; i++)
    if (back[i] !== bytes[i])
      throw new Error(
        `EEPROM write at ${at}: byte ${i} read back ${(back[i] || 0).toString(16)}, sent ${bytes[i].toString(16)}`
      );
}

/**
 * Every offset where a 16-bit big-endian value occurs.
 * @param {Uint8Array} img
 * @param {number} val - 16-bit
 * @returns {number[]}
 */
function scan16(img, val) {
  const hits = [];
  const hi = (val >> 8) & 0xff;
  const lo = val & 0xff;
  for (let i = 0; i + 1 < img.length; i++)
    if (img[i] === hi && img[i + 1] === lo) hits.push(i);
  return hits;
}

/**
 * 16-bit complement, as stored in a 3-copy field's middle copy.
 * @param {number} val @returns {number}
 */
const inv16 = (val) => (val ^ 0xffff) & 0xffff;

/**
 * Complement of a byte string, word by word.
 * @param {number[]|Uint8Array} bytes - even length
 * @returns {Uint8Array}
 */
function invBytes(bytes) {
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    out[i] = ~bytes[i] & 0xff;
    out[i + 1] = ~bytes[i + 1] & 0xff;
  }
  return out;
}

/**
 * Every offset where a byte string occurs.
 * @param {Uint8Array} img @param {number[]|Uint8Array} pat
 * @returns {number[]}
 */
function findRuns(img, pat) {
  const hits = [];
  const last = img.length - pat.length;
  let i = 0;
  while (i <= last) {
    let j = 0;
    while (j < pat.length && img[i + j] === pat[j]) j++;
    if (j === pat.length) hits.push(i);
    i++;
  }
  return hits;
}

/**
 * Writes that replace every straight and inverted copy of the old ISN.
 * Empty when not found; never write blind.
 * @param {Uint8Array} img - The dump.
 * @param {number[]|Uint8Array} oldIsn @param {number[]|Uint8Array} newIsn
 * @returns {{at: number, bytes: Uint8Array, vote: 'straight'|'inverted'}[]}
 */
function isnWrites(img, oldIsn, newIsn) {
  const ops = [];
  for (const at of findRuns(img, oldIsn))
    ops.push({ at, bytes: Uint8Array.from(newIsn), vote: 'straight' });
  const oldInv = invBytes(oldIsn);
  for (const at of findRuns(img, oldInv))
    ops.push({ at, bytes: invBytes(newIsn), vote: 'inverted' });
  ops.sort((a, b) => a.at - b.at);
  return ops;
}

/**
 * Apply write ops in order, each verified; returns the count applied. Nothing is written when any op is not writable.
 * @param {object} client
 * @param {{at: number, bytes: number[]|Uint8Array}[]} ops
 * @param {{progress?: (done: number, total: number) => void}} [opts]
 * @returns {Promise<number>}
 */
async function applyWrites(client, ops, opts = {}) {
  // Refuse the whole set before the first write, so no part of it lands alone.
  for (const op of ops) checkWrite(op.at, op.bytes);
  let done = 0;
  for (const op of ops) {
    await writeEeprom(client, op.at, op.bytes);
    done++;
    if (opts.progress) opts.progress(done, ops.length);
  }
  return done;
}

/**
 * Spans of non-blank bytes with their first bytes, to compare dumps.
 * @param {Uint8Array} img
 * @param {number} [gap=32] - Blank bytes that end a block.
 * @returns {{at: number, end: number, head: number[]}[]}
 */
function blockMap(img, gap = 32) {
  const blank = (i) => img[i] === 0xff;
  const blocks = [];
  let run = 0;
  let start = -1;
  for (let i = 0; i < img.length; i++) {
    if (!blank(i)) {
      if (start < 0) start = i;
      run = 0;
    } else if (start >= 0 && ++run >= gap) {
      blocks.push({
        at: start,
        end: i - run + 1,
        head: [...img.slice(start, start + 8)],
      });
      start = -1;
      run = 0;
    }
  }
  if (start >= 0)
    blocks.push({
      at: start,
      end: img.length,
      head: [...img.slice(start, start + 8)],
    });
  return blocks;
}

const eepromDump = {
  WINDOW: EE_WINDOW,
  SIZE: EE_SIZE,
  PAGE: EE_PAGE,
  WRITE_SVC: S_EEWRITE,
  WRITE_MAX: EE_WMAX,
  dump: dumpEeprom,
  write: writeEeprom,
  applyWrites,
  scan16,
  inv16,
  invBytes,
  findRuns,
  isnWrites,
  blockMap,
};

if (typeof window !== 'undefined') {
  window.eepromDump = eepromDump;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { eepromDump };
}
