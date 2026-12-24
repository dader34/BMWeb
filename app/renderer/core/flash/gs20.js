// GS20 transmission calibration: checksum, read and write over raw DS2.
//
// - Correct the checksum before sending anything.
// - Never address the boot block or the program from here.
// - Check the module is open for flash commands before erasing.
// - Hold the bus lock for the whole session; the UI confirms first.

const GS20_CAL_ADDRESS = 0x090000;
const GS20_CAL_LENGTH = 0x10000;
const GS20_FAST_BAUD = 125000;
/** The rate the rest of the app expects. */
const GS20_DEFAULT_BAUD = 9600;

// ---- checksum ----
// Never send a calibration verify() rejects. CRC-16/ARC, stored byte-swapped.
const GS20_CRC_RANGE_START = 0x2a;
const GS20_CRC_RANGE_END = 0xffc8; // exclusive
const GS20_CRC_STORED_AT = 0x0d; // high byte first
const GS20_CRC_TABLE = (() => {
  const table = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let v = i;
    for (let bit = 0; bit < 8; bit++) v = v & 1 ? (v >>> 1) ^ 0xa001 : v >>> 1;
    table[i] = v;
  }
  return table;
})();

/**
 * The GS20 calibration checksum.
 */
const gs20Checksum = {
  /**
   * The checksum this calibration should store, high byte first.
   * @param {Uint8Array} cal
   * @returns {number}
   * @throws {Error} When the image is too short.
   */
  compute(cal) {
    if (!cal || cal.length < GS20_CRC_RANGE_END) {
      throw new Error(
        `a GS20 calibration is 0x${GS20_CAL_LENGTH.toString(16)} bytes; ` +
          `this one is 0x${(cal ? cal.length : 0).toString(16)}`
      );
    }
    let crc = 0;
    for (let i = GS20_CRC_RANGE_START; i < GS20_CRC_RANGE_END; i++) {
      crc = (crc >>> 8) ^ GS20_CRC_TABLE[(crc ^ cal[i]) & 0xff];
    }
    return ((crc & 0xff) << 8) | (crc >>> 8);
  },
  /**
   * The checksum stored in the image.
   * @param {Uint8Array} cal
   * @returns {number}
   */
  stored(cal) {
    if (!cal || cal.length <= GS20_CRC_STORED_AT + 1) {
      throw new Error('calibration is too short to hold a checksum');
    }
    return (cal[GS20_CRC_STORED_AT] << 8) | cal[GS20_CRC_STORED_AT + 1];
  },
  /**
   * True when the stored checksum matches the data.
   * @param {Uint8Array} cal
   * @returns {boolean}
   */
  verify(cal) {
    return gs20Checksum.stored(cal) === gs20Checksum.compute(cal);
  },
  /**
   * A copy with the checksum corrected; the input is left alone.
   * @param {Uint8Array} cal
   * @returns {Uint8Array}
   */
  correct(cal) {
    const out = Uint8Array.from(cal);
    const v = gs20Checksum.compute(out);
    out[GS20_CRC_STORED_AT] = (v >> 8) & 0xff;
    out[GS20_CRC_STORED_AT + 1] = v & 0xff;
    return out;
  },
  /**
   * The calibration's version string, e.g. "G2210_0090C0ER10", or null.
   * @param {Uint8Array} cal
   * @returns {string|null}
   */
  version(cal) {
    if (!cal || cal.length < GS20_CAL_LENGTH) return null;
    let text = '';
    for (let i = GS20_CRC_RANGE_END; i < GS20_CAL_LENGTH; i++) {
      const b = cal[i];
      if (b >= 0x20 && b < 0x7f) text += String.fromCharCode(b);
      else if (text.length) break;
    }
    text = text.trim();
    return text.length >= 8 ? text.slice(0, 16) : null;
  },
  /**
   * The release number from the version string ("0090" in "G2210_0090C0ER10"), or null.
   * @param {Uint8Array} cal
   * @returns {string|null}
   */
  release(cal) {
    const version = gs20Checksum.version(cal);
    if (!version) return null;
    const m = /_(\d{4})/.exec(version);
    if (!m) return null;
    return m[1].replace(/^0+(?=\d)/, '');
  },
};

