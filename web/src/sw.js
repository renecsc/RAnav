// Service worker: la app abre completa sin señal y las teselas vistas o
// descargadas quedan disponibles. El build completa la versión y la lista.
const SHELL = 'ranav-app-__VERSION__';
const TILES = 'ranav-teselas';
const FILES = __FILES__;
// Sin servidor propio, los mapas llegan directo de estas fuentes.
const REMOTE = __REMOTE__;
// La app puede vivir en una subcarpeta, como en GitHub Pages.
const HOME = new URL('./', self.location).href;
// En la app de Android la interfaz ya viene en el teléfono: aquí solo se guardan mapas.
const PACKED = self.location.hostname === 'appassets.androidplatform.net';

self.addEventListener('install', (e) => {
  if (PACKED) { self.skipWaiting(); return; }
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
  if (e.request.method !== 'GET' || url.pathname.endsWith('.apk')) return;
  if (url.href.startsWith(`${HOME}teselas/`) || REMOTE.some((r) => url.href.startsWith(r))) {
    e.respondWith(tile(e.request));
    return;
  }
  if (PACKED || !url.href.startsWith(HOME) || url.href.startsWith(`${HOME}api/`)) return;
  if (url.pathname.endsWith('/gestion.html')) return;
  const key = e.request.mode === 'navigate' ? HOME : e.request;
  e.respondWith(caches.open(SHELL).then((c) => c.match(key)).then((r) => r || fetch(e.request)));
});

// Tocar un aviso del mando abre RAnav donde ya estaba.
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((l) => (l[0] ? l[0].focus() : self.clients.openWindow(HOME))));
});
