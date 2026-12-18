// Service worker: offline shell and cached data.
// Shell files are network-first, in a cache renamed per release.
// Data payloads are cache-first, revalidated in the background, kept across releases.
// SHELL_CACHE is stamped with the commit at deploy.
const SHELL_CACHE = 'bmweb-shell-dev';
// Bump only to force every cached payload to be fetched again.
const DATA_CACHE = 'bmweb-data-v2';

// Program packs fetched from the mirrors, and the Workshop program's files; kept across releases.
const PACK_CACHE = 'bmweb-program-packs-v1';
const WORKSHOP_CACHE = 'bmweb-workshop-program-v1';
const KEPT_CACHES = [DATA_CACHE, PACK_CACHE, WORKSHOP_CACHE];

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
        Promise.all(
          keys
            .filter((k) => k !== SHELL_CACHE && !KEPT_CACHES.includes(k))
            .map((k) => caches.delete(k))
        )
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
    if (cached) return cached;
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

async function cacheFirst(request) {
  const cached = await caches.match(request, { cacheName: DATA_CACHE });
  if (cached) {
    revalidate(request, cached);
    return cached;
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
  if (kept) return isolated(kept);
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
