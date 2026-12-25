/**
 * @file Loads the app's browser scripts into one node:vm context, in load
 * order; the merged `module.exports` is the API. The host globals they need
 * are supplied below.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { format, inspect } from 'node:util';
import { createContext, runInContext } from 'node:vm';
import RUNTIME_FILES from './runtime-files.json' with { type: 'json' };
import { siteFetch } from './site.ts';

/** The copied renderer files. */
export const RUNTIME_DIR = fileURLToPath(
  new URL('../runtime/', import.meta.url)
);

/** One token of a decoded proc. */
export interface IpoToken {
  op: string;
  n?: number;
  t?: string;
  v?: unknown;
  name?: string;
  kind?: number;
  nr?: number;
  label?: string;
  keys?: string;
  to?: number;
  at?: number;
  sc?: number;
}

/** A decoded or compiled script. */
export interface IpoExec {
  ecu: string;
  procs: Record<string, IpoToken[]>;
  byid: Record<string, string>;
  coding?: boolean;
  includes?: string[];
  imports?: Record<string, string>;
  unknown?: number;
  bytes?: number;
}

/** A menu key, from ipoMenuItems. */
export interface IpoMenuItem {
  nr: number;
  label: string;
  shift: boolean;
  hidden: boolean;
  start: number;
  end: number;
  legendLabel?: string;
}

/** What ipofCompileSource returns. */
export interface IpoCompileResult {
  ok: boolean;
  exec: IpoExec | null;
  errors: { line: number; text?: string; message?: string }[];
  includes: string[];
  missing: string[];
}

/** One module of the search index. */
export interface SearchModule {
  sgbd: string;
  label: string;
  code: string;
  chassis: string[];
  vehicle?: number;
}

/** One key or screen of the search index. */
export interface SearchEntry {
  t: 'k' | 's';
  i: number;
  m?: string;
  n?: number;
  l?: string;
  e?: string;
  s?: string;
  ti?: string;
  tie?: string;
  j?: string[];
  k?: string[];
  c?: string;
  ce?: string;
  w?: number;
  a?: string;
}

/** The search index. */
export interface SearchIndex {
  v: number;
  modules: SearchModule[];
  entries: SearchEntry[];
}

/** One result row. */
export interface SearchHit {
  entry: SearchEntry;
  module: SearchModule;
  score: number;
  label: string;
  sub: string;
  jobs: string[];
}

/** A finished search, grouped by chassis then module. */
export interface SearchResult {
  groups: {
    chassis: string;
    modules: { module: SearchModule; hits: SearchHit[] }[];
    total: number;
  }[];
  total: number;
  shown: number;
}

/** One stored fault (the fields the CLI reads). */
export interface FaultCode {
  F_HEX_CODE?: string | number[];
  F_ORT_NR?: string | number;
  F_ORT_TEXT?: string;
  F_HFK?: string | number;
  F_LZ?: string | number;
  F_VORHANDEN_TEXT?: string;
  F_PCODE_STRING?: string;
  F_PCODE7_STRING?: string;
  [key: string]: unknown;
}

/** One module of a report. */
export interface ReportModule {
  sgbd: string;
  via?: string;
  label?: string;
  codes?: FaultCode[];
  ident?: Record<string, unknown>;
}

/** A whole-car read, as the Garage stores it. */
export interface Report {
  kind?: 'faults' | 'ident';
  modules: ReportModule[];
  silent?: { target: string; label?: string; error?: string }[];
}

/** What a shared link carries. */
export interface SharePayload {
  v: number;
  kind: string;
  at: string;
  chassis: string;
  label: string;
  report: Report;
  summary?: ReportSummary;
}

/** The headline counts of a report. */
export interface ReportSummary {
  modules: number;
  withFaults: number;
  faults: number;
  silent: number;
}

/** A stored scan. */
export interface GarageScan {
  kind?: string;
  at?: string;
  chassis?: string;
  report: Report;
  summary?: ReportSummary;
}

/** One module's changes between two scans. */
export interface DiffModule {
  sgbd: string;
  label: string;
  added: FaultCode[];
  cleared: FaultCode[];
  same: FaultCode[];
  fields: { key: string; label: string; from: string; to: string }[];
  unread?: boolean;
  changed: boolean;
}

