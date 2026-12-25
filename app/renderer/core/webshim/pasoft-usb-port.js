/**
 * @file The PA Soft "BMW Scanner V14x" cable over WebUSB (an FT232R behind
 * a controller, driven with FTDI vendor requests).
 *
 * - The adapter builds the bus telegram from a command word; there is no
 *   raw send. Frames to it are scrambled with a rolling key.
 * - Only the read-only command words in PASOFT_CMD are used.
 * - Handshake: DTR pulse, 27-byte hello, then A77A to hello[1] with the
 *   cable key (opts.license). The adapter answers 77 07 77 07 77 07 70.
 */
/* exported PasoftCable, pasoftCable, pasoftBusRefusal, PasoftUsbPort, PASOFT_USB, PASOFT_CMD, PASOFT_LICENSE, pasoftParseKey, pasoftFrame, pasoftScramble, pasoftDecodeHello, pasoftNeed, pasoftChecksumOk, ftdiStripStatus, ftdiBaudValue, ftdiLineValue */

/** USB identity of the cable. */
const PASOFT_USB = { vendorId: 0x0333, productId: 0x0137 };

/** Read-only adapter command words. */
const PASOFT_CMD = {
  /** Connect handshake. */
  hello: 0xa77a,
  /** Bus timing, then 9600 8E1. */
  busSetup: 0x83f0,
  /** DS2 identify. */
  ds2Identify: 0x46f1,
  /** KWP identify (1A 80). */
  kwpIdentify: 0x06f3,
  /** KWP identify for the DME (A2). */
  kwpIdentifyDme: 0x41aa,
  /** DS2 fault memory, payload [block]. */
  ds2Faults: 0xc731,
  /** KWP fault list. */
  kwpFaults: 0xc358,
};

/** Cable key length. */
const PASOFT_KEY_LEN = 25;

/** Default cable key; a key stored with PasoftCable.setKey wins. */
const PASOFT_LICENSE = Uint8Array.from([
  0x9d, 0x3e, 0xaf, 0x2e, 0xa9, 0x45, 0x78, 0x80, 0xb7, 0xaa, 0xf6, 0xa9, 0xfc,
  0x9f, 0xee, 0xd2, 0x7c, 0x59, 0x90, 0x79, 0x80, 0x59, 0x84, 0x88, 0x03,
]);

/**
 * Parse a cable key from hex text: 25 bytes, or the 28 BMW Scanner keeps in its
 * installation (bytes 2..26 of a 28-byte stored value). PASOFT_LICENSE is
 * the default.
 * @param {string} text - 25 or 28 bytes as hex.
 * @returns {Uint8Array|null} The 25 key bytes, or null.
 */
function pasoftParseKey(text) {
  const h = String(text || '').replace(/[\s,]|0x/gi, '');
  if (!/^([0-9a-f]{2})+$/i.test(h)) return null;
  const b = Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16));
  if (b.length === PASOFT_KEY_LEN) return b;
  if (b.length === PASOFT_KEY_LEN + 3) return b.subarray(2, 2 + PASOFT_KEY_LEN);
  return null;
}

/** Handshake attempts before giving up. */
const PASOFT_HANDSHAKE_TRIES = 3;
/** Pause between the hello and A77A. */
const PASOFT_HELLO_GAP_MS = 120;

/**
 * Bytes as spaced hex.
 * @param {ArrayLike<number>} b
 * @returns {string}
 */
const pasoftHex = (b) =>
  Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ');

const PASOFT_HELLO_LEN = 27;
/** Key decrement per transmitted byte. */
const PASOFT_KEY_STEP = 0xb5;
/** FTDI bulk endpoints. */
const PASOFT_EP_IN = 1;
const PASOFT_EP_OUT = 2;
/** IN packet size; each starts with 2 status bytes. */
const PASOFT_PACKET = 64;

