/**
 * @file The CLI's cache directory: $XDG_CACHE_HOME/bmweb-cli or ~/.cache/bmweb-cli.
 */
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/** A cached file older than this is refreshed. */
export const CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * The cache directory.
 * @param env
 * @returns
 */
export function cacheDir(env: NodeJS.ProcessEnv = process.env): string {
  const base =
    env.XDG_CACHE_HOME && env.XDG_CACHE_HOME.trim()
      ? env.XDG_CACHE_HOME
      : join(homedir(), '.cache');
  return join(base, 'bmweb-cli');
}

/**
 * Write a cached file whole; a cache that cannot be written is skipped.
 * @param file
 * @param bytes
 */
export function writeCached(file: string, bytes: Uint8Array): void {
  const part = `${file}.${process.pid}.part`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(part, bytes);
    renameSync(part, file);
  } catch {
    try {
      rmSync(part, { force: true });
    } catch {
      /* nothing was written */
    }
  }
}

/**
 * The cached search index file.
 * @param env
 * @returns
 */
export function indexCachePath(env: NodeJS.ProcessEnv = process.env): string {
  return join(cacheDir(env), 'search-index.json.gz');
}
