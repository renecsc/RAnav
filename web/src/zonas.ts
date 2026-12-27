/** Zonas guardadas en el teléfono: el mapa completo, en todos sus niveles de detalle. */
import { effect, signal } from '@preact/signals';
import * as db from './db';
import { legendKey, legendTile, TILES } from './leyendas';
import { log } from './log';
import { downloading } from './sensors';
import { tileAt } from './site';
import { mapSources } from './state';
import type { Pos } from './types';

export type Box = [number, number, number, number];
export interface Zone { id: string; name: string; box: Box; layers: string[]; created: number; updated: number; bytes: number }
export const zones = signal<Zone[]>([]);
db.keep('zonas', zones, (v) => (Array.isArray(v) ? (v as Zone[]) : []));

/** Zona que se está eligiendo sobre el mapa. */
export const picking = signal(false);
export interface Progress { zone: string; done: number; total: number; fail: number; bytes: number; abort: AbortController }
export const progress = signal<Progress | null>(null);
effect(() => { downloading.value = !!progress.value; });

type Tile = [source: string, z: number, x: number, y: number];
/** Relieve y leyendas van siempre: con ellos el teléfono dibuja las curvas y los nombres a cualquier escala. */
export const BASE = ['dem', 'leyendas'];
const FROM: Record<string, number> = { dem: 4, leyendas: 0 };
const KB: Record<string, number> = { dem: 78, leyendas: 9, satelite: 13 };
/** Condiciones de OpenFreeMap para guardar zonas: hasta 3.000 teselas y 50 MB por descarga, de a cuatro. */
const LEGEND_TILES = 3000, LEGEND_BYTES = 50e6, LEGEND_PARALLEL = 4;
const MAX_TILES = 20_000;

function rows(b: Box, z: number) {
  const n = 2 ** z;
  const y = (lat: number) => { const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n; };
  const c = (v: number) => Math.max(0, Math.min(n - 1, Math.floor(v)));
  return { x0: c(((b[0] + 180) / 360) * n), x1: c(((b[2] + 180) / 360) * n), y0: c(y(b[3])), y1: c(y(b[1])), n };
}
export function tilesOf(b: Box, layers: string[]): Tile[] {
  const out: Tile[] = [];
  for (const id of layers) {
    const src = mapSources.value.find((m) => m.id === id);
    if (!src) continue;
    for (let z = Math.max(src.minzoom, FROM[id] ?? 5); z <= src.maxzoom; z++) {
      const r = rows(b, z);
      // Una curva de nivel necesita también el relieve vecino: sin él, el borde de la zona queda en blanco.
      const m = id === 'dem' ? 1 : 0;
      for (let x = Math.max(0, r.x0 - m); x <= Math.min(r.n - 1, r.x1 + m); x++)
        for (let y = Math.max(0, r.y0 - m); y <= Math.min(r.n - 1, r.y1 + m); y++) out.push([id, z, x, y]);
    }
  }
  return out;
}
const key = ([id, z, x, y]: Tile) => (id === 'leyendas' ? legendKey(z, x, y) : tileAt(id, z, x, y));
export const megabytes = (t: Tile[]) => t.reduce((s, [id]) => s + (KB[id] ?? 35), 0) / 1000;
export const tooBig = (t: Tile[]) => t.length > MAX_TILES || t.filter((x) => x[0] === 'leyendas').length > LEGEND_TILES;
export const inZone = (p: Pos) => zones.value.some((z) => p.lon >= z.box[0] && p.lon <= z.box[2] && p.lat >= z.box[1] && p.lat <= z.box[3]);

/** Cuántas partes le faltan a cada zona. El sistema puede borrar lo guardado si se queda sin espacio. */
export async function missing(): Promise<Record<string, number>> {
  const have = new Set((await (await caches.open(TILES)).keys()).map((r) => r.url));
  return Object.fromEntries(zones.value.map((z) => [z.id, tilesOf(z.box, z.layers).filter((t) => !have.has(key(t))).length]));
}

