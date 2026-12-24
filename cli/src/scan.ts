/**
 * @file `scan`: read every module's fault memory, by running the chassis's
 * INPA script headless or by walking ISTA's control unit tree.
 *
 * - Read-only: the UI adapter declines every write.
 */
import { CliError } from './args.ts';
import { openModule, VEHICLE_SCRIPTS } from './live.ts';
import { reportBodyLines } from './report.ts';
import { formatTable } from './table.ts';
import {
  loadRuntime,
  runtimeGlobals,
  setApiImpl,
  type ApiFn,
  type EcuRecord,
  type IpoExec,
  type IpoProgramLike,
  type IpoUi,
  type ProtocolReport,
  type Runtime,
} from './runtime.ts';

export { VEHICLE_SCRIPTS };
/** Captions of the whole-vehicle scripts' fault-memory read key. */
export const FAULT_KEY_RE =
  /^(FS lesen|Fehlerspeicher lesen|Read (fault|error) memory)$/i;

/** The menu holding the read key. */
export const FAULT_MENU = 'm_fs';

export interface ScanOptions {
  /** print a Garage share link as well */
  share?: boolean;
  json?: boolean;
  /** progress sink, stderr by default */
  progress?: (line: string) => void;
  /** the engine client (tests pass a fake) */
  apiFn?: ApiFn;
  /** the script (tests) */
  exec?: IpoExec;
  /** the module record (tests) */
  ecu?: EcuRecord;
  /** the car's label on the share link */
  label?: string;
  /** Walk ISTA's control unit tree instead of running INPA's script. */
  tree?: boolean;
}

/**
 * The read-only UI adapter for a headless scan.
 * @param progress
 * @returns
 */
export function headlessUi(progress: (line: string) => void): IpoUi {
  let lastBox = '';
  return {
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    loadExec: async (sgbd) => loadRuntime().irLiveExec(sgbd),
    route: () => {},
    status: () => {},
    error: (_p, text) => progress(`error: ${text}`),
    message: async (title, body) => {
      progress(`${title}${body ? `: ${body}` : ''}`);
    },
    askInput: async () => null,
    // never send a write
    confirmKey: async () => false,
    confirmWrite: async () => false,
    pickComponent: async () => null,
    pickLines: async () => null,
    saveFile: async () => null,
    writeFile: async () => {},
    printScreen: () => {},
    resolveScriptEcu: (from, script, exec) =>
      loadRuntime().ipoResolveScriptEcu(from, script, exec),
    machineTick: async () => 'tick',
    userbox: (_p, box) => {
      if (!box) return;
      const lines = box.lines || [];
      const text = lines.length ? String(lines[lines.length - 1]) : '';
      if (text && text !== lastBox) {
        lastBox = text;
        progress(text.trim());
      }
    },
    renderKeys: () => {},
    paint: () => {},
    left: () => {},
  };
}

/**
 * Run the whole-vehicle read.
 * @param chassis
 * @param opts
 * @returns the report, the lines to print and any share link
 */
export async function scanCommand(
  chassis: string,
  opts: ScanOptions = {}
): Promise<{ report: ProtocolReport; lines: string[]; link?: string }> {
  const R = loadRuntime();
  const cid = chassis.toUpperCase();
  if (opts.apiFn) setApiImpl(opts.apiFn);
  try {
    return opts.tree
      ? await treeScanRun(R, cid, opts)
      : await scanRun(R, cid, opts);
  } finally {
    if (opts.apiFn) setApiImpl(null);
  }
}

/**
 * Run the chassis's INPA script and press its fault read key.
 * @param R
 * @param cid - upper-case
 * @param opts
 * @returns
 */