// ---- wire engine ----
const GS20_NORMAL_TIMEOUT_MS = 1000;
const GS20_READ_TIMEOUT_MS = 3000;
const GS20_ERASE_TIMEOUT_MS = 60000;
const GS20_RETRIES = 3;
const GS20_RETRY_DELAY_MS = 100;
const GS20_BUSY_POLL_MS = 100;
const GS20_MAX_BUSY_POLLS = 600; // 60 s at 100 ms
/** Unlock reply lengths: open, or a challenge. */
const GS20_SHORT_REPLY = 5;
const GS20_CHALLENGE_REPLY = 46;
const GS20_VOLTAGE_OFFSET = 10;
const GS20_VOLTAGE_SCALE = 0.10196078;
/** Flash sub-statuses that mean a failed region. */
const GS20_STATUS_FAULTS = [2, 3, 4, 5, 6, 9];
/** Write answer byte holding the count programmed. */
const GS20_WRITE_COUNT_OFFSET = 7;
/** Checksum-check answer byte: 0 when the checksum holds. */
const GS20_CHECKSUM_RESULT_OFFSET = 3;

/**
 * Whether an erase or write sub-status means success (1 or top bit set).
 * @param {number|null} sub
 * @returns {boolean}
 */
function _gs20FlashOk(sub) {
  return sub === 1 || (sub != null && sub >= 0x80);
}

/**
 * Whether a write answer says "not blank, nothing programmed".
 * @param {number[]} reply
 * @returns {boolean}
 */
function _gs20ResendNotBlank(reply) {
  return ds2SubStatus(reply) === 3 && reply[GS20_WRITE_COUNT_OFFSET] === 0;
}

/**
 * A flash command with a 24-bit address.
 * @param {number} sub - 0x06 erase, 0x0F status.
 * @param {number} address
 * @returns {number[]}
 */
function _gs20AddressCommand(sub, address) {
  return [
    0x07,
    sub,
    (address >> 16) & 0xff,
    (address >> 8) & 0xff,
    address & 0xff,
    0x00,
  ];
}

/**
 * An address as `0x090000`.
 * @param {number} n
 * @returns {string}
 */
function _gs20Hex(n) {
  return '0x' + n.toString(16).toUpperCase().padStart(6, '0');
}

/**
 * Throw when cancelled.
 * @param {AbortSignal|undefined} abort
 * @throws {Error} 'cancelled'.
 */
function _gs20Check(abort) {
  if (abort && abort.aborted) throw new Error('cancelled');
}

/**
 * One exchange with the transmission, retried on failure or refusal.
 * @param {Ds2Wire} wire
 * @param {number} address - DS2 address.
 * @param {number[]} payload
 * @param {number} timeoutMs
 * @param {string} what - The step, for the error.
 * @param {{abort?: AbortSignal, allowBusy?: boolean, allowRefused?: boolean, track?: {unanswered?: boolean}}} [opts] -
 *   track.unanswered is set when a sending got no answer
 * @returns {Promise<number[]>} The answer frame.
 * @throws {Error} After the last attempt.
 */
async function _gs20Exchange(
  wire,
  address,
  payload,
  timeoutMs,
  what,
  opts = {}
) {
  let last = null;
  for (let attempt = 0; attempt < GS20_RETRIES; attempt++) {
    _gs20Check(opts.abort);
    let reply = null;
    try {
      reply = await wire.transfer(address, payload, timeoutMs);
      const status = ds2Status(reply);
      if (status === DS2_STATUS.ok) return reply;
      if (opts.allowBusy && status === DS2_STATUS.busy) return reply;
      if (opts.allowRefused && status === DS2_STATUS.refused) return reply;
      throw new Error(
        `the transmission refused the ${what} request (status ` +
          `${status == null ? 'missing' : '0x' + status.toString(16).toUpperCase()}): ` +
          busTrace.hex(reply.slice(0, 12))
      );
    } catch (e) {
      if (e && e.message === 'cancelled') throw e;
      last = e;
      if (!reply && opts.track) opts.track.unanswered = true;
      if (attempt + 1 < GS20_RETRIES) await bmwSleep(GS20_RETRY_DELAY_MS);
    }
  }
  throw new Error(
    `the ${what} request failed after ${GS20_RETRIES} attempts: ${last && last.message}`
  );
}

