// Service worker: la app abre completa sin señal y las teselas vistas o
// descargadas quedan disponibles. El build completa la versión y la lista.
const SHELL = 'ranav-app-2486d0624ce4';
const TILES = 'ranav-teselas';
const FILES = ["./","./manifest.webmanifest","./icono.svg","./icono-192.png","./icono-512.png","./assets/index-Qp4Xcdn8.js","./assets/atkinson-hyperlegible-next-latin-400-normal-HfCMGMWj.woff2","./assets/atkinson-hyperlegible-next-latin-700-normal-Dh7N7pbe.woff2","./assets/b612-latin-400-normal-JZn14utl.woff2","./assets/b612-latin-700-normal-B9geDliz.woff2","./assets/b612-mono-latin-400-normal-DWc7dcLw.woff2","./assets/b612-mono-latin-700-normal-CtUAkeFz.woff2","./assets/barlow-semi-condensed-latin-400-normal-hvFmwPWG.woff2","./assets/barlow-semi-condensed-latin-700-normal-BpK2bxWS.woff2","./assets/index-DahbigO5.css","./assets/lexend-latin-400-normal-Y_rpdeGt.woff2","./assets/lexend-latin-700-normal-BlvzXogP.woff2","./assets/maplibre-gl-worker-BPA7b1nu.js","./assets/overpass-latin-400-normal-CKcfp52q.woff2","./assets/overpass-latin-700-normal-D-8DMMAG.woff2","./assets/ranav_wasm_bg-CS7aJxEY.wasm"];
// Sin servidor propio, los mapas llegan directo de estas fuentes.
const REMOTE = ["https://s3.amazonaws.com/elevation-tiles-prod/terrarium/","https://tile.opentopomap.org/","https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2025_3857/default/g/","https://tile.openstreetmap.org/"];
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
