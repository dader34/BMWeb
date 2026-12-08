/**
 * @file Per-concept framing: checksum, answer length and port settings for
 * each EDIABAS concept.
 *
 * - The interface appends the checksum; the SGBD's telegram has none.
 * - A telegram with no CommParameter is refused (IFH-0056); never assume BMW-FAST.
 */
/* exported KDCAN, UTILITY_NOMINAL_MV, KLINE_DEFAULT_BAUD, conceptOf, isDs2, isIso9141, isKline, isBmwFast, assertReachable, ISO9141_INIT_ADDR, ISO9141_BAUD, ifhError, withChecksum, frameTotal, verifyChecksum, portConfig */

/**
 * Wire parameters an SGBD declares with xsetpar, carried with each telegram.
 * @typedef {object} CommParams
 * @property {number} concept - EDIABAS concept id.
 * @property {number} [baud]
 * @property {number|null} [timeout] - ms the ECU may take to start answering.
 * @property {number|null} [regen] - ms of quiet after an answer.
 * @property {number|null} [telEnd] - Inter-byte timeout.
 * @property {number|null} [timeoutNr78] - ms allowed per "busy" (7F xx 78).
 * @property {number[]} [answerLen] - DS2 xawlen rule: [offset|length, add].
 * @property {number} [waitMs] - Wait before this telegram.
 * @property {number[]} [params] - Raw CommParameter words.
 */

/**
 * Serial port settings.
 * @typedef {object} PortConfig
 * @property {number} baudRate
 * @property {number} dataBits
 * @property {number} stopBits
 * @property {'none'|'even'} parity
 * @property {boolean} [dtr] - Idle DTR level.
 */

/**
 * Default port settings: BMW-FAST 115200 8N1, DTR high.
 * @type {PortConfig}
 */
const KDCAN = {
  baudRate: 115200,
  dataBits: 8,
  stopBits: 1,
  parity: 'none',
  dtr: true,
};
/** Battery voltage reported when the interface cannot measure it. */
const UTILITY_NOMINAL_MV = 12000;
/** K-line baud when the SGBD names none. */
const KLINE_DEFAULT_BAUD = 9600;

/**
 * The telegram's concept id.
 * @param {CommParams|null|undefined} comm
 * @returns {number}
 * @throws {Error} IFH-0056 when no CommParameter was set.
 */
const conceptOf = (comm) => {
  if (!(comm && comm.concept)) {
    throw ifhError('IFH-0056', 'no CommParameter set before the telegram');
  }
  return comm.concept;
};
/**
 * DS2-family concept (1, 5, 6).
 * @param {number} c
 * @returns {boolean}
 */
const isDs2 = (c) => c === 1 || c === 5 || c === 6;
/**
 * ISO 9141-2, woken by a 5-baud address byte.
 * @param {number} c
 * @returns {boolean}
 */
const isIso9141 = (c) => c === 0x10c;
/**
 * K-line concept (DS2 or KWP2000*).
 * @param {number} c
 * @returns {boolean}
 */
const isKline = (c) => isDs2(c) || c === 0x10d;
/**
 * BMW-FAST or D-CAN, the concepts that hold DTR high.
 * @param {number} c
 * @returns {boolean}
 */
const isBmwFast = (c) => c === 0x10f || c === 0x110;
/** Concepts that need the old ADS interface; a K+DCAN cable cannot reach them. */
const ADS_ONLY_CONCEPTS = new Set([1, 2, 3]);
/**
 * Refuse a concept this cable cannot reach.
 * @param {CommParams|null|undefined} comm
 * @throws {Error} IFH-0006 for an ADS-only concept.
 */
function assertReachable(comm) {
  const c = conceptOf(comm);
  if (ADS_ONLY_CONCEPTS.has(c)) {
    throw ifhError(
      'IFH-0006',
      `concept ${c} needs the ADS interface (L line, OBD pin 20); ` +
        'a K+DCAN cable cannot reach this module'
    );
  }
}
/** ISO 9141 generic address used for the 5-baud wake. */
const ISO9141_INIT_ADDR = 0x33;
/** Baud after an ISO 9141 wake. */
const ISO9141_BAUD = 10400;

/**
 * An interface error tagged with its EDIABAS IFH code.
 * @param {string} code - e.g. 'IFH-0009'.
 * @param {string} message
 * @returns {Error & {ifh: string}}
 */
function ifhError(code, message) {
  const e = new Error(`${code}: ${message}`);
  e.ifh = code;
  return e;
}

