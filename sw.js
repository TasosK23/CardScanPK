// Network first for the app's own files, cached copy when offline. Card data is never cached here.
const CACHE = 'cardscannerpk-v38';
const FILES = ['./', 'index.html', 'style.css', 'prices.js', 'app.js', 'update.js', 'scan.js', 'numread.js', 'matcher-worker.js', 'matcher.wasm', 'manifest.json', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  if (new URL(e.request.url).pathname.endsWith('version.json')) return; // always from the network
  e.respondWith(fetch(e.request.url, { cache: 'no-cache' }).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return res;
  }).catch(() => caches.match(e.request)));
});
