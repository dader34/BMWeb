/**
 * @file The Transport contract and the base class for serial transports.
 * Protocol lives in exchange.js and framing.js; a transport only moves bytes
 * and controls its own lines.
 */
/* exported SerialTransportBase */

/**
 * Battery and ignition as the cable reports them.
 * @typedef {object} BusState
 * @property {number|null} battery - Volts, or null when unknown.
 * @property {boolean|null} ignition - KL15, or null when unknown.
 * @property {boolean} [derived] - Assumed on; the port cannot report.
 * @property {boolean} [sensed] - Read off a modem line.
 */

/**
 * The surface every transport exposes.
 * @typedef {object} Transport
 * @property {boolean} connected
 * @property {() => Promise<string>} connect - Returns the port label.
 * @property {() => Promise<string|null>} [reconnect] - Silent reopen on load.
 * @property {(cfg: PortConfig) => Promise<void>} ensureConfig
 * @property {(out: ArrayLike<number>, comm: CommParams) => Promise<number[]>} exchange -
 *   One request/answer.
 * @property {(framed: number[]|null, timeoutMs: number, comm: CommParams) => Promise<number[]>} exchangeRaw -
 *   Write and read one frame; null re-reads a continuation.
 * @property {() => Promise<void>} disconnect
 * @property {() => Promise<BusState>} [readState]
 * @property {() => string} portLabel
 * @property {number|null} sessionConcept - Concept of the last telegram.
 * @property {number|null|undefined} lastResponseAt - Time of the last answer.
 * @property {boolean} [moreAnswers] - The last request went to every module, so more answers may follow.
 * @property {boolean|null} inited - K-line wake done this session.
 * @property {number|null} initedAddr - Address of the ISO 9141 wake.
 */

/** Base for serial transports: a port that follows the job's concept. */
class SerialTransportBase {
  /** Clear per-session wire state. */
  _resetWireState() {
    this.inited = null;
    this.initedAddr = null;
    this.pending = null;
    this.unread = null;
    this.sessionConcept = null;
  }

  /**
   * The open port already has this baud and parity, so no reopen is needed.
   * @param {PortConfig} cfg
   * @returns {boolean}
   */
  _configUnchanged(cfg) {
    return (
      !!this.config &&
      this.config.baudRate === cfg.baudRate &&
      this.config.parity === cfg.parity
    );
  }

  /**
   * One request/answer through runExchange.
   * @param {ArrayLike<number>} out - Request without checksum.
   * @param {CommParams} comm
   * @returns {Promise<number[]>}
   */
  async exchange(out, comm) {
    return runExchange(this, out, comm);
  }
}