/**
 * Reads a GS20 calibration over raw DS2. Reads never cross a 16 KB page.
 */
class Gs20CalReader {
  /** Bytes per read, so the reply fits DS2's length byte. */
  static get CHUNK() {
    return 123;
  }
  static get PAGE() {
    return 0x4000;
  }
  /**
   * @param {Ds2Wire} wire
   * @param {{note?: (text: string) => void, address?: number}} [opts]
   */
  constructor(wire, opts = {}) {
    this._wire = wire;
    this._note = opts.note || (() => {});
    this._address = opts.address == null ? DS2_ADDRESS.tcu : opts.address;
  }

  /**
   * Read the whole calibration.
   * @param {{onProgress?: (pct: number) => void, abort?: AbortSignal}} [opts]
   * @returns {Promise<Uint8Array>}
   * @throws {Error} On cancel, refusal or a short reply.
   */
  async read(opts = {}) {
    const image = new Uint8Array(GS20_CAL_LENGTH);
    let offset = 0;
    while (offset < image.length) {
      _gs20Check(opts.abort);
      let length = Math.min(Gs20CalReader.CHUNK, image.length - offset);
      length = Math.min(
        length,
        Gs20CalReader.PAGE - (offset % Gs20CalReader.PAGE)
      );
      const chunk = await this.readBytes(
        GS20_CAL_ADDRESS + offset,
        length,
        opts.abort
      );
      if (chunk.length !== length) {
        throw new Error(
          `the transmission returned ${chunk.length} bytes at ` +
            `${_gs20Hex(GS20_CAL_ADDRESS + offset)} where ${length} were asked for`
        );
      }
      image.set(chunk, offset);
      offset += length;
      opts.onProgress &&
        opts.onProgress(Math.round((offset * 100) / image.length));
    }
    this._note(
      `read ${image.length} bytes, checksum 0x${gs20Checksum.stored(image).toString(16).toUpperCase().padStart(4, '0')}` +
        (gs20Checksum.verify(image) ? ' (valid)' : ' (does NOT match the data)')
    );
    return image;
  }

  /**
   * Read one chunk, retried.
   * @param {number} address
   * @param {number} length - At most 123.
   * @param {AbortSignal} [abort]
   * @returns {Promise<Uint8Array>} Exactly `length` bytes.
   * @throws {Error} When refused or short after the retries.
   */
  async readBytes(address, length, abort) {
    const payload = [
      0x06,
      (address >>> 24) & 0xff,
      (address >> 16) & 0xff,
      (address >> 8) & 0xff,
      address & 0xff,
      length & 0xff,
    ];
    let last = null;
    for (let attempt = 0; attempt < GS20_RETRIES; attempt++) {
      _gs20Check(abort);
      try {
        const reply = await this._wire.transfer(
          this._address,
          payload,
          GS20_READ_TIMEOUT_MS
        );
        if (ds2Status(reply) !== DS2_STATUS.ok) {
          throw new Error(
            `the transmission refused a read at ${_gs20Hex(address)}: ` +
              busTrace.hex(reply.slice(0, 12))
          );
        }
        const available = reply.length - 4;
        if (available < length) {
          throw new Error(
            `a read at ${_gs20Hex(address)} returned only ${Math.max(available, 0)} of ${length} bytes`
          );
        }
        return Uint8Array.from(reply.slice(3, 3 + length));
      } catch (e) {
        if (e && e.message === 'cancelled') throw e;
        last = e;
        if (attempt + 1 < GS20_RETRIES) await bmwSleep(GS20_RETRY_DELAY_MS);
      }
    }
    throw new Error(
      `a read at ${_gs20Hex(address)} failed after ${GS20_RETRIES} attempts: ${last && last.message}`
    );
  }
}

/**
 * Writes a GS20 calibration over raw DS2: unlock, erase, wait, write, commit.
 */
