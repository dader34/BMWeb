// Programming-log (AIF/UIF) writer for the AIF editor page. Bench only.
// writeDirect programs bit-clearing edits in place; rewrite redoes the whole
// boot sector (loader included) with the new log spliced in.
//
// - Start every boot-sector operation with aifFinishInterrupted.
// - Rewrite only from the image kept from erase to verify, never from a re-read
//   of a cut sector or one whose tail reads erased (aifBootSectorWhole).

/** Log and sector bounds (same as fastFlashWire). */
const AIF_LOG_START = 0x1fb34;
const AIF_LOG_END = 0x20000;
const AIF_LOG_LEN = AIF_LOG_END - AIF_LOG_START; // 0x4CC
const AIF_SECTOR = 0x8000; // the boot sector the log ends in
const AIF_SECTOR_LEN = AIF_LOG_END - AIF_SECTOR; // 0x18000 = 24 x 4 KB
const AIF_CHUNK = 0x1000;
/** The flasher's read-back mismatch refusal. */
const AIF_NAK_NOT_BLANK = 4;

// The page's fastFlashWire, or required when loaded as a module.
const aifWire =
  typeof fastFlashWire !== 'undefined'
    ? fastFlashWire
    : require('./fast-flasher-wire.js').fastFlashWire;

/**
 * Name a marker state for the log. @param {number} mk @returns {string}
 */
function aifLadderName(mk) {
  const M = aifWire.MARK;
  return mk === M.FRESH
    ? 'fresh'
    : mk === M.ARMED
      ? 'armed (an interrupted attempt)'
      : mk === M.DONE
        ? 'spent through'
        : `0x${mk.toString(16)} (a foreign tail)`;
}

/**
 * Arm the marker, accepting one already armed; refuse anything else.
 * @param {FastFlashClient} client
 * @param {(msg: string) => void} log
 * @returns {Promise<void>}
 */
async function aifLadderArm(client, log) {
  const M = aifWire.MARK;
  let mk = await client.aifRead();
  log(`marker ${aifLadderName(mk)}`);
  if (mk === M.DONE)
    throw new Error(
      'every AIF marker slot on this DME is spent; nothing was written'
    );
  if (mk === M.FRESH) {
    try {
      await client.aifArm();
    } catch (e) {
      // A resent ARM is refused when the first one landed: the read decides.
      if (!(e instanceof aifWire.Nak)) throw e;
    }
    mk = await client.aifRead();
    if (mk !== M.ARMED) throw new Error('the AIF marker did not arm');
  } else if (mk !== M.ARMED) {
    throw new Error(
      `the AIF marker reads ${aifLadderName(mk)}: not this build's ladder; nothing was written`
    );
  }
}

/**
 * Close an armed marker and check the ladder moved on.
 * @param {FastFlashClient} client
 * @returns {Promise<void>}
 */
async function aifLadderDone(client) {
  try {
    await client.aifDone();
  } catch (e) {
    // A resent DONE is refused when the first one landed: the read decides.
    if (!(e instanceof aifWire.Nak)) throw e;
  }
  if ((await client.aifRead()) === aifWire.MARK.ARMED)
    throw new Error('the AIF marker is still armed after the commit');
}

/** Boot sector tail, never blank on a healthy DME. */
const AIF_TAIL_START = 0x1f800;
const AIF_TAIL_END = 0x1fb00;

/**
 * Whether a read boot sector is whole (tail not erased), so safe to write back.
 * @param {Uint8Array} sector - From AIF_SECTOR, at least up to the log.
 * @returns {boolean}
 */
function aifBootSectorWhole(sector) {
  const from = AIF_TAIL_START - AIF_SECTOR;
  const to = AIF_TAIL_END - AIF_SECTOR;
  if (!sector || sector.length < to) return false;
  for (let i = from; i < to; i++) if (sector[i] !== 0xff) return true;
  return false;
}

/** Error for a boot sector that is not whole. */
function aifNotWholeError() {
  return new Error(
    'the boot sector on the DME reads erased where no loader is blank: a rewrite of it was cut short, and this page no longer holds the image to finish it from. Nothing was written. Do NOT switch the ignition off or restart the DME: it has no loader to start from. Its flasher is still running and can write the sector back from a full read of this DME.'
  );
}

