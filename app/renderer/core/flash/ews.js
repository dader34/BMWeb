// Reads and writes the EWS3's ISN over DS2, for the ISN matcher. Bench only.
// - Write the ISN only through the factory job (ISN_SCHREIBEN); carry no password material.

const EWS_ADDR = 0x44;

/** DS2 job bytes (see docs/EWS-ISN.md). */
const JOB = {
  IDENT: 0x00,
  READ_ISN: 0x60,
  WRITE_ISN: 0x61,
  SYNC: 0x67, // WECHSELCODE_SYNC_DME
  STATUS: 0x53,
};

/** DS2 positive status. */
const POS = 0xa0;

/**
 * ISN from a reply frame, or null if too short.
 * @param {ArrayLike<number>} frame
 * @returns {number|null}
 */
function isnFromReply(frame) {
  if (!frame || frame.length < 5) return null;
  return ((frame[3] & 0xff) << 8) | (frame[4] & 0xff);
}

/**
 * ISN as four hex digits.
 * @param {number} isn @returns {string}
 */
function isnText(isn) {
  return isn.toString(16).toUpperCase().padStart(4, '0');
}

/**
 * Send a job and require a positive status.
 * @param {object} sess - Webshim DS2 session.
 * @param {number[]} payload
 * @param {string} what - For error messages.
 * @returns {Promise<number[]>} The reply frame.
 */
async function ewsJob(sess, payload, what) {
  const r = await sess.transfer(EWS_ADDR, payload);
  const status = r.length > 2 ? r[2] & 0xff : -1;
  if (status !== POS) {
    throw new Error(
      `EWS ${what}: negative status 0x${status.toString(16)} (${r
        .slice(0, 8)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join(' ')})`
    );
  }
  return r;
}

/**
 * Read the module's identity block.
 * @returns {Promise<number[]>}
 */
async function ident(sess) {
  return ewsJob(sess, [JOB.IDENT], 'IDENT');
}

/**
 * Read the ISN, twice by default, and require the reads to agree.
 * @param {{reads?: number}} [opts]
 * @returns {Promise<{isn: number, reads: number[]}>}
 */
async function readIsn(sess, opts = {}) {
  const reads = opts.reads ?? 2;
  const got = [];
  for (let i = 0; i < reads; i++) {
    const r = await ewsJob(sess, [JOB.READ_ISN], 'read ISN');
    const v = isnFromReply(r);
    if (v === null) throw new Error('EWS read ISN: the reply is too short');
    got.push(v);
  }
  if (got.some((v) => v !== got[0]))
    throw new Error(
      `EWS read ISN: two reads disagree (${got
        .map((v) => isnText(v))
        .join(' vs ')}) -- nothing was written`
    );
  return { isn: got[0], reads: got };
}

/**
 * Write the ISN through the factory job and read it back.
 * @param {number} isn
 * @returns {Promise<{isn: number, verified: boolean}>}
 */
async function writeIsn(sess, isn) {
  if (!Number.isInteger(isn) || isn < 0 || isn > 0xffff)
    throw new Error(`the ISN is two bytes (got ${isn})`);
  const hi = (isn >> 8) & 0xff;
  const lo = isn & 0xff;
  await ewsJob(sess, [JOB.WRITE_ISN, hi, lo], 'write ISN');
  const back = await readIsn(sess);
  return { isn: back.isn, verified: back.isn === isn };
}

/**
 * Trigger the EWS-DME rolling-code sync (WECHSELCODE_SYNC_DME).
 * @returns {Promise<string[]>} Steps sent, for the log.
 */
async function syncDme(sess) {
  await ewsJob(sess, [JOB.SYNC], 'WECHSELCODE_SYNC_DME (67)');
  return ['67'];
}

/**
 * Compare the DME and EWS ISNs for display.
 * @param {number|null} dmeIsn - From the DME EEPROM dump.
 * @param {number|null} ewsIsn
 * @returns {{state: string, text: string}}
 */
function matchState(dmeIsn, ewsIsn) {
  if (dmeIsn === null || ewsIsn === null)
    return { state: 'unknown', text: 'one side is not read yet' };
  if (dmeIsn === ewsIsn)
    return {
      state: 'match',
      text: `EWS and DME agree: ${isnText(ewsIsn)} (INPA would say they passen zusammen)`,
    };
  return {
    state: 'mismatch',
    text: `EWS ${isnText(ewsIsn)} vs DME ${isnText(
      dmeIsn
    )} -- they do not pass together; the alignment flow applies`,
  };
}

const ewsTalk = {
  ADDR: EWS_ADDR,
  JOB,
  POS,
  ident,
  readIsn,
  writeIsn,
  syncDme,
  matchState,
  isnText,
  isnFromReply,
};

if (typeof window !== 'undefined') {
  window.ewsTalk = ewsTalk;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { ewsTalk };
}
