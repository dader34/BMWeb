/**
 * @file `gateway`: serves the local serial port over a WebSocket so another
 * machine can drive the cable. JSON text frames carry control calls and
 * events; binary frames carry wire bytes. Writes get no reply.
 *
 * - It gates nothing: bind 127.0.0.1 unless a LAN is meant; anyone who
 *   reaches the port can drive the car.
 */
import { CliError } from './args.ts';
import {
  choosePort,
  listPorts,
  NodeSerialPort,
  openSerialportBinding,
  type BindingOpener,
  type PortConfig,
  type PortInfo,
} from './serial.ts';
import {
  CLOSE_NORMAL,
  CLOSE_POLICY,
  listenWs,
  type WsConnection,
  type WsServer,
} from './ws.ts';

/** Default listen address: this machine only. */
export const DEFAULT_LISTEN = '127.0.0.1:6801';

interface Request {
  id?: number;
  op?: string;
  config?: PortConfig;
  signals?: Record<string, boolean>;
}

export interface GatewayOptions {
  /** the device path; the single candidate when absent */
  port?: string;
  /** host:port to listen on */
  listen?: string;
  /** how a binding is opened (tests pass a fake) */
  opener?: BindingOpener;
  /** port candidates (tests) */
  ports?: PortInfo[];
  /** log sink, stdout by default */
  log?: (line: string) => void;
}

/** A running gateway. */
export interface RunningGateway {
  port: number;
  host: string;
  /** the serial device it serves */
  device: string;
  /** stop listening, drop the client, close the cable */
  stop(): Promise<void>;
}

/**
 * Split a --listen value (host:port, port or host).
 * @param listen
 * @returns
 */
export function parseListen(listen: string): { host: string; port: number } {
  const [dh, dp] = DEFAULT_LISTEN.split(':') as [string, string];
  const text = String(listen || '').trim();
  if (!text) return { host: dh, port: Number(dp) };
  if (/^\d+$/.test(text)) return { host: dh, port: Number(text) };
  // an IPv6 address alone, bare or in brackets
  if (/^\[[^\]]*\]$/.test(text) || /^[^[]*:[^:]*:/.test(text))
    return { host: text.replace(/^\[|\]$/g, ''), port: Number(dp) };
  const at = text.lastIndexOf(':');
  if (at < 0) return { host: text, port: Number(dp) };
  const host = text.slice(0, at) || dh;
  const port = Number(text.slice(at + 1));
  // 0 means any free port
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new CliError(`--listen ${listen}: not a port number`);
  // strip IPv6 brackets for bind()
  return { host: host.replace(/^\[|\]$/g, ''), port };
}

/**
 * Serve one local serial port over a WebSocket; the port opens only on the client's `open`.
 * @param opts
 * @returns
 */