/** FTDI vendor requests. */
const FTDI_REQ = {
  reset: 0x00,
  modemCtrl: 0x01,
  flowCtrl: 0x02,
  baud: 0x03,
  data: 0x04,
  latency: 0x09,
};
/** wValue for FTDI_REQ.reset. */
const FTDI_RESET = { sio: 0, purgeRx: 1, purgeTx: 2 };
/** Parity codes for ftdiLineValue. */
const FTDI_PARITY = { none: 0, odd: 1, even: 2 };

// ---- pure helpers ----

/**
 * Build one adapter frame.
 * @param {number} cmd - Command word.
 * @param {number} addr - Module address.
 * @param {ArrayLike<number>} [payload]
 * @returns {Uint8Array} [len][cmd hi][cmd lo][addr][payload...][sum8].
 */
function pasoftFrame(cmd, addr, payload = []) {
  const n = payload.length;
  const out = new Uint8Array(n + 5);
  out[0] = (n + 3) & 0xff;
  out[1] = (cmd >> 8) & 0xff;
  out[2] = cmd & 0xff;
  out[3] = addr & 0xff;
  for (let i = 0; i < n; i++) out[4 + i] = payload[i] & 0xff;
  let sum = 0;
  for (let i = 0; i < n + 4; i++) sum += out[i];
  out[n + 4] = sum & 0xff;
  return out;
}

/**
 * Scramble bytes with the rolling key.
 * @param {ArrayLike<number>} bytes
 * @param {number} key
 * @returns {{bytes: Uint8Array, key: number}} Wire bytes and the next key.
 */
function pasoftScramble(bytes, key) {
  const out = new Uint8Array(bytes.length);
  let k = key & 0xff;
  for (let i = 0; i < bytes.length; i++) {
    out[i] = (bytes[i] ^ k) & 0xff;
    k = (k - PASOFT_KEY_STEP) & 0xff;
  }
  return { bytes: out, key: k };
}

/**
 * Check and decode the adapter's hello.
 * @param {ArrayLike<number>} raw
 * @returns {{key: number, decoded: Uint8Array, id: string}|null} null when
 *   the length or XOR check fails.
 */
function pasoftDecodeHello(raw) {
  if (!raw || raw.length !== PASOFT_HELLO_LEN) return null;
  let x = 0;
  for (const b of raw) x ^= b;
  if (x !== 0) return null;
  const key = raw[0];
  const decoded = new Uint8Array(PASOFT_HELLO_LEN);
  decoded[0] = key;
  for (let i = 1; i < PASOFT_HELLO_LEN; i++) decoded[i] = raw[i] ^ key;
  const id = String.fromCharCode(...decoded.subarray(1, 8));
  return { key, decoded, id };
}

/**
 * Update the expected frame length after the latest byte; start at 4.
 * @param {number} mode - 1, 2 (DS2), 3 (KWP length byte), 4 (KWP format byte).
 * @param {ArrayLike<number>} buf - Bytes so far.
 * @param {number} need - Current total.
 * @param {boolean} [statusFrames] - Also recognise 7-byte adapter status frames.
 * @returns {number}
 */
function pasoftNeed(mode, buf, need, statusFrames = false) {
  const i = buf.length - 1;
  const b = buf[i];
  let n = need;
  if (mode === 1 && i === 2) n = b;
  else if (mode === 2 && i === 1) n = b;
  else if (mode === 3 && i === 3) n = b + 5;
  else if (mode === 4) {
    if (i === 0 && buf[0] & 0x3f) n = (b & 0x3f) + 4;
    if (i === 3 && !(buf[0] & 0x3f)) n = b + 5;
  }
  if (statusFrames && i >= 1 && (buf[0] === 0x7a || buf[0] === 0x77)) {
    if (buf[1] === 7) n = 7;
  }
  return n;
}

/**
 * Check an answer's checksum (XOR, or sum for mode 4).
 * @param {number} mode
 * @param {ArrayLike<number>} frame
 * @returns {boolean}
 */