class Gs20CalWriter {
  /** Data bytes per write telegram. */
  static get CHUNK() {
    return 118;
  }
  /**
   * @param {Ds2Wire} wire
   * @param {{note?: (text: string) => void, address?: number}} [opts]
   */
  constructor(wire, opts = {}) {
    this._wire = wire;
    this._note = opts.note || (() => {});
    this._address = opts.address == null ? DS2_ADDRESS.tcu : opts.address;
    /**
     * Whether an erase was sent.
     * @type {boolean}
     */
    this.eraseStarted = false;
  }

  /**
   * @param {number[]} payload
   * @param {number} timeoutMs
   * @param {string} what - The step, for the error.
   * @param {{abort?: AbortSignal, allowBusy?: boolean, allowRefused?: boolean}} [opts]
   * @returns {Promise<number[]>}
   */
  _exchange(payload, timeoutMs, what, opts) {
    return _gs20Exchange(
      this._wire,
      this._address,
      payload,
      timeoutMs,
      what,
      opts
    );
  }

  /**
   * Open a session; a refusal (already programming) is only noted.
   * @param {AbortSignal} [abort]
   * @returns {Promise<void>}
   */
  async openSession(abort) {
    const reply = await this._exchange(
      [0x05],
      GS20_NORMAL_TIMEOUT_MS,
      'session open',
      {
        abort,
        allowRefused: true,
      }
    );
    if (ds2Status(reply) === DS2_STATUS.refused) {
      this._note(
        'session open refused (0xA2): the module is already in programming mode, continuing'
      );
    }
  }

  /**
   * Leave programming mode, best effort; a module left in it blocks the bus.
   * @returns {Promise<void>}
   */
  async closeSession() {
    try {
      await this._exchange([0x00], GS20_NORMAL_TIMEOUT_MS, 'session close');
    } catch (e) {
      /* best effort */
    }
  }

  /**
   * Supply voltage; check it before erasing.
   * @returns {Promise<number>} Volts, 0 when the block is too short.
   */
  async readBatteryVolts() {
    const reply = await this._exchange(
      [0x0b, 0x03],
      GS20_NORMAL_TIMEOUT_MS,
      'battery'
    );
    if (reply.length <= GS20_VOLTAGE_OFFSET) return 0;
    return (
      Math.round(reply[GS20_VOLTAGE_OFFSET] * GS20_VOLTAGE_SCALE * 100) / 100
    );
  }

  /**
   * Unlock the module for programming via seed and key.
   * @param {AbortSignal} [abort]
   * @returns {Promise<void>}
   * @throws {Error} On an unexpected challenge or a rejected key.
   */
  async unlock(abort) {
    const seed = 1 + Math.floor(Math.random() * 23); // 1..23
    const reply = await this._exchange(
      [0x90, 0x42, 0x4d, 0x57, seed],
      GS20_NORMAL_TIMEOUT_MS,
      'unlock seed',
      { abort }
    );
    const replyLength = reply.length > 1 ? reply[1] : 0;
    if (replyLength === GS20_SHORT_REPLY) return; // already open
    if (replyLength !== GS20_CHALLENGE_REPLY) {
      throw new Error(
        `unexpected reply to the unlock request: ${busTrace.hex(reply.slice(0, 16))}`
      );
    }
    const key = [];
    for (let i = 0; i < 4; i++) {
      key[i] =
        (reply[(seed + i) % replyLength] + reply[18 + i] + reply[41 + i]) &
        0xff;
    }
    const accepted = await this._exchange(
      [0x90, ...key],
      GS20_NORMAL_TIMEOUT_MS,
      'unlock key',
      {
        abort,
      }
    );
    // a short reply means open; its last byte is not a result code
    if ((accepted.length > 1 ? accepted[1] : 0) !== GS20_SHORT_REPLY) {
      throw new Error(
        `the transmission did not accept the unlock key: ${busTrace.hex(accepted.slice(0, 16))}`
      );
    }
  }

