/* Krikbuzz Live service worker (bonus: PWA that works offline for the scorecard).
   - app shell: cache-first
   - scorecard/balls API: network-first, fall back to the last successful response
   - the WebSocket is never intercepted: on reconnect the client replays by seq */
const VERSION = 'krikbuzz-v2';
const SHELL = ['/', '/index.html', '/manifest.webmanifest', '/icon.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

const isCacheableApi = (url) => /\/api\/matches\/[^/]+\/(scorecard|balls|last-ball)/.test(url.pathname);

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.pathname.startsWith('/ws')) return;
  if (url.origin !== self.location.origin) return;

  // Never cache API responses the UI reads back after a write (predictions,
  // leaderboard, chat). Only the scorecard/balls read paths are cacheable, and
  // those are network-first. Everything else under /api goes straight to network.
  if (url.pathname.startsWith('/api/') && !isCacheableApi(url)) return;

  if (isCacheableApi(url)) {
    event.respondWith(
      fetch(request)
        .then((res) => {
          const copy = res.clone();
          caches.open(VERSION).then((cache) => cache.put(request, copy));
          return res;
        })
        .catch(() =>
          caches.match(request).then(
            (hit) =>
              hit ||
              new Response(JSON.stringify({ offline: true }), {
                status: 503,
                headers: { 'content-type': 'application/json' },
              })
          )
        )
    );
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(() => caches.match('/index.html')));
    return;
  }

  event.respondWith(
    caches.match(request).then(
      (hit) =>
        hit ||
        fetch(request).then((res) => {
          if (res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(VERSION).then((cache) => cache.put(request, copy));
          }
          return res;
        })
    )
  );
});
