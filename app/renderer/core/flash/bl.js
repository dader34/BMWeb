/**
 * @file Installs and removes the fast-flash bootloader in the DME's boot
 * area. Bench use only.
 *
 * - Refuses any loader version other than blData.guard.
 * - Writes back this DME's own boot data, never another car's.
 * - Keep the step order so the DME can always boot.
 */
/* exported bl */

const BL_BOOT = 0x8000;
const BL_BOOT_LEN = 0x18000; // [0x8000, 0x20000)
const BL_SECT8K = 0x4000;
const BL_SECT8K_LEN = 0x2000;
const BL_MAGIC = 'MS45BL';
/** Installer stamp flag. */
const BL_INSTALLER_FLAG = 0x04;
/** Late-gate stamp flag: the flasher listens ~2 s at key-on. */
const BL_LATE_FLAG = 0x20;
/** Late-gate off switch: zeroing it skips the gate; a program flash erases it. */
const BL_LATE_OFF_AT = 0xfffe0;
const BL_LATE_OFF_LEN = 8; // chunk lengths go in 8s
const BL_LATE_OFF_FLAG = 0x40;
/** End of the span the ring variants cover. */
const BL_RING_SPAN_END = 0x1f700;
/** Sectors below the boot sector covered by the boot CRC. Read only. */
const BL_LOW = 0x0;
const BL_LOW_LEN = 0x4000;
const BL_MID = 0x6000;
const BL_MID_LEN = 0x2000;
/** Boot CRC word; recompute it in every boot sector written (blWithBootCrc). */
const BL_BOOT_CRC_AT = 0x1f800;

const blWire =
  typeof fastFlashWire !== 'undefined'
    ? fastFlashWire
    : require('./fast-flasher-wire.js').fastFlashWire;
const blData =
  typeof blBlob !== 'undefined'
    ? blBlob
    : require('../generated/bl-blob.js').blBlob;
const BL_RING_LEN = BL_RING_SPAN_END - blData.ring.at;
const blBytes =
  typeof bytes !== 'undefined' ? bytes : require('../bytes/index.mjs');
// From core/flash/aif.js.
const blAif =
  typeof aifRewriteSector !== 'undefined'
    ? {
        aifLadderArm,
        aifLadderDone,
        aifRewriteSector,
        aifFinishInterrupted,
        aifBootSectorWhole,
        aifNotWholeError,
      }
    : require('./aif.js');

/** Ring bytes. @returns {Uint8Array} */
function blRing() {
  return blBytes.hexToBytes(blData.ring.hex.join(''));
}

/** Installer ring bytes. @returns {Uint8Array} */
function blInstallerRing() {
  return blBytes.hexToBytes(blData.installerRing.hex.join(''));
}

/** Loader-swap ring bytes. @returns {Uint8Array} */
function blSwapRing() {
  return blBytes.hexToBytes(blData.swapRing.hex.join(''));
}

const BL_SWAP_FLAG = blData.swapRing ? blData.swapRing.flag : 0x80;
/** The loader ends where the boot tail starts. */
const BL_LOADER_END = BL_BOOT_CRC_AT;
/** Loader variant tag (1C on MS45.1, CE on MS45.0), kept through a swap. */
const BL_TAG_AT = 0x2208;
const BL_TAG_LEN = 3;

const _blSame = (a, b) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Offset of the loader's park call in its first 16 KB, or -1.
 * @param {Uint8Array} low - From ext 0x0.
 */
function _blGuardSiteIn(low) {
  const g = blData.guard;
  const end = Math.min(low.length, BL_LOW_LEN) - 8;
  for (let at = 0; at <= end; at += 4)
    if (
      blBytes.be32(low, at) === g.words[0] &&
      blBytes.be32(low, at + 4) === g.words[1]
    )
      return at;
  return -1;
}

/** Whether 8 bytes are the expected park call. */
function _blGuardOk(guard) {
  const g = blData.guard;
  return (
    !!guard &&
    guard.length >= 8 &&
    blBytes.be32(guard, 0) === g.words[0] &&
    blBytes.be32(guard, 4) === g.words[1]
  );
}

/** Read the park call off the DME, or null. */
async function _blReadGuard(client) {
  const low = await blWire.readArea(client, BL_LOW, BL_LOW_LEN);
  const at = _blGuardSiteIn(low);
  return at < 0 ? null : low.subarray(at, at + 8);
}

const _blGuardError = () =>
  new Error(
    'bl: no park call in the first 16 KB of this loader: a build the bootloader cannot hook. Nothing was written.'
  );

/**
 * Compute the boot CRC over the four areas as they will be written.
 * @param {Uint8Array} low - As read.
 * @param {Uint8Array} sect8k - As to be written.
 * @param {Uint8Array} mid - As read.
 * @param {Uint8Array} boot - As to be written.
 * @returns {number|null} Null when the CRC table is blank.
 */