function pasoftChecksumOk(mode, frame) {
  let c = 0;
  for (const b of frame) c = mode === 4 ? (c + b) & 0xff : c ^ b;
  return c === 0;
}

/**
 * Drop the two FTDI status bytes from each IN packet.
 * @param {ArrayLike<number>} data
 * @param {number} [packetSize=64]
 * @returns {Uint8Array}
 */
function ftdiStripStatus(data, packetSize = PASOFT_PACKET) {
  const out = [];
  for (let p = 0; p < data.length; p += packetSize) {
    const end = Math.min(p + packetSize, data.length);
    for (let i = p + 2; i < end; i++) out.push(data[i]);
  }
  return Uint8Array.from(out);
}

/**
 * FT232R baud divisor fields for a rate.
 * @param {number} baud
 * @returns {{value: number, index: number}}
 */
function ftdiBaudValue(baud) {
  const FRAC = [0, 3, 2, 4, 1, 5, 6, 7]; // eighths -> FTDI sub-integer code
  let eighths = Math.round((3000000 * 8) / baud);
  let enc;
  if (eighths <= 8)
    enc = 0; // 3 Mbaud
  else if (eighths < 16)
    enc = 1; // 2 Mbaud
  else {
    eighths = Math.min(eighths, 0x3fff * 8 + 7);
    enc = (eighths >> 3) | (FRAC[eighths & 7] << 14);
  }
  return { value: enc & 0xffff, index: (enc >> 16) & 0xffff };
}

/**
 * FTDI SET_DATA value.
 * @param {number} bits
 * @param {'none'|'odd'|'even'} parity
 * @param {number} [stop=1]
 * @returns {number}
 */
function ftdiLineValue(bits, parity, stop = 1) {
  return bits | (FTDI_PARITY[parity] << 8) | ((stop === 2 ? 2 : 0) << 11);
}

/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
function pasoftDelay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// ---- the port ----

/** The PA Soft cable as a request/answer port. */
class PasoftUsbPort {
  /**
   * @param {object} [opts]
   * @param {USB} [opts.usb]
   * @param {(ms: number) => Promise<void>} [opts.sleep]
   * @param {number} [opts.byteTimeoutMs=800] - Per-byte read timeout.
   * @param {number} [opts.latencyMs=2] - FTDI latency timer.
   * @param {number} [opts.retries=1] - Resends per transfer.
   * @param {number} [opts.maxPending=40] - Cap on KWP "busy" re-reads.
   * @param {number} [opts.delay=20] - Bus setup timing byte.
   * @param {number} [opts.delay2=40] - Bus setup timing byte.
   * @param {Uint8Array} opts.license - The 25-byte cable key (pasoftParseKey).
   * @param {(dir: string, bytes: Uint8Array) => void} [opts.trace]
   */
  constructor(opts = {}) {
    this._usb =
      opts.usb ?? (typeof navigator !== 'undefined' ? navigator.usb : null);
    this._sleep = opts.sleep ?? pasoftDelay;
    this._byteTimeoutMs = opts.byteTimeoutMs ?? 800;
    this._latencyMs = opts.latencyMs ?? 2;
    this._retries = opts.retries ?? 1;
    this._maxPending = opts.maxPending ?? 40;
    this._delay = opts.delay ?? 20;
    this._delay2 = opts.delay2 ?? 40;
    this._trace = opts.trace ?? null;
    this._license = opts.license ?? null;
    /** @type {USBDevice|null} */
    this._device = null;
    this._key = 0;
    this._rx = [];
    this._waiter = null;
    this._reading = false;
    this._busReady = false;
    /** @type {Promise<void>|null} the running reader loop */
    this._readerDone = null;
    /** Decoded hello after open(). */
    this.hello = null;
  }

  /** Open and handshaken. */
  get connected() {
    return !!this._device && !!this.hello;
  }

  /** Current scramble key. */
  get key() {
    return this._key;
  }

