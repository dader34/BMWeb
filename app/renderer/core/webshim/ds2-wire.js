/**
 * @file Hand-built DS2 telegrams for operations no SGBD job covers, sent
 * through the bus's own exchange. A raw session holds the bus lock throughout.
 */
/* exported Ds2Wire, ds2WireSession, DS2_ADDRESS, DS2_STATUS, ds2Frame, ds2Status, ds2SubStatus, ds2DescribeSubStatus */

/** DS2 module addresses. */
const DS2_ADDRESS = { tcu: 0x32, dme: 0x12 };

/** The status byte at offset 2 of a DS2 answer. */
const DS2_STATUS = { ok: 0xa0, busy: 0xa1, refused: 0xa2, error: 0xb0 };

/** Starting rate, 8E1. */
const DS2_WIRE_DEFAULT_BAUD = 9600;

/** Pause between telegrams; do not shorten it, or the baud change is ignored. */
const DS2_WIRE_GAP_MS = 30;

/**
 * Wrap a payload in the address/length frame; the bus appends the checksum.
 * @param {number} address
 * @param {ArrayLike<number>} payload - at most 252 bytes
 * @returns {number[]} `[address, total, ...payload]`
 * @throws {Error} When the length does not fit one byte.
 */
function ds2Frame(address, payload) {
  const total = payload.length + 3;
  if (total > 0xff) {
    throw new Error(
      `a DS2 telegram carries its length in one byte; this payload needs ${total}`
    );
  }
  return [address & 0xff, total, ...Array.from(payload, (b) => b & 0xff)];
}

/**
 * The status byte of an answer, or null when too short.
 * @param {ArrayLike<number>} frame
 * @returns {number|null}
 */
function ds2Status(frame) {
  return frame && frame.length > 2 ? frame[2] : null;
}

/**
 * The sub-status of a flash write or commit; 1 means finished.
 * @param {ArrayLike<number>} frame
 * @returns {number|null}
 */
function ds2SubStatus(frame) {
  return frame && frame.length > 8 ? frame[8] : null;
}

/**
 * What a flash sub-status means.
 * @param {number|null} sub
 * @returns {string}
 */
function ds2DescribeSubStatus(sub) {
  switch (sub) {
    case 1:
      return 'complete';
    case 2:
      return 'flash fault 2 (write rejected)';
    case 3:
      return 'flash fault 3 (not programmed: flash not blank)';
    case 8:
      return 'flash fault 8 (erase refused)';
    case 14:
      return 'flash fault 14 (program written but not accepted by the boot block)';
    case null:
    case undefined:
      return 'no sub-status';
    default:
      return sub >= 9 && sub <= 15
        ? `flash fault ${sub}`
        : `unknown sub-status 0x${sub.toString(16).padStart(2, '0')}`;
  }
}

/**
 * A raw DS2 link over the bus's exchange.
 */
class Ds2Wire {
  /**
   * @param {(out: ArrayLike<number>, comm: CommParams) => Promise<number[]>} exchange -
   *   inside a held bus lock, the raw exchange
   * @param {{trace?: (text: string) => void}} [opts]
   */
  constructor(exchange, opts = {}) {
    this._exchange = exchange;
    this._trace = opts.trace || (() => {});
    /** The link's current rate. @type {number} */
    this.baud = DS2_WIRE_DEFAULT_BAUD;
  }

  /**
   * Wire parameters for a raw DS2 telegram at the link's current rate.
   * @param {number} timeoutMs - How long the module may take to start answering.
   * @returns {CommParams}
   */
  comm(timeoutMs) {
    return {
      concept: 6,
      baud: this.baud,
      timeout: timeoutMs,
      regen: DS2_WIRE_GAP_MS,
      timeoutNr78: null,
      // Never resend a write automatically.
      repeats: 0,
      answerLen: [-1, 0],
    };
  }

  /**
   * Send one telegram and return the module's whole answer frame.
   * @param {number} address
   * @param {ArrayLike<number>} payload
   * @param {number} timeoutMs
   * @returns {Promise<number[]>} checksum included
   * @throws {Error} The bus's IFH error, or an answer too short for a status.
   */
  async transfer(address, payload, timeoutMs) {
    const out = ds2Frame(address, payload);
    const reply = await this._exchange(out, this.comm(timeoutMs));
    if (!reply || reply.length < 3) {
      throw new Error(
        `the reply announced an impossible length of ${reply ? reply.length : 0} bytes`
      );
    }
    this._trace(
      `${busTrace.hex(out)}  ->  ${busTrace.hex(reply.slice(0, 12))}`
    );
    return reply;
  }

  /**
   * Ask the module to change rate, then follow it; if the reply is lost,
   * keep whichever rate it answers on.
   * @param {number} address
   * @param {number} baud
   * @param {number} [moduleFlag=1] - The trailing per-module byte.
   * @returns {Promise<void>}
   * @throws {Error} When the module refused the change, or answers on neither rate.
   */
  async switchBaud(address, baud, moduleFlag = 1) {
    if (baud === this.baud) return;
    const previous = this.baud;
    let acknowledged;
    try {
      const reply = await this.transfer(
        address,
        [
          0x91,
          (baud >> 16) & 0xff,
          (baud >> 8) & 0xff,
          baud & 0xff,
          moduleFlag,
        ],
        2000
      );
      acknowledged = ds2Status(reply) === DS2_STATUS.ok;
    } catch (e) {
      acknowledged = false;
    }
    await bmwSleep(DS2_WIRE_GAP_MS);

    if (await this._settle(address, baud)) {
      this._trace(`baud now ${baud}`);
      return;
    }
    if (await this._settle(address, previous)) {
      this._trace(`baud stayed at ${previous}`);
      throw new Error(`the module did not change to ${baud} baud`);
    }
    throw new Error(
      'the module stopped answering after a baud change' +
        (acknowledged ? ' it had acknowledged' : '') +
        '; cycle the ignition and reconnect'
    );
  }

  /**
   * Move the link to a rate and check the module answers a plain ident there.
   * @param {number} address
   * @param {number} baud
   * @returns {Promise<boolean>}
   */
  async _settle(address, baud) {
    this.baud = baud;
    await bmwSleep(DS2_WIRE_GAP_MS);
    try {
      const reply = await this.transfer(address, [0x00], 1500);
      return ds2Status(reply) === DS2_STATUS.ok;
    } catch (e) {
      return false;
    }
  }
}

/**
 * Run a raw DS2 session, holding the bus lock throughout.
 * @template T
 * @param {(wire: Ds2Wire) => Promise<T>} fn
 * @param {{trace?: (text: string) => void}} [opts]
 * @returns {Promise<T>}
 * @throws {Error} When no cable is connected.
 */
function ds2WireSession(fn, opts = {}) {
  if (!webBus.connected) throw new Error('no cable connected');
  return withBusLock(() =>
    fn(new Ds2Wire((out, comm) => webBusRawExchange(out, comm), opts))
  );
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    Ds2Wire,
    DS2_ADDRESS,
    DS2_STATUS,
    ds2Frame,
    ds2Status,
    ds2SubStatus,
    ds2DescribeSubStatus,
  };
}
