// Service Worker – macht die Web-App installierbar.
// Zeigt außerdem die Push-Erinnerungen an (unten).

const CACHE = 'clips-v9';
const ASSETS = ['./', 'index.html', 'style.css', 'app.js', 'api.js', 'config.js', 'spring.js', 'sheet.js', 'tour.js', 'push.js',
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

// ---------- Push-Erinnerungen ----------
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data.json(); } catch { /* leere Nachricht */ }
  e.waitUntil(self.registration.showNotification(d.title || 'Clips', {
    body: d.body || 'Zeit für deinen Clip.', tag: d.tag, renotify: !!d.tag, icon: 'icon-192.png', badge: 'icon-192.png',
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) =>
    cs.length ? cs[0].focus() : self.clients.openWindow('./')));
});
