/**
 * @file A minimal WebSocket (RFC 6455) server and client over `node:net`,
 * since the package has no runtime dependencies. No compression, extensions
 * or subprotocols.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createServer, connect, type Server, type Socket } from 'node:net';

/** The GUID RFC 6455 appends to the client key before the SHA-1. */
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/** Frame opcodes. */
const OP_CONT = 0x0;
const OP_TEXT = 0x1;
const OP_BINARY = 0x2;
const OP_CLOSE = 0x8;
const OP_PING = 0x9;
const OP_PONG = 0xa;

/** How long a connect waits for the handshake answer, ms. */
const HANDSHAKE_MS = 10000;

/** How long a stopping server waits for its sockets to end, ms. */
const STOP_MS = 500;

/** Largest message either end will assemble, in bytes. */
const MAX_MESSAGE = 1 << 20;

export const CLOSE_NORMAL = 1000;

/** Close code for a policy refusal (a second client on the gateway). */
export const CLOSE_POLICY = 1008;

/** Callbacks for a connection's messages, close and errors. */
export interface WsHandlers {
  onText?(text: string): void;
  onBinary?(bytes: Uint8Array): void;
  /** the connection ended */
  onClose?(code: number, reason: string): void;
  /** the connection failed; onClose follows */
  onError?(err: Error): void;
}

/** One WebSocket connection, client or server end. */
export class WsConnection {
  private readonly socket: Socket;
  private readonly masked: boolean;
  private handlers: WsHandlers = {};
  /** bytes received and not yet parsed into a frame */
  private buf: Buffer = Buffer.alloc(0);
  /** opcode of the fragmented message being assembled */
  private fragOp = 0;
  private frags: Buffer[] = [];
  private fragLen = 0;
  /** a close frame has been sent */
  private closing = false;
  /** onClose has fired */
  private closed = false;
  /** the peer broke the protocol; nothing more is read */
  private broken = false;

  /**
   * @param socket - the open TCP socket, past the handshake
   * @param masked - true on the client end
   */
  constructor(socket: Socket, masked: boolean) {
    this.socket = socket;
    this.masked = masked;
    // no Nagle delay; the app's timeouts count from the request
    socket.setNoDelay(true);
    socket.on('data', (d) => this.feed(d));
    socket.on('error', (e) => {
      this.handlers.onError?.(e);
      this.finish(1006, e.message);
    });
    socket.on('close', () => this.finish(1006, 'socket closed'));
  }

  /**
   * Set the handlers, once, right after construction.
   * @param h - the handlers
   */
  on(h: WsHandlers): void {
    this.handlers = h;
  }

  /**
   * Send a text frame.
   * @param text
   */
  sendText(text: string): void {
    this.send(OP_TEXT, Buffer.from(text, 'utf8'));
  }

  /**
   * Send a binary frame.
   * @param bytes - the payload
   */
  sendBinary(bytes: Uint8Array): void {
    this.send(OP_BINARY, Buffer.from(bytes));
  }

  /**
   * Send a close frame and end the socket.
   * @param code - the close code
   * @param reason - cut to 123 bytes
   */
  close(code = CLOSE_NORMAL, reason = ''): void {
    if (this.closing) return;
    this.closing = true;
    const r = Buffer.from(reason, 'utf8').subarray(0, 123);
    const body = Buffer.alloc(2 + r.length);
    body.writeUInt16BE(code, 0);
    r.copy(body, 2);
    try {
      this.send(OP_CLOSE, body);
    } catch {
      /* socket already gone */
    }
    this.socket.end();
  }

  /** Drop the socket without a close frame (a handshake refusal). */
  destroy(): void {
    this.closing = true;
    this.socket.destroy();
  }

  /**
   * Frame a payload and write it.
   * @param op
   * @param payload
   */
  private send(op: number, payload: Buffer): void {
    if (this.socket.destroyed || this.socket.writableEnded) return;
    this.socket.write(encodeFrame(op, payload, this.masked));
  }

