// The server supplies cacheName and publicFiles for this exact release.
// Only the shared page and its public assets belong in the offline cache.
const cachePrefix = 'textdesk-practice-';
self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const existed = await caches.has(cacheName);
    const cache = await caches.open(cacheName);
    const requests = Object.entries(publicFiles).map(([path, integrity]) => new Request(
      new URL(path, self.location.origin), { cache:'reload', credentials:'omit', redirect:'error', integrity }
    ));
    try { await cache.addAll(requests); }
    catch (error) { if (!existed) await caches.delete(cacheName); throw error; }
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const old = (await caches.keys()).filter((name) => name.startsWith(cachePrefix) && name !== cacheName);
    await Promise.all(old.map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || request.headers.has('Authorization') || request.headers.has('Range')) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  const navigation = request.mode === 'navigate' && /^\/(?:practice\/?|history\/?|[rR]\/[a-zA-Z0-9]{10}\/?)?$/.test(url.pathname);
  const path = navigation ? '/' : url.pathname;
  if (!Object.hasOwn(publicFiles, path)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    return await cache.match(new URL(path, self.location.origin), {ignoreVary:true}) ?? fetch(request);
  })());
});