/** What changed between two scans. */
export interface GarageDiff {
  kind: 'faults' | 'ident' | 'mixed';
  modules: DiffModule[];
  silence: {
    target: string;
    label: string;
    state: 'silent' | 'answering';
    error?: string;
  }[];
}

/** One EDIABAS result set. */
export type ResultSet = Record<string, unknown>;

/** What the shim's run route answers. */
export interface JobAnswer {
  job: string;
  sets: ResultSet[];
  system: ResultSet;
}

/** A painted cell of the program's grid. */
export interface IpoCell {
  row: number;
  lrow: number;
  col: number;
  text: string;
  key: string | null;
  kind: 'text' | 'value' | 'lamp' | 'gauge';
  meta: {
    min?: number;
    max?: number;
    lo?: number;
    hi?: number;
    fmt?: string;
    on?: string;
    off?: string;
  } | null;
}

/** A pending action the VM hands back. */
export interface IpoStep {
  kind: string;
  name?: string;
  prompts?: string[];
  refs?: number;
  lo?: number | null;
  hi?: number | null;
  multiple?: boolean;
  argnum?: boolean;
  title?: string;
  body?: string | null;
  filter?: string;
}

/** One job sent on the wire. */
export interface IpoWireRead {
  target: string;
  variant?: string;
  job: string;
  arg?: string | null;
  sets?: ResultSet[];
  error?: string;
}

/** What ipoProtocolReport returns. */
export interface ProtocolReport extends Report {
  kind: 'faults' | 'ident';
  showText: boolean;
}

/** The module record the program drives. */
export interface EcuRecord {
  sgbd: string;
  label: string;
  code?: string;
  group?: string | null;
  chassis?: string;
  kind?: string;
  _variant?: string;
  _variantSource?: string | null;
  _sgbdBase?: string;
  _irFrom?: string;
  _ir?: unknown;
  _ipoKnownSgbds?: Set<string>;
  [key: string]: unknown;
}

/** The context a run is driven in. */
export interface IpoRunContext {
  label: string;
  scope: string;
  preConfirmed?: boolean;
}

/** The running program, as the UI sees it. */
export interface IpoProgramLike {
  ecu: EcuRecord;
  exec: IpoExec;
  menu: string | null;
  rootMenu: string | null;
  items: IpoMenuItem[];
  screen: string | null;
  frequent: boolean;
  title: string | null;
  cells: Map<string, IpoCell>;
  view: { lines?: string[]; report?: ProtocolReport | null } | null;
  wireReads: IpoWireRead[];
  messages: { title: string; body: string | null }[];
  log: { target: string; job: string; arg: string | null; status: string }[];
  busy: boolean;
  running: boolean;
  /** set to end the run at its next step */
  cancelRequested?: boolean;
  closed: boolean;
  noCable: boolean;
  silent: boolean;
  start(): Promise<{ ok: boolean; reason?: string }>;
  openMenu(
    name: string,
    opts?: { screen?: string | null; frequent?: boolean }
  ): Promise<boolean>;
  showScreen(name: string, frequent: boolean): Promise<void>;
  press(nr: number): Promise<boolean>;
  back(): Promise<boolean | void>;
  cancel(): void;
  leaveModule(): Promise<void>;
  close(): void;
}

