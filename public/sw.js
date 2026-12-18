// App-shell service worker. Content (sheets/stems) is cached separately by the app in 'bandroom-content-v1'.
const VERSION = 'shell-v63';
const SHELL = [
  './', 'index.html', 'app.css', 'config.js', 'manifest.webmanifest',
  'js/app.js', 'js/audio.js', 'js/sync.js', 'js/sheet.js', 'js/theory.js', 'js/chart.js', 'js/score.js', 'js/live.js', 'js/clock.js', 'js/relay.js', 'js/outputs.js', 'js/cloud.js', 'js/mixer.js', 'js/countgen.js', 'js/lyrics.js', 'js/i18n.js', 'js/i18n-en.js', 'vendor/qrcode.js', 'vendor/peerjs.min.js', 'vendor/nosleep.min.js',
  'vendor/vexflow/vexflow-bravura.js',
  'vendor/pdfjs/pdf.min.js', 'vendor/pdfjs/pdf.worker.min.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting())); // 'reload': never precache a stale copy from the browser's HTTP cache
});
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('shell-') && k !== VERSION) await caches.delete(k);
    await self.clients.claim();
  })());
});
self.addEventListener('message', (e) => { if (e.data === 'skipWaiting') self.skipWaiting(); });

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.includes('/content/')) {
    if (url.search) return; // versioned downloads (?v=hash) and library.json?t= always hit the network
    // content: serve from offline cache if present, else network
    e.respondWith(caches.open('bandroom-content-v1').then(c => c.match(url.origin + url.pathname)).then(r => r || fetch(e.request)));
    return;
  }
  // shell: cache-first, refresh in background (stale-while-revalidate)
  e.respondWith((async () => {
    const c = await caches.open(VERSION);
    const hit = await c.match(e.request, { ignoreSearch: true });
    // revalidate with the server, never refresh the cache from a stale HTTP-cache copy (Pages caches 10 min)
    let req = e.request; try { if (req.mode !== 'navigate') req = new Request(req, { cache: 'no-cache' }); } catch {}
    const net = fetch(req).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; }).catch(() => null);
    if (hit) { e.waitUntil(net); return hit; }
    const r = await net;
    return r || (e.request.mode === 'navigate' ? c.match('index.html') : Response.error());
  })());
});