  /**
   * Check the module is open for flash commands, before anything is erased.
   * @param {AbortSignal} [abort]
   * @returns {Promise<void>}
   * @throws {Error} When the module is not open.
   */
  async confirmFlashAccepted(abort) {
    let reply;
    try {
      reply = await this._exchange(
        _gs20AddressCommand(0x0f, GS20_CAL_ADDRESS),
        GS20_NORMAL_TIMEOUT_MS,
        'flash status',
        { abort, allowBusy: true }
      );
    } catch (e) {
      if (e && e.message === 'cancelled') throw e;
      throw new Error(
        'the transmission did not answer a flash status request, so it is not open ' +
          `for programming. Nothing was erased. (${e && e.message})`,
        { cause: e }
      );
    }
    const status = ds2Status(reply);
    if (status !== DS2_STATUS.ok && status !== DS2_STATUS.busy) {
      throw new Error(
        'the transmission refused a flash status request, so it is not open for ' +
          `programming. Nothing was erased. Reply: ${busTrace.hex(reply.slice(0, 12))}`
      );
    }
    const sub = ds2SubStatus(reply);
    if (status === DS2_STATUS.ok && GS20_STATUS_FAULTS.includes(sub)) {
      throw new Error(
        `the transmission reports a flash fault before the erase (${ds2DescribeSubStatus(sub)}), ` +
          `so WinKFP would not program it either. Nothing was erased. Reply: ${busTrace.hex(reply.slice(0, 12))}`
      );
    }
  }

  /**
   * Erase the calibration sector and wait until not busy.
   * @param {AbortSignal} [abort]
   * @returns {Promise<void>}
   * @throws {Error} When the erase is refused or the module stays busy.
   */
  async erase(abort) {
    this.eraseStarted = true;
    const erased = await this._exchange(
      _gs20AddressCommand(0x06, GS20_CAL_ADDRESS),
      GS20_ERASE_TIMEOUT_MS,
      'erase',
      {
        abort,
      }
    );
    const sub = ds2SubStatus(erased);
    if (!_gs20FlashOk(sub)) {
      throw new Error(
        `the transmission did not erase ${_gs20Hex(GS20_CAL_ADDRESS)}: ${ds2DescribeSubStatus(sub)} ` +
          `(${busTrace.hex(erased.slice(0, 12))})`
      );
    }
    for (let poll = 0; poll < GS20_MAX_BUSY_POLLS; poll++) {
      _gs20Check(abort);
      const reply = await this._exchange(
        _gs20AddressCommand(0x0f, GS20_CAL_ADDRESS),
        GS20_ERASE_TIMEOUT_MS,
        'status',
        { abort, allowBusy: true }
      );
      if (ds2Status(reply) !== DS2_STATUS.busy) return;
      await bmwSleep(GS20_BUSY_POLL_MS);
    }
    throw new Error('the transmission stayed busy after the erase');
  }

  /**
   * Program the image, skipping blank (0xFF) byte pairs.
   * @param {Uint8Array} image - Checksum-corrected.
   * @param {{onProgress?: (pct: number) => void, abort?: AbortSignal}} [opts]
   * @returns {Promise<void>}
   * @throws {Error} When a write is rejected.
   */
  async writeRegion(image, opts = {}) {
    let offset = 0;
    while (offset < image.length) {
      _gs20Check(opts.abort);
      while (
        offset + 1 < image.length &&
        image[offset] === 0xff &&
        image[offset + 1] === 0xff
      ) {
        offset += 2;
      }
      if (offset >= image.length) break;
      let length = Math.min(Gs20CalWriter.CHUNK, image.length - offset);
      while (
        length > 2 &&
        image[offset + length - 2] === 0xff &&
        image[offset + length - 1] === 0xff
      ) {
        length -= 2;
      }
      const address = GS20_CAL_ADDRESS + offset;
      const payload = [
        0x07,
        0x02,
        (address >> 16) & 0xff,
        (address >> 8) & 0xff,
        address & 0xff,
        length,
        ...image.subarray(offset, offset + length),
      ];
      const track = { unanswered: false };
      const reply = await this._exchange(
        payload,
        GS20_NORMAL_TIMEOUT_MS,
        'write',
        {
          abort: opts.abort,
          track,
        }
      );
      const sub = ds2SubStatus(reply);
      // A resent chunk reads "not blank" when its first sending landed: take it only on a matching read-back.
      if (
        track.unanswered &&
        _gs20ResendNotBlank(reply) &&
        (await this._holds(
          address,
          image.subarray(offset, offset + length),
          opts.abort
        ))
      ) {
        this._note(
          `write at ${_gs20Hex(address)}: the answer was lost, the chunk reads back as sent`
        );
        offset += length;
        continue;
      }
      if (!_gs20FlashOk(sub)) {
        throw new Error(
          `write rejected at ${_gs20Hex(address)}: ${ds2DescribeSubStatus(sub)}`
        );
      }
      const count = reply[GS20_WRITE_COUNT_OFFSET];
      if (count !== length) {
        throw new Error(
          `write at ${_gs20Hex(address)} programmed ${count == null ? 'no' : count} of ${length} bytes ` +
            `(${busTrace.hex(reply.slice(0, 12))})`
        );
      }
      offset += length;
      opts.onProgress &&
        opts.onProgress(Math.round((offset * 100) / image.length));
    }
  }