  /**
   * Ask the user to pick the cable.
   * @param {USB} [usb]
   * @returns {Promise<USBDevice>}
   */
  static requestDevice(usb) {
    const u = usb ?? navigator.usb;
    return u.requestDevice({ filters: [{ ...PASOFT_USB }] });
  }

  /**
   * Open the cable, set up the FT232R and run the handshake.
   * @param {USBDevice} [device] - Omit to show the chooser.
   * @returns {Promise<{id: string, key: number}>}
   */
  async open(device) {
    if (!this._license || this._license.length !== PASOFT_KEY_LEN)
      throw new Error('PA Soft cable: no cable key set');
    this._device = device ?? (await PasoftUsbPort.requestDevice(this._usb));
    const dev = this._device;
    // Close a stale session first.
    if (dev.opened) {
      try {
        await dev.close();
      } catch {
        /* closed already */
      }
    }
    await dev.open();
    if (dev.configuration === null) await dev.selectConfiguration(1);
    await dev.claimInterface(0);
    await dev.selectAlternateInterface(0, 0);

    await this._ctrl(FTDI_REQ.reset, FTDI_RESET.sio);
    await this._ctrl(FTDI_REQ.latency, this._latencyMs);
    await this._ctrl(FTDI_REQ.flowCtrl, 0);
    await this._setLine(19200, 'none');
    await this._ctrl(FTDI_REQ.modemCtrl, 0x0100); // DTR off
    this._startReader();
    await this._sleep(300);

    try {
      await this._handshake();
    } catch (e) {
      await this.close();
      throw e;
    }
    return { id: this.hello.id, key: this.hello.key };
  }

  /**
   * Release the cable.
   * @returns {Promise<void>}
   */
  async close() {
    const dev = this._device;
    this._reading = false;
    this._device = null;
    this.hello = null;
    this._busReady = false;
    if (!dev) return;
    try {
      await dev.releaseInterface(0);
    } catch {
      /* already gone */
    }
    try {
      await dev.close();
    } catch {
      /* already gone */
    }
    // Let the reader end so it cannot take the next session's bytes.
    if (this._readerDone)
      await Promise.race([this._readerDone, this._sleep(500)]);
    this._readerDone = null;
  }

  /**
   * Send bus timing to a module; transfer() does this before the first request.
   * @param {number} addr
   * @param {boolean} [slow] - Slow timing for DME, SRS and similar.
   * @returns {Promise<Uint8Array>} The status frame.
   */
  async setupBus(addr, slow = false) {
    const p = [0xe5, 0x50, 0x47, 0x66, slow ? 0xc8 : this._delay2, this._delay];
    const echo = await this._once(PASOFT_CMD.busSetup, addr, p, 2, false);
    if (echo.status !== 'ok') throw new Error('PA Soft cable: 83F0 refused');
    this._busReady = true;
    return echo.echo;
  }

  /**
   * DS2 identify.
   * @param {number} addr
   * @param {boolean} [slow]
   * @returns {Promise<PasoftResult>}
   */
  identifyDs2(addr, slow = false) {
    return this.transfer(PASOFT_CMD.ds2Identify, addr, [], 2, { slow });
  }

  /**
   * DS2 fault count.
   * @param {number} addr
   * @returns {Promise<number|null>} null without a positive answer.
   */
  async faultCountDs2(addr) {
    const r = await this.transfer(PASOFT_CMD.ds2Faults, addr, [0x00], 2);
    return r.status === 'ok' && r.reply.length > 4 ? r.reply[3] : null;
  }

  /**
   * KWP fault count.
   * @param {number} addr
   * @returns {Promise<number|null>} null without a positive answer.
   */
  async faultCountKwp(addr) {
    const r = await this.transfer(PASOFT_CMD.kwpFaults, addr, [], 3);
    return r.status === 'ok' && r.reply[4] === 0x58 ? r.reply[5] : null;
  }