function blBootCrc(low, sect8k, mid, boot) {
  if (
    low.length !== BL_LOW_LEN ||
    sect8k.length !== BL_SECT8K_LEN ||
    mid.length !== BL_MID_LEN ||
    boot.length !== BL_BOOT_LEN
  )
    throw new Error('bl: a boot region read is the wrong size');
  const at = BL_BOOT_CRC_AT - BL_BOOT;
  const start = blBytes.be32(boot, at + 8);
  const end = blBytes.be32(boot, at + 12);
  const init = blBytes.be32(boot, at + 0x1f0);
  if (start === 0xffffffff) return null;
  const lo = start & 0xfffff;
  const hi = end & 0xfffff;
  if (start >>> 20 !== 0xfff || lo !== 0 || hi >= BL_BOOT_CRC_AT)
    throw new Error(
      `bl: the boot CRC table names ext 0x${start.toString(16)}-0x${end.toString(16)}, not a range this install can sum. Nothing was written.`
    );
  const all = new Uint8Array(BL_BOOT + BL_BOOT_LEN);
  all.set(low, BL_LOW);
  all.set(sect8k, BL_SECT8K);
  all.set(mid, BL_MID);
  all.set(boot, BL_BOOT);
  return blBytes.crc32Mpeg2(all.subarray(lo, hi + 1), init);
}

/**
 * Copy of the boot sector with its CRC word updated.
 * @param {Uint8Array} low @param {Uint8Array} sect8k @param {Uint8Array} mid
 * @param {Uint8Array} boot
 * @returns {Uint8Array}
 */
function blWithBootCrc(low, sect8k, mid, boot) {
  const crc = blBootCrc(low, sect8k, mid, boot);
  const nb = Uint8Array.from(boot);
  if (crc !== null) blBytes.putBe32(nb, BL_BOOT_CRC_AT - BL_BOOT, crc);
  return nb;
}

/**
 * Splice the bootloader into the boot region; refuses unexpected contents.
 * @param {Uint8Array} boot - As read.
 * @param {Uint8Array} sect8k - As read.
 * @param {Uint8Array} guard - The park call as read.
 * @returns {{boot: Uint8Array, sect8k: Uint8Array, bootChanged: boolean,
 *   sect8kChanged: boolean}}
 * @param {boolean} [force] - Overwrite the span whatever it holds (Repair).
 */
function blSplice(boot, sect8k, guard, force = false) {
  if (boot.length !== BL_BOOT_LEN || sect8k.length !== BL_SECT8K_LEN)
    throw new Error('bl: the boot region read is the wrong size');
  if (!_blGuardOk(guard)) throw _blGuardError();
  const ring = blRing();
  const at = blData.ring.at - BL_BOOT;
  // Replace only a blank span or our own ring unless forced.
  if (!force && !blSurvey(boot, sect8k).ring)
    throw new Error(
      `bl: ext 0x${blData.ring.at.toString(16)} holds neither a blank span nor a ring BMWeb put there (not a boot sector the bootloader was built for). Nothing was written.`
    );
  for (const p of blData.patches) {
    const word = blBytes.be32(sect8k, p.at - BL_SECT8K);
    if (word !== p.stock && word !== p.word)
      throw new Error(
        `bl: the loader's word at ext 0x${p.at.toString(16)} reads 0x${word.toString(16)}, not the stock 0x${p.stock.toString(16)}. Nothing was written.`
      );
  }
  const nb = Uint8Array.from(boot);
  nb.fill(0xff, at, at + BL_RING_LEN);
  nb.set(ring, at);
  const ns = Uint8Array.from(sect8k);
  for (const p of blData.patches) blBytes.putBe32(ns, p.at - BL_SECT8K, p.word);
  const same = (a, b) => a.every((x, i) => x === b[i]);
  return {
    boot: nb,
    sect8k: ns,
    bootChanged: !same(nb, boot),
    sect8kChanged: !same(ns, sect8k),
  };
}

/**
 * Identify the bootloader in the boot region and whether its words are patched.
 * @param {Uint8Array} boot - As read.
 * @param {Uint8Array} sect8k - As read.
 * @returns {{ring: 'blank'|'ring'|'installer'|'older'|null,
 *   words: 'stock'|'patched'|null,
 *   stamp: {version: number, flags: number}|null}} `ring` null: not ours.
 */