  /**
   * Whether the calibration holds these bytes at this address.
   * @param {number} address
   * @param {Uint8Array} bytes
   * @param {AbortSignal} [abort]
   * @returns {Promise<boolean>} False also when the read fails.
   */
  async _holds(address, bytes, abort) {
    try {
      let at = 0;
      while (at < bytes.length) {
        // A read never crosses a 16 KB page.
        const room = 0x4000 - ((address + at) & 0x3fff);
        const n = Math.min(bytes.length - at, room);
        const a = address + at;
        const reply = await this._exchange(
          [
            0x06,
            (a >>> 24) & 0xff,
            (a >> 16) & 0xff,
            (a >> 8) & 0xff,
            a & 0xff,
            n,
          ],
          GS20_READ_TIMEOUT_MS,
          'read-back',
          { abort }
        );
        if (reply.length !== n + 4) return false;
        for (let i = 0; i < n; i++)
          if (reply[3 + i] !== bytes[at + i]) return false;
        at += n;
      }
      return true;
    } catch (e) {
      if (e && e.message === 'cancelled') throw e;
      return false;
    }
  }

  /**
   * Wait for the module to confirm the write completed.
   * @param {AbortSignal} [abort]
   * @returns {Promise<void>}
   * @throws {Error} When it never confirms or reports a fault.
   */
  async commit(abort) {
    for (let poll = 0; poll < GS20_MAX_BUSY_POLLS; poll++) {
      _gs20Check(abort);
      const reply = await this._exchange(
        _gs20AddressCommand(0x0f, GS20_CAL_ADDRESS),
        GS20_ERASE_TIMEOUT_MS,
        'commit',
        { abort, allowBusy: true }
      );
      if (ds2Status(reply) === DS2_STATUS.busy) {
        await bmwSleep(GS20_BUSY_POLL_MS);
        continue;
      }
      const sub = ds2SubStatus(reply);
      if (sub === 1) return;
      throw new Error(
        `the transmission did not confirm the write: ${ds2DescribeSubStatus(sub)} ` +
          `(${busTrace.hex(reply.slice(0, 12))})`
      );
    }
    throw new Error('the transmission never confirmed the write');
  }

  /**
   * Have the module check the calibration checksum itself.
   * @param {AbortSignal} [abort]
   * @returns {Promise<void>}
   * @throws {Error} When the checksum is wrong or the module stays busy.
   */
  async verifyChecksum(abort) {
    for (let poll = 0; poll < GS20_MAX_BUSY_POLLS; poll++) {
      _gs20Check(abort);
      const reply = await this._exchange(
        [0x0a],
        GS20_NORMAL_TIMEOUT_MS,
        'checksum check',
        { abort, allowBusy: true }
      );
      if (ds2Status(reply) === DS2_STATUS.busy) {
        await bmwSleep(GS20_BUSY_POLL_MS);
        continue;
      }
      const result = reply[GS20_CHECKSUM_RESULT_OFFSET];
      if (result === 0) return;
      throw new Error(
        `the calibration is written, but the transmission reports its checksum wrong ` +
          `(result ${result == null ? 'missing' : result}); it will reject it at power-up ` +
          `(${busTrace.hex(reply.slice(0, 12))})`
      );
    }
    throw new Error('the transmission never finished checking the checksum');
  }

