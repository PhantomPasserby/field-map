// Saves the app itself so it opens with no signal. For each release, raise VERSION and the number in
// the app-N file names, here, in check() and in index.html.
const VERSION = 'fieldmap-7';
const FILES = ['./', 'index.html', 'app-7.css', 'app-7.js', 'app-7-nogo.js', 'maplibre-gl.js', 'maplibre-gl.css', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(check).then(() => self.skipWaiting())));
// The web host can briefly serve an old index.html beside new files. If so, give up: the working copy stays and the phone tries again later.
async function check() {
  for (const f of ['./', 'index.html']) {
    const page = await (await caches.match(f, { cacheName: VERSION })).text();
    if (!page.includes('app-7.js')) { await caches.delete(VERSION); throw new Error('Mixed versions'); }
  }
}
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('fieldmap-') && k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true, cacheName: VERSION }).then(r => r || fetch(e.request)));
});
