// Increase the version whenever the files in the survey shell change.
const cacheVersion = '43';
const cachePrefix = 'bosch-rilievo-' + self.registration.scope + '-';
const cacheName = cachePrefix + cacheVersion;
const home = new URL('./index.html', self.registration.scope).href;
const shell = new Set([
  './index.html',
  './app.css',
  './studio-palette.css',
  './borin-mark.svg',
  './drawesome-tools.svg',
  './app.mjs',
  './collections.mjs',
  './collection-archive.mjs',
  './photo-editor.mjs',
  './plan-view.mjs',
  './geometry.mjs',
  './ble.mjs',
  './cad-export.mjs',
  './dwg.mjs',
  './cad-dwg-runtime.mjs',
  './cad-dwg-runtime_bg.wasm.gz',
  './manifest.webmanifest',
  './icon.svg',
  './icon-192.png',
  './icon-512.png',
  './apple-touch-icon.png'
].map(path => new URL(path, self.registration.scope).href));

self.addEventListener('install', event => {
  // Cache the complete release in one operation. Activation waits for open work to finish.
  event.waitUntil(caches.open(cacheName).then(cache =>
    cache.addAll(Array.from(shell, url => new Request(url, { cache: 'reload' })))
  ));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name =>
      name.startsWith(cachePrefix) && name !== cacheName
    ).map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') event.waitUntil(self.skipWaiting());
  if (event.data?.type === 'GET_VERSION') event.ports[0]?.postMessage(cacheVersion);
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  url.search = '';
  url.hash = '';
  const page = event.request.mode === 'navigate' &&
    (url.href === home || url.href === self.registration.scope);
  if (!page && !shell.has(url.href)) return;

  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    return await cache.match(page ? home : url.href) || fetch(event.request);
  })());
});