  /**
   * KWP identify.
   * @param {number} addr
   * @param {boolean} [dme] - Use the DME identify command.
   * @returns {Promise<PasoftResult>}
   */
  identifyKwp(addr, dme = false) {
    const cmd = dme ? PASOFT_CMD.kwpIdentifyDme : PASOFT_CMD.kwpIdentify;
    return this.transfer(cmd, addr, [], 3, { slow: dme });
  }

  /**
   * @typedef {object} PasoftResult
   * @property {'ok'|'busy'|'negative'|'refused'|'error'} status
   * @property {Uint8Array} echo - Telegram the adapter sent.
   * @property {Uint8Array|null} reply
   * @property {number|null} nrc - KWP negative response code.
   */

  /**
   * One request with retries on no answer, busy or "repeat later".
   * @param {number} cmd
   * @param {number} addr
   * @param {ArrayLike<number>} payload
   * @param {number} mode - See pasoftNeed.
   * @param {object} [opts]
   * @param {boolean} [opts.noReply] - Read only the echo/status frame.
   * @param {boolean} [opts.slow]
   * @returns {Promise<PasoftResult>}
   */
  async transfer(cmd, addr, payload, mode, opts = {}) {
    if (!this.connected) throw new Error('PA Soft cable: not open');
    if (!this._busReady) await this.setupBus(addr, !!opts.slow);
    let budget = opts.retries ?? this._retries;
    for (;;) {
      const r = await this._once(cmd, addr, payload, mode, !opts.noReply);
      let again = false;
      if (r.status === 'error' || r.status === 'refused') {
        again = true;
      } else if (r.status === 'busy' || r.retryable) {
        if (budget > 0) await this._sleep(1200);
        again = true;
      }
      if (!again || budget <= 0) {
        delete r.retryable;
        return r;
      }
      budget--;
    }
  }

  // ---- private ----

  /**
   * Pulse DTR, check the hello, then send A77A; retried as a whole.
   * @returns {Promise<void>}
   */
  async _handshake() {
    let lastError = 'no hello after DTR pulse';
    for (let attempt = 0; attempt < PASOFT_HANDSHAKE_TRIES; attempt++) {
      await this._purge();
      await this._ctrl(FTDI_REQ.modemCtrl, 0x0101); // DTR on
      await this._sleep(100);
      await this._ctrl(FTDI_REQ.modemCtrl, 0x0100); // DTR off
      const raw = await this._readBytes(PASOFT_HELLO_LEN);
      const hello = pasoftDecodeHello(raw);
      if (!hello) {
        lastError =
          'no hello after DTR pulse' +
          (raw.length < PASOFT_HELLO_LEN
            ? ' (heard ' + raw.length + ' byte(s))'
            : '');
        continue;
      }
      await this._sleep(PASOFT_HELLO_GAP_MS);
      this._key = hello.key;
      const d = hello.decoded;
      const payload = new Uint8Array(6 + PASOFT_KEY_LEN);
      payload.set(d.subarray(2, 8), 0);
      payload.set(this._license, 6);
      const r = await this._once(PASOFT_CMD.hello, d[1], payload, 2, false);
      if (r.status === 'ok') {
        this.hello = hello;
        return;
      }
      const heard = r.echo && r.echo.length ? pasoftHex(r.echo) : 'nothing';
      lastError = `handshake refused (${r.status}; A77A answer: ${heard})`;
      await this._sleep(300);
    }
    this.hello = null;
    throw new Error('PA Soft cable: ' + lastError);
  }

