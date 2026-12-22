// Keeps the whole app on the device, so it opens without a connection. The two placeholders are filled in by
// scripts/build-static.mjs. A new release is fetched in the background and used once every tab of the app is closed.

const PREFIX = 'cvgen-static-'; // other sites on the same github.io address share the cache storage
const CACHE = PREFIX + '__CACHE__';
const FILES = ['__FILES__'];

self.addEventListener('install', (event) => {
  // 'reload' goes past the browser's HTTP cache, so a release is never mixed with older files.
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: 'reload' })))));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith(PREFIX) && key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(
    caches
      .open(CACHE)
      .then((cache) => cache.match(request, { ignoreSearch: true }))
      .then((hit) => hit ?? fetch(request)),
  );
});
