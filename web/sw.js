// Keeps a copy of the app and always opens that copy first, so the page never
// waits for a connection. A new version is fetched beside it, checked as a whole,
// and takes over the next time the app opens.

// A digest of the files below. tools/stamp.mjs writes it when the site is
// published. While it says dev, files come from the network when there is one.
const VERSION = 'dev';
const CACHE = `lightdrop-${VERSION}`;
const FILES = ['./', 'app.js', 'ui.js', 'send.js', 'receive.js', 'connect.js', 'container.js', 'pattern.js', 'protect.js', 'codec.js',
  'tx-worker.js', 'rx-worker.js', 'build-worker.js', 'buzz.js', 'buzz-out.js',
  'buzz-worker.js', 'buzz-worklet.js', 'glow.js', 'glow-out.js', 'glow-worker.js',
  'melody.js', 'tone.js', 'tone-out.js', 'tone-speaker.js', 'tone-worker.js',
  'tone-worklet.js', 'note.js', 'note-send.js', 'note-receive.js', 'codec.wasm', 'style.css', 'fonts/inter.woff2',
  'icon.svg', 'icon-192.png', 'icon-512.png', 'manifest.webmanifest', 'qr.svg'];

const sha256 = async (b) => new Uint8Array(await crypto.subtle.digest('SHA-256', b));

/** All files or none, and only if they belong together. */
async function save() {
  const got = await Promise.all(FILES.map(async (f) => {
    const res = await fetch(new Request(f, { cache: 'reload' }));
    if (!res.ok) throw new Error(`${f}: ${res.status}`);
    return { f, res: res.clone(), sum: await sha256(await res.arrayBuffer()) };
  }));
  const all = await sha256(await new Blob(got.map((g) => g.sum)).arrayBuffer());
  const version = [...all.subarray(0, 4)].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (VERSION !== 'dev' && version !== VERSION) throw new Error('Files from two versions. The browser will try again.');
  const cache = await caches.open(CACHE);
  await Promise.all(got.map(({ f, res }) => cache.put(f, res)));
}

self.addEventListener('install', (e) => e.waitUntil(save()));

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((k) => Promise.all(k.filter((n) => n.startsWith('lightdrop-') && n !== CACHE).map((n) => caches.delete(n))))
    .then(() => self.clients.claim()));
});

// The page asks for this when it has just opened and nothing is under way. Other
// open tabs may be busy, and need the files they started with.
self.addEventListener('message', (e) => {
  if (e.data !== 'take over') return;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    .then((open) => { if (open.length < 2) return self.skipWaiting(); }));
});

self.addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const saved = async () => (await caches.open(CACHE)).match(request.mode === 'navigate' ? './' : request, { ignoreSearch: true });
    if (VERSION === 'dev') return fetch(request).catch(async (err) => { const hit = await saved(); if (hit) return hit; throw err; });
    return (await saved()) ?? fetch(request);
  })());
});