  /**
   * Write a 64 KB calibration, correcting its checksum first.
   * @param {Uint8Array} calibration
   * @param {{onProgress?: (pct: number) => void, onStage?: (text: string) => void, abort?: AbortSignal}} [opts]
   * @returns {Promise<{checksumCorrected: boolean}>}
   * @throws {Error} On a wrong size, a refused step, or cancel.
   */
  async write(calibration, opts = {}) {
    if (!calibration || calibration.length !== GS20_CAL_LENGTH) {
      throw new Error(
        `a GS20 calibration is 0x${GS20_CAL_LENGTH.toString(16).toUpperCase()} bytes; ` +
          `this one is 0x${(calibration ? calibration.length : 0).toString(16).toUpperCase()}`
      );
    }
    const stage = opts.onStage || (() => {});
    // Correct the checksum before sending anything.
    const image = gs20Checksum.correct(calibration);
    const checksumCorrected =
      gs20Checksum.stored(calibration) !== gs20Checksum.stored(image);
    if (checksumCorrected) {
      this._note(
        `checksum corrected 0x${gs20Checksum.stored(calibration).toString(16).toUpperCase().padStart(4, '0')}` +
          ` -> 0x${gs20Checksum.stored(image).toString(16).toUpperCase().padStart(4, '0')}`
      );
    }
    _gs20Check(opts.abort);

    stage('opening session');
    await this.openSession(opts.abort);
    stage('unlocking');
    await this.unlock(opts.abort);
    await this.confirmFlashAccepted(opts.abort);

    stage(`erasing ${_gs20Hex(GS20_CAL_ADDRESS)}`);
    await this.erase(opts.abort);

    stage(`writing ${image.length} bytes to ${_gs20Hex(GS20_CAL_ADDRESS)}`);
    await this.writeRegion(image, {
      onProgress: opts.onProgress,
      abort: opts.abort,
    });

    stage('committing');
    await this.commit(opts.abort);
    stage('checking the checksum');
    await this.verifyChecksum(opts.abort);
    stage('done');
    return { checksumCorrected };
  }
}

// ---- on the car ----
/**
 * Try the fast rate; on refusal, carry on at the current rate.
 * @param {Ds2Wire} wire
 * @param {(text: string) => void} stage
 * @returns {Promise<void>}
 */
async function _gs20TryFast(wire, stage) {
  try {
    await wire.switchBaud(DS2_ADDRESS.tcu, GS20_FAST_BAUD);
    stage(`baud ${wire.baud}`);
  } catch (e) {
    stage(`staying at ${wire.baud} baud: ${(e && e.message) || e}`);
  }
}

/**
 * Return the module to the default rate, best effort.
 * @param {Ds2Wire} wire
 * @returns {Promise<void>}
 */
async function _gs20BackToDefault(wire) {
  try {
    await wire.switchBaud(DS2_ADDRESS.tcu, GS20_DEFAULT_BAUD);
  } catch (e) {
    /* best effort */
  }
}

/**
 * Read the transmission's calibration off the car.
 * @param {Object} [opts]
 * @param {boolean} [opts.fast=true] - Use 125000 baud.
 * @param {(text: string) => void} [opts.onStage]
 * @param {(pct: number) => void} [opts.onProgress]
 * @param {AbortSignal} [opts.abort]
 * @returns {Promise<Uint8Array>}
 */
function gs20ReadCalibration(opts = {}) {
  const stage = opts.onStage || (() => {});
  return ds2WireSession(
    async (wire) => {
      // reading needs no session
      if (opts.fast !== false) await _gs20TryFast(wire, stage);
      try {
        stage('reading calibration');
        return await new Gs20CalReader(wire, { note: stage }).read({
          onProgress: opts.onProgress,
          abort: opts.abort,
        });
      } finally {
        await _gs20BackToDefault(wire);
      }
    },
    { trace: opts.onTrace }
  );
}

