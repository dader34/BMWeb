/**
 * @file The Web Serial transport for a K+DCAN cable, with the K-line line
 * control (DTR transmit enable, fast init, ISO 9141 slow init).
 */
/* exported WebSerialBus */

/** readSome() timed out. */
const TIMED_OUT = Symbol('timed-out');

/** Port read buffer, large enough for fast flash reads. */
const SERIAL_BUFFER_BYTES = 1 << 16;

/**
 * Read errors after which the reader is renewed. Do not add break, framing
 * or parity errors: renewing on those can crash the tab.
 */
const SERIAL_LINE_ERRORS = new Set(['BufferOverrunError']);

/**
 * Open the port with the larger read buffer.
 * @param {SerialPort} port
 * @param {object} cfg - A PortConfig.
 * @returns {Promise<void>}
 */
function _wsbOpen(port, cfg) {
  return port.open({ ...cfg, bufferSize: SERIAL_BUFFER_BYTES });
}

/** Extra DTR time past the telegram, ms; holding longer loses the reply. */
const DTR_TIME_CORR_MS = 0.3;
/** Fast init: break ends this long after it began. */
const FAST_INIT_BREAK_MS = 25;
/** Fast init: DTR drops this long after the break began. */
const FAST_INIT_DTR_MS = 50;
/** Slow init: one bit at 5 baud. */
const SLOW_INIT_BIT_MS = 200;
/** Slow init: wait for sync and key bytes. */
const SLOW_INIT_SYNC_MS = 1200;
/** Slow init: pause before the inverted key byte. */
const SLOW_INIT_W4_MS = 30;
/** Slow init: wait for the address acknowledgement. */
const SLOW_INIT_ACK_MS = 400;
const ISO9141_SYNC = 0x55;
/** Most settled reads drainBuffered consumes. */
const DRAIN_MAX_READS = 64;
/** How often a lost Ethernet connection to the car is tried again. */
const ENET_RETRY_MS = 3000;
/** How long drainBuffered waits to see if a read has settled. */
const DRAIN_PROBE_MS = 2;

/**
 * K+DCAN cable over Web Serial.
 * @extends SerialTransportBase
 */
class WebSerialBus extends SerialTransportBase {
  constructor() {
    super();
    /** @type {SerialPort|null} */
    this.port = null;
    /** @type {ReadableStreamDefaultReader<Uint8Array>|null} */
    this.reader = null;
    /** @type {WritableStreamDefaultWriter<Uint8Array>|null} */
    this.writer = null;
    /** @type {PortConfig|null} */
    this.config = null;
    /**
     * The one outstanding read, kept across timeouts so no bytes are lost.
     * @type {Promise<ReadableStreamReadResult<Uint8Array>>|null}
     */
    this.pending = null;
    /**
     * Bytes read past the last frame, for the next continuation read.
     * @type {number[]|null}
     */
    this.unread = null;
  }

  /** @returns {boolean} */
  get connected() {
    return !!this.port;
  }

  /**
   * The port to drive: a WiFi adapter, a gateway, or a picked serial port.
   * @returns {Promise<SerialPort>}
   * @throws {Error} When none is available.
   */
  async _acquirePort() {
    const url = typeof gatewaySetting === 'function' ? gatewaySetting() : '';
    const adapter =
      typeof adapterSetting === 'function' ? adapterSetting(url) : null;
    if (adapter) {
      const pipe =
        adapter.scheme === 'ws'
          ? new WsPipe(`ws://${adapter.host}:${adapter.port}`)
          : new NativePipe(adapter.host, adapter.port);
      const port = new AdapterPort(pipe, `${adapter.host}:${adapter.port}`);
      await port.dial();
      return port;
    }
    if (url && /^enet:\/\//i.test(url) && typeof EnetPort === 'function') {
      const car = new EnetPort(url);
      await car.dial();
      return car;
    }
    if (url) {
      const remote = new GatewayPort(url);
      await remote.dial();
      return remote;
    }
    if (!('serial' in navigator)) {
      throw new Error(
        'This browser has no Web Serial. Use Chrome or Edge on a ' +
          'desktop computer.'
      );
    }
    return navigator.serial.requestPort();
  }

  /**
   * Open a port; call from a user gesture so the picker can show.
   * @returns {Promise<string>} The port label.
   * @throws {Error} When no port can be acquired or opened.
   */
  async connect() {
    const port = await this._acquirePort();
    try {
      await _wsbOpen(port, KDCAN);
    } catch (e) {
      if (typeof port.hangUp === 'function') port.hangUp();
      throw e;
    }
    await this._adopt(port);
    return this.portLabel();
  }

