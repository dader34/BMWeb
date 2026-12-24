/**
 * @file The `search` command: the app's job search over the site's index,
 * cached and refreshed daily or on --refresh.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { CliError } from './args.ts';
import { CACHE_MAX_AGE_MS, indexCachePath, writeCached } from './cache.ts';
import { formatTable } from './table.ts';
import {
  loadRuntime,
  type SearchHit,
  type SearchIndex,
  type SearchResult,
} from './runtime.ts';

export { cacheDir, indexCachePath } from './cache.ts';

/** The hosted app. */
export const SITE = 'https://bmweb.danner.ink/';

export const INDEX_URL = `${SITE}api/search-index.json.gz`;

/** A cached index older than this is refreshed. */
export const INDEX_MAX_AGE_MS = CACHE_MAX_AGE_MS;

export interface LoadIndexOptions {
  /** ignore the cache's age */
  refresh?: boolean;
  /** default: global fetch */
  fetchImpl?: typeof fetch;
  /** for the cache location */
  env?: NodeJS.ProcessEnv;
  warn?: (line: string) => void;
}

/**
 * Parse the gzipped index and check its format version.
 * @param gz
 * @returns
 */
export function parseIndex(gz: Uint8Array): SearchIndex {
  const R = loadRuntime();
  let doc: SearchIndex;
  try {
    doc = JSON.parse(gunzipSync(gz).toString('utf8')) as SearchIndex;
  } catch {
    throw new CliError('the search index is not readable (not gzipped JSON)');
  }
  if (!doc || doc.v !== R.SEARCH_INDEX_VERSION)
    throw new CliError(
      `the search index is format v${doc && doc.v}; this bmweb-cli reads v${R.SEARCH_INDEX_VERSION} (update the package)`
    );
  return doc;
}

/**
 * The index from the cache when fresh, else fetched; a failed fetch falls back to a stale copy.
 * @param opts
 * @returns
 */
export async function loadIndex(
  opts: LoadIndexOptions = {}
): Promise<SearchIndex> {
  const env = opts.env || process.env;
  const file = indexCachePath(env);
  const warn = opts.warn || ((line: string) => console.error(line));
  const have = existsSync(file);
  const fresh = have && Date.now() - statSync(file).mtimeMs < INDEX_MAX_AGE_MS;
  if (have && fresh && !opts.refresh) {
    try {
      return parseIndex(readFileSync(file));
    } catch {
      /* damaged or another format: fetch it again */
    }
  }
  const doFetch = opts.fetchImpl || fetch;
  let bytes: Uint8Array | null = null;
  let why = '';
  try {
    const r = await doFetch(INDEX_URL);
    if (r.ok) bytes = new Uint8Array(await r.arrayBuffer());
    else why = `HTTP ${r.status}`;
  } catch (e) {
    why = String((e as Error).message || e);
  }
  if (bytes) {
    const index = parseIndex(bytes);
    writeCached(file, bytes);
    return index;
  }
  if (have) {
    warn(
      `bmweb: could not refresh the search index (${why}); using the cached copy`
    );
    return parseIndex(readFileSync(file));
  }
  throw new CliError(
    `could not fetch the search index from ${INDEX_URL} (${why})`
  );
}

/** One hit, as JSON output. */
export interface SearchRow {
  chassis: string;
  sgbd: string;
  module: string;
  code: string;
  kind: 'key' | 'screen';
  key: string | null;
  menu: string | null;
  screen: string | null;
  label: string;
  title: string;
  jobs: string[];
  writes: boolean;
  link: string | null;
  score: number;
}

/**
 * A hit's deep link on the hosted site, or null when no chassis carries the module.
 * @param hit
 * @param chassis
 * @returns
 */
export function hitLink(hit: SearchHit, chassis: string): string | null {
  const R = loadRuntime();
  const route = R.searchHitRoute(hit, chassis);
  return route ? `${SITE}#${route}` : null;
}

/**
 * Flatten a search result into rows.
 * @param result - from searchRun
 * @returns
 */
export function searchRows(result: SearchResult): SearchRow[] {
  const rows: SearchRow[] = [];
  for (const g of result.groups)
    for (const m of g.modules)
      for (const h of m.hits) {
        const e = h.entry;
        rows.push({
          chassis: g.chassis,
          sgbd: m.module.sgbd,
          module: m.module.label,
          code: m.module.code,
          kind: e.t === 'k' ? 'key' : 'screen',
          key: e.t === 'k' && e.n != null ? keyText(e.n) : null,
          menu: e.t === 'k' ? e.m || null : null,
          screen: e.s || null,
          label: h.label,
          title: h.sub,
          jobs: h.jobs,
          writes: !!e.w,
          link: hitLink(h, g.chassis),
          score: h.score,
        });
      }
  return rows;
}

/**
 * The F-key name for a key number.
 * @param n - 11..20 for the shifted bank
 * @returns 'F3' or 'Shift+F3'
 */
function keyText(n: number): string {
  return n > 10 ? `Shift+F${n - 10}` : `F${n}`;
}

/**
 * `search`: run the query and print the results.
 * @param query - all words must match
 * @param opts
 * @returns lines to print
 */
export function runSearch(
  query: string,
  opts: { chassis?: string; limit?: number; json?: boolean; index: SearchIndex }
): string[] {
  const R = loadRuntime();
  if (!R.searchTerms(query).length)
    throw new CliError('the query needs at least two characters');
  const result = R.searchRun(opts.index, query, {
    chassis: opts.chassis,
    max: opts.limit,
  });
  const rows = searchRows(result);
  if (opts.json)
    return [
      JSON.stringify(
        { query, total: result.total, shown: result.shown, rows },
        null,
        2
      ),
    ];
  if (!rows.length) return [`no results for "${query}"`];
  const out: string[] = [];
  for (const g of result.groups) {
    out.push(
      g.chassis || '(modules no car carries; open them by name in the app)'
    );
    for (const m of g.modules) {
      const head = [
        m.module.sgbd,
        m.module.label,
        m.module.code ? `(${m.module.code})` : '',
      ]
        .filter(Boolean)
        .join('  ');
      out.push(`  ${head}`);
      const table = m.hits.map((h) => {
        const e = h.entry;
        const what = e.t === 'k' && e.n != null ? keyText(e.n) : 'screen';
        const label = h.label + (h.sub ? `  (${h.sub})` : '');
        const jobs = h.jobs.join(', ') + (e.w ? '  [WRITE]' : '');
        const link = hitLink(h, g.chassis) || '(not openable)';
        return [what, label, jobs, link];
      });
      out.push(...formatTable(table, undefined, '    '));
    }
    out.push('');
  }
  out.push(
    result.shown < result.total
      ? `${result.shown} of ${result.total} results shown (raise --limit for more)`
      : `${result.total} result${result.total === 1 ? '' : 's'}`
  );
  return out;
}
