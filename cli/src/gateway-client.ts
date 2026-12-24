/**
 * @file Client side of the gateway: a remote cable with the Web Serial API's
 * shape. Only bytes and line states cross the socket.
 */
import { CliError } from './args.ts';
import type {
  InputSignals,
  OutputSignals,
  PortConfig,
  ReadResult,
  SerialReader,
  SerialWriter,
} from './serial.ts';
import { connectWs, type WsConnection } from './ws.ts';

/** Control-call reply timeout, ms. */
const REPLY_MS = 10000;

/**
 * Turn a --gateway value (host, host:port or URL) into a ws:// URL.
 * @param value
 * @returns
 */
export function gatewayUrl(value: string): string {
  const text = String(value || '').trim();
  if (!text) throw new CliError('--gateway needs a host:port or a ws:// URL');
  if (/^wss?:\/\//i.test(text)) return text;
  if (/^https?:\/\//i.test(text)) return text.replace(/^http/i, 'ws');
  // a bare IPv6 address needs brackets before a port
  const host = /^[^[]*:[^:]*:/.test(text) ? `[${text}]` : text;
  return `ws://${/:\d*$/.test(host) ? host : `${host}:6801`}`;
}

/** A serial port with the Web Serial API's surface, over a gateway socket. */
export class GatewayPort {
  readonly url: string;
  private conn: WsConnection | null = null;
  /** the device the host serves */
  private device = '';
  private opened = false;
  /** received chunks not yet read */
  private chunks: Uint8Array[] = [];
  /** reads waiting for bytes, oldest first */
  private waiters: ((r: ReadResult) => void)[] = [];
  /** control calls in flight, by id */
  private pending = new Map<
    number,
    { res: (v: Record<string, unknown>) => void; rej: (e: Error) => void }
  >();
  private nextId = 1;
  /** why the socket closed */
  private gone: string | null = null;
  /** the last write the host failed to send */
  private writeError: string | null = null;

  /**
   * @param url
   */
  constructor(url: string) {
    this.url = url;
  }

  /**
   * Open the socket to the host.
   * @returns
   */
  async dial(): Promise<void> {
    let conn: WsConnection;
    try {
      conn = await connectWs(this.url);
    } catch (e) {
      throw new CliError(
        `cannot reach the gateway at ${this.url}: ${(e as Error).message}`
      );
    }
    this.conn = conn;
    conn.on({
      onText: (text) => this.onControl(text),
      onBinary: (bytes) => this.push(bytes),
      onClose: (code, reason) => {
        this.gone =
          reason ||
          (code === 1008
            ? 'the gateway already has a client'
            : 'the gateway closed the connection');
        this.opened = false;
        this.wakeAll();
        for (const p of this.pending.values())
          p.rej(new Error(`the gateway connection ended: ${this.gone}`));
        this.pending.clear();
      },
    });
  }

  /** Is a port open on the host. */
  get connected(): boolean {
    return this.opened;
  }

  /** The device the host serves. */
  get remoteDevice(): string {
    return this.device;
  }

  /**
   * Handle a control message from the host: a reply or an event.
   * @param text - JSON
   */
  private onControl(text: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return;
    }
    if (typeof msg.event === 'string') {
      if (msg.event === 'hello' && typeof msg.port === 'string')
        this.device = msg.port;
      // the next write throws this error
      if (msg.event === 'writeFailed')
        this.writeError = String(msg.error || 'the write failed');
      return;
    }
    const id = typeof msg.id === 'number' ? msg.id : null;
    if (id === null) return;
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    if (msg.ok === false)
      p.rej(new Error(String(msg.error || 'the gateway refused the call')));
    else p.res(msg);
  }

  /**
   * Send one control message and wait for its reply.
   * @param op
   * @param extra - the operation's fields
   * @returns
   */
  private call(
    op: string,
    extra: Record<string, unknown> = {}
  ): Promise<Record<string, unknown>> {
    const conn = this.conn;
    if (!conn || this.gone)
      return Promise.reject(
        new Error(
          `the gateway connection is gone: ${this.gone || 'not dialled'}`
        )
      );
    const id = this.nextId++;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rej(new Error(`the gateway did not answer ${op} in ${REPLY_MS} ms`));
      }, REPLY_MS);
      if (typeof timer === 'object' && 'unref' in timer) timer.unref();
      this.pending.set(id, {
        res: (v) => {
          clearTimeout(timer);
          res(v);
        },
        rej: (e) => {
          clearTimeout(timer);
          rej(e);
        },
      });
      conn.sendText(JSON.stringify({ id, op, ...extra }));
    });
  }

  /**
   * Open the remote device.
   * @param cfg
   */
  async open(cfg: PortConfig): Promise<void> {
    await this.call('open', { config: cfg });
    this.chunks = [];
    this.writeError = null;
    this.opened = true;
  }

  /** Close the remote device. */
  async close(): Promise<void> {
    this.opened = false;
    this.wakeAll();
    this.chunks = [];
    if (!this.gone) await this.call('close');
  }

  /** Close the socket. */
  hangUp(): void {
    this.opened = false;
    this.wakeAll();
    if (this.conn && !this.gone) this.conn.close();
    this.conn = null;
  }

  /** Resolve every waiting read as done. */
  private wakeAll(): void {
    const ws = this.waiters;
    this.waiters = [];
    for (const w of ws) w({ value: undefined, done: true });
  }

  /**
   * Hand received bytes to a waiting read, else queue them.
   * @param chunk
   */
  private push(chunk: Uint8Array): void {
    if (!chunk.length) return;
    const w = this.waiters.shift();
    if (w) {
      w({ value: chunk, done: false });
      return;
    }
    this.chunks.push(chunk);
  }

  get readable(): { getReader(): SerialReader } {
    return {
      getReader: () => ({
        read: () => this.read(),
        cancel: async () => this.cancel(),
        releaseLock: () => {},
      }),
    };
  }

  get writable(): { getWriter(): SerialWriter } {
    return {
      getWriter: () => ({
        write: (bytes: Uint8Array) => this.write(bytes),
        releaseLock: () => {},
      }),
    };
  }

  /**
   * The next chunk, or `done` when the port is closed.
   * @returns
   */
  private read(): Promise<ReadResult> {
    const next = this.chunks.shift();
    if (next) return Promise.resolve({ value: next, done: false });
    if (!this.opened) return Promise.resolve({ value: undefined, done: true });
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  /** Cancel the reader and drop buffered bytes. */
  private cancel(): void {
    this.chunks = [];
    this.wakeAll();
  }

  /**
   * Send bytes; throws a failure the host reported since the last write.
   * @param bytes
   */
  private async write(bytes: Uint8Array): Promise<void> {
    if (!this.opened) throw new Error(`${this.url} is not open`);
    const conn = this.conn;
    if (!conn) throw new Error(`the gateway connection is gone`);
    const failed = this.writeError;
    if (failed) {
      this.writeError = null;
      throw new Error(failed);
    }
    conn.sendBinary(bytes);
  }

  /**
   * Set the remote modem lines; unnamed lines keep their state.
   * @param s
   */
  async setSignals(s: OutputSignals): Promise<void> {
    if (!this.opened) throw new Error(`${this.url} is not open`);
    await this.call('setSignals', { signals: s });
  }

  /**
   * Read the remote modem lines.
   * @returns null when the host cannot say
   */
  async getSignals(): Promise<InputSignals | null> {
    const r = await this.call('getSignals');
    const sig = r.signals as InputSignals | null | undefined;
    return sig || null;
  }

  /**
   * USB ids; a gateway does not forward them.
   * @returns
   */
  getInfo(): { usbVendorId?: number; usbProductId?: number } {
    return {};
  }

  /** No-op; the socket's close stands in for disconnect. */
  addEventListener(): void {}
}