  /**
   * Parse every whole frame received so far.
   * @param chunk
   */
  private feed(chunk: Buffer): void {
    if (this.broken) return;
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    for (;;) {
      const frame = decodeFrame(this.buf, !this.masked);
      if (frame === null) return; // not a whole frame yet
      if (frame instanceof Error) {
        this.fail(frame.message);
        return;
      }
      this.buf = this.buf.subarray(frame.size);
      this.handle(frame.fin, frame.op, frame.payload);
      if (this.closed || this.broken) return;
    }
  }

  /**
   * Answer a control frame or assemble a data frame.
   * @param fin - last frame of the message
   * @param op
   * @param payload
   */
  private handle(fin: boolean, op: number, payload: Buffer): void {
    if (op === OP_PING) {
      this.send(OP_PONG, payload);
      return;
    }
    if (op === OP_PONG) return;
    if (op === OP_CLOSE) {
      const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
      const reason = payload.length > 2 ? payload.subarray(2).toString() : '';
      if (!this.closing) this.close(code === 1005 ? CLOSE_NORMAL : code, '');
      this.finish(code, reason);
      return;
    }
    // this end has said it is closing
    if (this.closing) return;
    if (op === OP_TEXT || op === OP_BINARY) {
      if (this.frags.length) {
        this.fail('a new message started before the last one finished');
        return;
      }
      this.fragOp = op;
    } else if (op !== OP_CONT) {
      this.fail(`unknown opcode 0x${op.toString(16)}`);
      return;
    } else if (!this.fragOp) {
      this.fail('a continuation frame with nothing to continue');
      return;
    }
    this.fragLen += payload.length;
    if (this.fragLen > MAX_MESSAGE) {
      this.fail(`message longer than ${MAX_MESSAGE} bytes`);
      return;
    }
    this.frags.push(payload);
    if (!fin) return;
    const body =
      this.frags.length === 1 ? this.frags[0]! : Buffer.concat(this.frags);
    const wasText = this.fragOp === OP_TEXT;
    this.frags = [];
    this.fragLen = 0;
    this.fragOp = 0;
    if (wasText) this.handlers.onText?.(body.toString('utf8'));
    else this.handlers.onBinary?.(new Uint8Array(body));
  }

  /**
   * Report a protocol violation and close with 1002.
   * @param why
   */
  private fail(why: string): void {
    this.broken = true;
    this.handlers.onError?.(new Error(why));
    this.close(1002, why);
  }

  /**
   * Fire onClose once.
   * @param code
   * @param reason
   */
  private finish(code: number, reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.handlers.onClose?.(code, reason);
  }
}

/** A decoded frame. */
interface Frame {
  fin: boolean;
  op: number;
  payload: Buffer;
  /** bytes the frame took in the buffer */
  size: number;
}

/**
 * Frame a payload.
 * @param op
 * @param payload
 * @param mask - mask the payload (client to server)
 * @returns the frame
 */
export function encodeFrame(
  op: number,
  payload: Buffer,
  mask: boolean
): Buffer {
  const len = payload.length;
  const head = len < 126 ? 2 : len < 0x10000 ? 4 : 10;
  const out = Buffer.alloc(head + (mask ? 4 : 0) + len);
  out[0] = 0x80 | op; // FIN: never fragments
  if (len < 126) out[1] = len;
  else if (len < 0x10000) {
    out[1] = 126;
    out.writeUInt16BE(len, 2);
  } else {
    out[1] = 127;
    // high 32 bits are zero under MAX_MESSAGE
    out.writeUInt32BE(0, 2);
    out.writeUInt32BE(len, 6);
  }
  if (!mask) {
    payload.copy(out, head);
    return out;
  }
  out[1] = out[1]! | 0x80;
  const key = randomBytes(4);
  key.copy(out, head);
  for (let i = 0; i < len; i++) out[head + 4 + i] = payload[i]! ^ key[i & 3]!;
  return out;
}