function blSurvey(boot, sect8k) {
  if (boot.length !== BL_BOOT_LEN || sect8k.length !== BL_SECT8K_LEN)
    throw new Error('bl: the boot region read is the wrong size');
  const at = blData.ring.at - BL_BOOT;
  const span = (r) => {
    const out = new Uint8Array(BL_RING_LEN).fill(0xff);
    out.set(r, 0);
    return out;
  };
  const have = boot.subarray(at, at + BL_RING_LEN);
  const same = (r) => have.every((x, i) => x === r[i]);
  const stampAt = blData.ring.stampAt - BL_BOOT;
  const st = boot.subarray(stampAt, stampAt + 16);
  const mine = blBytes.hexToBytes(blData.ring.stamp);
  // Our magic and window addresses, any version.
  const stamped =
    String.fromCharCode(...st.subarray(0, 6)) === BL_MAGIC &&
    st.subarray(8, 16).every((x, i) => x === mine[8 + i]);
  const stamp = stamped ? { version: st[6], flags: st[7] } : null;
  const ring = have.every((x) => x === 0xff)
    ? 'blank'
    : same(span(blRing()))
      ? 'ring'
      : same(span(blInstallerRing()))
        ? 'installer'
        : blData.swapRing && same(span(blSwapRing()))
          ? 'swap'
          : stamped
            ? 'older'
            : null;
  const words = blData.patches.map((p) =>
    blBytes.be32(sect8k, p.at - BL_SECT8K)
  );
  const all = (k) => words.every((w, i) => w === blData.patches[i][k]);
  return {
    ring,
    words: all('stock') ? 'stock' : all('word') ? 'patched' : null,
    stamp,
  };
}

/** Whether a stamp is this build's plain bootloader. */
function blIsCurrent(have) {
  return !!(
    have &&
    have.version === BL_BODY_VERSION &&
    have.flags === BL_RING_FLAGS
  );
}
/** Whether a stamp is this build's, any variant. */
function blIsOurs(have) {
  return !!(have && have.version === BL_BODY_VERSION);
}

/**
 * Restore step 1: swap the ring for the installer variant.
 * @param {Uint8Array} boot @param {Uint8Array} sect8k - As read.
 * @returns {Uint8Array|null} Null when no change is needed.
 */
function blInstallerImage(boot, sect8k) {
  const v = blSurvey(boot, sect8k);
  if (
    v.words !== 'patched' ||
    (v.ring !== 'ring' && v.ring !== 'installer' && v.ring !== 'swap')
  )
    throw new Error(
      `bl: the boot region is not BL as BMWeb installs it (ring ${v.ring || 'unknown'}, words ${v.words || 'unknown'}). Nothing was written.`
    );
  // The swap ring also serves the restore.
  if (v.ring === 'installer' || v.ring === 'swap') return null;
  const nb = Uint8Array.from(boot);
  const at = blData.ring.at - BL_BOOT;
  nb.fill(0xff, at, at + BL_RING_LEN);
  nb.set(blInstallerRing(), at);
  return nb;
}

/**
 * Restore step 2: words back to stock and the ring blanked.
 * @param {Uint8Array} boot @param {Uint8Array} sect8k - As read.
 * @returns {{boot: Uint8Array, sect8k: Uint8Array, bootChanged: boolean,
 *   sect8kChanged: boolean}}
 */
function blRestoreImages(boot, sect8k) {
  const v = blSurvey(boot, sect8k);
  if (!v.words || !v.ring || v.ring === 'ring')
    throw new Error(
      `bl: the boot region is not the installer ring as BMWeb puts it on (ring ${v.ring || 'unknown'}, words ${v.words || 'unknown'}). Nothing was written.`
    );
  const ns = Uint8Array.from(sect8k);
  for (const p of blData.patches)
    blBytes.putBe32(ns, p.at - BL_SECT8K, p.stock);
  const nb = Uint8Array.from(boot);
  const at = blData.ring.at - BL_BOOT;
  nb.fill(0xff, at, at + BL_RING_LEN);
  return {
    boot: nb,
    sect8k: ns,
    bootChanged: v.ring !== 'blank',
    sect8kChanged: v.words !== 'stock',
  };
}

/** Erase, write and verify one sector. */
function _blRewrite(client, base, data, cb, pct0, pct1, what) {
  return blAif.aifRewriteSector(client, base, data, cb, what, pct0, pct1);
}

/**
 * Install this build's bootloader, rewriting only sectors that change.
 * @param {object} client - Fast flasher client.
 * @param {{stage: (s: string) => void, progress: (pct: number) => void,
 *   note: (s: string) => void}} cb
 * @returns {Promise<{skipped: boolean, summary: string}>}
 * @param {boolean} [force] - Overwrite whatever the span holds (Repair).
 */
