// The fast flasher installed in an MS45.1's program: detecting it, the check
// before every send, and adding it to or removing it from an image pair.
//
// An installed DME has two things, and both must agree before anything is sent:
// - MPC 0x8: the reset word, pointing at the flasher's gate;
// - ext 0xFD26C: a 16-byte stamp, "MS45QF", version, flags, and the CPU
//   addresses of the gate and the flasher entry.
//
// core/flash/fast-flasher-wire.js speaks to it once it runs.
/* exported fastFlasher */

const ffBytes =
  typeof bytes !== 'undefined' ? bytes : require('../bytes/index.mjs');

const FAST_FLASHER_STAMP_AT = 0xfd26c; // ext offset, the body's head
const FAST_FLASHER_STAMP_LENGTH = 16;
const FAST_FLASHER_MAGIC = 'MS45QF';
const FAST_FLASHER_HOOK_AT = 0x8; // MPC, the loader's reset word
const FAST_FLASHER_STOCK_HOOK = 0x4bf717b6; // `ba 0xFFF717B4`
const FAST_FLASHER_EXT_CPU = 0xfff00000; // where the external chip is mapped
/** The stamp version this app speaks; any other is left alone. */
const FAST_FLASHER_VERSION = 29;
/** Stamp flag: the body can write the boot sector (AIF). */
const FAST_FLASHER_FLAG_BOOT_WINDOW = 0x02;
/** The flasher's range on the external chip, blank on a stock image. */
const FAST_FLASHER_BODY_START = FAST_FLASHER_STAMP_AT;
const FAST_FLASHER_BODY_END = 0xfff40;

/**
 * The PowerPC `ba` instruction for a target.
 * @param {number} target - CPU address.
 * @returns {number}
 */
function _fastFlasherBranch(target) {
  return (0x48000002 | (target & 0x03fffffc)) >>> 0;
}

/** This build's body: its runs on the external chip and the hook word. */
function _fastFlasherBody() {
  return typeof fastFlasherBlob !== 'undefined'
    ? fastFlasherBlob
    : require('../generated/fast-flasher-blob.js').fastFlasherBlob;
}

/** Whether the stamp's magic stands at `at`. @param {ArrayLike<number>} b */
function _fastFlasherMagicAt(b, at) {
  for (let i = 0; i < FAST_FLASHER_MAGIC.length; i++)
    if (b[at + i] !== FAST_FLASHER_MAGIC.charCodeAt(i)) return false;
  return true;
}

