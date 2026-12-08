// Service worker: offline shell and cached data.
// Shell files are network-first, in a cache renamed per release.
// Data payloads are cache-first, revalidated in the background, kept across releases.
// SHELL_CACHE is stamped with the commit at deploy.
const SHELL_CACHE = 'bmweb-shell-dev';
// Bump only to force every cached payload to be fetched again.
const DATA_CACHE = 'bmweb-data-v1';

const CORE_ASSETS = ['./', './index.html', './manifest.webmanifest'];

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
            .filter((k) => k !== SHELL_CACHE && k !== DATA_CACHE)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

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

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || request.url.startsWith('ws')) return;

  const url = new URL(request.url);
  if (request.mode !== 'navigate' && isDataRequest(url)) {
    event.respondWith(cacheFirst(request));
  } else if (isShellRequest(request, url)) {
    event.respondWith(networkFirst(request));
  }
});