async function blPut(client, cb, force = false) {
  cb.stage('Reading the boot region off the DME');
  const guard = await _blReadGuard(client);
  if (!_blGuardOk(guard)) throw _blGuardError();
  const { low, sect8k, mid, boot } = await _blReadRegion(client, cb);
  const was = blSurvey(boot, sect8k);
  const s = blSplice(boot, sect8k, guard, force);
  const nb = blWithBootCrc(low, s.sect8k, mid, s.boot);
  const bootChanged = s.bootChanged || !_blSame(nb, boot);
  if (!bootChanged && !s.sect8kChanged) {
    cb.note('this build of the bootloader is on the DME: nothing written');
    return { skipped: true, summary: 'the bootloader was already current' };
  }
  cb.note(
    `put: ${
      was.stamp
        ? 'the old ring goes, the current one comes in'
        : was.ring
          ? 'ring goes in'
          : 'the span held unknown bytes: the ring goes over them'
    }, handoff + park words ${s.sect8kChanged ? 'go in' : 'already patched'}${bootChanged && !s.bootChanged ? ', boot CRC word brought up to date' : ''}`
  );
  await blAif.aifLadderArm(client, cb.note);
  if (bootChanged)
    await _blRewrite(
      client,
      BL_BOOT,
      nb,
      cb,
      20,
      85,
      'the boot sector (the ring)'
    );
  if (s.sect8kChanged)
    await _blRewrite(
      client,
      BL_SECT8K,
      s.sect8k,
      cb,
      85,
      95,
      'the 8 KB sector (the handoff and park words)'
    );
  await blAif.aifLadderDone(client);
  const st = await _blStamp(client);
  if (st.magic !== BL_MAGIC || !blIsCurrent(st))
    throw new Error(
      `the stamp reads "${st.magic}" (not the current ring) after the write`
    );
  cb.progress(100);
  return {
    skipped: false,
    summary: 'the bootloader is up to date, programming log kept',
  };
}

/**
 * Switch the late gate off so the DME starts its program at key-on.
 * @param {FastFlashClient} client
 * @param {{note: (s: string) => void}} cb
 * @returns {Promise<boolean>} Whether the switch was written.
 */
async function blLateOff(client, cb) {
  const st = await client.hello();
  const flags = st[7];
  if (!(flags & BL_INSTALLER_FLAG && flags & BL_LATE_FLAG)) return false;
  if (!(flags & BL_LATE_OFF_FLAG)) {
    cb.note(
      'this installer has no off switch: it stays in the program until the next program flash'
    );
    return false;
  }
  await client.chunk(BL_LATE_OFF_AT, new Uint8Array(BL_LATE_OFF_LEN));
  cb.note(
    'installer switched off: the DME starts its program straight away at every key-on'
  );
  return true;
}

/**
 * Write a new ISN into the boot sector and read it back. Bench only.
 * @param {FastFlashClient} client - Bootloader session.
 * @param {number} isn - 0x0000..0xFFFF.
 * @param {{stage: (s: string) => void, progress: (pct: number) => void,
 *   note: (s: string) => void}} cb
 * @returns {Promise<{skipped: boolean, was: number|null, summary: string}>}
 */
async function blBurnIsn(client, isn, cb) {
  const isnFlashMod =
    typeof isnFlash !== 'undefined'
      ? isnFlash
      : require('./isn-flash.js').isnFlash;
  const { low, sect8k, mid, boot } = await _blReadRegion(client, cb);
  const s = isnFlashMod.spliceBoot(low, sect8k, mid, boot, isn);
  const text = (v) => (v === null ? '??' : isnFlashMod.text(v));
  if (!s.changed) {
    cb.note(`the DME already holds ISN ${text(isn)}: nothing written`);
    return {
      skipped: true,
      was: s.was,
      summary: `the DME already held ISN ${text(isn)}`,
    };
  }
  cb.note(`ISN ${text(s.was)} -> ${text(isn)} (flash 0x1FB00)`);
  await blAif.aifLadderArm(client, cb.note);
  await _blRewrite(
    client,
    BL_BOOT,
    s.boot,
    cb,
    20,
    95,
    `the boot sector (ISN ${text(isn)})`
  );
  await blAif.aifLadderDone(client);
  const back = await client.read(isnFlashMod.AT, isnFlashMod.LEN);
  const got = isnFlashMod.fromTriple(back);
  if (got !== isn)
    throw new Error(
      `ISN read-back is ${text(got)} (${Array.from(back)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join(' ')}), not ${text(isn)}`
    );
  cb.progress(100);
  return {
    skipped: false,
    was: s.was,
    summary: `ISN written: ${text(s.was)} -> ${text(isn)}`,
  };
}

/**
 * Blank the DME's ISN (virginize). Bench only; pair again with blBurnIsn.
 * @param {FastFlashClient} client - Bootloader session.
 * @param {{stage: (s: string) => void, progress: (pct: number) => void,
 *   note: (s: string) => void}} cb
 * @returns {Promise<{skipped: boolean, was: number|null, summary: string}>}
 */
async function blVirginize(client, cb) {
  const isnFlashMod =
    typeof isnFlash !== 'undefined'
      ? isnFlash
      : require('./isn-flash.js').isnFlash;
  const text = (v) => (v === null ? 'blank' : isnFlashMod.text(v));
  const { low, sect8k, mid, boot } = await _blReadRegion(client, cb);
  const s = isnFlashMod.blankBoot(low, sect8k, mid, boot);
  if (!s.changed) {
    cb.note('the DME ISN is already blank: nothing written');
    return {
      skipped: true,
      was: s.was,
      summary: 'the DME ISN was already blank',
    };
  }
  cb.note(`ISN ${text(s.was)} -> blank (flash 0x1FB00 wiped to FF)`);
  await blAif.aifLadderArm(client, cb.note);
  await _blRewrite(
    client,
    BL_BOOT,
    s.boot,
    cb,
    20,
    95,
    'the boot sector (ISN blanked)'
  );
  await blAif.aifLadderDone(client);
  const back = await client.read(isnFlashMod.AT, isnFlashMod.LEN);
  if (!Array.from(back).every((b) => b === 0xff))
    throw new Error(
      `the ISN did not read blank after the wipe (${Array.from(back)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join(' ')})`
    );
  cb.progress(100);
  return {
    skipped: false,
    was: s.was,
    summary: `ISN virginized (was ${text(s.was)})`,
  };
}

