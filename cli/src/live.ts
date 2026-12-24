/**
 * @file The cable connection, module lookup, and the `ports` and `job` commands.
 * All wire work runs the app's own code.
 *
 * - Never send a write silently: it needs --yes or a y answer.
 */
import { createInterface } from 'node:readline';
import { CliError } from './args.ts';
import { GatewayPort, gatewayUrl } from './gateway-client.ts';
import { formatTable } from './table.ts';
import {
  loadRuntime,
  runtimeGlobals,
  type ApiFn,
  type EcuRecord,
  type IpoExec,
  type JobAnswer,
  type ResultSet,
  type Runtime,
} from './runtime.ts';
import {
  choosePort,
  listPorts,
  NodeSerialPort,
  openSerialportBinding,
  type BindingOpener,
  type PortInfo,
} from './serial.ts';
import { configureSite } from './site.ts';

export interface LiveOptions {
  /** the device path; the single candidate when absent */
  port?: string;
  /** a gateway's host:port or ws:// URL */
  gateway?: string;
  /** the site the data comes from */
  api?: string;
  /** refetch cached data */
  refresh?: boolean;
  /** how a binding is opened (tests pass a fake) */
  opener?: BindingOpener;
  /** port candidates (tests) */
  ports?: PortInfo[];
}

/** Hint shown on an echo failure. */
export const FTDI_HINT =
  'If this is an FTDI cable, set its latency timer to 1 ms (Linux: done for you; ' +
  'macOS: FTDI D2XX/driver setting; Windows: Device Manager, Port Settings, Advanced).';

/** The gateway port this process dialled, if any. */
let dialled: GatewayPort | null = null;

/**
 * Connect the app's bus to a local or gateway port.
 * @param opts
 * @returns the runtime and the port label
 */
export async function connectBus(
  opts: LiveOptions = {}
): Promise<{ R: Runtime; label: string; path: string }> {
  configureSite({
    ...(opts.api ? { base: opts.api } : {}),
    refresh: !!opts.refresh,
  });
  const R = loadRuntime();
  const g = runtimeGlobals();
  let port: NodeSerialPort | GatewayPort;
  let path: string;
  if (opts.gateway) {
    const url = gatewayUrl(opts.gateway);
    const remote = new GatewayPort(url);
    await remote.dial();
    dialled = remote;
    port = remote;
    path = url;
  } else {
    const candidates = opts.ports || (await listPorts());
    path = choosePort(opts.port, candidates);
    port = new NodeSerialPort(path, opts.opener || openSerialportBinding);
  }
  (g.navigator as { serial: unknown }).serial = {
    requestPort: async () => port,
    getPorts: async () => [],
  };
  let label: string;
  try {
    label = await R.webBus.connect();
  } catch (e) {
    if (dialled === port) {
      dialled.hangUp();
      dialled = null;
    }
    throw new CliError(`cannot open ${path}: ${(e as Error).message}`);
  }
  if (port instanceof GatewayPort)
    label = `gateway ${path}${port.remoteDevice ? ` (${port.remoteDevice})` : ''}`;
  return { R, label, path };
}

/**
 * Let queued exchanges finish, close the port, then hang up any gateway.
 * @param R
 */
export async function disconnectBus(R: Runtime): Promise<void> {
  try {
    await R.withBusLock(async () => {});
  } catch {
    /* leaving anyway */
  }
  if (R.webBus.connected) await R.webBus.disconnect();
  if (dialled) {
    dialled.hangUp();
    dialled = null;
  }
}

/**
 * `ports`: list the candidate devices.
 * @param json
 * @param ports - default listPorts()
 * @returns
 */
export async function portsCommand(
  json: boolean,
  ports?: PortInfo[]
): Promise<string[]> {
  const list = ports || (await listPorts());
  if (json) return [JSON.stringify(list, null, 2)];
  if (!list.length)
    return [
      'no candidate ports (cu.usbserial*, cu.SLAB*, cu.wchusbserial*, ttyUSB*, ttyACM*)',
    ];
  return formatTable(list.map((p) => [p.path, p.detail]));
}