  /**
   * One send, echo read and optional answer read, no retries.
   * @param {number} cmd
   * @param {number} addr
   * @param {ArrayLike<number>} payload
   * @param {number} mode
   * @param {boolean} wantReply
   * @returns {Promise<PasoftResult & {retryable?: boolean}>}
   */
  async _once(cmd, addr, payload, mode, wantReply) {
    await this._purge();
    const plain = pasoftFrame(cmd, addr, payload);
    const s = pasoftScramble(plain, this._key);
    this._key = s.key;
    this._emit('tx', plain);
    this._emit('wire', s.bytes);
    await this._device.transferOut(PASOFT_EP_OUT, s.bytes);
    if (cmd === PASOFT_CMD.busSetup) {
      await this._sleep(20);
      await this._setLine(9600, 'even');
    }
    const res = { status: 'ok', echo: null, reply: null, nrc: null };
    const echo = await this._readFrame(mode, true);
    res.echo = echo.bytes;
    this._emit('echo', echo.bytes);
    if (!echo.ok) {
      res.status = echo.refused ? 'refused' : 'error';
      return res;
    }
    if (!wantReply) return res;
    for (let pending = 0; ; pending++) {
      const ans = await this._readFrame(mode, false);
      res.reply = ans.bytes;
      this._emit('reply', ans.bytes);
      if (!ans.ok || !pasoftChecksumOk(mode, ans.bytes)) {
        res.status = 'error';
        return res;
      }
      const a = ans.bytes;
      if (mode === 1) {
        res.status = a[3] === echo.bytes[3] ? 'ok' : 'error';
      } else if (mode === 2) {
        if (a[2] === 0xa1) res.status = 'busy';
        else res.status = a[2] === 0xa0 ? 'ok' : 'error';
      } else {
        const sid = mode === 3 ? 4 : 3;
        if (a[sid] === 0x7f) {
          res.nrc = a[sid + 2];
          if (res.nrc === 0x78 && pending < this._maxPending) continue;
          res.status = 'negative';
          if (res.nrc === 0x21 || res.nrc === 0x23) res.retryable = true;
        }
      }
      return res;
    }
  }

  /**
   * Read one frame using the mode's length rule.
   * @param {number} mode
   * @param {boolean} isEcho - Status frames count; 7A 07 means refused.
   * @returns {Promise<{ok: boolean, refused?: boolean, bytes: Uint8Array}>}
   */
  async _readFrame(mode, isEcho) {
    const buf = [];
    let need = 4;
    while (buf.length < need) {
      const b = await this._readByte();
      if (b < 0) return { ok: false, bytes: Uint8Array.from(buf) };
      buf.push(b);
      need = pasoftNeed(mode, buf, need, isEcho);
    }
    const bytes = Uint8Array.from(buf);
    if (isEcho && bytes[0] === 0x7a && bytes[1] === 7) {
      return { ok: false, refused: true, bytes };
    }
    return { ok: true, bytes };
  }

  /**
   * Read n bytes, or the fewer that came before a timeout.
   * @param {number} n
   * @returns {Promise<Uint8Array>}
   */
  async _readBytes(n) {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const b = await this._readByte();
      if (b < 0) return out.subarray(0, i);
      out[i] = b;
    }
    return out;
  }

  /**
   * Next byte, or -1 on timeout.
   * @returns {Promise<number>}
   */
  _readByte() {
    if (this._rx.length) return Promise.resolve(this._rx.shift());
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this._waiter = null;
        resolve(-1);
      }, this._byteTimeoutMs);
      this._waiter = () => {
        clearTimeout(timer);
        this._waiter = null;
        resolve(this._rx.shift());
      };
    });
  }

  /** Keep one IN transfer outstanding and queue received bytes. */
  _startReader() {
    if (this._reading) return;
    this._reading = true;
    const dev = this._device;
    const loop = async () => {
      while (this._reading && this._device === dev) {
        let r;
        try {
          r = await dev.transferIn(PASOFT_EP_IN, PASOFT_PACKET * 8);
        } catch {
          break;
        }
        if (!r || !r.data) continue;
        const raw = new Uint8Array(
          r.data.buffer,
          r.data.byteOffset,
          r.data.byteLength
        );
        const bytes = ftdiStripStatus(raw);
        for (const b of bytes) this._rx.push(b);
        if (bytes.length && this._waiter) this._waiter();
      }
      this._reading = false;
    };
    this._readerDone = loop();
  }

  /**
   * Purge the chip's buffers and the local queue.
   * @returns {Promise<void>}
   */
  async _purge() {
    await this._ctrl(FTDI_REQ.reset, FTDI_RESET.purgeRx);
    await this._ctrl(FTDI_REQ.reset, FTDI_RESET.purgeTx);
    this._rx.length = 0;
  }

  /**
   * Set baud and parity (8 data bits, 1 stop).
   * @param {number} baud
   * @param {'none'|'odd'|'even'} parity
   * @returns {Promise<void>}
   */
  async _setLine(baud, parity) {
    const b = ftdiBaudValue(baud);
    await this._ctrl(FTDI_REQ.baud, b.value, b.index);
    await this._ctrl(FTDI_REQ.data, ftdiLineValue(8, parity));
  }

  /**
   * FTDI vendor control transfer.
   * @param {number} request
   * @param {number} value
   * @param {number} [index=0]
   * @returns {Promise<USBOutTransferResult>}
   */
  _ctrl(request, value, index = 0) {
    return this._device.controlTransferOut(
      { requestType: 'vendor', recipient: 'device', request, value, index },
      new Uint8Array(0)
    );
  }

  /**
   * @param {string} dir - 'tx', 'wire', 'echo' or 'reply'.
   * @param {Uint8Array} bytes
   */
  _emit(dir, bytes) {
    if (this._trace) this._trace(dir, bytes);
  }
}

