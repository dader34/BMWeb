/**
 * @file The `sgbd` commands: an SGBD's jobs and lookup tables, read from the
 * site's data. Nothing here touches the cable.
 */
import { CliError } from './args.ts';
import { formatCount, formatTable } from './table.ts';
import { loadRuntime, runtimeGlobals, type ApiFn } from './runtime.ts';

/** One declared job argument. */
export interface JobArgument {
  ARG?: string;
  ARGTYPE?: string;
  name?: string;
  type?: string;
  [key: string]: unknown;
}

/** One declared job result. */
export interface JobResult {
  name: string;
  comment: string;
}

export interface JobInfo {
  sgbd: string;
  job: string;
  /** whether the app confirms this job before sending */
  write: boolean;
  args: { name: string; type: string; comment: string }[];
  results: JobResult[];
  comment: string;
}

/** One lookup table's shape. */
export interface TableInfo {
  name: string;
  rows: number;
  columns: string[];
}

/**
 * The given engine client, else the runtime's.
 * @param api
 * @returns
 */
function client(api?: ApiFn): ApiFn {
  return api || (runtimeGlobals().api as ApiFn);
}

/**
 * Read a data/ file through the given client, else the app's loaders.
 * @param path - site-relative
 * @param gzipped
 * @param api
 * @returns the parsed body, or null
 */
async function dataFile(
  path: string,
  gzipped: boolean,
  api?: ApiFn
): Promise<unknown> {
  if (api) return api(`/${path}`).catch(() => null);
  const g = runtimeGlobals();
  const load = (gzipped ? g.webFetchGz : g.webFetchJson) as (
    p: string
  ) => Promise<unknown>;
  return load(path);
}

/**
 * Whether the site ships a diagnostic group by this name.
 * @param sgbd
 * @param api
 * @returns
 */
export async function isGroupName(sgbd: string, api?: ApiFn): Promise<boolean> {
  const key = String(sgbd || '')
    .trim()
    .toLowerCase();
  if (!key) return false;
  const idx = (await dataFile('data/groups/index.json', false, api).catch(
    () => null
  )) as { groups?: string[] } | null;
  return !!idx && (idx.groups || []).includes(key);
}

/** A group's data file. */
interface GroupFile {
  sgbd?: string;
  jobs?: Record<string, unknown>;
  tables?: Record<string, Record<string, unknown>[]>;
}

/**
 * Read a group's data file.
 * @param name - any case
 * @param api
 * @returns
 * @throws CliError when the site ships no such group
 */
async function loadGroupFile(name: string, api?: ApiFn): Promise<GroupFile> {
  const key = name.toLowerCase();
  const doc = (await dataFile(
    `data/groups/${key}.json.gz`,
    true,
    api
  )) as GroupFile | null;
  if (!doc || typeof doc !== 'object')
    throw new CliError(
      `the site lists group ${name} but serves no bytecode for it (data/groups/${key}.json.gz)`
    );
  return doc;
}

/**
 * The job names an SGBD declares.
 * @param sgbd - any case
 * @param api
 * @returns sorted
 * @throws CliError when the site ships no such module
 */
export async function sgbdJobNames(
  sgbd: string,
  api?: ApiFn
): Promise<string[]> {
  const target = sgbd.toLowerCase();
  if (await isGroupName(target, api)) {
    const doc = await loadGroupFile(target, api);
    return Object.keys(doc.jobs || {}).sort();
  }
  let doc: unknown;
  try {
    doc = await client(api)(`/api/ecu/${encodeURIComponent(target)}/jobs`);
  } catch (e) {
    throw new CliError(
      `no module ${sgbd} on the site (${(e as Error).message})`
    );
  }
  const list = Array.isArray(doc)
    ? doc
    : (doc as { jobs?: unknown[] })?.jobs || [];
  const names = (list as unknown[])
    .map((j) =>
      typeof j === 'string' ? j : String((j as { name?: string })?.name || '')
    )
    .filter((n) => n);
  return [...new Set(names)].sort();
}

/**
 * A result entry ("NAME : comment" or {name, comment}) as a name and comment.
 * @param r
 * @returns null when it names nothing
 */
function normalizeResult(r: unknown): JobResult | null {
  if (typeof r === 'string') {
    const at = r.indexOf(' : ');
    const name = (at >= 0 ? r.slice(0, at) : r).trim();
    return name
      ? { name, comment: at >= 0 ? r.slice(at + 3).trim() : '' }
      : null;
  }
  const o = r as { name?: string; comment?: string; unit?: string };
  const name = String(o?.name || '').trim();
  if (!name) return null;
  return { name, comment: String(o.comment || o.unit || '').trim() };
}

/**
 * One job's declared arguments, results, comment and write verdict.
 * @param sgbd - any case
 * @param job - any case
 * @param api
 * @returns
 * @throws CliError when the module or the job is not there
 */
