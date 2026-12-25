/**
 * @file A serial port with the Web Serial API's shape over the optional
 * `serialport` package, so the app's bus runs unchanged in Node.
 */
import { readdirSync } from 'node:fs';
import { CliError } from './args.ts';

/** Port settings. */
export interface PortConfig {
  baudRate: number;
  dataBits: number;
  stopBits: number;
  parity: 'none' | 'even' | 'odd';
  dtr?: boolean;
}

/** Modem lines the bus sets. */
export interface OutputSignals {
  dataTerminalReady?: boolean;
  requestToSend?: boolean;
  break?: boolean;
}

/** Modem lines the bus reads. */
export interface InputSignals {
  dataSetReady: boolean;
  dataCarrierDetect: boolean;
  clearToSend: boolean;
}

/** What a port needs from its binding; tests pass a fake. */
export interface PortBinding {
  write(bytes: Uint8Array): Promise<void>;
  onData(fn: (chunk: Uint8Array) => void): void;
  set(signals: { dtr: boolean; rts: boolean; brk: boolean }): Promise<void>;
  get(): Promise<{ dsr?: boolean; dcd?: boolean; cts?: boolean } | null>;
  close(): Promise<void>;
  /** called when the device closes on its own, as on unplug */
  onGone?(fn: () => void): void;
}

/** Opens a binding on a device path. */
export type BindingOpener = (
  path: string,
  cfg: PortConfig
) => Promise<PortBinding>;

/** What a read resolves with. */
export interface ReadResult {
  value: Uint8Array | undefined;
  done: boolean;
}

/** One candidate device. */
export interface PortInfo {
  path: string;
  detail: string;
}

/** How often a waiting read kicks the driver, ms. */
const RX_KICK_MS = 4;

/** Device names a K+DCAN cable shows up under. */
export const PORT_PATTERNS: RegExp[] = [
  /^cu\.usbserial/i,
  /^cu\.SLAB/i,
  /^cu\.wchusbserial/i,
  /^ttyUSB/i,
  /^ttyACM/i,
];

/** A serial port with the Web Serial API's surface, over a PortBinding. */
export class NodeSerialPort {
  readonly path: string;
  private readonly opener: BindingOpener;
  private binding: PortBinding | null = null;
  /** received chunks not yet read */
  private chunks: Uint8Array[] = [];
  /** reads waiting for bytes, oldest first */
  private waiters: ((r: ReadResult) => void)[] = [];
  /** the receive kick timer */
  private kick: ReturnType<typeof setInterval> | null = null;
  /** a kick in flight */
  private kicking = false;
  /** the lines as last set */
  private lines = { dtr: false, rts: false, brk: false };
  /** called once each when the device is unplugged */
  private goneListeners: (() => void)[] = [];
  /** USB vendor and product ids */
  readonly info: { usbVendorId?: number; usbProductId?: number };

  /**
   * @param path
   * @param opener
   * @param info - USB ids, when known
   */
  constructor(
    path: string,
    opener: BindingOpener,
    info: { usbVendorId?: number; usbProductId?: number } = {}
  ) {
    this.path = path;
    this.opener = opener;
    this.info = info;
  }

  /** Is a binding open. */
  get connected(): boolean {
    return !!this.binding;
  }

  /**
   * Open the device.
   * @param cfg
   */
  async open(cfg: PortConfig): Promise<void> {
    if (this.binding) throw new Error(`${this.path} is already open`);
    const b = await this.opener(this.path, cfg);
    this.binding = b;
    this.chunks = [];
    b.onData((chunk) => this.push(chunk));
    b.onGone?.(() => this.gone(b));
  }

  /**
   * The device closed on its own: end the reads and tell the listeners.
   * @param b - the binding that closed
   */
  private gone(b: PortBinding): void {
    if (this.binding !== b) return;
    this.binding = null;
    this.stopKick();
    this.wakeAll();
    this.chunks = [];
    const fns = this.goneListeners;
    this.goneListeners = [];
    for (const fn of fns) fn();
  }

  /** Close the device; waiting reads resolve as done. */
  async close(): Promise<void> {
    const b = this.binding;
    this.binding = null;
    this.stopKick();
    this.wakeAll();
    this.chunks = [];
    if (b) await b.close();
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
    if (!this.binding) return Promise.resolve({ value: undefined, done: true });
    // queue reads so an abandoned read never takes later bytes
    return new Promise((resolve) => {
      this.waiters.push(resolve);
      this.startKick();
    });
  }