/** The UI adapter the program drives. */
export interface IpoUi {
  sleep(ms: number): Promise<void>;
  loadExec(sgbd: string): Promise<IpoExec | null>;
  route(p: IpoProgramLike): void;
  status(p: IpoProgramLike, text: string): void;
  error(p: IpoProgramLike, text: string): void;
  message(title: string, body: string | null): Promise<void>;
  askInput(
    step: IpoStep,
    label: string | undefined
  ): Promise<number | string | (number | string)[] | null>;
  confirmKey(
    p: IpoProgramLike,
    it: IpoMenuItem,
    jobs: string[],
    writes: string[]
  ): Promise<boolean>;
  confirmWrite(
    p: IpoProgramLike,
    job: string,
    arg: string | null,
    ctx: IpoRunContext
  ): Promise<boolean>;
  pickComponent(
    p: IpoProgramLike,
    step: IpoStep
  ): Promise<{ ort: string; ein: number } | null>;
  pickLines(
    p: IpoProgramLike,
    names: string[],
    multiple: boolean,
    current: Set<string> | null,
    hints?: { key: string; label: string; lines: number }[]
  ): Promise<string[] | null>;
  saveFile(p: IpoProgramLike, step: IpoStep): Promise<{ name: string } | null>;
  writeFile(
    p: IpoProgramLike,
    picked: { name: string },
    lines: string[]
  ): Promise<void>;
  printScreen(p: IpoProgramLike): void;
  resolveScriptEcu?(
    from: EcuRecord,
    script: string,
    exec: IpoExec
  ): Promise<EcuRecord | null>;
  machineTick(
    p: IpoProgramLike,
    step: IpoStep,
    guards: Set<number>
  ): Promise<'tick' | 'press' | 'stop'>;
  /** the home script's picker */
  pickHome?(p: IpoProgramLike, step: HomePickStep): Promise<string | null>;
  userbox(
    p: IpoProgramLike,
    box: { title?: string; lines?: string[] } | null
  ): void;
  renderKeys(p: IpoProgramLike): void;
  paint(p: IpoProgramLike): void;
  left(p: IpoProgramLike): void;
}

/** A home-script pick request. */
export interface HomePickStep extends IpoStep {
  kind: 'pick';
  what: 'chassis' | 'module' | 'vehicle' | string;
  arg: string;
}

/** One row a home pick offers. */
export interface HomeOption {
  value: string;
  label: string;
  meta?: string;
}

/** What the host offers the home script's picks. */
export interface HomeHost {
  chassis(): Promise<HomeOption[]>;
  modules(chassis: string): Promise<HomeOption[]>;
  vehicle(chassis: string): Promise<string>;
  status(): string;
}

/** The bus (transport-base.js Transport), as the CLI drives it. */
export interface Bus {
  connected: boolean;
  connect(): Promise<string>;
  disconnect(): Promise<void>;
  portLabel(): string;
  readState?(): Promise<{
    battery: number | null;
    ignition: boolean | null;
    derived?: boolean;
    sensed?: boolean;
  }>;
  sessionConcept: number | null;
  inited: boolean | null;
}