/**
 * Read one frame off the front of a buffer.
 * @param buf
 * @param wantMask - the peer must mask (server side)
 * @returns the frame, null if incomplete, or an Error on a protocol violation
 */
export function decodeFrame(
  buf: Buffer,
  wantMask: boolean
): Frame | null | Error {
  if (buf.length < 2) return null;
  const b0 = buf[0]!;
  const b1 = buf[1]!;
  if (b0 & 0x70) return new Error('reserved frame bits are set');
  const fin = !!(b0 & 0x80);
  const op = b0 & 0x0f;
  const masked = !!(b1 & 0x80);
  if (masked !== wantMask)
    return new Error(
      wantMask ? 'a client frame was not masked' : 'a server frame was masked'
    );
  let len = b1 & 0x7f;
  let at = 2;
  if (len === 126) {
    if (buf.length < at + 2) return null;
    len = buf.readUInt16BE(at);
    at += 2;
  } else if (len === 127) {
    if (buf.length < at + 8) return null;
    const hi = buf.readUInt32BE(at);
    len = buf.readUInt32BE(at + 4);
    at += 8;
    if (hi) return new Error('frame longer than this end will read');
  }
  if (len > MAX_MESSAGE)
    return new Error(`frame longer than ${MAX_MESSAGE} bytes`);
  // control frames: unfragmented, at most 125 bytes
  if (op >= 0x8 && (!fin || len > 125))
    return new Error('a malformed control frame');
  let key: Buffer | null = null;
  if (masked) {
    if (buf.length < at + 4) return null;
    key = buf.subarray(at, at + 4);
    at += 4;
  }
  if (buf.length < at + len) return null;
  const payload = Buffer.from(buf.subarray(at, at + len));
  if (key) for (let i = 0; i < len; i++) payload[i] = payload[i]! ^ key[i & 3]!;
  return { fin, op, payload, size: at + len };
}

/**
 * The Sec-WebSocket-Accept value for a client key.
 * @param key - the client's Sec-WebSocket-Key header
 * @returns the base64 accept value
 */
export function acceptKey(key: string): string {
  return createHash('sha1')
    .update(key + WS_GUID)
    .digest('base64');
}

/** An accepted connection and the peer's address. */
export interface WsClient {
  conn: WsConnection;
  from: string;
}

/** A listening WebSocket server. */
export interface WsServer {
  /** the port actually bound */
  port: number;
  host: string;
  /** stop listening and drop every connection */
  close(): Promise<void>;
  raw: Server;
}

/**
 * Listen for WebSocket connections; anything else gets a 400.
 * @param host - the interface to bind
 * @param port - 0 for one the OS picks
 * @param onClient - called once per accepted connection
 * @returns the server
 */