  /** Poll the modem lines while a read waits: the macOS FTDI driver does not wake readers otherwise. */
  private startKick(): void {
    if (this.kick) return;
    const tick = (): void => {
      const b = this.binding;
      if (!b || !this.waiters.length) {
        this.stopKick();
        return;
      }
      if (this.kicking) return;
      this.kicking = true;
      b.get()
        .catch(() => null)
        .then(() => {
          this.kicking = false;
        });
    };
    this.kick = setInterval(tick, RX_KICK_MS);
    if (typeof this.kick === 'object' && 'unref' in this.kick)
      this.kick.unref();
  }

  /** Stop the receive kick. */
  private stopKick(): void {
    if (!this.kick) return;
    clearInterval(this.kick);
    this.kick = null;
  }

  /** Cancel the reader and drop buffered bytes. */
  private cancel(): void {
    this.chunks = [];
    this.wakeAll();
  }

  /**
   * Write bytes; resolves when the OS has them, since the bus times the DTR hold itself.
   * @param bytes
   */
  private async write(bytes: Uint8Array): Promise<void> {
    if (!this.binding) throw new Error(`${this.path} is not open`);
    await this.binding.write(bytes);
  }

  /**
   * Set the modem lines; unnamed lines keep their state.
   * @param s
   */
  async setSignals(s: OutputSignals): Promise<void> {
    if (!this.binding) throw new Error(`${this.path} is not open`);
    if (s.dataTerminalReady !== undefined)
      this.lines.dtr = !!s.dataTerminalReady;
    if (s.requestToSend !== undefined) this.lines.rts = !!s.requestToSend;
    if (s.break !== undefined) this.lines.brk = !!s.break;
    await this.binding.set({ ...this.lines });
  }

  /**
   * Read the modem lines (ignition arrives on DSR or DCD).
   * @returns null when the binding cannot say
   */
  async getSignals(): Promise<InputSignals | null> {
    if (!this.binding) return null;
    const st = await this.binding.get();
    if (!st) return null;
    return {
      dataSetReady: !!st.dsr,
      dataCarrierDetect: !!st.dcd,
      clearToSend: !!st.cts,
    };
  }

  /**
   * The USB ids.
   * @returns
   */
  getInfo(): { usbVendorId?: number; usbProductId?: number } {
    return this.info;
  }

  /**
   * Call `fn` once when the device is unplugged.
   * @param type - only 'disconnect' is watched
   * @param fn
   */
  addEventListener(type: string, fn: () => void): void {
    if (type === 'disconnect') this.goneListeners.push(fn);
  }
}

/** The reader the bus takes from `readable`. */
export interface SerialReader {
  read(): Promise<ReadResult>;
  cancel(): Promise<void>;
  releaseLock(): void;
}

/** The writer the bus takes from `writable`. */
export interface SerialWriter {
  write(bytes: Uint8Array): Promise<void>;
  releaseLock(): void;
}

/** The subset of `serialport`'s module the CLI uses. */
interface SerialportModule {
  SerialPort: {
    new (opts: Record<string, unknown>): SerialportHandle;
    list(): Promise<
      {
        path: string;
        manufacturer?: string;
        vendorId?: string;
        productId?: string;
        serialNumber?: string;
      }[]
    >;
  };
}

/** The subset of a `serialport` port the binding drives. */
interface SerialportHandle {
  readonly isOpen: boolean;
  open(cb: (e: Error | null) => void): void;
  close(cb: (e: Error | null) => void): void;
  write(data: Buffer, cb: (e: Error | null | undefined) => void): boolean;
  on(event: 'data', fn: (chunk: Buffer) => void): void;
  on(event: 'error', fn: (e: Error) => void): void;
  on(event: 'close', fn: (e: Error | null) => void): void;
  set(
    opts: Record<string, boolean>,
    cb: (e: Error | null | undefined) => void
  ): void;
  get(
    cb: (
      e: Error | null | undefined,
      st?: { cts: boolean; dsr: boolean; dcd: boolean }
    ) => void
  ): void;
}

let serialportModule: SerialportModule | null = null;

/**
 * Load `serialport`, with an install hint when it is missing.
 * @returns
 */
