// Service Worker – macht die Web-App installierbar.
// Später kommen hier die Push-Nachrichten (Erinnerungen) rein.

const CACHE = 'clips-v6';
const ASSETS = ['./', 'index.html', 'style.css', 'app.js', 'api.js', 'config.js', 'spring.js', 'sheet.js', 'tour.js',
  'manifest.webmanifest', 'icon.svg', 'apple-touch-icon.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
  );
  self.clients.claim();
});

// Netzwerk zuerst, Cache nur als Notlösung (damit Updates sofort ankommen).
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' }) // immer beim Server nachfragen → Updates kommen sofort an
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request))
  );
});