/** The app functions the CLI calls. */
export interface Runtime {
  ipofDecodeExec(data: Uint8Array, stem: string): IpoExec;
  /** Encode an exec back to .IPO bytes. */
  ipofEncode(
    exec: IpoExec,
    opts?: { verHi?: number; verLo?: number; magic?: string }
  ): Uint8Array;
  ipofInventory(exec: IpoExec): {
    menus: string[];
    screens: string[];
    funcs: string[];
    machines: string[];
  };
  ipofIsCompiled(name: string): boolean;
  ipofIsSource(name: string): boolean;
  ipofIsInclude(name: string): boolean;
  ipofStem(name: string): string;
  ipofScanIncludes(src: string): string[];
  ipofCompileSource(
    src: string,
    opts: { name?: string; files?: Record<string, string> }
  ): IpoCompileResult;
  IPO_REF_SCREEN: number;
  IPO_REF_MENU: number;
  IPO_TICK_MS: number;
  ipoMenuItems(exec: IpoExec, menu: string): IpoMenuItem[];
  ipoScreenForMenu(
    exec: IpoExec,
    menu: string
  ): { screen: string; frequent: boolean } | null;
  ipoScreenComponents(
    exec: IpoExec,
    screen: string | null
  ): { label: string; keys: string }[];
  ipoNeedsConfirm(job: string): boolean;
  ipoWireTarget(ecu: EcuRecord, sgbd: string | null): string;
  isWriteJob(name: string): boolean;
  IpoProgram: new (ecu: EcuRecord, exec: IpoExec, ui: IpoUi) => IpoProgramLike;
  ipoProtocolReport(reads: IpoWireRead[], lines?: string[]): ProtocolReport;
  irLiveExec(sgbd: string): Promise<IpoExec | null>;
  irSeedExec(sgbd: string, exec: IpoExec | null): void;
  ipoResolveScriptEcu(
    from: EcuRecord,
    script: string,
    exec: IpoExec
  ): Promise<EcuRecord | null>;
  webResolveVariant(group: string): Promise<string | null>;
  /** ISTA's control unit tree for a chassis. */
  ecuTreeForChassis(chassis: string): Promise<{
    series?: string;
    mainSgbd?: string;
    ecus: { name: string; addr: number; groups: string[]; bus: string }[];
  } | null>;
  /** groups only the INPA script reaches */
  ecuTreeScanExtras(
    chassis: string
  ): Promise<{ group: string; label: string }[]>;
  /** the tree-driven whole-car scan */
  ecuTreeWalkTargets(
    chassis: string,
    deps?: Record<string, unknown>
  ): Promise<{ group: string; label: string; addr: number; bus: string }[]>;
  ecuTreeWalkStart(
    chassis: string,
    hooks: {
      onProgress?: (report: ProtocolReport | null, text: string) => void;
    },
    deps?: Record<string, unknown>
  ): {
    done: Promise<{
      report: ProtocolReport;
      lines: string[];
      cancelled: boolean;
    }>;
    cancel: () => void;
  };
  webResolveVariantLast(): {
    group: string;
    path: string;
    error?: string;
  } | null;
  withBusLock<T>(fn: () => Promise<T> | T): Promise<T>;
  webBus: Bus;
  /** the home script's SGBD name */
  IPO_HOME_SGBD: string;
  /** the home script's host object */
  IPO_HOME_HOST: HomeHost;
  ipoHomeSource(): { ips: string; h: string };
  ipoHomeExec(): IpoExec;
  ipoHomeEcuFor(from: EcuRecord, script: string): Promise<EcuRecord | null>;
  IPO_IDENT_ROWS: [string[], string][];
  SEARCH_INDEX_VERSION: number;
  searchTerms(q: string): string[];
  searchRun(
    index: SearchIndex | null,
    q: string,
    opts?: { chassis?: string; max?: number }
  ): SearchResult;
  searchHitRoute(hit: SearchHit, chassis: string): string | null;
  garageShareEncode(
    scan: GarageScan,
    car?: { label?: string; chassis?: string }
  ): Promise<string>;
  garageShareDecode(payload: string): Promise<SharePayload | null>;
  garageScanSummary(report: Report): ReportSummary;
  garageDiffScans(from: GarageScan, to: GarageScan): GarageDiff;
  garageDiffCounts(diff: GarageDiff): {
    added: number;
    cleared: number;
    same: number;
    fields: number;
    silence: number;
    modules: number;
  };
  garageFaultKeys(code: FaultCode): string[];
}

/** The app's engine client: a route in, its JSON out. */
export type ApiFn = (path: string, opts?: RequestInit) => Promise<unknown>;

/** The loaded runtime; load once per process. */
let loaded: Runtime | null = null;

/** The context's global object. */
let sandboxRef: Record<string, unknown> | null = null;

/** Override for the runtime's `api()` (tests); null uses the shim's fetch. */
let apiImpl: ApiFn | null = null;

/**
 * Replace or restore the runtime's `api()` client.
 * @param fn - null for the shim's fetch
 */
export function setApiImpl(fn: ApiFn | null): void {
  apiImpl = fn;
}

/**
 * The context's global object.
 * @returns
 */
export function runtimeGlobals(): Record<string, unknown> {
  loadRuntime();
  return sandboxRef as Record<string, unknown>;
}

/**
 * The scripts' console: silent unless BMWEB_VERBOSE, then to stderr.
 * @returns
 */
function runtimeConsole(): Record<string, (...a: unknown[]) => void> {
  const on = !!process.env.BMWEB_VERBOSE;
  const say = (...a: unknown[]): void => {
    if (on) process.stderr.write(`${format(...a)}\n`);
  };
  const table = (rows: unknown): void => {
    if (on)
      process.stderr.write(
        `${inspect(rows, { depth: 3, maxArrayLength: 200, breakLength: 160 })}\n`
      );
  };
  const noop = (): void => {};
  return {
    log: say,
    info: say,
    warn: say,
    error: say,
    debug: say,
    trace: say,
    table,
    group: say,
    groupCollapsed: say,
    groupEnd: noop,
    time: noop,
    timeEnd: noop,
    assert: noop,
    dir: table,
  };
}