/**
 * Erase, write and verify one sector, keeping its image until verified. Marker must be armed.
 * @param {FastFlashClient} client
 * @param {number} base - Sector offset.
 * @param {Uint8Array} data - Whole sector, a multiple of 4 KB.
 * @param {{stage: (s: string) => void, progress: (pct: number) => void}} cb
 * @param {string} what - Sector name for messages.
 * @param {number} pct0 - Progress start.
 * @param {number} pct1 - Progress end.
 * @returns {Promise<void>}
 */
async function aifRewriteSector(client, base, data, cb, what, pct0, pct1) {
  const crc = aifWire.crc32;
  cb.stage(`Erasing ${what}`);
  aifWire.rewriteBegin(base, data, what);
  try {
    await client.erase(base);
  } catch (e) {
    // A refusal erased nothing. A sector that did not read blank afterwards, or
    // an unanswered erase, may have been erased: the record stays open.
    if (e instanceof aifWire.Nak && e.reason !== AIF_NAK_NOT_BLANK)
      aifWire.rewriteEnd();
    throw e;
  }
  const blank = crc(new Uint8Array(data.length).fill(0xff)) >>> 0;
  if ((await client.sectorQuery(base, data.length)) >>> 0 !== blank)
    throw new Error(
      `${what} did not read blank after ERASE (hardware-protected?)`
    );
  cb.stage(`Writing ${what}`);
  const n = data.length / AIF_CHUNK;
  for (let i = 0; i < n; i++) {
    await client.chunk(
      base + i * AIF_CHUNK,
      data.subarray(i * AIF_CHUNK, (i + 1) * AIF_CHUNK)
    );
    cb.progress(pct0 + Math.floor(((i + 1) * (pct1 - pct0)) / n));
  }
  cb.stage(`Verifying ${what}`);
  await client.verify(base, data.length, crc(data) >>> 0);
  aifWire.rewriteEnd();
}

/**
 * Finish a sector rewrite an earlier attempt left open, from its kept image.
 * @param {FastFlashClient} client
 * @param {{stage: (s: string) => void, progress: (pct: number) => void, note: (msg: string) => void}} cb
 * @returns {Promise<boolean>} Whether a rewrite was finished.
 */
async function aifFinishInterrupted(client, cb) {
  if (!aifWire.rewriteOpen()) return false;
  cb.stage('Checking for an interrupted boot-sector rewrite');
  const state = await aifWire.rewriteState(client);
  if (state === 'none') return false;
  const p = aifWire.rewriteOpen();
  if (state === 'whole') {
    cb.note(
      `an interrupted rewrite of ${p.what} had landed whole: closing its marker`
    );
    await aifLadderDone(client);
    aifWire.rewriteEnd();
    return true;
  }
  cb.note(
    `an earlier rewrite of ${p.what} was cut after its erase: writing the image it held`
  );
  await aifLadderArm(client, cb.note);
  await aifRewriteSector(client, p.base, p.data, cb, p.what, 0, 95);
  await aifLadderDone(client);
  cb.note(`${p.what} is whole again`);
  return true;
}

/**
 * Program each edit over its slot without erasing; bit-clearing edits only.
 * @param {FastFlashClient} client
 * @param {{at: number, bytes: Uint8Array}[]} edits
 * @param {{stage: (s: string) => void, progress: (pct: number) => void, note: (msg: string) => void}} cb
 * @returns {Promise<void>}
 */