/** Read the four boot-region sectors off the DME. */
async function _blReadRegion(client, cb) {
  await blAif.aifFinishInterrupted(client, cb);
  cb.stage('Reading the boot region off the DME');
  const low = await blWire.readArea(client, BL_LOW, BL_LOW_LEN);
  const sect8k = await blWire.readArea(client, BL_SECT8K, BL_SECT8K_LEN);
  const mid = await blWire.readArea(client, BL_MID, BL_MID_LEN);
  const boot = await blWire.readArea(client, BL_BOOT, BL_BOOT_LEN, (n) =>
    cb.progress(Math.floor((n * 20) / BL_BOOT_LEN))
  );
  if (!blAif.aifBootSectorWhole(boot)) throw blAif.aifNotWholeError();
  return { low, sect8k, mid, boot };
}

/** Read the ring's stamp. */
async function _blStamp(client) {
  const st = await client.read(blData.ring.stampAt, 16);
  return {
    magic: String.fromCharCode(...st.subarray(0, 6)),
    version: st[6],
    flags: st[7],
  };
}

/**
 * Restore step 1: swap the ring for the installer variant.
 * @param {FastFlashClient} client - Session on the ring.
 * @param {{stage: (s: string) => void, progress: (pct: number) => void,
 *   note: (s: string) => void}} cb
 * @returns {Promise<{skipped: boolean, summary: string}>}
 */
async function blToInstaller(client, cb) {
  const { low, sect8k, mid, boot } = await _blReadRegion(client, cb);
  const img = blInstallerImage(boot, sect8k);
  const nb = blWithBootCrc(low, sect8k, mid, img || boot);
  if (!img && _blSame(nb, boot)) {
    cb.note('the installer ring is already on the DME: nothing written');
    return { skipped: true, summary: 'the installer ring was already on' };
  }
  if (!img)
    cb.note('the installer ring is on already; its boot CRC word was stale');
  await blAif.aifLadderArm(client, cb.note);
  await _blRewrite(
    client,
    BL_BOOT,
    nb,
    cb,
    20,
    95,
    'the boot sector (the installer ring)'
  );
  await blAif.aifLadderDone(client);
  const st = await _blStamp(client);
  if (st.magic !== BL_MAGIC || !(st.flags & BL_INSTALLER_FLAG))
    throw new Error(
      `the stamp reads "${st.magic}" flags 0x${st.flags.toString(16)} after the swap`
    );
  cb.progress(100);
  return { skipped: false, summary: 'installer ring in, programming log kept' };
}

/**
 * Restore step 2: words back to stock, then the ring blanked.
 * @param {FastFlashClient} client - Session on the installer ring.
 * @param {{stage: (s: string) => void, progress: (pct: number) => void,
 *   note: (s: string) => void}} cb
 * @returns {Promise<{skipped: boolean, summary: string}>}
 */
async function blRestore(client, cb) {
  const { low, sect8k, mid, boot } = await _blReadRegion(client, cb);
  const r = blRestoreImages(boot, sect8k);
  r.boot = blWithBootCrc(low, r.sect8k, mid, r.boot);
  r.bootChanged = r.bootChanged || !_blSame(r.boot, boot);
  if (!r.sect8kChanged && !r.bootChanged) {
    cb.note('the boot region is already stock: nothing written');
    return { skipped: true, summary: 'the boot region was already stock' };
  }
  await blAif.aifLadderArm(client, cb.note);
  if (r.sect8kChanged)
    await _blRewrite(
      client,
      BL_SECT8K,
      r.sect8k,
      cb,
      20,
      30,
      'the 8 KB sector (the stock handoff and park words)'
    );
  if (r.bootChanged)
    await _blRewrite(
      client,
      BL_BOOT,
      r.boot,
      cb,
      30,
      95,
      'the boot sector (the ring blanked)'
    );
  await blAif.aifLadderDone(client);
  const st = await _blStamp(client);
  if (st.magic === BL_MAGIC)
    throw new Error('the stamp still reads MS45BL after the restore');
  cb.progress(100);
  return {
    skipped: false,
    summary: 'stock bootloader restored, programming log kept',
  };
}

const BL_BODY_VERSION = parseInt(blData.installer.stamp.slice(12, 14), 16);
const BL_RING_FLAGS = parseInt(blData.ring.stamp.slice(14, 16), 16);

