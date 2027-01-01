/* Opens instantly from the saved copy, online or not. When the version below changes,
   the new files are fetched in the background and appear the next time the app is opened. */
const CACHE = 'prayer-hours-aa430ba53f';
const FILES = ['./', 'app.js', 'verses.js', 'theme.js', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => e.waitUntil(
  caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('prayer-hours-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET' || new URL(r.url).origin !== location.origin) return;
  e.respondWith(caches.open(CACHE).then(c => c.match(r.mode === 'navigate' ? './' : r, { ignoreSearch: true })).then(hit => hit || fetch(r)));
});
