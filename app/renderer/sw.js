// Service worker: offline shell and cached data.
// Shell files are network-first, in a cache renamed per release.
// Data payloads are cache-first, revalidated in the background, kept across releases.
// SHELL_CACHE is stamped with the commit at deploy.
const SHELL_CACHE = 'bmweb-shell-dev';
// Bump only to force every cached payload to be fetched again.
const DATA_CACHE = 'bmweb-data-v2';

// The Workshop program's files, which the page stores.
const WORKSHOP_CACHE = 'bmweb-workshop-program-v1';

// A shell or data cache this worker made under an earlier name. Caches the
// pages keep themselves (program packs, pictures, fetched files) are not.
function isOwnOldCache(name) {
  if (name === SHELL_CACHE || name === DATA_CACHE) return false;
  return /^bmweb-(?:shell-|data-v|v\d)/.test(name);
}

const CORE_ASSETS = ['./', './index.html', './manifest.webmanifest'];
// The page's scripts and styles, and the code parts loaded later; stamped at deploy.
const PRECACHE = [];

// Large data payloads; checked before the shell test since data/ holds .js files too.
function isDataRequest(url) {
  return (
    /\.(?:chassis|wiring|docs)$/i.test(url.pathname) ||
    url.pathname.includes('/api/chassis/') ||
    url.pathname.includes('/api/ecu-packs/') ||
    url.pathname.includes('/data/') ||
    /\.(?:json|json\.gz|png|jpg|jpeg|svg|gif|ico|pdf)(?:\?|$)/i.test(
      url.pathname
    )
  );
}

// Navigations and every script, style and font.
function isShellRequest(request, url) {
  if (request.mode === 'navigate') return true;
  return /\.(?:html|css|js|mjs|webmanifest|woff2?|ttf)(?:\?|$)/i.test(
    url.pathname
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(CORE_ASSETS).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter(isOwnOldCache).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
      .then(() => precache())
  );
});

// Keep every stamped file, so a part not opened yet still loads with no network.
async function precache() {
  const cache = await caches.open(SHELL_CACHE);
  await Promise.all(
    PRECACHE.map(async (path) => {
      try {
        if (await cache.match(path)) return;
        const res = await fetch(path, { cache: 'no-cache' });
        if (cacheable(res)) await cache.put(path, res);
      } catch {
        /* offline */
      }
    })
  );
}

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

function cacheable(res) {
  return res && res.status === 200 && res.type === 'basic';
}

async function networkFirst(request) {
  try {
    // Own files bypass the HTTP cache so a deploy shows on the next load.
    const own = new URL(request.url).origin === self.location.origin;
    // Navigations must not follow redirects; the browser refuses that answer.
    const fresh = own
      ? await fetch(request.url, {
          cache: 'no-cache',
          credentials: 'same-origin',
          redirect: request.mode === 'navigate' ? 'manual' : 'follow',
        })
      : await fetch(request);
    if (cacheable(fresh)) {
      const copy = fresh.clone();
      caches
        .open(SHELL_CACHE)
        .then((c) => c.put(request, copy))
        .catch(() => {});
    }
    return fresh;
  } catch (e) {
    const cached = await caches.match(request);
    if (cached) return ranged(request, cached);
    if (request.mode === 'navigate') {
      const shell =
        (await caches.match('./index.html')) || (await caches.match('./'));
      if (shell) return shell;
    }
    throw e;
  }
}

// Refresh a cached copy that has an ETag or Last-Modified.
async function revalidate(request, cached) {
  const etag = cached.headers.get('etag');
  const modified = cached.headers.get('last-modified');
  if (!etag && !modified) return;
  const headers = new Headers();
  if (etag) headers.set('If-None-Match', etag);
  if (modified) headers.set('If-Modified-Since', modified);
  try {
    const res = await fetch(request, { headers, cache: 'no-cache' });
    if (cacheable(res)) {
      const c = await caches.open(DATA_CACHE);
      await c.put(request, res);
    }
  } catch {
    /* offline */
  }
}

// The part of a kept whole file that a Range request asks for.
async function ranged(request, res) {
  const want = request.headers && request.headers.get('range');
  if (!want || !res || res.status !== 200) return res;
  const m = /^bytes=(\d*)-(\d*)$/.exec(want.trim());
  if (!m || (!m[1] && !m[2])) return res;
  const blob = await res.blob();
  const size = blob.size;
  const from = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const to = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  const headers = new Headers(res.headers);
  headers.set('Accept-Ranges', 'bytes');
  if (from > to || from >= size) {
    headers.set('Content-Range', `bytes */${size}`);
    headers.delete('Content-Length');
    return new Response(null, {
      status: 416,
      statusText: 'Range Not Satisfiable',
      headers,
    });
  }
  headers.set('Content-Range', `bytes ${from}-${to}/${size}`);
  headers.set('Content-Length', String(to - from + 1));
  return new Response(blob.slice(from, to + 1), {
    status: 206,
    statusText: 'Partial Content',
    headers,
  });
}

async function cacheFirst(request) {
  const cached = await caches.match(request, { cacheName: DATA_CACHE });
  if (cached) {
    revalidate(request, cached);
    return ranged(request, cached);
  }
  const fresh = await fetch(request);
  if (cacheable(fresh)) {
    const copy = fresh.clone();
    caches
      .open(DATA_CACHE)
      .then((c) => c.put(request, copy))
      .catch(() => {});
  }
  return fresh;
}

// The Workshop's pages share memory with their worker, which a browser allows
// only under these headers; the host sends none, so they are added here.
function isolated(res) {
  if (!res || res.status === 0) return res;
  const headers = new Headers(res.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

// A file of the Workshop: the kept program first, then the site.
async function workshopFile(request, url) {
  const kept = await caches.match(url.origin + url.pathname, {
    cacheName: WORKSHOP_CACHE,
  });
  if (kept) return isolated(await ranged(request, kept));
  if (request.method === 'GET' && isShellRequest(request, url))
    return isolated(await networkFirst(request));
  return isolated(await fetch(request));
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.url.startsWith('ws')) return;
  const url = new URL(request.url);
  if (
    url.origin === self.location.origin &&
    url.pathname.includes('/workshop/') &&
    (request.method === 'GET' || request.method === 'HEAD')
  ) {
    event.respondWith(workshopFile(request, url));
    return;
  }
  if (request.method !== 'GET') return;

  if (request.mode !== 'navigate' && isDataRequest(url)) {
    event.respondWith(cacheFirst(request));
  } else if (isShellRequest(request, url)) {
    event.respondWith(networkFirst(request));
  }
});