async function fetchTile(t: Tile, signal: AbortSignal, renew: boolean): Promise<number> {
  const [id, z, x, y] = t;
  if (id === 'leyendas') return (await legendTile(z, x, y, signal, renew)).data.byteLength;
  const cache = await caches.open(TILES);
  const url = key(t);
  const hit = await cache.match(url); // el relieve y las imágenes no cambian
  if (hit) return (await hit.blob()).size;
  const r = await fetch(url, { signal });
  if (r.status === 404) { await cache.put(url, new Response(null)); return 0; } // fuera de la cobertura: no hay nada que esperar
  if (!r.ok) throw new Error(`${id} ${z}/${x}/${y}: ${r.status}`);
  const b = await r.blob();
  await cache.put(url, new Response(b, { headers: { 'content-type': b.type } }));
  return b.size;
}

/** Baja lo que falte de una zona. Devuelve cuántas partes no llegaron, o null si se detuvo. */
export async function save(z: Zone, renew = false): Promise<number | null> {
  if (progress.value) throw new Error('Ya hay una descarga en curso');
  const jobs = tilesOf(z.box, z.layers);
  if (tooBig(jobs)) throw new Error('La zona es muy grande: divídela en varias');
  const abort = new AbortController();
  progress.value = { zone: z.id, done: 0, total: jobs.length, fail: 0, bytes: 0, abort };
  if (!zones.value.some((x) => x.id === z.id)) zones.value = [...zones.value, z];
  await navigator.storage?.persist?.();
  let done = 0, bytes = 0, legendBytes = 0;
  const lost: Tile[] = [];
  const report = () => { if (progress.value) progress.value = { ...progress.value, done, bytes, fail: lost.length }; };
  const pool = async (list: Tile[], n: number, retry: boolean) => {
    let next = 0;
    await Promise.all(Array.from({ length: n }, async () => {
      while (next < list.length && !abort.signal.aborted) {
        const t = list[next++];
        try {
          if (t[0] === 'leyendas' && legendBytes > LEGEND_BYTES) throw new Error('La zona supera los 50 MB de leyendas: divídela en varias');
          const size = await fetchTile(t, abort.signal, renew);
          bytes += size;
          if (t[0] === 'leyendas') legendBytes += size;
          done++;
        } catch (e) {
          if (abort.signal.aborted) return;
          if (!lost.length && !retry) log('aviso', 'mapa', `Descarga de zona: ${e instanceof Error ? e.message : e}`);
          lost.push(t);
        }
        if ((done + lost.length) % 8 === 0) report();
      }
    }));
  };
  const both = (list: Tile[], retry: boolean) => Promise.all([
    pool(list.filter((t) => t[0] === 'leyendas'), LEGEND_PARALLEL, retry), pool(list.filter((t) => t[0] !== 'leyendas'), 6, retry),
  ]);
  try {
    // La señal en terreno va y viene: lo que falla se vuelve a pedir dos veces.
    await both(jobs, false);
    for (let i = 1; i <= 2 && lost.length && !abort.signal.aborted; i++) {
      await new Promise((ok) => setTimeout(ok, 1500 * i));
      await both(lost.splice(0), true);
    }
  } finally {
    progress.value = null;
  }
  log(lost.length ? 'aviso' : 'info', 'mapa', `Zona guardada: ${done} de ${jobs.length} partes, ${Math.round(bytes / 1e6)} MB${abort.signal.aborted ? ', detenida' : ''}`);
  zones.value = zones.value.map((x) => (x.id === z.id ? { ...x, bytes, updated: Date.now() } : x));
  return abort.signal.aborted ? null : lost.length;
}

/** Borra una zona sin tocar lo que comparte con otras. */
export async function dropZone(id: string) {
  const z = zones.value.find((x) => x.id === id);
  if (!z) return;
  if (progress.value?.zone === id) progress.value.abort.abort();
  zones.value = zones.value.filter((x) => x.id !== id);
  const keep = new Set(zones.value.flatMap((x) => tilesOf(x.box, x.layers).map(key)));
  const cache = await caches.open(TILES);
  await Promise.all(tilesOf(z.box, z.layers).map(key).filter((k) => !keep.has(k)).map((k) => cache.delete(k)));
}