// ---- the app's PA Soft cable ----

/** Remembers that the user picked this cable. */
const PASOFT_REMEMBER_KEY = 'bmweb.cable.pasoft';
/** Stored cable key (hex). */
const PASOFT_KEY_STORE = 'bmweb.cable.pasoft.key';

/**
 * The PA Soft cable for the app: one request at a time, reconnects after a
 * reload. Only the Scanner can use it; SGBD jobs, coding and flashing cannot.
 */
class PasoftCable {
  /**
   * @param {object} [opts] - Passed to each PasoftUsbPort.
   */
  constructor(opts = {}) {
    this._opts = opts;
    /** @type {PasoftUsbPort|null} */
    this._port = null;
    this._chain = Promise.resolve();
    this._device = null;
    this._watching = false;
  }

  get connected() {
    return !!this._port && this._port.connected;
  }

  /** Top bar label. */
  get label() {
    const id = this._port && this._port.hello ? ' ' + this._port.hello.id : '';
    return 'BMW Scanner' + id + ' (PA Soft, Scanner only)';
  }

  /** WebUSB is available. */
  static available() {
    return typeof navigator !== 'undefined' && !!navigator.usb;
  }

  /**
   * Pick the cable and connect; needs a user gesture.
   * @returns {Promise<string>} The label.
   */
  async connect() {
    const dev = await PasoftUsbPort.requestDevice(this._opts.usb);
    return this._openOn(dev);
  }

  /**
   * The stored cable key, else the built-in one.
   * @returns {Uint8Array}
   */
  key() {
    if (this._opts.license) return this._opts.license;
    try {
      const own =
        typeof localStorage === 'undefined'
          ? null
          : pasoftParseKey(localStorage.getItem(PASOFT_KEY_STORE));
      return own || PASOFT_LICENSE;
    } catch {
      return PASOFT_LICENSE;
    }
  }

  /**
   * Store the cable key; empty text forgets it.
   * @param {string} text - Hex.
   * @returns {boolean} False when the text is not a key.
   */
  setKey(text) {
    const k = text ? pasoftParseKey(text) : null;
    if (text && !k) return false;
    try {
      if (k)
        localStorage.setItem(
          PASOFT_KEY_STORE,
          Array.from(k, (b) => b.toString(16).padStart(2, '0')).join(' ')
        );
      else localStorage.removeItem(PASOFT_KEY_STORE);
    } catch {
      /* storage blocked */
    }
    return true;
  }