export async function loadSerialport(): Promise<SerialportModule> {
  if (serialportModule) return serialportModule;
  try {
    serialportModule =
      (await import('serialport')) as unknown as SerialportModule;
  } catch {
    throw new CliError(
      'the serialport package is not installed; run: npm i -g serialport ' +
        '(or reinstall bmweb-cli with its optional dependencies)'
    );
  }
  return serialportModule;
}

/**
 * Open a `serialport` binding with DTR and RTS low; Linux gets low latency mode.
 * @param path
 * @param cfg
 * @param module - the serialport package (tests)
 * @returns
 */
export async function openSerialportBinding(
  path: string,
  cfg: PortConfig,
  module?: SerialportModule
): Promise<PortBinding> {
  const mod = module || (await loadSerialport());
  const port = new mod.SerialPort({
    path,
    baudRate: cfg.baudRate,
    dataBits: cfg.dataBits,
    stopBits: cfg.stopBits,
    parity: cfg.parity,
    autoOpen: false,
    // keep the lines where we leave them across close/open
    hupcl: false,
  });
  // failures reach the callers through their callbacks
  port.on('error', () => {});
  await new Promise<void>((res, rej) =>
    port.open((e) =>
      e ? rej(new CliError(`cannot open ${path}: ${e.message}`)) : res()
    )
  );
  const call = (
    fn: (cb: (e: Error | null | undefined) => void) => void
  ): Promise<void> =>
    new Promise((res, rej) => fn((e) => (e ? rej(e) : res())));
  const binding: PortBinding = {
    write: async (bytes) => {
      // on a closed port the package waits for an open instead of failing
      if (!port.isOpen) throw new Error(`${path} is not open`);
      await call((cb) => port.write(Buffer.from(bytes), cb));
    },
    onData: (fn) => port.on('data', (b) => fn(new Uint8Array(b))),
    set: (s) =>
      call((cb) =>
        port.set(
          {
            dtr: s.dtr,
            rts: s.rts,
            brk: s.brk,
            cts: false,
            dsr: false,
            ...(process.platform === 'linux' ? { lowLatency: true } : {}),
          },
          cb
        )
      ),
    get: () =>
      new Promise((res) => port.get((e, st) => res(e || !st ? null : st))),
    close: () => new Promise((res) => port.close(() => res())),
    // a close we did not ask for carries an error
    onGone: (fn) => port.on('close', (e) => e && fn()),
  };
  try {
    await binding.set({ dtr: false, rts: false, brk: false });
  } catch (e) {
    await binding.close();
    throw e;
  }
  return binding;
}

/**
 * Candidate ports on this machine, with vendor detail when `serialport` is installed.
 * @param devDir
 * @param module - the serialport package (tests)
 * @returns sorted by path
 */
export async function listPorts(
  devDir = '/dev',
  module?: SerialportModule
): Promise<PortInfo[]> {
  const found = new Map<string, string>();
  try {
    for (const name of readdirSync(devDir))
      if (PORT_PATTERNS.some((re) => re.test(name)))
        found.set(`${devDir}/${name}`, '');
  } catch {
    /* no device directory */
  }
  try {
    const mod = module || (await loadSerialport());
    for (const p of await mod.SerialPort.list()) {
      // macOS lists the dial-in name; the call-out one is what we open
      const path = p.path.replace(/^\/dev\/tty\./, '/dev/cu.');
      const base = path.split('/').pop() || path;
      if (!PORT_PATTERNS.some((re) => re.test(base))) continue;
      const detail = [
        p.manufacturer,
        p.vendorId && p.productId ? `${p.vendorId}:${p.productId}` : '',
        p.serialNumber ? `sn ${p.serialNumber}` : '',
      ]
        .filter(Boolean)
        .join('  ');
      found.set(path, detail);
    }
  } catch {
    /* serialport is optional */
  }
  return [...found.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([path, detail]) => ({ path, detail }));
}

/**
 * The port named, else the single candidate; otherwise an error listing them.
 * @param wanted - the --port value
 * @param candidates
 * @returns the device path
 */
export function choosePort(
  wanted: string | undefined,
  candidates: PortInfo[]
): string {
  if (wanted) return wanted;
  if (candidates.length === 1) return (candidates[0] as PortInfo).path;
  if (!candidates.length)
    throw new CliError(
      'no K+DCAN cable found (looked for cu.usbserial*, cu.SLAB*, cu.wchusbserial*, ttyUSB*, ttyACM*); pass --port <device>'
    );
  throw new CliError(
    `several ports found; pass --port: ${candidates.map((c) => c.path).join(', ')}`
  );
}