  /**
   * Take an opened port as the cable; when that fails the port is closed and
   * nothing stays held.
   * @param {SerialPort} port
   * @returns {Promise<void>}
   */
  async _adopt(port) {
    this.port = port;
    this.config = KDCAN;
    try {
      this.writer = port.writable.getWriter();
      this.reader = port.readable.getReader();
      await this._applyIdleSignals(KDCAN);
    } catch (e) {
      await this._releaseStreams();
      try {
        await port.close();
      } catch {
        /* already closed */
      }
      if (typeof port.hangUp === 'function') port.hangUp();
      this.port = this.reader = this.writer = null;
      this.config = null;
      throw e;
    }
    this._resetWireState();
    this._watchPort();
    this._announce(true);
  }

  /**
   * Set idle modem lines: DTR per the config, RTS low.
   * @param {PortConfig} cfg
   * @returns {Promise<void>}
   */
  async _applyIdleSignals(cfg) {
    if (!this.port || !this.port.setSignals) return;
    const dtr = !!(cfg && cfg.dtr);
    await this.port.setSignals({
      dataTerminalReady: dtr,
      requestToSend: false,
    });
    busTrace.add('kline', null, `idle DTR=${dtr ? 'high' : 'low'} RTS=low`);
  }

  /**
   * Watch for unplug, and reopen silently on replug.
   * @returns {void}
   */
  _watchPort() {
    const port = this.port;
    if (!port || typeof port.addEventListener !== 'function') return;
    port.addEventListener('disconnect', () => this._portGone(port), {
      once: true,
    });
    if (!this._replugWatched && typeof navigator !== 'undefined') {
      const serial = navigator.serial;
      if (serial && typeof serial.addEventListener === 'function') {
        this._replugWatched = true;
        serial.addEventListener('connect', () => {
          if (this.connected) return;
          this.reconnect().catch(() => {});
        });
      }
    }
  }

  /**
   * Forget an unplugged port and announce it.
   * @param {SerialPort} port
   * @returns {void}
   */
  _portGone(port) {
    if (this.port !== port) return; // already replaced
    console.info('[serial] the cable was unplugged');
    this._releaseStreams().catch(() => {});
    this.port = this.reader = this.writer = null;
    this._resetWireState();
    this._announce(false);
    if (port.device === 'enet') {
      if (typeof port.hangUp === 'function') port.hangUp();
      this._retryEnet();
    }
  }