const fastFlasher = {
  STAMP_AT: FAST_FLASHER_STAMP_AT,
  STAMP_LENGTH: FAST_FLASHER_STAMP_LENGTH,
  HOOK_AT: FAST_FLASHER_HOOK_AT,
  STOCK_HOOK: FAST_FLASHER_STOCK_HOOK,
  VERSION: FAST_FLASHER_VERSION,
  BODY_START: FAST_FLASHER_BODY_START,
  BODY_END: FAST_FLASHER_BODY_END,

  /**
   * What the reset word and the stamp say about this DME; null without a valid
   * stamp.
   * @param {Uint8Array|null} hook
   * @param {Uint8Array|null} stamp
   * @returns {{version: number, flags: number, gateCpu: number,
   *   entryCpu: number, hooked: boolean, supported: boolean, mpc: boolean,
   *   ready: boolean, lateOff?: boolean}|null}
   */
  parseDetection(hook, stamp) {
    if (!stamp || stamp.length < FAST_FLASHER_STAMP_LENGTH) return null;
    if (!_fastFlasherMagicAt(stamp, 0)) return null;
    const version = stamp[6];
    const flags = stamp[7];
    const gateCpu = ffBytes.be32(stamp, 8);
    const entryCpu = ffBytes.be32(stamp, 12);
    // both addresses must be in the body range, or the stamp is not ours
    const inBody = (a) =>
      a >= FAST_FLASHER_EXT_CPU + FAST_FLASHER_BODY_START &&
      a < FAST_FLASHER_EXT_CPU + FAST_FLASHER_BODY_END &&
      (a & 3) === 0;
    if (!version || !inBody(gateCpu) || !inBody(entryCpu)) return null;
    const hooked =
      !!hook &&
      hook.length >= 4 &&
      ffBytes.be32(hook, 0) === _fastFlasherBranch(gateCpu);
    const bootWindow = (flags & FAST_FLASHER_FLAG_BOOT_WINDOW) !== 0;
    const ours = version === FAST_FLASHER_VERSION;
    return {
      version,
      flags,
      gateCpu,
      entryCpu,
      hooked,
      ours,
      supported: ours,
      mpc: ours,
      reads: ours,
      aifWipe: ours && bootWindow,
      ready: hooked && ours,
    };
  },

  /**
   * One line for the log and the status bar.
   * @param {ReturnType<typeof fastFlasher.parseDetection>} det
   * @returns {string}
   */
  describe(det) {
    if (!det) return 'Fast flasher: not on this DME';
    // the bootloader takes the installed flasher's place
    if (det.bootLoader) return 'Fast flasher present';
    if (det.notRunning)
      return `Fast flasher found, but the DME is not running its program (${det.notRunning}), so the flasher cannot be reached. Run a full Flash Program (or Install fast flasher) to finish the DME first.`;
    // the bootloader installer, switched off once it has run
    if (det.lateOff)
      return 'Bootloader installer in the program, switched off: the DME starts normally (the next program flash removes it)';
    if (!det.hooked)
      return 'Fast flasher body found, but the reset word at MPC 0x8 no longer leads to it (the internal flash was rewritten whole). Bootstrap again to use it.';
    return 'Fast flasher present';
  },

  /**
   * The check before every send: throws unless the flasher is there, reachable
   * and of this version.
   * @param {ReturnType<typeof fastFlasher.parseDetection>} det
   * @returns {void}
   */
  assertReady(det) {
    if (!det)
      throw new Error('No fast flasher on this DME (no stamp at ext 0xFD26C).');
    // describe() does not say that the version is wrong
    if (det.hooked && !det.ours)
      throw new Error(
        "The fast flasher in this DME's program is an older version this build cannot use; it is left alone (the next Fast Flash Program removes it)."
      );
    if (!det.ready) throw new Error(fastFlasher.describe(det));
  },

  /**
   * Whether the flasher can be added to this pair: the body range must be blank
   * and MPC 0x8 hold the stock reset word or the flasher's own.
   * @param {Uint8Array} flash - The 1 MB external image.
   * @param {Uint8Array} mpc - The MPC image.
   * @returns {{ok: boolean, why?: string}}
   */
  canBootstrap(flash, mpc) {
    if (!flash || flash.length < FAST_FLASHER_BODY_END)
      return { ok: false, why: 'the external image is too small' };
    if (!mpc || mpc.length < 12)
      return { ok: false, why: 'the MPC image is too small' };
    for (let i = FAST_FLASHER_BODY_START; i < FAST_FLASHER_BODY_END; i++)
      if (flash[i] !== 0xff)
        return {
          ok: false,
          why: `the body range is not blank (ext ${i.toString(16)} = ${flash[i].toString(16)}); this image already carries code there`,
        };
    const hook = ffBytes.be32(mpc, FAST_FLASHER_HOOK_AT);
    if (
      hook !== FAST_FLASHER_STOCK_HOOK &&
      hook !== _fastFlasherBody().hookWord
    )
      return {
        ok: false,
        why: `MPC 0x8 holds ${hook.toString(16)}, not the stock reset word`,
      };
    return { ok: true };
  },

  /**
   * Whether this pair already carries exactly this app's flasher.
   * @param {Uint8Array} flash
   * @param {Uint8Array} mpc
   * @returns {boolean}
   */
  carriesFlasher(flash, mpc) {
    const blob = _fastFlasherBody();
    if (!flash || !mpc || flash.length < FAST_FLASHER_BODY_END) return false;
    if (ffBytes.be32(mpc, blob.hookAt) !== blob.hookWord) return false;
    return blob.runs.every(([off, hex]) =>
      ffBytes.hexToBytes(hex).every((b, i) => flash[off + i] === b)
    );
  },

  /**
   * The pair with the flasher in it, unchanged when it already has it. The
   * caller signs.
   * @param {Uint8Array} flash
   * @param {Uint8Array} mpc
   * @returns {{flash: Uint8Array, mpc: Uint8Array}}
   * @throws {Error} When the pair neither carries the flasher nor can take it.
   */
  withFlasher(flash, mpc) {
    if (fastFlasher.carriesFlasher(flash, mpc)) return { flash, mpc };
    return fastFlasher.bootstrap(flash, mpc);
  },

  /**
   * The pair without the installed flasher. The body and the reset word always go
   * together: a reset word left pointing at a blank body stops the DME booting.
   * The caller signs.
   * @param {Uint8Array} flash
   * @param {Uint8Array} mpc
   * @returns {{flash: Uint8Array, mpc: Uint8Array, removed: boolean}}
   */
  withoutFlasher(flash, mpc) {
    const f = Uint8Array.from(flash);
    const m = Uint8Array.from(mpc);
    const stamped = _fastFlasherMagicAt(f, FAST_FLASHER_STAMP_AT);
    // any branch into the body range counts, another version's gate too
    const word = ffBytes.be32(m, FAST_FLASHER_HOOK_AT);
    const li = word & 0x03fffffc;
    const target = (li & 0x02000000 ? li | 0xfc000000 : li) >>> 0;
    const intoBody =
      (word & 0xfc000003) >>> 0 === 0x48000002 &&
      target >= FAST_FLASHER_EXT_CPU + FAST_FLASHER_BODY_START &&
      target < FAST_FLASHER_EXT_CPU + FAST_FLASHER_BODY_END;
    const hooked = word === _fastFlasherBody().hookWord || intoBody;
    if (stamped) f.fill(0xff, FAST_FLASHER_BODY_START, FAST_FLASHER_BODY_END);
    if (hooked)
      ffBytes.putBe32(m, FAST_FLASHER_HOOK_AT, FAST_FLASHER_STOCK_HOOK);
    return { flash: f, mpc: m, removed: stamped || hooked };
  },

  /**
   * The pair with the flasher body and its reset word added. The caller must
   * checksum and sign it afterwards.
   * @param {Uint8Array} flash - The 1 MB external image (the shadow/current bytes).
   * @param {Uint8Array} mpc - The MPC image.
   * @returns {{flash: Uint8Array, mpc: Uint8Array}}
   * @throws {Error} When the pair is not a clean bootstrap target.
   */
  bootstrap(flash, mpc) {
    const can = fastFlasher.canBootstrap(flash, mpc);
    if (!can.ok) throw new Error(`Cannot install the fast flasher: ${can.why}`);
    const blob = _fastFlasherBody();
    const f = Uint8Array.from(flash);
    const m = Uint8Array.from(mpc);
    for (const [off, hex] of blob.runs) {
      const bytes = ffBytes.hexToBytes(hex);
      if (
        off < FAST_FLASHER_BODY_START ||
        off + bytes.length > FAST_FLASHER_BODY_END
      )
        throw new Error(
          `blob run at ${off.toString(16)} falls outside the body range`
        );
      f.set(bytes, off);
    }
    ffBytes.putBe32(m, blob.hookAt, blob.hookWord);
    return { flash: f, mpc: m };
  },
};

if (typeof window !== 'undefined') {
  window.fastFlasher = fastFlasher;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { fastFlasher };
}
