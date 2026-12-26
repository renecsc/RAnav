// Service worker: la app abre completa sin señal y las teselas vistas o
// descargadas quedan disponibles. El build completa la versión y la lista.
const SHELL = 'ranav-app-__VERSION__';
const TILES = 'ranav-teselas';
const FILES = __FILES__;

self.addEventListener('install', (e) => {
  // 'reload' evita guardar una copia vieja desde la caché HTTP.
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((ks) => Promise.all(ks.filter((k) => k.startsWith('ranav-app-') && k !== SHELL).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (e) => {
  if (e.data === 'actualizar') self.skipWaiting();
});

async function tile(req) {
  const cache = await caches.open(TILES);
  const hit = await cache.match(req.url);
  if (hit) return hit;
  try {
    const r = await fetch(req);
    if (r.ok) cache.put(req.url, r.clone()).catch(() => {});
    return r;
  } catch {
    return new Response(null, { status: 504 });
  }
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (url.pathname.startsWith('/teselas/')) {
    e.respondWith(tile(e.request));
    return;
  }
  const key = e.request.mode === 'navigate' ? '/' : e.request;
  e.respondWith(caches.open(SHELL).then((c) => c.match(key)).then((r) => r || fetch(e.request)));
});