/**
 * The host globals the scripts use.
 * @returns the sandbox
 */
function hostGlobals(): Record<string, unknown> {
  const noop = (): void => {};
  const sandbox: Record<string, unknown> = {
    console: runtimeConsole(),
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    TextEncoder,
    TextDecoder,
    Blob,
    Response,
    Request,
    URL,
    URLSearchParams,
    CompressionStream,
    DecompressionStream,
    btoa,
    atob,
    // site paths come from the hosted site via the disk cache
    fetch: siteFetch,
    // set to the Node port once chosen
    navigator: { serial: undefined },
    addEventListener: noop,
    removeEventListener: noop,
    dispatchEvent: noop,
    // nothing is drawn
    document: {
      getElementById: () => null,
      documentElement: { style: { setProperty: noop, removeProperty: noop } },
    },
    sbLeft: { textContent: '' },
    sbRight: { textContent: '' },
    // no HTML here, so no escaping
    esc: (s: unknown): string => String(s == null ? '' : s),
    setActions: noop,
    lang: (): string => 'en',
    // the fault dictionaries are not shipped
    BMW_ENV_TEXT: {},
    BMW_FAULT_PHRASES: {},
    BMW_FAULT_DB: {},
    scopedFaultDb: (): null => null,
    dispChassis: (id: unknown): string => String(id || ''),
    // defaults only: the CLI stores nothing and confirms every actuator drive
    Settings: {
      get: (_k: string, d: unknown) => d,
      set: noop,
    },
    location: { hash: '', href: '', pathname: '/', search: '' },
    // throws the server's `error` text
    api: async (path: string, opts?: RequestInit): Promise<unknown> => {
      if (apiImpl) return apiImpl(path, opts);
      const f = sandbox.fetch as typeof fetch;
      const res = await f(path, opts);
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || res.statusText);
      }
      return res.json();
    },
    // drops a leading system set
    dataSets: (sets: ResultSet[] | null | undefined): ResultSet[] => {
      const list = sets || [];
      const s = list[0];
      const system =
        !!s &&
        typeof s === 'object' &&
        ('SAETZE' in s || 'JOBNAME' in s || 'OBJECT' in s);
      return list.length && system ? list.slice(1) : list;
    },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  return sandbox;
}

/**
 * Load the app's scripts into a fresh context and return their merged exports.
 * @returns
 */
export function loadRuntime(): Runtime {
  if (loaded) return loaded;
  const sandbox = hostGlobals();
  const collected: Record<string, unknown> = {};
  sandbox.module = {
    get exports() {
      return collected;
    },
    set exports(v: Record<string, unknown>) {
      Object.assign(collected, v);
    },
  };
  const context = createContext(sandbox);
  for (const rel of RUNTIME_FILES) {
    // non-JS files are compiler input
    if (!rel.endsWith('.js')) continue;
    const file = join(RUNTIME_DIR, rel);
    let code: string;
    try {
      code = readFileSync(file, 'utf8');
    } catch {
      throw new Error(
        `runtime file missing: ${rel} (the package was built without scripts/sync-runtime.mjs)`
      );
    }
    runInContext(code, context, { filename: rel });
  }
  for (const name of LIFTED_GLOBALS) {
    collected[name] = runInContext(
      `typeof ${name} === 'undefined' ? undefined : ${name}`,
      context
    );
  }
  sandboxRef = sandbox;
  loaded = collected as unknown as Runtime;
  return loaded;
}

/** Top-level names the CLI reads that no file's module.exports carries. */
const LIFTED_GLOBALS = [
  'IPO_IDENT_ROWS',
  'IPO_TICK_MS',
  'webBus',
  'withBusLock',
  'webResolveVariant',
  'webResolveVariantLast',
  'isWriteJob',
  'ipoProtocolReport',
  'IPO_HOME_HOST',
];

/** The runtime's files. */
export const RUNTIME_FILE_LIST: readonly string[] = RUNTIME_FILES;
