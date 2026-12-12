/* Service worker: precaches the app shell + WASM engine so scanning works offline.
 * Strategy: network-first for app code (fresh when online, cached when offline),
 * cache-first for the large vendored WASM files. Bump VERSION on release. */
const VERSION = 'bscan-v1';
const SHELL = [
  './',
  './index.html',
  './styles.css',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './src/ui/app.js',
  './src/ui/overlay.js',
  './src/core/camera.js',
  './src/core/dedupe.js',
  './src/core/detector.js',
  './src/core/detector.worker.js',
  './src/core/export.js',
  './src/core/feedback.js',
  './src/core/formats.js',
  './src/core/geometry.js',
  './src/core/scanner.js',
  './src/core/session.js',
  './src/core/settings.js',
  './vendor/barcode-detector.iife.js',
  './vendor/zxing_reader.wasm',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION).then((c) => c.addAll(SHELL)).then(async () => {
      // First install: activate immediately. Updates wait for the page to ask (see app.js).
      if (!(await self.clients.matchAll()).length) self.skipWaiting();
    }),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'skipWaiting') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;

  if (url.pathname.includes('/vendor/')) {
    event.respondWith(caches.match(req).then((hit) => hit || fetchAndCache(req)));
    return;
  }
  event.respondWith(
    fetchAndCache(req).catch(async () => {
      const hit = await caches.match(req, { ignoreSearch: true });
      if (hit) return hit;
      if (req.mode === 'navigate') return caches.match('./index.html');
      return Response.error();
    }),
  );
});

async function fetchAndCache(req) {
  const res = await fetch(req);
  if (res.ok && res.type === 'basic') {
    const copy = res.clone();
    caches.open(VERSION).then((c) => c.put(req, copy));
  }
  return res;
}