/**
 * Ask y/N on the terminal; no terminal means no.
 * @param question
 * @param io - streams (tests)
 * @returns true for y or yes
 */
export async function askYesNo(
  question: string,
  io: {
    input?: NodeJS.ReadableStream & { isTTY?: boolean };
    output?: NodeJS.WritableStream;
  } = {}
): Promise<boolean> {
  const input = io.input || process.stdin;
  const output = io.output || process.stderr;
  if (!io.input && !process.stdin.isTTY) return false;
  const rl = createInterface({ input, output });
  const answer = await new Promise<string>((res) => {
    rl.question(`${question} [y/N] `, res);
    // Ctrl+D or Ctrl+C: no answer
    rl.on('close', () => res(''));
  });
  rl.close();
  return /^y(es)?$/i.test(answer.trim());
}

export interface JobOptions {
  arg?: string;
  /** consent to a write */
  yes?: boolean;
  json?: boolean;
  /** how consent is asked; default askYesNo */
  confirm?: (question: string) => Promise<boolean>;
  /** called when a write was not sent */
  onRefused?: () => void;
  /** the engine client (tests pass a fake) */
  apiFn?: ApiFn;
  /** only these result names, any case (empty: all) */
  results?: string[];
  /** reports names that matched nothing */
  warn?: (line: string) => void;
}

/**
 * Keep only the wanted result keys of every set, any case.
 * @param sets
 * @param want
 * @returns the filtered sets and the names that matched nothing
 */
export function filterResults(
  sets: ResultSet[],
  want: string[]
): { sets: ResultSet[]; missing: string[] } {
  const wanted = new Set(want.map((n) => n.toUpperCase()));
  const seen = new Set<string>();
  const out = sets.map((set) => {
    const kept: ResultSet = {};
    for (const [k, v] of Object.entries(set)) {
      const up = k.toUpperCase();
      if (!wanted.has(up)) continue;
      seen.add(up);
      kept[k] = v;
    }
    return kept;
  });
  const missing = want.filter((n) => !seen.has(n.toUpperCase()));
  return { sets: out, missing };
}

/**
 * `job`: run one raw job on one module; a write needs --yes or a y answer.
 * @param sgbd - an SGBD or group name
 * @param job
 * @param opts
 * @returns lines to print
 */
export async function jobCommand(
  sgbd: string,
  job: string,
  opts: JobOptions = {}
): Promise<string[]> {
  const R = loadRuntime();
  const name = job.toUpperCase();
  const target = sgbd.toLowerCase();
  if (R.isWriteJob(name) && !opts.yes) {
    const ask = opts.confirm || askYesNo;
    const ok = await ask(
      `${name} on ${target} is a write (it changes the module or drives something). Send it?`
    );
    if (!ok) {
      opts.onRefused?.();
      return [
        `${name} on ${target}: not sent (a write needs --yes or a y answer)`,
      ];
    }
  }
  const api = opts.apiFn || (runtimeGlobals().api as ApiFn);
  const q =
    opts.arg != null && opts.arg !== ''
      ? `?arg=${encodeURIComponent(opts.arg)}`
      : '';
  let d: JobAnswer;
  try {
    d = (await api(
      `/api/ecu/${encodeURIComponent(target)}/run/${encodeURIComponent(name)}${q}`,
      { method: 'POST' }
    )) as JobAnswer;
  } catch (e) {
    const m = String((e as Error).message || e);
    throw new CliError(
      `${name} on ${target}: ${m}${/IFH-0003/.test(m) ? `\n${FTDI_HINT}` : ''}`
    );
  }
  // --results filters only the output
  const want = (opts.results || []).filter((n) => n);
  if (want.length) {
    const f = filterResults(d.sets || [], want);
    d = { ...d, sets: f.sets };
    if (f.missing.length) {
      const warn = opts.warn || ((l: string) => process.stderr.write(l + '\n'));
      warn(
        `bmweb: ${name} on ${target} returned no result named ${f.missing.join(', ')}`
      );
    }
  }
  if (opts.json) return [JSON.stringify(d, null, 2)];
  return formatAnswer(d);
}

