/**
 * @file The runtime's `window.fetch`: site-relative paths come from the
 * hosted site (or --api), cached on disk for a day; absolute URLs pass through.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { CACHE_MAX_AGE_MS, cacheDir, writeCached } from './cache.ts';

/** The default data source. */
export const DEFAULT_API = 'https://bmweb.danner.ink/';

/** Site fetch settings, set from flags before the runtime loads. */
export interface SiteConfig {
  /** base URL, with a trailing slash */
  base: string;
  /** ignore the cache's age */
  refresh: boolean;
  /** for the cache location */
  env: NodeJS.ProcessEnv;
  /** network fetch (tests pass a fake) */
  fetchImpl: typeof fetch;
}

/** The current settings. */
const config: SiteConfig = {
  base: DEFAULT_API,
  refresh: false,
  env: process.env,
  fetchImpl: (...a) => fetch(...a),
};

/** Files fetched since the settings last changed; --refresh skips them. */
const refreshed = new Set<string>();

/** Whether an out-of-date copy stood in for a failed fetch. */
let staleUsed = false;

/**
 * The warning that old data was used, once.
 * @returns null when none was
 */
export function staleNotice(): string | null {
  if (!staleUsed) return null;
  staleUsed = false;
  return `bmweb: could not refresh the module data from ${config.base}; using the cached copy`;
}

/**
 * Change the site fetch settings.
 * @param opts
 */
export function configureSite(opts: Partial<SiteConfig>): void {
  refreshed.clear();
  if (opts.base !== undefined) config.base = normalizeBase(opts.base);
  if (opts.refresh !== undefined) config.refresh = opts.refresh;
  if (opts.env !== undefined) config.env = opts.env;
  if (opts.fetchImpl !== undefined) config.fetchImpl = opts.fetchImpl;
}

/**
 * The current settings, read-only.
 * @returns
 */
export function siteConfig(): Readonly<SiteConfig> {
  return config;
}

/**
 * A base URL with a trailing slash.
 * @param base
 * @returns
 */
export function normalizeBase(base: string): string {
  const s = String(base || '').trim();
  return s.endsWith('/') ? s : `${s}/`;
}

/**
 * A fetch input as a site-relative path.
 * @param input
 * @returns no leading slash; null for an absolute URL
 */
export function sitePath(input: string | URL | Request): string | null {
  const url =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : input.url;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) return null;
  return url.replace(/^\/+/, '');
}

/**
 * Where a site path is cached; each site has its own folder.
 * @param rel - site-relative
 * @param env
 * @returns
 */
export function siteCachePath(rel: string, env = config.env): string {
  // the site serves no query-dependent data
  const clean = rel.split('?')[0] as string;
  const site =
    config.base === DEFAULT_API
      ? 'site'
      : `site-${createHash('sha256').update(config.base).digest('hex').slice(0, 16)}`;
  return join(cacheDir(env), site, ...clean.split('/'));
}

/**
 * Fetch a site path through the cache; a failed fetch falls back to a stale copy.
 * @param rel - site-relative
 * @returns
 */
export async function siteGet(
  rel: string
): Promise<{ status: number; bytes: Uint8Array | null; fromCache: boolean }> {
  const file = siteCachePath(rel);
  const have = existsSync(file);
  const fresh = have && Date.now() - statSync(file).mtimeMs < CACHE_MAX_AGE_MS;
  if (have && fresh && (!config.refresh || refreshed.has(file)))
    return { status: 200, bytes: readFileSync(file), fromCache: true };
  let status = 0;
  let bytes: Uint8Array | null = null;
  try {
    const r = await config.fetchImpl(`${config.base}${rel}`);
    status = r.status;
    if (r.ok) bytes = new Uint8Array(await r.arrayBuffer());
  } catch {
    status = 0;
  }
  if (bytes) {
    writeCached(file, bytes);
    refreshed.add(file);
    return { status: 200, bytes, fromCache: false };
  }
  if (have && status !== 404) {
    staleUsed = true;
    return { status: 200, bytes: readFileSync(file), fromCache: true };
  }
  return { status: status || 503, bytes: null, fromCache: false };
}

/**
 * The runtime's `window.fetch`.
 * @param input
 * @param init - used for absolute URLs only
 * @returns
 */
export async function siteFetch(
  input: string | URL | Request,
  init?: RequestInit
): Promise<Response> {
  const rel = sitePath(input);
  if (rel === null) return config.fetchImpl(input as string, init);
  const r = await siteGet(rel);
  if (!r.bytes)
    return new Response(JSON.stringify({ error: `${rel}: HTTP ${r.status}` }), {
      status: r.status,
      statusText: r.status === 404 ? 'Not Found' : 'Unavailable',
    });
  return new Response(r.bytes, { status: 200 });
}
