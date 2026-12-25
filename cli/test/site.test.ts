// The site fetch: one cache per site, whole files only, and a cache that cannot be written is not fatal.
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import {
  configureSite,
  DEFAULT_API,
  siteCachePath,
  siteFetch,
  staleNotice,
} from '../src/site.ts';

const dir = mkdtempSync(join(tmpdir(), 'bmweb-site-'));
after(() => {
  configureSite({
    base: DEFAULT_API,
    refresh: false,
    env: process.env,
    fetchImpl: fetch,
  });
  rmSync(dir, { recursive: true, force: true });
});

/** A site that answers every path with its own URL, counting the calls. */
function echoSite() {
  const calls: string[] = [];
  const fetchImpl = (async (url: string) => {
    calls.push(String(url));
    return new Response(String(url), { status: 200 });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

test('data cached from one site is not served for another', async () => {
  const site = echoSite();
  configureSite({
    base: DEFAULT_API,
    refresh: false,
    env: { XDG_CACHE_HOME: dir },
    fetchImpl: site.fetchImpl,
  });
  await siteFetch('/api/x.json');
  configureSite({ base: 'http://localhost:8080/' });
  const other = await siteFetch('/api/x.json');
  assert.equal(await other.text(), 'http://localhost:8080/api/x.json');
  configureSite({ base: DEFAULT_API });
  const back = await siteFetch('/api/x.json');
  assert.equal(await back.text(), `${DEFAULT_API}api/x.json`);
  assert.equal(site.calls.length, 2, 'both copies are kept');
});

test('--refresh fetches a path once, not on every use', async () => {
  const site = echoSite();
  configureSite({
    base: DEFAULT_API,
    refresh: true,
    fetchImpl: site.fetchImpl,
  });
  await siteFetch('/api/groups.json');
  await siteFetch('/api/groups.json');
  assert.equal(site.calls.length, 1);
  configureSite({ refresh: false });
});

test('a cache directory that cannot be written does not fail the command', async () => {
  const blocked = join(dir, 'a-file');
  writeFileSync(blocked, '');
  const site = echoSite();
  configureSite({
    base: DEFAULT_API,
    env: { XDG_CACHE_HOME: blocked },
    fetchImpl: site.fetchImpl,
  });
  const r = await siteFetch('/api/x.json');
  assert.equal(r.status, 200);
  assert.equal(await r.text(), `${DEFAULT_API}api/x.json`);
});

test('no partial or temporary file is left beside a cached one', async () => {
  const site = echoSite();
  configureSite({
    base: DEFAULT_API,
    env: { XDG_CACHE_HOME: dir },
    fetchImpl: site.fetchImpl,
  });
  await siteFetch('/tidy/x.json');
  assert.deepEqual(readdirSync(join(siteCachePath('tidy/x.json'), '..')), [
    'x.json',
  ]);
});

test('an old copy used because the site is unreachable is said once', async () => {
  const site = echoSite();
  configureSite({
    base: DEFAULT_API,
    env: { XDG_CACHE_HOME: dir },
    fetchImpl: site.fetchImpl,
  });
  await siteFetch('/old.json');
  assert.equal(staleNotice(), null);
  const old = new Date(Date.now() - 2 * 24 * 3600 * 1000);
  utimesSync(siteCachePath('old.json'), old, old);
  configureSite({
    fetchImpl: (async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch,
  });
  assert.equal((await siteFetch('/old.json')).status, 200);
  assert.match(String(staleNotice()), /using the cached copy/);
  assert.equal(staleNotice(), null);
});