/** Hardware number in the boot tail. */
const BL_HW_AT = 0x1f9f4;

/**
 * Split a boot file (full flash read or 128 KB boot dump) into its four sectors.
 * @param {Uint8Array} file
 * @returns {{low: Uint8Array, sect8k: Uint8Array, mid: Uint8Array,
 *   boot: Uint8Array, crcOk: boolean|null, ring: boolean, hwRef: string,
 *   site: number|undefined}} crcOk null: no CRC check; site: park call offset.
 */
function blBootRegionOf(file) {
  if (file.length < BL_BOOT + BL_BOOT_LEN)
    throw new Error(
      `bl: a boot file is a full flash read or a 128 KB boot-region dump; this one is ${file.length} bytes. Nothing was written.`
    );
  const cut = (at, ln) => Uint8Array.from(file.subarray(at, at + ln));
  const low = cut(BL_LOW, BL_LOW_LEN);
  const sect8k = cut(BL_SECT8K, BL_SECT8K_LEN);
  const mid = cut(BL_MID, BL_MID_LEN);
  const boot = cut(BL_BOOT, BL_BOOT_LEN);
  const crc = blBootCrc(low, sect8k, mid, boot);
  const crcOk =
    crc === null ? null : crc === blBytes.be32(boot, BL_BOOT_CRC_AT - BL_BOOT);
  const stampAt = blData.ring.stampAt - BL_BOOT;
  const ring =
    String.fromCharCode(...boot.subarray(stampAt, stampAt + 6)) === BL_MAGIC;
  const hw = BL_HW_AT - BL_BOOT;
  const hwRef = String.fromCharCode(...boot.subarray(hw, hw + 7));
  const at = _blGuardSiteIn(low);
  const site = at < 0 ? undefined : at;
  return { low, sect8k, mid, boot, crcOk, ring, hwRef, site };
}

/** Describe a boot file in one line. */
function blBootFileFacts(r) {
  return (
    `hardware number ${r.hwRef}, ${r.ring ? 'a flasher ring' : 'no flasher ring'}, ` +
    `park call ${r.site !== undefined ? 'at 0x' + r.site.toString(16) : 'at none of the known sites'}, ` +
    `boot CRC ${
      r.crcOk === false
        ? 'DOES NOT MATCH its content (the DME would reset itself every ~5 s)'
        : r.crcOk
          ? 'matches'
          : 'not checked by that loader'
    }`
  );
}

/**
 * Boot overwrite step 1: install the swap ring, which may write every boot sector.
 * @param {object} client - Fast flasher client.
 * @param {{stage: (s: string) => void, progress: (pct: number) => void,
 *   note: (s: string) => void}} cb
 * @returns {Promise<{skipped: boolean, summary: string}>}
 */
async function blToSwapRing(client, cb) {
  const { low, sect8k, mid, boot } = await _blReadRegion(client, cb);
  const v = blSurvey(boot, sect8k);
  if (
    v.words !== 'patched' ||
    (v.ring !== 'ring' && v.ring !== 'installer' && v.ring !== 'swap')
  )
    throw new Error(
      `bl: the boot region is not BL as BMWeb installs it (ring ${v.ring || 'unknown'}, words ${v.words || 'unknown'}). Nothing was written.`
    );
  const nb = Uint8Array.from(boot);
  const at = blData.ring.at - BL_BOOT;
  nb.fill(0xff, at, at + BL_RING_LEN);
  nb.set(blSwapRing(), at);
  const img = blWithBootCrc(low, sect8k, mid, nb);
  if (_blSame(img, boot)) {
    cb.note('the swap ring is already on the DME: nothing written');
    return { skipped: true, summary: 'the swap ring was already on' };
  }
  await blAif.aifLadderArm(client, cb.note);
  await _blRewrite(
    client,
    BL_BOOT,
    img,
    cb,
    20,
    95,
    'the boot sector (the swap ring)'
  );
  await blAif.aifLadderDone(client);
  const st = await _blStamp(client);
  if (st.magic !== BL_MAGIC || !(st.flags & BL_SWAP_FLAG))
    throw new Error(
      `the stamp reads "${st.magic}" flags 0x${st.flags.toString(16)} after the swap ring went in`
    );
  cb.progress(100);
  return { skipped: false, summary: 'swap ring in, programming log kept' };
}

/**
 * Boot overwrite step 2: write the four boot sectors from the file. Bench only.
 * @param {object} client
 * @param {Uint8Array} file - Full flash read or 128 KB boot dump.
 * @param {{stage: (s: string) => void, progress: (pct: number) => void,
 *   note: (s: string) => void}} cb
 * @returns {Promise<{skipped: boolean, summary: string}>}
 */