export async function jobInfo(
  sgbd: string,
  job: string,
  api?: ApiFn
): Promise<JobInfo> {
  const R = loadRuntime();
  const target = sgbd.toLowerCase();
  const name = job.toUpperCase();
  const names = await sgbdJobNames(target, api);
  if (!names.some((n) => n.toUpperCase() === name)) {
    const near = names.filter((n) => n.toUpperCase().includes(name));
    throw new CliError(
      `${target} declares no job ${name}` +
        (near.length
          ? ` (did you mean ${near.slice(0, 6).join(', ')}?)`
          : ` (${names.length} jobs; bmweb sgbd jobs ${target} lists them)`)
    );
  }
  const info: JobInfo = {
    sgbd: target,
    job: name,
    write: R.isWriteJob(name),
    args: [],
    results: [],
    comment: '',
  };
  // a group carries only job names and tables
  if (await isGroupName(target, api)) return info;
  const c = client(api);
  const enc = encodeURIComponent(name);
  const a = (await c(`/api/ecu/${target}/arguments/${enc}`).catch(
    () => null
  )) as { arguments?: JobArgument[] } | JobArgument[] | null;
  const argRows = Array.isArray(a) ? a : a?.arguments || [];
  info.args = argRows
    .map((x) => ({
      name: String(x.ARG || x.name || '').trim(),
      type: String(x.ARGTYPE || x.type || '').trim(),
      comment: Object.keys(x)
        .filter((k) => /^ARGCOMMENT\d+$/.test(k))
        .sort(
          (p, q) => Number(p.replace(/\D/g, '')) - Number(q.replace(/\D/g, ''))
        )
        .map((k) => String(x[k] || '').trim())
        .filter((s) => s)
        .join(' '),
    }))
    .filter((x) => x.name);
  const r = (await c(`/api/ecu/${target}/results/${enc}`).catch(() => null)) as
    unknown[] | null;
  info.results = (Array.isArray(r) ? r : [])
    .map(normalizeResult)
    .filter((x): x is JobResult => !!x);
  // no job comment is exported: use a JOB_COMMENT result, else the first result's
  const jc = info.results.find((x) => /^JOB_?COMMENT/i.test(x.name));
  info.comment = jc ? jc.comment : (info.results[0]?.comment ?? '');
  return info;
}

/**
 * `job --info`: print a job's declaration.
 * @param sgbd
 * @param job
 * @param opts
 * @returns
 */
export async function jobInfoCommand(
  sgbd: string,
  job: string,
  opts: { json?: boolean; apiFn?: ApiFn } = {}
): Promise<string[]> {
  const info = await jobInfo(sgbd, job, opts.apiFn);
  if (opts.json) return [JSON.stringify(info, null, 2)];
  const out: string[] = [
    `${info.sgbd} ${info.job}${info.write ? '  [WRITE]' : ''}`,
  ];
  if (info.comment && info.comment !== info.results[0]?.comment)
    out.push(info.comment);
  out.push('', `arguments (${info.args.length})`);
  out.push(
    ...(info.args.length
      ? formatTable(
          info.args.map((a) => [a.name, a.type, a.comment]),
          undefined,
          '  '
        )
      : ['  none declared'])
  );
  out.push('', `results (${info.results.length})`);
  out.push(
    ...(info.results.length
      ? formatTable(
          info.results.map((r) => [r.name, r.comment]),
          undefined,
          '  '
        )
      : ['  none declared'])
  );
  return out;
}

/** Most names a table cell lists. */
export const NAME_LIST_MAX = 6;

/**
 * A list of names for one table cell, truncated with a count.
 * @param names
 * @returns
 */
function nameList(names: string[]): string {
  if (names.length <= NAME_LIST_MAX) return names.join(', ');
  return `${names.slice(0, NAME_LIST_MAX).join(', ')}, +${names.length - NAME_LIST_MAX} more`;
}

/**
 * `sgbd jobs`: every job the SGBD declares; WRITE marks jobs the app confirms.
 * @param sgbd - SGBD or group name
 * @param opts
 * @returns
 */
