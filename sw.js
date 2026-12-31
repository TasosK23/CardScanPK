// Network first for the app's own files, cached copy when offline. Card data is kept separately.
const CACHE = 'cardscannerpk-v49';
const FILES = ['./', 'index.html', 'style.css', 'prices.js', 'psa.js', 'spend.js', 'app.js', 'update.js', 'scan.js', 'numread.js', 'neural-worker.js', 'manifest.json', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
// These two headers let the recognition networks use several processor cores, which makes scanning
// much quicker. "credentialless" still allows card pictures from other sites.
function isolated(res) {
  if (!res || res.status === 0) return res;
  const headers = new Headers(res.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'credentialless');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  if (new URL(e.request.url).pathname.endsWith('version.json')) return; // always from the network
  // The recognition networks are large and do not change: fetched once, then kept across app updates.
  if (/\/(vendor|models)\//.test(e.request.url)) {
    e.respondWith(caches.open('cardnet-v1').then(async c => await c.match(e.request) || fetch(e.request).then(res => {
      if (res.ok) c.put(e.request, res.clone());
      return res;
    // untouched, so the browser can keep the compiled form; only scripts need the headers
    })).then(res => /\.m?js$/.test(new URL(e.request.url).pathname) ? isolated(res) : res));
    return;
  }
  e.respondWith(fetch(e.request.url, { cache: 'no-cache' }).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return res;
  }).catch(() => caches.match(e.request)).then(isolated));
});