async function aifWriteDirect(client, edits, cb) {
  if (!edits.length) throw new Error('writeDirect with no edits');
  for (const e of edits) {
    if (e.at < AIF_LOG_START || e.at + e.bytes.length > AIF_LOG_END)
      throw new Error(`edit at 0x${e.at.toString(16)} is outside the log`);
    if (e.bytes.length % 2 || e.bytes.length > 4096)
      throw new Error(
        `edit at 0x${e.at.toString(16)}: ${e.bytes.length} bytes (even, at most 4096)`
      );
  }
  cb.stage(
    `Writing ${edits.length} slot${edits.length === 1 ? '' : 's'} directly (no erase)`
  );
  for (let i = 0; i < edits.length; i++) {
    const e = edits[i];
    const pct = Math.floor((i * 100) / edits.length);
    cb.progress(pct);
    await aifLadderArm(client, cb.note);
    try {
      await client.chunk(e.at, e.bytes);
      await client.verify(e.at, e.bytes.length, aifWire.crc32(e.bytes) >>> 0);
    } catch (err) {
      if (err && err.reason === 4)
        throw new Error(
          `the DME refused the chunk at 0x${e.at.toString(16)} (the bytes would not take): ` +
            'the edit sets bits over what the slot holds, so it needs the rewrite path. ' +
            'Bits may have been cleared part-way -- read the log again.',
          { cause: err }
        );
      throw err;
    }
    await aifLadderDone(client);
    cb.note(
      `slot at 0x${e.at.toString(16)} written and verified (${i + 1}/${edits.length})`
    );
  }
  cb.progress(100);
}

/**
 * Rewrite the boot sector with the new log spliced in; the rest comes from
 * `opts.sector` if its CRC matches the chip, else is read before arming.
 * @param {FastFlashClient} client
 * @param {Uint8Array} aif - The new log, AIF_LOG_LEN bytes.
 * @param {{stage: (s: string) => void, progress: (pct: number) => void, note: (msg: string) => void}} cb
 * @param {{sector?: Uint8Array}} [opts]
 * @returns {Promise<void>}
 */
async function aifRewrite(client, aif, cb, opts = {}) {
  if (aif.length !== AIF_LOG_LEN)
    throw new Error(`the log must be ${AIF_LOG_LEN} bytes (got ${aif.length})`);
  const crc = aifWire.crc32;

  // ---- gather data ----
  let below;
  const have = opts.sector || null;
  if (have && have.length === AIF_SECTOR_LEN) {
    const want = crc(have.subarray(0, AIF_LOG_START - AIF_SECTOR)) >>> 0;
    const dme =
      (await client.sectorQuery(AIF_SECTOR, AIF_LOG_START - AIF_SECTOR)) >>> 0;
    if (dme === want) {
      below = have.subarray(0, AIF_LOG_START - AIF_SECTOR);
      cb.note('the boot content below the log matches the chip (one CRC)');
    } else cb.note('the sector in hand does not match the chip; reading it');
  } else if (have)
    throw new Error(`opts.sector must be ${AIF_SECTOR_LEN} bytes`);
  if (!below) {
    cb.stage('Reading the boot sector off the DME');
    below = await aifWire.readArea(
      client,
      AIF_SECTOR,
      AIF_LOG_START - AIF_SECTOR,
      (n) => cb.progress(Math.floor((n * 30) / (AIF_LOG_START - AIF_SECTOR)))
    );
  }
  // Never write back a sector cut by an earlier rewrite.
  if (!aifBootSectorWhole(below)) throw aifNotWholeError();
  const sector = new Uint8Array(AIF_SECTOR_LEN);
  sector.set(below, 0);
  sector.set(aif, AIF_LOG_START - AIF_SECTOR);

  // ---- arm and write ----
  await aifLadderArm(client, cb.note);
  cb.note('erasing: committed until the restore lands');
  await aifRewriteSector(
    client,
    AIF_SECTOR,
    sector,
    cb,
    'the boot sector (the loader with it)',
    30,
    85
  );
  await aifLadderDone(client);
  cb.note('the sector is rewritten and verified; the marker is DONE');
  cb.progress(100);
}

/** Client for screens/flashing/aif-editor.js. */
const aifLog = {
  LOG_START: AIF_LOG_START,
  LOG_END: AIF_LOG_END,
  LOG_LEN: AIF_LOG_LEN,
  SECTOR: AIF_SECTOR,
  SECTOR_LEN: AIF_SECTOR_LEN,
  writeDirect: aifWriteDirect,
  rewrite: aifRewrite,
  finishInterrupted: aifFinishInterrupted,
  bootSectorWhole: aifBootSectorWhole,
};

if (typeof window !== 'undefined') {
  window.aifLog = aifLog;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    aifLog,
    aifLadderArm,
    aifLadderDone,
    aifRewriteSector,
    aifFinishInterrupted,
    aifBootSectorWhole,
    aifNotWholeError,
  };
}