export async function sgbdJobsCommand(
  sgbd: string,
  opts: { json?: boolean; apiFn?: ApiFn } = {}
): Promise<string[]> {
  const R = loadRuntime();
  const target = sgbd.toLowerCase();
  const names = await sgbdJobNames(target, opts.apiFn);
  const group = await isGroupName(target, opts.apiFn);
  // a group has names only
  const infos: JobInfo[] = group
    ? names.map((n) => ({
        sgbd: target,
        job: n,
        write: R.isWriteJob(n),
        args: [],
        results: [],
        comment: '',
      }))
    : await Promise.all(names.map((n) => jobInfo(target, n, opts.apiFn)));
  if (opts.json)
    return [JSON.stringify({ sgbd: target, group, jobs: infos }, null, 2)];
  if (!infos.length) return [`${target} declares no jobs`];
  const rows = infos.map((i) => [
    i.job,
    nameList(i.args.map((a) => a.name)),
    nameList(i.results.map((r) => r.name)),
    (i.comment.split(/\r?\n/)[0] as string).trim(),
    i.write ? 'yes' : '',
  ]);
  const out = formatTable(rows, [
    'NAME',
    'ARGS',
    'RESULTS',
    'COMMENT',
    'WRITE',
  ]);
  const writes = infos.filter((i) => i.write).length;
  out.push(
    '',
    `${formatCount(infos.length)} job${infos.length === 1 ? '' : 's'}, ${formatCount(writes)} the app would ask about before sending` +
      (group ? ' (a group file carries job names, not declarations)' : '')
  );
  return out;
}

/**
 * An SGBD's own lookup tables (not the shared ones), name to rows.
 * @param sgbd - SGBD or group name
 * @param api
 * @returns
 * @throws CliError when the site ships no tables for it
 */
export async function sgbdTables(
  sgbd: string,
  api?: ApiFn
): Promise<Record<string, Record<string, unknown>[]>> {
  const target = sgbd.toLowerCase();
  if (await isGroupName(target, api)) {
    const doc = await loadGroupFile(target, api);
    return doc.tables || {};
  }
  const doc = (await dataFile(
    `data/sgbd-tables/${target}.json`,
    false,
    api
  )) as Record<string, Record<string, unknown>[]> | null;
  if (!doc || typeof doc !== 'object') {
    // throws if the SGBD itself is unknown
    await sgbdJobNames(target, api);
    return {};
  }
  return doc;
}

/**
 * A table's column names, in first-seen order across all rows.
 * @param rows
 * @returns
 */
export function tableColumns(rows: Record<string, unknown>[]): string[] {
  const cols: string[] = [];
  for (const row of rows || [])
    for (const k of Object.keys(row || {})) if (!cols.includes(k)) cols.push(k);
  return cols;
}

/**
 * `sgbd tables`: list the SGBD's lookup tables.
 * @param sgbd - SGBD or group name
 * @param opts
 * @returns
 */
export async function sgbdTablesCommand(
  sgbd: string,
  opts: { json?: boolean; apiFn?: ApiFn } = {}
): Promise<string[]> {
  const target = sgbd.toLowerCase();
  const tabs = await sgbdTables(target, opts.apiFn);
  const list: TableInfo[] = Object.keys(tabs)
    .sort()
    .map((name) => ({
      name,
      rows: (tabs[name] || []).length,
      columns: tableColumns(tabs[name] || []),
    }));
  if (opts.json)
    return [JSON.stringify({ sgbd: target, tables: list }, null, 2)];
  if (!list.length) return [`${target} carries no lookup tables`];
  const out = formatTable(
    list.map((t) => [t.name, t.rows, t.columns.length, nameList(t.columns)]),
    ['NAME', 'ROWS', 'COLS', 'COLUMNS']
  );
  out.push(
    '',
    `${formatCount(list.length)} table${list.length === 1 ? '' : 's'} (bmweb sgbd table ${target} <NAME> prints one)`
  );
  return out;
}

/**
 * `sgbd table`: print one table's rows.
 * @param sgbd - SGBD or group name
 * @param name - any case
 * @param opts
 * @returns
 * @throws CliError when the SGBD carries no such table
 */
export async function sgbdTableCommand(
  sgbd: string,
  name: string,
  opts: { json?: boolean; apiFn?: ApiFn } = {}
): Promise<string[]> {
  const target = sgbd.toLowerCase();
  const tabs = await sgbdTables(target, opts.apiFn);
  const want = name.toUpperCase();
  const key = Object.keys(tabs).find((k) => k.toUpperCase() === want);
  if (!key) {
    const near = Object.keys(tabs)
      .filter((k) => k.toUpperCase().includes(want))
      .sort();
    throw new CliError(
      `${target} carries no table ${name}` +
        (near.length
          ? ` (did you mean ${near.slice(0, 6).join(', ')}?)`
          : ` (bmweb sgbd tables ${target} lists them)`)
    );
  }
  const rows = tabs[key] || [];
  if (opts.json)
    return [JSON.stringify({ sgbd: target, table: key, rows }, null, 2)];
  const cols = tableColumns(rows);
  if (!cols.length) return [`${target} ${key}: no rows`];
  const out = formatTable(
    rows.map((r) => cols.map((c) => valueCell(r[c]))),
    cols
  );
  out.push(
    '',
    `${formatCount(rows.length)} row${rows.length === 1 ? '' : 's'} in ${key}`
  );
  return out;
}

/**
 * One table cell as text.
 * @param v
 * @returns
 */
function valueCell(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}
