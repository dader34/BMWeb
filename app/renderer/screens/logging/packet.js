/**
 * @file Data logging: the MS45's measurement values, defined once (2C F0)
 * and then read together in one request (21 F0). Scaling is in comfort.js.
 *
 * - To the scheduler this is one job, LOG_PACKET_JOB.
 * - The DME has one such packet, shared with other features; a wrong-size
 *   answer is defined again.
 */

/* exported LOG_PACKET_JOB, LOG_PACKET_MAX, logPacketKey, logPacketRead, logPacketRelease */

/** The scheduler's job name for the packet read. */
const LOG_PACKET_JOB = '@VALUES';
/** Most values one definition can name. */
const LOG_PACKET_MAX = 42;
/** The DME's one definable local identifier. */
const LOG_PACKET_ID = 0xf0;

/**
 * The result key for a measurement value, shaped like an SGBD's X_WERT.
 * @param {number} id
 * @returns {string}
 */
function logPacketKey(id) {
  return `MW${id.toString(16).toUpperCase().padStart(4, '0')}_WERT`;
}

/** The packet's current definition and sender. */
const logPacket = {
  defined: '',
  send: null,
  /** Logging holds the packet; others wait. */
  active: false,
  /** Re-send count; a high one means something else keeps taking the packet. */
  resent: 0,
  /** The list last asked for. */
  wanted: '',
  /** The sender's last telegram timing. */
  timing: { waitMs: 0, wireMs: 0 },
};

/**
 * Tell the DME which values the packet holds.
 * @param {(data: number[]) => Promise<number[]|Uint8Array|null>} send
 * @param {Array<{id: number}>} values
 * @returns {Promise<void>}
 */
async function logPacketDefine(send, values) {
  // clear, then define
  await send([0x2c, LOG_PACKET_ID, 0x04]);
  const req = [0x2c, LOG_PACKET_ID];
  values.forEach((v, i) => {
    // by identifier, 1-based byte position, size 2, id, 01
    req.push(0x02, 1 + 2 * i, 0x02, (v.id >> 8) & 0xff, v.id & 0xff, 0x01);
  });
  const r = await send(req);
  if (!r) throw new Error('the DME did not answer');
  if (r[0] !== 0x6c)
    throw new Error('the DME would not take the list of values');
}

/**
 * Read every wanted measurement value in one exchange.
 * @param {string} sgbd
 * @param {string[]} keys - logPacketKey of each value
 * @returns {Promise<Record<string, number|string>>} a result row, units under _EINH
 */
async function logPacketRead(sgbd, keys) {
  if (typeof ms45LiveTuneSender !== 'function')
    throw new Error('measurement values need this machine’s own cable');
  if (typeof webOnSharedCar === 'function' && webOnSharedCar())
    throw new Error('measurement values are not read over a shared car');
  if (keys.length > LOG_PACKET_MAX)
    throw new Error(
      `${keys.length} values ticked; the DME sends at most ${LOG_PACKET_MAX} at once`
    );
  const values = keys.map((k) => {
    const v = logComfortValueFor(sgbd, k);
    if (!v) throw new Error(`${k} is not a known measurement value`);
    return v;
  });
  logPacket.active = true;
  if (!logPacket.send) logPacket.send = ms45LiveTuneSender(logPacket.timing);
  const send = logPacket.send;
  const want = `${sgbd}:${keys.join(',')}`;
  const size = 2 + 2 * values.length;
  let r = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (logPacket.defined !== want) {
      if (logPacket.wanted === want) logPacket.resent++;
      logPacket.wanted = want;
      await logPacketDefine(send, values);
      logPacket.defined = want;
    }
    r = await send([0x21, LOG_PACKET_ID]);
    if (!r) throw new Error('the DME did not answer');
    if (r[0] === 0x61 && r[1] === LOG_PACKET_ID && r.length === size) break;
    // lost or replaced: define again, once
    logPacket.defined = '';
    r = null;
  }
  if (!r) throw new Error('the DME did not send the values back');
  /** @type {Record<string, number|string>} */
  const row = {};
  values.forEach((v, i) => {
    let word = (r[2 + 2 * i] << 8) | r[3 + 2 * i];
    if (v.signed && word >= 0x8000) word -= 0x10000;
    // six significant figures
    row[keys[i]] = Number((word * v.mul + v.add).toPrecision(6));
    if (v.unit) row[keys[i].replace(/_WERT$/, '_EINH')] = v.unit;
  });
  return row;
}

/**
 * Release the packet when logging stops.
 * @returns {Promise<void>}
 */
async function logPacketRelease() {
  const was = logPacket.defined;
  logPacket.defined = '';
  logPacket.active = false;
  logPacket.wanted = '';
  logPacket.resent = 0;
  if (!was || !logPacket.send) return;
  try {
    await logPacket.send([0x2c, LOG_PACKET_ID, 0x04]);
  } catch (e) {
    // cable gone: nothing to tidy
  }
}

// for node tests
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    LOG_PACKET_JOB,
    LOG_PACKET_MAX,
    logPacketKey,
    logPacketRead,
    logPacketRelease,
    logPacket,
  };
}
