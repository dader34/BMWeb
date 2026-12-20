/**
 * @file The car's Ethernet port (ENET cable) through BMWeb's gateway program,
 * shaped like a Web Serial port so WebSerialBus drives it unchanged: each
 * BMW-FAST telegram goes out as an HSFZ frame, and the car's HSFZ answers
 * come back as BMW-FAST telegrams.
 *
 * - Address: `enet://host:port`, or `enet://host:port/car-address`; without
 *   a car address the first car that answers the search is used.
 * - Functionally addressed telegrams get the first answer only.
 * - Each telegram is echoed, as a K+DCAN cable does.
 */
/* exported EnetPort, enetToHsfz, enetFromHsfz, enetUrl */

/**
 * The tester's address on HSFZ, and the one BMW-FAST telegrams carry. Not
 * F4: a car drops a connection when another opens with the same address,
 * and the programming engine and B-Sys use F4.
 */
const ENET_TESTER = 0xf5;
const ENET_BMWFAST_TESTER = 0xf1;
/** HSFZ control word of diagnostic data; other frames (receipts) are dropped. */
const HSFZ_DATA = 0x0001;
/** HSFZ header: 4-byte length, 2-byte control word. */
const HSFZ_HEADER = 6;
/** Default gateway address. */
const ENET_GATEWAY_DEFAULT = '127.0.0.1:6802';

/**
 * The parts of an ENET address.
 * @param {string} url - `enet://host:port[/car-address]`
 * @returns {{ws: string, car: string}|null} null when it is not one
 */
