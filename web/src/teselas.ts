/**
 * Mapas guardados en el teléfono. Por lo general los sirve el service worker (sw.js). La app de iPhone no
 * dispone de uno, así que ahí la propia interfaz busca primero lo guardado y guarda lo que baja.
 */
import * as maplibregl from 'maplibre-gl';
import { TILES } from './leyendas';

const OWN = !('serviceWorker' in navigator) && 'caches' in globalThis;
const PRE = 'guardado://';

/** Tesela guardada o, si falta, recién bajada. */
export async function tileFetch(url: string, signal?: AbortSignal): Promise<Response> {
  if (!OWN) return fetch(url, { signal });
  const cache = await caches.open(TILES);
  const hit = await cache.match(url);
  if (hit) return hit;
  const r = await fetch(url, { signal });
  if (r.ok) void cache.put(url, r.clone()).catch(() => {});
  return r;
}

/** Plantilla para MapLibre que pasa por lo guardado. */
export const kept = (template: string) => (OWN ? PRE + template : template);

export function setupTiles(dem: { manager: unknown }) {
  if (!OWN) return;
  const get = async (url: string, signal: AbortSignal) => {
    const r = await tileFetch(url, signal);
    if (!r.ok) throw new Error(`${url}: ${r.status}`);
    return r;
  };
  maplibregl.addProtocol('guardado', async (req, abort) => ({ data: await (await get(req.url.slice(PRE.length), abort.signal)).arrayBuffer() }));
  // Las curvas se calculan aquí mismo, con el relieve que ya esté en el teléfono.
  (dem.manager as { getTile: (url: string, abort: AbortController) => Promise<{ data: Blob }> }).getTile =
    async (url, abort) => ({ data: await (await get(url, abort.signal)).blob() });
}
export const contourWorker = !OWN;