/**
 * Write a calibration to the transmission; refuses without UI confirmation.
 * @param {Uint8Array} calibration - 64 KB; checksum corrected here.
 * @param {Object} [opts]
 * @param {boolean} opts.confirmed - The operator's explicit confirmation.
 * @param {boolean} [opts.fast=true] - Use 125000 baud.
 * @param {(text: string) => void} [opts.onStage]
 * @param {(pct: number) => void} [opts.onProgress]
 * @param {AbortSignal} [opts.abort] - Never cancels mid-erase.
 * @returns {Promise<{checksumCorrected: boolean, volts: number|null, eraseStarted: boolean}>}
 * @throws {Error} Carries `eraseStarted`.
 */
function gs20WriteCalibration(calibration, opts = {}) {
  if (!opts.confirmed) {
    throw new Error(
      'a calibration write requires an explicit confirmation from the UI'
    );
  }
  const stage = opts.onStage || (() => {});
  return ds2WireSession(
    async (wire) => {
      const writer = new Gs20CalWriter(wire, { note: stage });
      let volts = null;
      try {
        // open the session first; the module refuses everything else without it
        stage('opening session');
        await writer.openSession(opts.abort);

        // a failed voltage read is not fatal
        try {
          volts = await writer.readBatteryVolts();
          stage(`battery ${volts.toFixed(1)} V`);
        } catch (e) {
          stage(`battery reading unavailable: ${(e && e.message) || e}`);
        }
        if (volts != null && volts > 0 && volts < 11.5) {
          throw new Error(
            `battery is ${volts.toFixed(1)} V, which is too low to flash safely; ` +
              'put a charger on it and try again'
          );
        }

        // switch to the fast rate before erasing
        if (opts.fast !== false) await _gs20TryFast(wire, stage);

        const result = await writer.write(calibration, {
          onStage: stage,
          onProgress: opts.onProgress,
          abort: opts.abort,
        });
        // programming record, while still unlocked (from gs20-program.js); never fatal
        let aif = null;
        let aifError = null;
        if (opts.aifRecord && typeof writer.writeAifRecord === 'function') {
          try {
            stage('writing the programming record (AIF)');
            aif = await writer.writeAifRecord(opts.aifRecord);
            stage(
              `AIF entry ${aif.slot + 1} written at ${_gs20Hex(aif.address)} (${aif.left} left)`
            );
          } catch (e) {
            aifError = (e && e.message) || String(e);
            stage(`AIF not written: ${aifError}`);
          }
        }
        return {
          ...result,
          volts,
          eraseStarted: writer.eraseStarted,
          aif,
          aifError,
        };
      } catch (e) {
        if (e && typeof e === 'object') e.eraseStarted = writer.eraseStarted;
        throw e;
      } finally {
        await _gs20BackToDefault(wire);
        await writer.closeSession();
      }
    },
    { trace: opts.onTrace }
  );
}

if (typeof window !== 'undefined') {
  window.gs20Checksum = gs20Checksum;
  window.gs20ReadCalibration = gs20ReadCalibration;
  window.gs20WriteCalibration = gs20WriteCalibration;
  window.GS20_CAL_LENGTH = GS20_CAL_LENGTH;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    gs20Checksum,
    Gs20CalReader,
    Gs20CalWriter,
    _gs20Exchange,
    _gs20AddressCommand,
    _gs20Hex,
    _gs20Check,
    _gs20TryFast,
    _gs20BackToDefault,
    GS20_NORMAL_TIMEOUT_MS,
    GS20_READ_TIMEOUT_MS,
    GS20_ERASE_TIMEOUT_MS,
    GS20_RETRIES,
    GS20_RETRY_DELAY_MS,
    GS20_BUSY_POLL_MS,
    GS20_MAX_BUSY_POLLS,
    GS20_DEFAULT_BAUD,
    gs20ReadCalibration,
    gs20WriteCalibration,
    GS20_CAL_ADDRESS,
    GS20_CAL_LENGTH,
    GS20_FAST_BAUD,
  };
}