export async function startGateway(
  opts: GatewayOptions = {}
): Promise<RunningGateway> {
  const log = opts.log || ((l: string) => process.stdout.write(`${l}\n`));
  const candidates = opts.ports || (await listPorts());
  const device = choosePort(opts.port, candidates);
  const opener = opts.opener || openSerialportBinding;
  const { host, port } = parseListen(opts.listen || DEFAULT_LISTEN);

  /** the one client allowed at a time */
  let client: WsConnection | null = null;
  /** One port object per session: keep it across reopens so DTR is not dropped. */
  let serial: NodeSerialPort | null = null;
  let portOpen = false;
  /** the client that opened the port */
  let owner: WsConnection | null = null;
  /** open count, so an old pump can retire */
  let opens = 0;
  /** whether the read pump runs */
  let pumping = false;

  /** cable operations run one at a time, across clients */
  let queue: Promise<void> = Promise.resolve();
  const inTurn = (fn: () => Promise<void>): Promise<void> => {
    queue = queue.then(fn).catch(() => {});
    return queue;
  };

  /**
   * Close the cable and stop the pump.
   * @param forget - also discard the port object
   * @returns
   */
  const dropCable = async (forget = false): Promise<void> => {
    const s = serial;
    const wasOpen = portOpen;
    portOpen = false;
    pumping = false;
    if (forget) serial = null;
    if (!s || !wasOpen) return;
    try {
      await s.close();
    } catch {
      /* closing anyway */
    }
  };

  /**
   * Forward every chunk read from the port to the client as it arrives.
   * @param s - the open port
   * @param conn
   */
  const pump = async (
    s: NodeSerialPort,
    conn: WsConnection,
    generation: number
  ): Promise<void> => {
    const reader = s.readable.getReader();
    pumping = true;
    // stop on reopen so stale bytes are never delivered
    while (pumping && opens === generation) {
      let r: { value?: Uint8Array; done: boolean };
      try {
        r = await reader.read();
      } catch {
        return;
      }
      if (r.done) return;
      if (r.value && r.value.length && client === conn && opens === generation)
        conn.sendBinary(r.value);
    }
  };

  /**
   * Answer one control message.
   * @param conn
   * @param req
   */
  const handle = async (conn: WsConnection, req: Request): Promise<void> => {
    const id = req.id;
    /**
     * Reply, when the request has an id.
     * @param body
     */
    const reply = (body: Record<string, unknown>): void => {
      if (id === undefined) return;
      conn.sendText(JSON.stringify({ id, ...body }));
    };
    try {
      if (req.op === 'open') {
        await dropCable();
        const s = serial || new NodeSerialPort(device, opener);
        serial = s;
        await s.open(req.config as PortConfig);
        portOpen = true;
        owner = conn;
        const generation = ++opens;
        reply({ ok: true });
        void pump(s, conn, generation);
        return;
      }
      if (req.op === 'close') {
        await dropCable();
        reply({ ok: true });
        return;
      }
      if (req.op === 'setSignals') {
        if (!serial || !portOpen) throw new Error(`${device} is not open`);
        await serial.setSignals(req.signals || {});
        reply({ ok: true });
        return;
      }
      if (req.op === 'getSignals') {
        if (!serial || !portOpen) {
          // the bus polls KL15 even when closed
          reply({ ok: true, signals: null });
          return;
        }
        reply({ ok: true, signals: await serial.getSignals() });
        return;
      }
      throw new Error(`unknown op ${String(req.op)}`);
    } catch (e) {
      reply({ ok: false, error: (e as Error).message || String(e) });
    }
  };

  const server: WsServer = await listenWs(host, port, (c) => {
    if (client) {
      log(`  refused ${c.from}: a client is already driving the cable`);
      c.conn.on({});
      c.conn.close(CLOSE_POLICY, 'this gateway already has a client');
      return;
    }
    client = c.conn;
    log(`  client ${c.from} connected`);
    c.conn.on({
      onText: (text) => {
        let req: Request | null;
        try {
          req = JSON.parse(text) as Request | null;
        } catch {
          c.conn.sendText(JSON.stringify({ ok: false, error: 'not JSON' }));
          return;
        }
        if (!req || typeof req !== 'object') {
          c.conn.sendText(
            JSON.stringify({ ok: false, error: 'not a request' })
          );
          return;
        }
        const request = req;
        // a client that has gone gets nothing more done
        void inTurn(async () => {
          if (client === c.conn) await handle(c.conn, request);
        });
      },
      onBinary: (bytes) => {
        // no reply, so DTR is not held longer; failures come back as writeFailed
        const s = serial;
        if (!s || !portOpen || owner !== c.conn) {
          log(`  write of ${bytes.length} bytes with no port open, dropped`);
          c.conn.sendText(
            JSON.stringify({
              event: 'writeFailed',
              error: `${device} is not open`,
            })
          );
          return;
        }
        const w = s.writable.getWriter();
        w.write(bytes).catch((e: Error) => {
          const why = e.message || String(e);
          log(`  write failed: ${why}`);
          if (client === c.conn)
            c.conn.sendText(
              JSON.stringify({ event: 'writeFailed', error: why })
            );
        });
      },
      onClose: () => {
        if (client !== c.conn) return;
        client = null;
        log(`  client ${c.from} disconnected, cable closed`);
        // the next client starts with fresh modem lines
        void inTurn(() => dropCable(true));
      },
    });
    c.conn.sendText(
      JSON.stringify({ event: 'hello', port: device, gateway: 'bmweb' })
    );
  });

  const shown = host.includes(':') ? `[${host}]` : host;
  log(`gateway: ${device} served at ws://${shown}:${server.port}`);
  log(
    '  this is a byte pipe with no gate of its own: anyone who can reach ' +
      'this port can drive the car.'
  );
  log(
    host === '127.0.0.1' || host === 'localhost' || host === '::1'
      ? '  listening on this machine only (--listen 0.0.0.0:PORT serves the LAN)'
      : '  listening beyond this machine; the port is open to whoever can route to it'
  );
  log('  one client at a time; the cable is closed when the client goes.');

  return {
    port: server.port,
    host,
    device,
    stop: async () => {
      client = null;
      await inTurn(() => dropCable(true));
      await server.close();
    },
  };
}

/**
 * `gateway`: serve the cable until Ctrl+C.
 * @param opts
 * @returns
 */
export async function gatewayCommand(
  opts: GatewayOptions = {}
): Promise<string[]> {
  const g = await startGateway(opts);
  await new Promise<void>((res) => {
    /** On Ctrl+C, close the cable and the socket. */
    const bye = (): void => {
      process.off('SIGINT', bye);
      process.off('SIGTERM', bye);
      process.stdout.write('\ngateway: stopping, the cable is closed\n');
      g.stop().then(res, res);
    };
    process.on('SIGINT', bye);
    process.on('SIGTERM', bye);
  });
  return [];
}