export async function listenWs(
  host: string,
  port: number,
  onClient: (client: WsClient) => void
): Promise<WsServer> {
  const conns = new Set<WsConnection>();
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.setNoDelay(true);
    // a peer that dropped off the network is noticed and let go
    socket.setKeepAlive(true, 10000);
    let head = Buffer.alloc(0);
    /**
     * Collect the request head, then upgrade or refuse.
     * @param chunk
     */
    const onData = (chunk: Buffer): void => {
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf('\r\n\r\n');
      if (end < 0) {
        if (head.length > 8192) socket.destroy();
        return;
      }
      socket.off('data', onData);
      const req = head.subarray(0, end).toString('utf8');
      const rest = head.subarray(end + 4);
      const key = /\r\nsec-websocket-key:[ \t]*(\S+)/i.exec(req)?.[1];
      const upgrade = /\r\nupgrade:[ \t]*websocket/i.test(req);
      if (!key || !upgrade || !/^GET /i.test(req)) {
        const body = 'this port serves a WebSocket gateway, not HTTP\n';
        socket.end(
          'HTTP/1.1 400 Bad Request\r\nConnection: close\r\n' +
            `Content-Length: ${body.length}\r\n\r\n${body}`
        );
        return;
      }
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`
      );
      const conn = new WsConnection(socket, false);
      conns.add(conn);
      socket.on('close', () => conns.delete(conn));
      onClient({
        conn,
        from: `${socket.remoteAddress || '?'}:${socket.remotePort || 0}`,
      });
      // replay frames that came with the handshake once handlers are set
      if (rest.length) setImmediate(() => socket.emit('data', rest));
    };
    socket.on('data', onData);
    socket.on('error', () => socket.destroy());
  });
  await new Promise<void>((res, rej) => {
    server.once('error', rej);
    server.listen(port, host, () => {
      server.off('error', rej);
      res();
    });
  });
  const addr = server.address();
  return {
    port: typeof addr === 'object' && addr ? addr.port : port,
    host,
    raw: server,
    close: async () => {
      for (const c of conns) c.close(CLOSE_NORMAL, 'the gateway is stopping');
      const late = setTimeout(() => {
        for (const s of sockets) s.destroy();
      }, STOP_MS);
      await new Promise<void>((res) => server.close(() => res()));
      clearTimeout(late);
    },
  };
}

/**
 * Open a WebSocket connection to a ws:// URL.
 * @param url
 * @param timeoutMs - how long to wait for the handshake answer
 * @returns the connection, after the handshake
 */
export async function connectWs(
  url: string,
  timeoutMs = HANDSHAKE_MS
): Promise<WsConnection> {
  const u = new URL(url);
  if (u.protocol !== 'ws:')
    throw new Error(
      `${url}: only ws:// is supported here (wss:// needs a TLS front end)`
    );
  const port = Number(u.port || 80);
  const key = randomBytes(16).toString('base64');
  // connect() takes an IPv6 address without its brackets
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const socket = connect({ host, port });
  socket.setNoDelay(true);
  return new Promise<WsConnection>((res, rej) => {
    /**
     * Fail the connect attempt.
     * @param e
     */
    const fail = (e: Error): void => {
      clearTimeout(timer);
      socket.destroy();
      rej(e);
    };
    const shut = (): void =>
      fail(new Error(`${url}: the connection closed before the handshake`));
    const timer = setTimeout(
      () => fail(new Error(`${url}: no handshake answer in ${timeoutMs} ms`)),
      timeoutMs
    );
    socket.once('error', fail);
    socket.once('close', shut);
    socket.once('connect', () => {
      socket.write(
        `GET ${u.pathname || '/'}${u.search} HTTP/1.1\r\n` +
          `Host: ${u.host}\r\n` +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          `Sec-WebSocket-Key: ${key}\r\n` +
          'Sec-WebSocket-Version: 13\r\n\r\n'
      );
      let head = Buffer.alloc(0);
      /**
       * Check the handshake answer, then wrap the socket.
       * @param chunk
       */
      const onData = (chunk: Buffer): void => {
        head = Buffer.concat([head, chunk]);
        const end = head.indexOf('\r\n\r\n');
        if (end < 0) {
          if (head.length > 8192)
            fail(new Error(`${url}: no handshake answer`));
          return;
        }
        socket.off('data', onData);
        const res101 = head.subarray(0, end).toString('utf8');
        if (!/^HTTP\/1\.1 101/i.test(res101)) {
          fail(
            new Error(
              `${url}: the server refused the WebSocket upgrade (${res101.split('\r\n')[0]})`
            )
          );
          return;
        }
        const accept = /\r\nsec-websocket-accept:[ \t]*(\S+)/i.exec(
          res101
        )?.[1];
        if (accept !== acceptKey(key)) {
          fail(new Error(`${url}: the handshake answer did not match the key`));
          return;
        }
        clearTimeout(timer);
        socket.off('error', fail);
        socket.off('close', shut);
        const rest = head.subarray(end + 4);
        const conn = new WsConnection(socket, true);
        // replay a tick later, once the caller has set handlers
        if (rest.length) setImmediate(() => socket.emit('data', rest));
        res(conn);
      };
      socket.on('data', onData);
    });
  });
}