/** Concepts with an XOR checksum. */
const XOR_CONCEPTS = new Set([1, 5, 6, 0x10d]);
/**
 * DS2 answer-length rule when the SGBD sets none: [-o, k] = byte at o plus k.
 * @type {Record<number, [number, number]>}
 */
const DS_ANSWER_LEN_DEFAULT = { 1: [-2, 0], 5: [-1, 0], 6: [-1, 0] };
/** Concepts with an 8-bit sum checksum. */
const SUM_CONCEPTS = new Set([0x10b, 0x10c, 0x10f, 0x110]);

/**
 * The concept's checksum of a telegram.
 * @param {ArrayLike<number>} bytes - Telegram without checksum.
 * @param {number} c - Concept id.
 * @returns {number}
 * @throws {Error} IFH-0018 for an unsupported concept.
 */
function checksumOf(bytes, c) {
  let sum = 0;
  if (XOR_CONCEPTS.has(c)) {
    for (const b of bytes) sum ^= b;
    return sum;
  }
  if (SUM_CONCEPTS.has(c)) {
    for (const b of bytes) sum = (sum + b) & 0xff;
    return sum;
  }
  throw ifhError(
    'IFH-0018',
    `concept 0x${c.toString(16)} is not supported on this interface`
  );
}

/**
 * Append the concept's checksum to a request.
 * @param {ArrayLike<number>} out
 * @param {CommParams} comm
 * @returns {number[]}
 */
function withChecksum(out, comm) {
  return [...out, checksumOf(out, conceptOf(comm))];
}

/**
 * Total frame length with checksum, or null while too few bytes are in.
 * @param {number[]} buf - Bytes received so far.
 * @param {CommParams} comm
 * @returns {number|null}
 * @throws {Error} IFH-0018 for an unsupported concept or no DS2 length rule.
 */
function frameTotal(buf, comm) {
  const c = conceptOf(comm);
  if (XOR_CONCEPTS.has(c) && c !== 0x10d) {
    // DS2: the SGBD's xawlen rule, else the concept default.
    let al = comm && comm.answerLen;
    if (!al || !al.length) al = DS_ANSWER_LEN_DEFAULT[c];
    if (!al) {
      throw ifhError(
        'IFH-0018',
        'DS2 answer length not set by the SGBD (xawlen)'
      );
    }
    if (al[0] > 0) return al[0];
    const off = -al[0];
    return buf.length > off ? buf[off] + (al[1] || 0) : null;
  }
  // KWP2000*: length is byte 3 after a 3-byte address header.
  if (c === 0x10d) return buf.length >= 4 ? buf[3] + 4 + 1 : null;
  if (SUM_CONCEPTS.has(c)) {
    // Length in the low 6 bits of byte 0, else byte 3 or bytes 4-5.
    if (!buf.length) return null;
    const short = buf[0] & 0x3f;
    if (short) return short + 3 + 1;
    if (buf.length < 4) return null;
    if (buf[3] === 0)
      return buf.length >= 6 ? (buf[4] << 8) + buf[5] + 6 + 1 : null;
    return buf[3] + 4 + 1;
  }
  throw ifhError(
    'IFH-0018',
    `concept 0x${c.toString(16)} is not supported on this interface`
  );
}

/**
 * Check a whole frame's trailing checksum.
 * @param {number[]} frame
 * @param {CommParams} comm
 * @throws {Error} IFH-0019 on a mismatch.
 */
function verifyChecksum(frame, comm) {
  const want = checksumOf(frame.slice(0, -1), conceptOf(comm));
  if (want !== frame[frame.length - 1]) {
    throw ifhError('IFH-0019', 'answer checksum mismatch');
  }
}

/**
 * Port settings for a telegram's concept.
 * @param {CommParams} comm
 * @returns {PortConfig}
 */
function portConfig(comm) {
  const c = conceptOf(comm);
  if (isIso9141(c)) {
    return {
      baudRate: (comm && comm.baud) || ISO9141_BAUD,
      dataBits: 8,
      stopBits: 1,
      parity: 'none',
      dtr: false,
    };
  }
  if (isKline(c)) {
    // Keep DTR low when idle on the K line, or the answer is lost.
    return {
      baudRate: (comm && comm.baud) || KLINE_DEFAULT_BAUD,
      dataBits: 8,
      stopBits: 1,
      parity: 'even',
      dtr: false,
    };
  }
  return { ...KDCAN, dtr: isBmwFast(c) };
}
