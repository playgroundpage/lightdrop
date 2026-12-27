// Keeps a copy of the app so it opens without a connection. The network copy
// wins when there is one, so updates arrive on the next visit.
const CACHE = 'lightdrop-7';
const FILES = ['./', 'app.js', 'ui.js', 'send.js', 'receive.js', 'connect.js', 'container.js', 'pattern.js', 'protect.js', 'codec.js',
  'tx-worker.js', 'rx-worker.js', 'build-worker.js', 'buzz.js', 'buzz-out.js',
  'buzz-worker.js', 'buzz-worklet.js', 'glow.js', 'glow-out.js', 'glow-worker.js',
  'melody.js', 'tone.js', 'tone-out.js', 'tone-speaker.js', 'tone-worker.js',
  'tone-worklet.js', 'note.js', 'note-send.js', 'note-receive.js', 'codec.wasm', 'style.css', 'fonts/inter.woff2',
  'icon.svg', 'icon-192.png', 'icon-512.png', 'manifest.webmanifest', 'qr.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE)
    .then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((k) => Promise.all(k.filter((n) => n.startsWith('lightdrop-') && n !== CACHE).map((n) => caches.delete(n))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(e.request);
      if (res.ok) await cache.put(e.request, res.clone());
      return res;
    } catch (err) {
      const hit = await cache.match(e.request, { ignoreSearch: true });
      if (hit) return hit;
      throw err;
    }
  })());
});
