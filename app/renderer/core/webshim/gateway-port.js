/**
 * @file A cable on another machine over a WebSocket, shaped like a Web
 * Serial port so WebSerialBus drives it unchanged.
 *
 * - Only bytes and modem lines move; all gates stay in this page.
 * - The gateway has no gate of its own: anyone who reaches it can drive the car.
 * - An https page needs wss://; ws:// is blocked as mixed content, except to
 *   this computer itself (localhost, 127.0.0.1, [::1]).
 * - Protocol: `bmweb gateway` JSON control frames plus binary wire frames.
 */
/* exported GatewayPort, gatewayWsUrl, gatewaySetting */

/** Default gateway port. */
const GATEWAY_DEFAULT_PORT = 6801;

/** Control call timeout, ms. */
const GATEWAY_REPLY_MS = 10000;
/** Extra timeout for the slower DME emulator, ms. */
const EMULATOR_ALLOWANCE_MS = 1500;

/**
 * Turn a typed gateway address into a WebSocket URL.
 * @param {string} value - Setting or ?gateway= value.
 * @returns {string} The URL, or '' when unset.
 */
function gatewayWsUrl(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (/^wss?:\/\//i.test(text)) return text;
  // WiFi adapter address, kept as is
  if (/^adapter(\+ws)?:\/\//i.test(text)) return text;
  // the car's Ethernet port through the gateway program, kept as is
  if (/^enet:\/\//i.test(text)) return text;
  if (/^https?:\/\//i.test(text)) return text.replace(/^http/i, 'ws');
  return `ws://${text.includes(':') ? text : `${text}:${GATEWAY_DEFAULT_PORT}`}`;
}

/**
 * Whether a socket URL points at this computer, which an https page may open over ws://.
 * @param {string} url
 * @returns {boolean}
 */
function gatewayOnThisComputer(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host === '[::1]' ||
      /^127(\.\d{1,3}){3}$/.test(host)
    );
  } catch {
    return false;
  }
}

/**
 * The gateway URL to use; a ?gateway= parameter is also stored.
 * @returns {string} The URL, or '' for the local cable.
 */
function gatewaySetting() {
  let param = null;
  try {
    param = new URLSearchParams(location.search).get('gateway');
  } catch {
    /* no location */
  }
  if (param !== null) {
    const url = gatewayWsUrl(param);
    try {
      Settings.set('gatewayUrl', url);
    } catch {
      /* nothing to persist to */
    }
    return url;
  }
  try {
    return gatewayWsUrl(Settings.get('gatewayUrl', ''));
  } catch {
    return '';
  }
}

/**
 * A Web Serial-shaped port over a gateway socket; reads queue in order.
 */
class GatewayPort {
  /**
   * @param {string} url - ws:// or wss:// URL.
   */
  constructor(url) {
    /** @type {string} */
    this.url = url;
    /** @type {WebSocket|null} */
    this.ws = null;
    /** device the host serves @type {string} */
    this.device = '';
    /** @type {boolean} */
    this.opened = false;
    /** unread chunks @type {Uint8Array[]} */
    this.chunks = [];
    /** waiting reads, oldest first @type {Function[]} */
    this.waiters = [];
    /** control calls in flight, by id */
    this.pendingCalls = new Map();
    /** @type {number} */
    this.nextId = 1;
    /** why the socket closed @type {string|null} */
    this.gone = null;
    /** last write the host failed @type {string|null} */
    this.writeError = null;
    /** 'disconnect' listeners */
    this.listeners = new Set();
  }

  /**
   * Open the socket, so a missing gateway is not reported as a dead cable.
   * @returns {Promise<void>}
   * @throws {Error} When the socket cannot be opened.
   */
  async dial() {
    if (typeof WebSocket === 'undefined')
      throw new Error('this browser has no WebSocket');
    if (
      /^ws:\/\//i.test(this.url) &&
      location.protocol === 'https:' &&
      !gatewayOnThisComputer(this.url)
    )
      throw new Error(
        `${this.url} cannot be opened from an https page (the browser blocks ` +
          'a plain ws:// socket as mixed content). Use a wss:// gateway, or ' +
          'open the app over http or from an offline export.'
      );
    const ws = new WebSocket(this.url);
    ws.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => {
        try {
          ws.close();
        } catch {
          /* already failed */
        }
        reject(
          new Error(
            `cannot reach the gateway at ${this.url} (is it running, and ` +
              'reachable from this machine?)'
          )
        );
      };
    });
    this.ws = ws;
    ws.onmessage = (e) => {
      if (typeof e.data === 'string') this._onControl(e.data);
      else this._push(new Uint8Array(e.data));
    };
    ws.onerror = null;
    ws.onclose = (e) => {
      this.gone =
        (e && e.reason) ||
        (e && e.code === 1008
          ? 'the gateway already has a client'
          : 'the gateway closed the connection');
      this.opened = false;
      // End waiting reads and calls so a dropped socket is not read as a dead ECU.
      this._wakeAll();
      for (const p of this.pendingCalls.values())
        p.reject(new Error(`the gateway connection ended: ${this.gone}`));
      this.pendingCalls.clear();
      this._fire();
    };
  }

  /** @returns {boolean} */
  get connected() {
    return this.opened;
  }

  /**
   * Handle a control frame: a reply or an event.
   * @param {string} text - JSON frame.
   * @returns {void}
   */
  _onControl(text) {
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (typeof msg.event === 'string') {
      if (msg.event === 'hello' && typeof msg.port === 'string') {
        this.device = msg.port;
        if (msg.port === 'ms45-emu')
          this.timeoutAllowanceMs = EMULATOR_ALLOWANCE_MS;
      }
      // A failed write: the next write throws it.
      if (msg.event === 'writeFailed')
        this.writeError = String(msg.error || 'the write failed');
      return;
    }
    const p = this.pendingCalls.get(msg.id);
    if (!p) return;
    this.pendingCalls.delete(msg.id);
    // an engine's error status is still an answer: its caller reads the status
    if (msg.ok === false && typeof msg.status !== 'number')
      p.reject(new Error(String(msg.error || 'the gateway refused the call')));
    else p.resolve(msg);
  }

  /**
   * Send a control message and wait for its reply.
   * @param {string} op
   * @param {Object} [extra]
   * @param {number} [waitMs] - how long the reply may take
   * @returns {Promise<Object>}
   */
  _call(op, extra, waitMs = GATEWAY_REPLY_MS) {
    if (!this.ws || this.gone)
      return Promise.reject(
        new Error(
          `the gateway connection is gone: ${this.gone || 'not dialled'}`
        )
      );
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingCalls.delete(id);
        reject(new Error(`the gateway did not answer ${op} in ${waitMs} ms`));
      }, waitMs);
      this.pendingCalls.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify({ id, op, ...(extra || {}) }));
    });
  }

  /**
   * Open the remote device.
   * @param {PortConfig} cfg
   * @returns {Promise<void>}
   */
  async open(cfg) {
    await this._call('open', { config: cfg });
    this.chunks = [];
    this.writeError = null;
    this.opened = true;
  }

  /**
   * Close the remote device.
   * @returns {Promise<void>}
   */
  async close() {
    this.opened = false;
    this._wakeAll();
    this.chunks = [];
    if (!this.gone) await this._call('close');
  }

  /**
   * Close the socket.
   * @returns {void}
   */
  hangUp() {
    this.opened = false;
    this._wakeAll();
    if (this.ws && !this.gone) {
      try {
        this.ws.close();
      } catch {
        /* already going */
      }
    }
    this.ws = null;
  }

  /**
   * End every waiting read.
   * @returns {void}
   */
  _wakeAll() {
    const ws = this.waiters;
    this.waiters = [];
    for (const w of ws) w({ value: undefined, done: true });
  }

  /**
   * Hand received bytes to a waiting read, else queue them.
   * @param {Uint8Array} chunk
   * @returns {void}
   */
  _push(chunk) {
    if (!chunk.length) return;
    const w = this.waiters.shift();
    if (w) {
      w({ value: chunk, done: false });
      return;
    }
    this.chunks.push(chunk);
  }

  /** @returns {{getReader: Function}} */
  get readable() {
    return {
      getReader: () => ({
        read: () => this._read(),
        cancel: async () => this._cancel(),
        releaseLock: () => {},
      }),
    };
  }

  /** @returns {{getWriter: Function}} */
  get writable() {
    return {
      getWriter: () => ({
        write: (bytes) => this._write(bytes),
        releaseLock: () => {},
      }),
    };
  }

  /**
   * Next chunk, or done once closed.
   * @returns {Promise<{value: Uint8Array|undefined, done: boolean}>}
   */
  _read() {
    const next = this.chunks.shift();
    if (next) return Promise.resolve({ value: next, done: false });
    if (!this.opened) return Promise.resolve({ value: undefined, done: true });
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  /**
   * Cancel the reader and drop buffered bytes.
   * @returns {void}
   */
  _cancel() {
    this.chunks = [];
    this._wakeAll();
  }

  /**
   * Send bytes without waiting for the host, or the ECU's answer is lost.
   * @param {Uint8Array} bytes
   * @returns {Promise<void>}
   */
  async _write(bytes) {
    if (!this.opened) throw new Error(`${this.url} is not open`);
    if (!this.ws) throw new Error('the gateway connection is gone');
    const failed = this.writeError;
    if (failed) {
      this.writeError = null;
      throw new Error(failed);
    }
    this.ws.send(bytes);
  }

  /**
   * Set the remote modem lines.
   * @param {SerialOutputSignals} s
   * @returns {Promise<void>}
   */
  async setSignals(s) {
    if (!this.opened) throw new Error(`${this.url} is not open`);
    await this._call('setSignals', { signals: s });
  }

  /**
   * Read the remote modem lines.
   * @returns {Promise<SerialInputSignals|null>} null when unknown.
   */
  async getSignals() {
    const r = await this._call('getSignals');
    return (r && r.signals) || null;
  }

  /**
   * USB ids; a gateway has none.
   * @returns {Object}
   */
  getInfo() {
    return {};
  }

  /**
   * Cable chip label.
   * @returns {string}
   */
  label() {
    const where = this.url.replace(/^wss?:\/\//i, '');
    return `gateway ${where}${this.device ? ` (${this.device})` : ''}`;
  }

  /**
   * Add a 'disconnect' listener, fired when the socket closes.
   * @param {string} type
   * @param {Function} fn
   * @returns {void}
   */
  addEventListener(type, fn) {
    if (type === 'disconnect' && typeof fn === 'function')
      this.listeners.add(fn);
  }

  /**
   * @param {string} type
   * @param {Function} fn
   * @returns {void}
   */
  removeEventListener(type, fn) {
    this.listeners.delete(fn);
  }

  /**
   * Fire 'disconnect' once.
   * @returns {void}
   */
  _fire() {
    const fns = [...this.listeners];
    this.listeners.clear();
    for (const fn of fns) {
      try {
        fn({ type: 'disconnect', target: this });
      } catch {
        /* a listener that throws must not stop the others */
      }
    }
  }
}
