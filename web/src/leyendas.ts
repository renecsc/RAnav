/**
 * Teselas vectoriales de OpenStreetMap (OpenFreeMap): agua, caminos, senderos y nombres.
 * Se dibujan en el teléfono, así que una sola descarga sirve para cualquier acercamiento.
 */
import { tileAt } from './site';

export const TILES = 'ranav-teselas';
const REMOTE = tileAt('leyendas', 0, 0, 0).includes('openfreemap.org');
/** OpenFreeMap publica cada semana en una dirección nueva: se guarda con una fija para no perder lo descargado. */
const keyOf = (z: number, x: number, y: number) => (REMOTE ? `https://tiles.openfreemap.org/planet/${z}/${x}/${y}.pbf` : tileAt('leyendas', z, x, y));
export const legendKey = keyOf;

const DAY = 86_400_000;
let asking: Promise<string> | null = null;
/** Dirección vigente de las teselas. */
function template(renew = false): Promise<string> {
  const saved = JSON.parse(localStorage.getItem('leyendas') ?? 'null') as { url: string; t: number } | null;
  if (saved && !renew && Date.now() - saved.t < DAY) return Promise.resolve(saved.url);
  asking ??= fetch('https://tiles.openfreemap.org/planet')
    .then(async (r) => {
      if (!r.ok) throw new Error(`Leyendas: el servicio respondió ${r.status}`);
      const url = ((await r.json()) as { tiles: string[] }).tiles[0];
      localStorage.setItem('leyendas', JSON.stringify({ url, t: Date.now() }));
      return url;
    })
    .catch((e) => { if (saved && !renew) return saved.url; throw e; })
    .finally(() => { asking = null; });
  return asking;
}

async function download(z: number, x: number, y: number, signal?: AbortSignal): Promise<Response> {
  const ask = async (renew: boolean) => fetch(REMOTE
    ? (await template(renew)).replace('{z}', `${z}`).replace('{x}', `${x}`).replace('{y}', `${y}`)
    : keyOf(z, x, y), { signal });
  let r = await ask(false);
  if (r.status === 404 && REMOTE) r = await ask(true); // se retiró la edición de la semana anterior
  if (r.status === 404) return new Response(new ArrayBuffer(0)); // en el mar no hay datos
  if (!r.ok) throw new Error(`Leyendas ${z}/${x}/${y}: ${r.status}`);
  return r;
}

/** Tesela guardada o, si falta, recién bajada. `renew` la vuelve a bajar aunque esté. */
export async function legendTile(z: number, x: number, y: number, signal?: AbortSignal, renew = false): Promise<{ data: ArrayBuffer; fresh: boolean }> {
  const cache = await caches.open(TILES);
  const key = keyOf(z, x, y);
  const hit = renew ? undefined : await cache.match(key);
  if (hit) return { data: await hit.arrayBuffer(), fresh: false };
  const data = await (await download(z, x, y, signal)).arrayBuffer();
  await cache.put(key, new Response(data.slice(0), { headers: { 'content-type': 'application/vnd.mapbox-vector-tile' } }));
  return { data, fresh: true };
}

/** Para MapLibre: leyendas://z/x/y */
export async function legendProtocol(req: { url: string }, abort: AbortController) {
  const [z, x, y] = req.url.split('/').slice(-3).map(Number);
  return { data: (await legendTile(z, x, y, abort.signal)).data };
}