function enetUrl(url) {
  const m = /^enet:\/\/([^/]*)(?:\/([^/?#]*))?/i.exec(String(url || '').trim());
  if (!m) return null;
  return { ws: `ws://${m[1] || ENET_GATEWAY_DEFAULT}`, car: m[2] || '' };
}

/**
 * A BMW-FAST telegram as an HSFZ frame.
 * @param {ArrayLike<number>} t - the telegram with its checksum
 * @returns {Uint8Array} the HSFZ frame
 * @throws {Error} IFH-0018 when it is not a BMW-FAST telegram
 */
function enetToHsfz(t) {
  // 0x80: one unit; 0xC0: a functional address every unit answers
  if (!t || t.length < 4 || (t[0] & 0x80) !== 0x80)
    throw ifhError('IFH-0018', 'only BMW-FAST telegrams go over ENET');
  let at = 3;
  let n = t[0] & 0x3f;
  if (!n) {
    n = t[3];
    at = 4;
    if (!n) {
      n = (t[4] << 8) | t[5];
      at = 6;
    }
  }
  if (t.length < at + n)
    throw ifhError('IFH-0018', 'the telegram is shorter than its length');
  const len = n + 2;
  const f = new Uint8Array(HSFZ_HEADER + len);
  f.set([len >>> 24, (len >>> 16) & 0xff, (len >>> 8) & 0xff, len & 0xff]);
  f[4] = HSFZ_DATA >> 8;
  f[5] = HSFZ_DATA & 0xff;
  f[6] = ENET_TESTER;
  f[7] = t[1];
  for (let i = 0; i < n; i++) f[8 + i] = t[at + i];
  return f;
}

/**
 * The car's answer as a BMW-FAST telegram with its checksum.
 * @param {number} source - the unit that answered
 * @param {ArrayLike<number>} data
 * @returns {Uint8Array}
 */
function enetFromHsfz(source, data) {
  const n = data.length;
  const head =
    n <= 0x3f
      ? [0x80 | n, ENET_BMWFAST_TESTER, source]
      : n <= 0xff
        ? [0x80, ENET_BMWFAST_TESTER, source, n]
        : [0x80, ENET_BMWFAST_TESTER, source, 0, n >> 8, n & 0xff];
  const out = new Uint8Array(head.length + n + 1);
  out.set(head);
  out.set(data, head.length);
  let sum = 0;
  for (let i = 0; i < out.length - 1; i++) sum += out[i];
  out[out.length - 1] = sum & 0xff;
  return out;
}

/** How long one programming-engine request may take: starting the engine and a plan take minutes. */
const PSDZ_REPLY_MS = 600000;

/** The car's Ethernet port through the gateway program. */
class EnetPort extends GatewayPort {
  /**
   * One request to the programming engine the gateway hosts.
   * @param {string} method
   * @param {string} path
   * @param {string} [body] - JSON text
   * @returns {Promise<{status: number, body: string}>}
   */
  async psdz(method, path, body) {
    const r = await this._call(
      'psdz',
      { method, path, body: body ? JSON.parse(body) : undefined },
      PSDZ_REPLY_MS
    );
    return {
      status: r.status,
      body: r.body === undefined ? '' : JSON.stringify(r.body),
    };
  }

  /** @param {string} url - `enet://host:port[/car-address]` */
  constructor(url) {
    const at = enetUrl(url);
    super(at ? at.ws : url);
    this.car = at ? at.car : '';
    this.device = 'enet';
    /** received bytes not yet a whole HSFZ frame */
    this.rx = [];
    /** programming data the gateway is downloading, in bytes; nothing when total is 0 */
    this.download = { done: 0, total: 0 };
  }

  /**
   * Connect to the car: the one named, else the first that answers the search.
   * @returns {Promise<void>}
   * @throws {Error} When no car answers or it cannot be reached.
   */
  async open() {
    if (!this.car) {
      const r = await this._call('discover', {});
      const found = (r.cars || [])[0];
      if (!found)
        throw new Error(
          'no car answered on the network: check the ENET cable, the ignition, and that this computer has an address on the car’s network'
        );
      this.car = found.address;
      this.vin = found.vin || '';
    }
    await this._call('connect', { host: this.car });
    this.chunks = [];
    this.rx = [];
    this.writeError = null;
    this.opened = true;
  }

  /** @returns {Promise<void>} */
  async close() {
    this.opened = false;
    this._wakeAll();
    this.chunks = [];
    this.rx = [];
    if (!this.gone) await this._call('disconnect');
  }

  /**
   * Turn the car's HSFZ stream into BMW-FAST telegrams; receipts are dropped.
   * @param {Uint8Array} chunk
   * @returns {void}
   */
  _push(chunk) {
    for (const b of chunk) this.rx.push(b);
    while (this.rx.length >= HSFZ_HEADER) {
      const r = this.rx;
      const len = ((r[0] << 24) | (r[1] << 16) | (r[2] << 8) | r[3]) >>> 0;
      if (r.length < HSFZ_HEADER + len) return;
      const control = (r[4] << 8) | r[5];
      const body = r.slice(HSFZ_HEADER, HSFZ_HEADER + len);
      this.rx = r.slice(HSFZ_HEADER + len);
      if (control === HSFZ_DATA && body.length >= 2 && body[0] !== ENET_TESTER)
        super._push(enetFromHsfz(body[0], body.slice(2)));
    }
  }

  /**
   * Send one BMW-FAST telegram as an HSFZ frame. The bus expects a cable's
   * echo of it, so the telegram is supplied first, before the answer can arrive.
   * @param {Uint8Array} bytes
   * @returns {Promise<void>}
   */
  _write(bytes) {
    const frame = enetToHsfz(bytes);
    super._push(new Uint8Array(bytes));
    return super._write(frame);
  }

  /** Drop the gateway socket, also after the car ended its side. */
  hangUp() {
    const ws = this.ws;
    super.hangUp();
    try {
      if (ws) ws.close();
    } catch {
      /* already closed */
    }
  }

  /** The car has no modem lines. */
  async setSignals() {}

  /** @returns {Promise<null>} */
  async getSignals() {
    return null;
  }

  /** @returns {{usbVendorId: undefined, usbProductId: undefined}} */
  getInfo() {
    return { usbVendorId: undefined, usbProductId: undefined };
  }

  /**
   * A control frame; when the car ends the connection the port is gone.
   * @param {string} text - JSON frame.
   * @returns {void}
   */
  _onControl(text) {
    let msg = null;
    try {
      msg = JSON.parse(text);
    } catch {
      /* passed on as it is */
    }
    if (msg && msg.event === 'download') {
      this.download = {
        done: Number(msg.done) || 0,
        total: Number(msg.total) || 0,
      };
      return;
    }
    if (msg && msg.event === 'closed') {
      this.gone = 'the car closed the connection';
      this.opened = false;
      this._wakeAll();
      this._fire();
      return;
    }
    super._onControl(text);
  }
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { EnetPort, enetToHsfz, enetFromHsfz, enetUrl };