  /**
   * Reopen the car's Ethernet port once it answers again, as a replugged
   * serial cable is reopened. Ends when another cable is chosen.
   * @returns {void}
   */
  _retryEnet() {
    if (this._enetRetry) return;
    const stop = () => {
      clearInterval(this._enetRetry);
      this._enetRetry = null;
    };
    let busy = false;
    this._enetRetry = setInterval(async () => {
      const url = typeof gatewaySetting === 'function' ? gatewaySetting() : '';
      if (this.connected || !/^enet:\/\//i.test(url || '')) return stop();
      if (busy) return;
      busy = true;
      try {
        await this.reconnect();
      } finally {
        busy = false;
      }
      if (this.connected) stop();
    }, ENET_RETRY_MS);
  }

  /**
   * Fire 'bmweb-cable' on window.
   * @param {boolean} connected
   * @returns {void}
   */
  _announce(connected) {
    if (typeof window === 'undefined' || !window.dispatchEvent) return;
    try {
      window.dispatchEvent(
        new CustomEvent('bmweb-cable', { detail: { connected } })
      );
    } catch {
      /* no CustomEvent */
    }
  }

  /**
   * Reopen a previously granted port without a gesture, on page load.
   * @returns {Promise<string|null>} The label, or null when none was granted.
   */
  async reconnect() {
    if (this.connected) return null;
    const gateway =
      typeof gatewaySetting === 'function' ? gatewaySetting() : '';
    if (gateway) {
      try {
        return await this.connect();
      } catch (e) {
        console.info(`[serial] the gateway did not answer: ${e.message}`);
        this.port = null;
        return null;
      }
    }
    if (!('serial' in navigator)) return null;
    let ports;
    try {
      ports = await navigator.serial.getPorts();
    } catch (e) {
      console.info('[serial] getPorts() threw:', e.message);
      return null;
    }
    if (!ports.length) {
      console.info(
        '[serial] getPorts() returned no previously-granted port ' +
          '(first run here, or the grant was lost) -- a one-time pick is needed'
      );
      return null;
    }
    // Prefer a port whose device is present.
    const port = ports.find((p) => p.connected !== false) || ports[0];
    try {
      await _wsbOpen(port, KDCAN);
      await this._adopt(port);
    } catch (e) {
      console.info(
        `[serial] reopen of a granted port failed: ${e.message} ` +
          `(unplugged, or another tab/app holds it?)`
      );
      return null;
    }
    console.info(
      '[serial] reconnected to a previously-granted port, no picker'
    );
    return this.portLabel();
  }

  /** Take the fresh readable stream after a line fault. */
  _renewReader() {
    try {
      if (this.reader) this.reader.releaseLock();
    } catch {
      /* lock already gone */
    }
    try {
      if (this.port && this.port.readable)
        this.reader = this.port.readable.getReader();
    } catch {
      /* port closed; the next read says so */
    }
  }

  /** Cancel the reader and release both stream locks, ignoring failures. */
  async _releaseStreams() {
    try {
      if (this.reader) {
        await this.reader.cancel();
        this.reader.releaseLock();
      }
    } catch {
      /* closing or reopening */
    }
    try {
      if (this.writer) this.writer.releaseLock();
    } catch {
      /* closing or reopening */
    }
  }

  /**
   * Close and reopen the port on `cfg`.
   * @param {PortConfig} cfg
   */
  async _reopenStreams(cfg) {
    if (!this.port) throw new Error('no cable is open');
    // The port may already be closed; open() below reopens it either way.
    try {
      await this.port.close();
    } catch {
      /* already closed */
    }
    await _wsbOpen(this.port, cfg);
    this.config = cfg;
    this.writer = this.port.writable.getWriter();
    this.reader = this.port.readable.getReader();
    await this._applyIdleSignals(cfg);
  }

  /**
   * Match the port to a concept's settings; a DTR-only change just moves the line.
   * @param {PortConfig} cfg
   */
  async ensureConfig(cfg) {
    if (this._configUnchanged(cfg)) {
      const want = !!(cfg && cfg.dtr);
      if (!!(this.config && this.config.dtr) !== want) {
        this.config = { ...this.config, dtr: want };
        await this._applyIdleSignals(this.config);
      }
      return;
    }
    await this._releaseStreams();
    await this._reopenStreams(cfg);
  }

  /**
   * Cable chip label.
   * @returns {string}
   */
  portLabel() {
    if (this.port && typeof this.port.label === 'function')
      return this.port.label();
    const i = this.port && this.port.getInfo ? this.port.getInfo() : {};
    if (i.usbVendorId)
      return `USB ${i.usbVendorId.toString(16)}:${(i.usbProductId || 0).toString(16)}`;
    if (i.bluetoothServiceClassId)
      return 'Bluetooth serial, not a K+DCAN cable';
    return 'serial port, no USB id reported';
  }

  /**
   * A hint about the port for the no-echo error; '' for a USB cable.
   * @returns {string}
   */
  portHint() {
    if (this.port && typeof this.port.label === 'function') return '';
    const i = this.port && this.port.getInfo ? this.port.getInfo() : {};
    if (i.usbVendorId) return '';
    if (i.bluetoothServiceClassId)
      return ` -- this port is a ${this.portLabel()}; a K+DCAN cable shows as USB 403:6001`;
    return (
      ' -- this port reported no USB id (a Linux container or a passthrough' +
      ' strips it); a K+DCAN cable normally shows as USB 403:6001, but one' +
      ' without ids can still be the cable'
    );
  }

  /** Release the streams, close the port and forget the wire state. */
  async disconnect() {
    await this._releaseStreams();
    const port = this.port;
    try {
      if (port) await port.close();
    } catch {
      /* closing */
    }
    // Drop a gateway socket only after the remote close has gone over it.
    if (port && typeof port.hangUp === 'function') port.hangUp();
    this.port = this.reader = this.writer = null;
    this._resetWireState();
  }

  /**
   * Battery and ignition, both from the ignition line; nominal on when the
   * port cannot report.
   * @returns {Promise<BusState>}
   */
  async readState() {
    if (!this.connected) return { battery: null, ignition: null };
    const on = await this._ignitionAsserted();
    if (on === null) {
      return {
        battery: UTILITY_NOMINAL_MV / 1000,
        ignition: true,
        derived: true,
      };
    }
    return {
      battery: on ? UTILITY_NOMINAL_MV / 1000 : null,
      ignition: on,
      sensed: true,
    };
  }

  /**
   * Ignition is on when DSR or DCD is high.
   * @returns {Promise<boolean|null>} null when the port reports no signals.
   */
  async _ignitionAsserted() {
    if (!this.port || !this.port.getSignals) return null;
    try {
      const s = await this.port.getSignals();
      if (!s) return null;
      const dsr = typeof s.dataSetReady === 'boolean' ? s.dataSetReady : null;
      const dcd =
        typeof s.dataCarrierDetect === 'boolean' ? s.dataCarrierDetect : null;
      if (dsr === null && dcd === null) return null;
      return !!dsr || !!dcd;
    } catch {
      return null;
    }
  }

  /**
   * K-line fast init for KWP2000 modules: a 25 ms break with DTR held.
   * Not called by any concept at present.
   * @param {CommParams} comm - Unused.
   * @throws {Error} IFH-0018 when the port cannot drive its signals.
   */
  async fastInit(comm) {
    if (!this.port.setSignals) {
      throw ifhError(
        'IFH-0018',
        'this connection cannot drive the K line (no setSignals), ' +
          'so this ECU cannot be woken over it'
      );
    }
    const t0 = Date.now();
    const until = async (ms) => {
      const left = ms - (Date.now() - t0);
      if (left > 0) await bmwSleep(left);
    };
    await this.port.setSignals({ dataTerminalReady: true, break: true });
    await until(FAST_INIT_BREAK_MS);
    await this.port.setSignals({ break: false });
    await until(FAST_INIT_DTR_MS);
    await this.port.setSignals({ dataTerminalReady: false });
    busTrace.add('kline', null, `fastInit done in ${Date.now() - t0}ms`);
    this.inited = true;
  }

  /**
   * ISO 9141-2 slow init: bit-bang the address at 5 baud with break, then
   * complete the key-byte handshake. Once per session.
   * @param {CommParams} comm
   * @returns {Promise<{keyBytes: number[], ack: number[]}>}
   * @throws {Error} IFH-0018 without setSignals; IFH-0009 when no sync came.
   */
  async slowInit(comm) {
    const baud = (comm && comm.baud) || ISO9141_BAUD;
    const addr = ISO9141_INIT_ADDR;
    /** @type {PortConfig} */
    const cfg = { baudRate: baud, dataBits: 8, stopBits: 1, parity: 'none' };

    await this.ensureConfig(cfg);
    if (!this.port.setSignals) {
      throw ifhError(
        'IFH-0018',
        'this connection cannot bit-bang the K line (no setSignals), ' +
          'so this ECU cannot be woken over it'
      );
    }

    // Start bit, 8 data bits LSB first, stop bit.
    const bits = [0];
    for (let i = 0; i < 8; i++) bits.push((addr >> i) & 1);
    bits.push(1);
    for (const b of bits) {
      await this.port.setSignals({ break: b === 0 });
      await bmwSleep(SLOW_INIT_BIT_MS);
    }
    await this.port.setSignals({ break: false });

    // Reopen so the break's framing errors are not read as data.
    await this.reopen(cfg);

    // Sync then two key bytes.
    const hdr = await this._readUpTo(3, Date.now() + SLOW_INIT_SYNC_MS);
    const sync = hdr.indexOf(ISO9141_SYNC);
    if (sync < 0 || hdr.length < sync + 3) {
      throw ifhError(
        'IFH-0009',
        'the ECU did not answer the slow init ' +
          '(no 0x55 sync). Ignition on, engine off?'
      );
    }
    const kb2 = hdr[sync + 2];

    // Send the inverted key byte; the ECU answers its inverted address.
    await bmwSleep(SLOW_INIT_W4_MS);
    await this.writer.write(new Uint8Array([~kb2 & 0xff]));
    const ack = await this._readUpTo(2, Date.now() + SLOW_INIT_ACK_MS);
    // A missing ack is not fatal.
    this.inited = true;
    return { keyBytes: [hdr[sync + 1], kb2], ack };
  }

  /**
   * Collect up to `n` bytes before `deadline`.
   * @param {number} n
   * @param {number} deadline - Date.now() cut-off.
   * @returns {Promise<number[]>} What arrived.
   */
  async _readUpTo(n, deadline) {
    const got = [];
    while (got.length < n && Date.now() < deadline) {
      const { value, done } = await this.readSome(deadline);
      if (done) break;
      if (value && value.length) got.push(...value);
    }
    return got;
  }

  /**
   * Reopen the port, dropping anything buffered.
   * @param {PortConfig} cfg
   */
  async reopen(cfg) {
    await this._releaseStreams();
    this.pending = null;
    await this._reopenStreams(cfg);
  }

  /**
   * DTR hold for a K-line write: the telegram's byte time plus a small margin.
   * @param {number[]} framed
   * @returns {number} ms.
   */
  _dtrHoldMs(framed) {
    const bits = this.config && this.config.parity === 'none' ? 10 : 11;
    const ms =
      (framed.length * bits * 1000) /
      ((this.config && this.config.baudRate) || KLINE_DEFAULT_BAUD);
    return Math.max(1, Math.round(ms + DTR_TIME_CORR_MS));
  }

  /**
   * Write one framed request and read its answer, waking ISO 9141 modules first.
   * - Never send a break before a DS2 telegram.
   * - Hold DTR for the whole K-line telegram.
   * @param {number[]|null} framed - Null reads a continuation frame.
   * @param {number} timeoutMs
   * @param {CommParams} comm
   * @returns {Promise<number[]>}
   */
  async exchangeRaw(framed, timeoutMs, comm) {
    if (!this.port || !this.writer || !this.reader)
      throw new Error('no cable connected');
    const concept = conceptOf(comm);
    const kline = isKline(concept) || isKline(this.sessionConcept);
    const addr = framed && framed.length ? framed[0] & 0xff : null;
    busTrace.add(
      'kline',
      null,
      `addr=0x${addr == null ? '??' : addr.toString(16)}` +
        ` concept=0x${concept.toString(16)} kline=${kline}` +
        ` session=${this.sessionConcept} inited=${this.inited}` +
        ` initedAddr=${this.initedAddr}` +
        ` cfg=${this.config && this.config.baudRate}/${this.config && this.config.parity}`
    );
    const wantsWake = isIso9141(concept) || isIso9141(this.sessionConcept);
    if (framed && !this.inited && wantsWake) {
      await this.slowInit(comm);
      if (addr != null) this.initedAddr = addr;
    }
    if (framed) {
      this.unread = null;
      // Drain stale bytes so they are not read as this request's echo.
      if (!kline) await this.drainBuffered();
      if (kline && this.port.setSignals) {
        // K line: DTR up, then drain, then write.
        await this.port.setSignals({ dataTerminalReady: true });
        await this.drainBuffered();
      }
      await this.writer.write(new Uint8Array(framed));
      if (kline && this.port.setSignals) {
        const holdMs = this._dtrHoldMs(framed);
        busTrace.add(
          'kline',
          null,
          `DTR held ${holdMs}ms for ${framed.length}B` +
            ` @${this.config && this.config.baudRate}/${this.config && this.config.parity}`
        );
        await bmwSleep(holdMs);
        await this.port.setSignals({ dataTerminalReady: false });
      }
    }
    const deadline = Date.now() + timeoutMs;
    return readFrame(
      framed,
      timeoutMs,
      async () => {
        if (this.unread) {
          const rest = this.unread;
          this.unread = null;
          return rest;
        }
        const { value, done } = await this.readSome(deadline);
        // A closed port is not a silent ECU.
        if (done) throw new Error('no cable connected: the port closed');
        return value;
      },
      comm,
      (rest) => {
        this.unread = rest;
      }
    );
  }

  /**
   * Drop already-received bytes. Never arm a new read here, or it swallows
   * the head of the echo.
   */
  async drainBuffered() {
    for (let i = 0; i < DRAIN_MAX_READS && this.pending; i++) {
      const settled = await Promise.race([
        this.pending.then((r) => ({ hit: true, r })),
        bmwSleep(DRAIN_PROBE_MS).then(() => ({ hit: false })),
      ]);
      if (!settled.hit) return;
      this.pending = null;
      const { value, done } = settled.r || {};
      if (done || !value || !value.length) return;
    }
  }

  /**
   * Read with a deadline; a timed-out read stays pending for the next call.
   * @param {number} deadline - Date.now() cut-off.
   * @returns {Promise<{value: Uint8Array|null|undefined, done: boolean}>}
   *   value null on timeout; done only when the port closed.
   */
  async readSome(deadline) {
    const ms = Math.max(1, deadline - Date.now());
    if (!this.pending) this.pending = this.reader.read();
    const timeout = bmwSleep(ms).then(() => TIMED_OUT);
    let r;
    try {
      r = await Promise.race([this.pending, timeout]);
    } catch (e) {
      this.pending = null;
      // On an overrun take the fresh stream; the caller still gets the error.
      if (e && SERIAL_LINE_ERRORS.has(e.name)) this._renewReader();
      throw e;
    }
    if (r === TIMED_OUT) return { value: null, done: false };
    this.pending = null;
    return r;
  }
}