/**
 * A job's answer as text: a summary line, then a table per result set.
 * @param d
 * @returns
 */
export function formatAnswer(d: JobAnswer): string[] {
  const sys = d.system || {};
  const out: string[] = [
    `${String(sys.OBJECT || '')} ${String(sys.VARIANTE || '')} ${String(sys.JOBNAME || d.job || '')}: ${
      (d.sets || []).length
    } set${(d.sets || []).length === 1 ? '' : 's'}`,
  ];
  (d.sets || []).forEach((set: ResultSet, i: number) => {
    out.push('', `set ${i + 1}`);
    const rows = Object.entries(set)
      .filter(([k]) => !k.startsWith('_'))
      .map(([k, v]) => [k, valueText(v)]);
    out.push(...formatTable(rows, undefined, '  '));
  });
  return out;
}

/**
 * A result value as text; byte arrays as dashed hex.
 * @param v
 * @returns
 */
export function valueText(v: unknown): string {
  if (v == null) return '';
  if (Array.isArray(v))
    return v
      .map((b) =>
        (Number(b) & 0xff).toString(16).toUpperCase().padStart(2, '0')
      )
      .join('-');
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/** The whole-vehicle script name per chassis. */
export const VEHICLE_SCRIPTS: Record<string, string> = {
  E46: 'e46',
  E53: 'e53',
  E65: 'e65',
  E83: 'e83',
  E85: 'e85',
  E87: 'e87',
  E89: 'e89_d_all',
  E90: 'e90',
  R50: 'r50',
  R56: 'r56_all',
};

/** A module row of a chassis config. */
interface ConfigEcu {
  code?: string;
  label?: string;
  sgbd: string;
  group?: string | null;
  variants?: string[];
}

/**
 * Look up a module in the chassis config and prepare it; the chassis id or its
 * script's name means the whole-vehicle script.
 * @param chassis
 * @param sgbd - SGBD or INPA code, any case
 * @param api
 * @returns the record and its script
 */
export async function openModule(
  chassis: string,
  sgbd: string,
  api: ApiFn = runtimeGlobals().api as ApiFn
): Promise<{ ecu: EcuRecord; exec: IpoExec }> {
  const cid = chassis.toUpperCase();
  const want = sgbd.toLowerCase();
  let ecu: EcuRecord;
  if (want === cid.toLowerCase() || want === VEHICLE_SCRIPTS[cid]) {
    ecu = {
      code: cid,
      sgbd: want,
      label: `INPA ${cid} script`,
      group: null,
      kind: 'vehicle',
      chassis: cid,
    };
  } else {
    let config: { sections?: { name?: string; ecus?: ConfigEcu[] }[] };
    try {
      config = (await api(`/api/chassis/${cid}`)) as typeof config;
    } catch (e) {
      throw new CliError(
        `no chassis ${cid} on the site (${(e as Error).message})`
      );
    }
    const rows: ConfigEcu[] = [];
    for (const s of config.sections || []) rows.push(...(s.ecus || []));
    const row =
      rows.find((r) => String(r.sgbd).toLowerCase() === want) ||
      rows.find((r) => String(r.code || '').toLowerCase() === want) ||
      rows.find((r) =>
        (r.variants || []).some((v) => String(v).toLowerCase() === want)
      );
    if (!row)
      throw new CliError(
        `${cid} carries no module ${sgbd} (try: ${rows
          .slice(0, 12)
          .map((r) => r.sgbd)
          .join(', ')}${rows.length > 12 ? ', ...' : ''})`
      );
    ecu = {
      code: row.code || '',
      label: row.label || row.sgbd,
      sgbd: String(row.sgbd).toLowerCase(),
      group: row.group || null,
      chassis: cid,
    };
  }
  return prepareModule(ecu, api);
}

/**
 * Resolve a module's variant and load its script, as the app does.
 * @param ecu - mutated
 * @param api
 * @returns the record and its script
 */
export async function prepareModule(
  ecu: EcuRecord,
  api: ApiFn = runtimeGlobals().api as ApiFn
): Promise<{ ecu: EcuRecord; exec: IpoExec }> {
  const R = loadRuntime();
  try {
    const idx = (await api('/api/ecu-index.json')) as Record<string, string>;
    ecu._ipoKnownSgbds = new Set(
      Object.keys(idx || {}).map((k) => k.toLowerCase())
    );
  } catch {
    ecu._ipoKnownSgbds = new Set();
  }
  await resolveGroupVariant(ecu, api, R);
  const codeHint = ecu.code ? `?code=${encodeURIComponent(ecu.code)}` : '';
  ecu._ir = await api(`/api/ecu/${ecu.sgbd}/ir${codeHint}`).catch(() => null);
  const menusOf = (ir: unknown): number =>
    Object.keys(((ir as { menus?: object }) || {}).menus || {}).length;
  if (!menusOf(ecu._ir) && ecu._sgbdBase && ecu._sgbdBase !== ecu.sgbd) {
    const base = await api(`/api/ecu/${ecu._sgbdBase}/ir${codeHint}`).catch(
      () => null
    );
    if (menusOf(base)) {
      ecu._ir = base;
      ecu._irFrom = ecu._sgbdBase;
    }
  }
  const script = String(ecu._irFrom || ecu.sgbd).toLowerCase();
  const exec = await R.irLiveExec(script);
  if (!exec || !exec.procs || !Object.keys(exec.procs).length)
    throw new CliError(
      `${script}: the site ships no runnable script for this module`
    );
  if (!(exec.procs.inpainit || exec.procs.SgbdInpaCheck))
    throw new CliError(
      `${script}: the script has no INPA entry point (inpainit)`
    );
  return { ecu, exec };
}

/**
 * Resolve the module's variant through its group; retarget the SGBD only when that variant has jobs.
 * @param ecu - mutated
 * @param api
 * @param R
 */
async function resolveGroupVariant(
  ecu: EcuRecord,
  api: ApiFn,
  R: Runtime
): Promise<void> {
  const g = String(ecu.group || '').toLowerCase();
  ecu._variantSource = null;
  if (!g) {
    ecu._variantSource = 'ungrouped';
    return;
  }
  let idx: { groups?: string[] } | null = null;
  try {
    idx = (await api('/data/groups/index.json')) as { groups?: string[] };
  } catch {
    idx = null;
  }
  if (!idx || !(idx.groups || []).includes(g)) {
    ecu._variantSource = 'nogroup';
    return;
  }
  let v: string | null = null;
  try {
    v = await R.webResolveVariant(g);
  } catch {
    v = null;
  }
  if (!v) {
    ecu._variantSource = 'unverified';
    return;
  }
  ecu._variant = v.toUpperCase();
  ecu._variantSource = 'confirmed';
  if (v === String(ecu.sgbd).toLowerCase()) return;
  try {
    const jobs = await api(`/api/ecu/${v}/jobs`);
    if (!Array.isArray(jobs) || !jobs.length) return;
  } catch {
    return;
  }
  ecu._sgbdBase = ecu._sgbdBase || ecu.sgbd;
  ecu.sgbd = v;
  ecu._variantSource = 'identified';
}

/**
 * Chassis with a whole-vehicle script.
 * @returns the chassis ids, upper-case
 */
export const SCAN_CHASSIS = [
  'E46',
  'E53',
  'E65',
  'E83',
  'E85',
  'E87',
  'E89',
  'E90',
  'R50',
  'R56',
];
