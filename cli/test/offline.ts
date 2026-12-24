// Loaded before every test: fetches leave this machine only as failures, and the cache is a folder of its own.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const LOCAL = new Set(['127.0.0.1', 'localhost', '[::1]']);
const real = globalThis.fetch;

globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (!LOCAL.has(url.hostname))
    return Promise.reject(new Error(`tests are offline: ${url.href}`));
  return real(input, init);
}) as typeof fetch;

const cache = mkdtempSync(join(tmpdir(), 'bmweb-cli-test-'));
process.env.XDG_CACHE_HOME = cache;
process.on('exit', () => rmSync(cache, { recursive: true, force: true }));