async function blOverwriteBoot(client, file, cb) {
  await blAif.aifFinishInterrupted(client, cb);
  const st0 = await _blStamp(client);
  if (st0.magic !== BL_MAGIC || !(st0.flags & BL_SWAP_FLAG))
    throw new Error(
      'bl: the swap ring is not on the DME (stage 1 first). Nothing was written.'
    );
  const r = blBootRegionOf(file);
  cb.note(`the file: ${blBootFileFacts(r)}`);
  await blAif.aifLadderArm(client, cb.note);
  await _blRewrite(
    client,
    BL_LOW,
    r.low,
    cb,
    20,
    35,
    'the 16 KB sector (the reset vector)'
  );
  await _blRewrite(
    client,
    BL_SECT8K,
    r.sect8k,
    cb,
    35,
    42,
    'the 8 KB sector at 0x4000'
  );
  await _blRewrite(
    client,
    BL_MID,
    r.mid,
    cb,
    42,
    48,
    'the 8 KB sector at 0x6000'
  );
  await _blRewrite(
    client,
    BL_BOOT,
    r.boot,
    cb,
    48,
    95,
    'the 96 KB boot sector'
  );
  await blAif.aifLadderDone(client);
  const st = await _blStamp(client);
  cb.progress(100);
  return {
    skipped: false,
    summary:
      'boot region written from the file: ' +
      (st.magic === BL_MAGIC
        ? `${blIsCurrent(st) ? 'the current' : 'an old'} bootloader on it`
        : 'no bootloader on it'),
  };
}

/** Flash driver (CMF) offsets on the known loader builds. */
const BL_DRV_SITES = [0x14b04, 0x14b28, 0x14cdc];
const BL_DRV_SIG = [0x002fc800, 0x002fc840, 0x284f0000];
const BL_DRV_CODE = 0x7c;
const BL_DRV_ERASE = 0x148;
const BL_DRV_PROGRAM = 0x21c;
const BL_DRV_FLOOR = 0x400;
const BL_DRV_WINDOW = 0x1800;

/**
 * Targets of a routine's first `count` forward calls.
 * @param {Uint8Array} code @param {number} from - Routine offset.
 * @returns {number[]}
 */
function blForwardCalls(code, from, count = 5) {
  const out = [];
  for (let at = from; at < from + 0x300 && at + 4 <= code.length; at += 4) {
    const w = blBytes.be32(code, at);
    if ((w & 0xfc000003) >>> 0 !== 0x48000001) continue;
    if (w & 0x02000000) continue;
    out.push(at + (w & 0x03fffffc));
    if (out.length === count) break;
  }
  return out;
}

/**
 * Whether the flasher can call this loader's flash driver entry points.
 * @param {Uint8Array} code - Driver code from its start.
 * @returns {{ok: boolean, entries: Object<string, number>, why: string|null}}
 */
function blDriverEntries(code) {
  const prog = blForwardCalls(code, BL_DRV_PROGRAM);
  const erase = blForwardCalls(code, BL_DRV_ERASE);
  if (prog.length < 5 || erase.length < 5)
    return {
      ok: false,
      entries: {},
      why: 'the driver wrappers are not shaped as the body expects',
    };
  const entries = {
    init: prog[0],
    finish: prog[1],
    start: prog[2],
    step: prog[4],
    startmask: erase[2],
  };
  for (const [name, off] of Object.entries(entries)) {
    if (off < BL_DRV_FLOOR || off >= BL_DRV_FLOOR + BL_DRV_WINDOW)
      return {
        ok: false,
        entries,
        why: `${name} at +0x${off.toString(16)} lies outside the body's driver window`,
      };
    if (off + 2 > code.length || ((code[off] << 8) | code[off + 1]) !== 0x9421)
      return {
        ok: false,
        entries,
        why: `${name} at +0x${off.toString(16)} does not begin with the driver's prologue`,
      };
  }
  return { ok: true, entries, why: null };
}

/**
 * Judge the boot region health from what Identify read.
 * @param {{stamp: {version: number, flags: number}|null,
 *   words: {handoff: number, park: number}|null, parkCallAt: number|null,
 *   crcWord: number|null, driver: {found: boolean, ok: boolean, why: string|null}|null,
 *   resetRecord: {count: number, code: number}|null, status: string}} h
 * @returns {{broken: boolean, problems: string[], notes: string[]}}
 */