  /**
   * Reopen the cable picked last time, without a chooser.
   * @returns {Promise<string|null>} The label, or null.
   */
  async reconnect() {
    if (!PasoftCable.available()) return null;
    let remembered = false;
    try {
      if (typeof window === 'undefined') return null;
      remembered = localStorage.getItem(PASOFT_REMEMBER_KEY) === '1';
    } catch {
      /* storage blocked */
    }
    if (!remembered) return null;
    const devs = await navigator.usb.getDevices();
    const dev = devs.find(
      (d) =>
        d.vendorId === PASOFT_USB.vendorId &&
        d.productId === PASOFT_USB.productId
    );
    return dev && this.key() ? this._openOn(dev) : null;
  }

  /**
   * Drop the cable.
   * @param {boolean} [forget=true] - Do not reconnect after a reload.
   * @returns {Promise<void>}
   */
  async disconnect(forget = true) {
    const port = this._port;
    this._port = null;
    this._device = null;
    if (forget) this._remember(false);
    if (port) await port.close();
    this._announce();
  }

  /**
   * Run one cable operation after the ones before it.
   * @template T
   * @param {(port: PasoftUsbPort) => Promise<T>} fn
   * @returns {Promise<T>}
   */
  run(fn) {
    const go = () => {
      if (!this.connected)
        throw new Error('the BMW Scanner cable is not connected');
      return fn(this._port);
    };
    const r = this._chain.then(go, go);
    this._chain = r.then(
      () => {},
      () => {}
    );
    return r;
  }

  /**
   * Open a device, one open at a time.
   * @param {USBDevice} dev
   * @returns {Promise<string>} The label.
   */
  async _openOn(dev) {
    while (this._opening) {
      try {
        await this._opening;
      } catch {
        /* reported by its own caller */
      }
    }
    const opening = this._openNow(dev);
    this._opening = opening;
    try {
      return await opening;
    } finally {
      if (this._opening === opening) this._opening = null;
    }
  }

  /**
   * @param {USBDevice} dev
   * @returns {Promise<string>} The label.
   */
  async _openNow(dev) {
    if (this._port) await this.disconnect(false);
    const port = new PasoftUsbPort({ ...this._opts, license: this.key() });
    await port.open(dev);
    this._port = port;
    this._device = dev;
    this._remember(true);
    this._watch();
    this._announce();
    return this.label;
  }

  /** Close when the cable is unplugged. */
  _watch() {
    if (this._watching || !PasoftCable.available()) return;
    this._watching = true;
    navigator.usb.addEventListener('disconnect', (ev) => {
      if (ev.device && ev.device === this._device) this.disconnect(false);
    });
  }

  /** @param {boolean} on - Reconnect on the next load. */
  _remember(on) {
    if (typeof window === 'undefined') return;
    try {
      if (on) localStorage.setItem(PASOFT_REMEMBER_KEY, '1');
      else localStorage.removeItem(PASOFT_REMEMBER_KEY);
    } catch {
      /* storage blocked */
    }
  }

  /** Tell the top bar the cable state changed. */
  _announce() {
    if (typeof window !== 'undefined' && window.dispatchEvent) {
      window.dispatchEvent(new Event('bmweb-cable'));
    }
  }
}

const pasoftCable = new PasoftCable();

/**
 * The error bus calls give while the PA Soft cable is connected, else null.
 * @returns {Error|null}
 */
function pasoftBusRefusal() {
  if (!pasoftCable.connected) return null;
  return new Error(
    'the BMW Scanner (PA Soft) cable only works with BMWeb Scanner; connect a K+DCAN cable for this'
  );
}

if (typeof window !== 'undefined') window.pasoftCable = pasoftCable;

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    PasoftCable,
    pasoftCable,
    pasoftBusRefusal,
    PasoftUsbPort,
    PASOFT_USB,
    PASOFT_CMD,
    PASOFT_LICENSE,
    pasoftParseKey,
    pasoftFrame,
    pasoftScramble,
    pasoftDecodeHello,
    pasoftNeed,
    pasoftChecksumOk,
    ftdiStripStatus,
    ftdiBaudValue,
    ftdiLineValue,
  };
}