async function scanRun(
  R: Runtime,
  cid: string,
  opts: ScanOptions
): Promise<{ report: ProtocolReport; lines: string[]; link?: string }> {
  const progress =
    opts.progress || ((l: string) => process.stderr.write(`${l}\n`));
  const api = opts.apiFn || (runtimeGlobals().api as ApiFn);
  let ecu: EcuRecord;
  let exec: IpoExec;
  if (opts.exec) {
    ecu = opts.ecu || {
      code: cid,
      sgbd: cid.toLowerCase(),
      label: `INPA ${cid} script`,
      group: null,
      kind: 'vehicle',
      chassis: cid,
    };
    exec = opts.exec;
  } else {
    const script = VEHICLE_SCRIPTS[cid];
    if (!script)
      throw new CliError(
        `no whole-vehicle script for ${cid} (one ships for ${Object.keys(VEHICLE_SCRIPTS).join(' ')})`
      );
    ({ ecu, exec } = await openModule(cid, script, api));
    ecu.kind = 'vehicle';
  }
  const ui = headlessUi(progress);
  const p: IpoProgramLike = new R.IpoProgram(ecu, exec, ui);
  const r = await p.start();
  if (p.noCable) throw new CliError('no cable connected');
  if (!r.ok) {
    const last = p.messages[p.messages.length - 1];
    throw new CliError(
      `${cid}: the script did not start (${r.reason || 'stopped'})` +
        (last ? `: ${last.title}${last.body ? ` ${last.body}` : ''}` : '')
    );
  }
  if (exec.procs[FAULT_MENU] && p.menu !== FAULT_MENU)
    await p.openMenu(FAULT_MENU);
  const key = p.items.find((it) =>
    FAULT_KEY_RE.test(String(it.label || it.legendLabel || '').trim())
  );
  if (!key) {
    const have = p.items.map((it) => `F${it.nr} ${it.label}`).join(', ');
    p.close();
    throw new CliError(
      `${cid}: no fault-memory read key on ${p.menu} (keys: ${have})`
    );
  }
  progress(`${cid}: ${key.label} (F${key.nr})`);
  await p.press(key.nr);
  const report =
    (p.view && p.view.report) ||
    R.ipoProtocolReport(p.wireReads, (p.view && p.view.lines) || []);
  await p.leaveModule();
  const summary = R.garageScanSummary(report);
  const at = new Date().toISOString();
  let link: string | undefined;
  if (opts.share) {
    const payload = await R.garageShareEncode(
      { kind: report.kind, at, chassis: cid, report, summary },
      { label: opts.label || '', chassis: cid }
    );
    link = `https://bmweb.danner.ink/#report/${payload}`;
  }
  if (opts.json) {
    return {
      report,
      link,
      lines: [
        JSON.stringify({ chassis: cid, at, summary, report, link }, null, 2),
      ],
    };
  }
  const lines = formatTable([
    ['Scan', `${cid} fault memories (${ecu.sgbd}.ipo)`],
    ['Read', at],
    [
      'Modules',
      `${summary.modules} answered, ${summary.withFaults} with faults, ${summary.faults} fault${
        summary.faults === 1 ? '' : 's'
      }, ${summary.silent} silent`,
    ],
  ]);
  lines.push('', ...reportBodyLines(report, report.kind));
  if (link) lines.push('', `Share: ${link}`);
  return { report, lines, link };
}

/**
 * Walk ISTA's control unit tree with the app's own scanner.
 * @param R
 * @param cid - upper-case
 * @param opts
 * @returns
 */
async function treeScanRun(
  R: Runtime,
  cid: string,
  opts: ScanOptions
): Promise<{ report: ProtocolReport; lines: string[]; link?: string }> {
  const progress =
    opts.progress || ((l: string) => process.stderr.write(`${l}\n`));
  const targets = await R.ecuTreeWalkTargets(cid);
  if (!targets.length)
    throw new CliError(
      `no control unit tree for ${cid} (ISTA ships none, or the tree data is not reachable)`
    );
  progress(`${cid}: ${targets.length} modules on ISTA's tree`);
  const apiOf = () => opts.apiFn || (runtimeGlobals().api as ApiFn);
  const jobNames = async (sgbd: string): Promise<string[]> => {
    try {
      const j = (await apiOf()(`/api/ecu/${sgbd}/jobs`)) as
        unknown[] | { jobs?: unknown[] };
      const list = Array.isArray(j) ? j : j.jobs || [];
      return list
        .map((x) =>
          typeof x === 'string'
            ? x
            : (x as { job?: string }).job || (x as { name?: string }).name
        )
        .filter((x): x is string => !!x);
    } catch {
      return [];
    }
  };
  // a fault read that declares an argument is sent with it
  const jobArgs = async (sgbd: string, job: string): Promise<unknown[]> => {
    try {
      const j = (await apiOf()(`/api/ecu/${sgbd}/arguments/${job}`)) as {
        arguments?: unknown[];
      };
      return j.arguments || [];
    } catch {
      return [];
    }
  };
  let last = '';
  const { report } = await R.ecuTreeWalkStart(
    cid,
    {
      onProgress: (_r, text) => {
        if (text && text !== last) {
          last = text;
          progress(text);
        }
      },
    },
    { jobNames, jobArgs }
  ).done.catch((e: Error) => {
    // the walk says this when every module stayed silent
    if (e.message !== 'No adapter connected') throw e;
    throw new CliError(
      `${cid}: no module answered (is the ignition on and the cable connected?)`
    );
  });
  const summary = R.garageScanSummary(report);
  const at = new Date().toISOString();
  let link: string | undefined;
  if (opts.share) {
    const payload = await R.garageShareEncode(
      { kind: report.kind, at, chassis: cid, report, summary },
      { label: opts.label || '', chassis: cid }
    );
    link = `https://bmweb.danner.ink/#report/${payload}`;
  }
  if (opts.json)
    return {
      report,
      link,
      lines: [
        JSON.stringify(
          { chassis: cid, at, source: 'ista-tree', summary, report, link },
          null,
          2
        ),
      ],
    };
  const lines = formatTable([
    ['Scan', `${cid} fault memories (ISTA control unit tree)`],
    ['Read', at],
    ['Targets', `${targets.length} groups`],
    [
      'Modules',
      `${summary.modules} answered, ${summary.withFaults} with faults, ${summary.faults} fault${
        summary.faults === 1 ? '' : 's'
      }, ${summary.silent} silent`,
    ],
  ]);
  lines.push('', ...reportBodyLines(report, report.kind));
  if (link) lines.push('', `Share: ${link}`);
  return { report, lines, link };
}