function blHealth(h) {
  const problems = [];
  const notes = [];
  if (h.stamp) {
    if (blIsCurrent(h.stamp)) notes.push('bootloader current');
    else if (blIsOurs(h.stamp))
      notes.push(
        h.stamp.flags & BL_INSTALLER_FLAG ? 'installer ring' : 'swap ring'
      );
    else problems.push('an old bootloader is on the DME');
  }
  if (h.words) {
    const [ho, pk] = blData.patches;
    const hOk = h.words.handoff === ho.word;
    const pOk = h.words.park === pk.word;
    if (hOk && pOk) notes.push('handoff and park words patched');
    else if (h.words.handoff === ho.stock && h.words.park === pk.stock)
      problems.push(
        h.stamp
          ? 'the ring is in but both loader words are still stock: a held line never reaches it'
          : 'loader words stock'
      );
    else if (!hOk || !pOk)
      problems.push(
        `the loader's ${!hOk ? 'handoff' : 'park'} word reads 0x${(!hOk ? h.words.handoff : h.words.park).toString(16)}, neither stock nor the ring's`
      );
  }
  if (h.parkCallAt != null)
    notes.push(`park call at 0x${h.parkCallAt.toString(16)}`);
  else
    problems.push(
      'the park call is at none of the known sites: a loader build the ring was not proven on'
    );
  if (h.crcWord != null) {
    if (h.crcWord === 0xffffffff) problems.push('the boot CRC word is blank');
    else notes.push('boot CRC word present');
  }
  if (h.driver) {
    if (!h.driver.found)
      problems.push(
        'the CMF driver is at none of the known places: MPC writes would be refused'
      );
    else if (!h.driver.ok)
      problems.push(`MPC writes would be refused: ${h.driver.why}`);
    else notes.push('driver entries resolve');
  }
  if (h.resetRecord && h.resetRecord.count && h.resetRecord.code === 11)
    problems.push(
      `the DME has reset itself ${h.resetRecord.count} time(s) on its ROM test (code 11): the boot CRC word is stale, or the program/tune checksum`
    );
  if (h.status && h.status !== 'Normalbetrieb')
    notes.push(`programming status: ${h.status}`);
  return { broken: problems.length > 0, problems, notes };
}

function blHealthText(r) {
  return r.broken
    ? `Bootloader check: PROBLEM -- ${r.problems.join('; ')}.`
    : 'Bootloader check: OK';
}

const bl = {
  MAGIC: BL_MAGIC,
  /** Swap variant flag. Bench only. */
  SWAP_FLAG: BL_SWAP_FLAG,
  LOADER_END: BL_LOADER_END,
  TAG_AT: BL_TAG_AT,
  TAG_LEN: BL_TAG_LEN,
  bootRegionOf: blBootRegionOf,
  bootFileFacts: blBootFileFacts,
  toSwapRing: blToSwapRing,
  overwriteBoot: blOverwriteBoot,
  STAMP_AT: blData.ring.stampAt,
  HW_AT: BL_HW_AT,
  INSTALLER_FLAG: BL_INSTALLER_FLAG,
  BODY_VERSION: BL_BODY_VERSION,
  isCurrent: blIsCurrent,
  isOurs: blIsOurs,
  /** Stamp flag: boot CRC word kept. */
  CRC_FLAG: 0x40,
  splice: blSplice,
  survey: blSurvey,
  bootCrc: blBootCrc,
  withBootCrc: blWithBootCrc,
  put: blPut,
  lateOff: blLateOff,
  LATE_OFF_AT: BL_LATE_OFF_AT,
  LATE_OFF_LEN: BL_LATE_OFF_LEN,
  health: blHealth,
  healthText: blHealthText,
  driverEntries: blDriverEntries,
  forwardCalls: blForwardCalls,
  DRV_SITES: BL_DRV_SITES,
  DRV_SIG: BL_DRV_SIG,
  DRV_CODE: BL_DRV_CODE,
  installerImage: blInstallerImage,
  restoreImages: blRestoreImages,
  toInstaller: blToInstaller,
  restore: blRestore,
  burnIsn: blBurnIsn,
  virginize: blVirginize,
  isInstaller(det) {
    return !!(det && det.version >= 13 && det.flags & BL_INSTALLER_FLAG);
  },
  /** Whether it is the late-gate installer. */
  isLateInstaller(det) {
    return !!(bl.isInstaller(det) && det.flags & BL_LATE_FLAG);
  },
  /** Whether the late gate has an off switch. */
  hasLateOff(det) {
    return !!(bl.isLateInstaller(det) && det.flags & BL_LATE_OFF_FLAG);
  },
  /**
   * Add the late-gate installer to a flash/MPC pair, as a way back in.
   * @param {Uint8Array} flash @param {Uint8Array} mpc
   * @returns {{flash: Uint8Array, mpc: Uint8Array}}
   */
  withLateInstaller(flash, mpc) {
    const r = _blCarry(blData.lateInstaller, flash, mpc);
    r.flash.fill(0xff, BL_LATE_OFF_AT, BL_LATE_OFF_AT + BL_LATE_OFF_LEN);
    return r;
  },
};

/** Splice an installer variant into a flash/MPC pair, replacing its body. */
function _blCarry(inst, flash, mpc) {
  const f = Uint8Array.from(flash);
  const m = Uint8Array.from(mpc);
  f.fill(0xff, fastFlasher.BODY_START, fastFlasher.BODY_END);
  for (const [off, hex] of inst.runs) f.set(blBytes.hexToBytes(hex), off);
  blBytes.putBe32(m, inst.hookAt, inst.hookWord);
  return { flash: f, mpc: m };
}

if (typeof window !== 'undefined') window.bl = bl;
if (typeof module !== 'undefined' && module.exports) module.exports = { bl };
