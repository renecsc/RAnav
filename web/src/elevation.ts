/** Altitud del terreno desde las teselas DEM, también sin señal si están guardadas. */
import { decodeDem } from './core';
import { tileAt } from './site';
import { tileFetch } from './teselas';
import type { Pos } from './types';

const Z = 13;
const cache = new Map<string, Promise<Float32Array | null>>();

function tile(z: number, x: number, y: number) {
  const k = `${z}/${x}/${y}`;
  let t = cache.get(k);
  if (!t) {
    t = tileFetch(tileAt('dem', z, x, y)).then(async (r) => (r.ok ? decodeDem(new Uint8Array(await r.arrayBuffer())) : null)).catch(() => null);
    cache.set(k, t);
    if (cache.size > 40) cache.delete(cache.keys().next().value!);
    // Un fallo de red no debe quedar recordado.
    void t.then((v) => { if (!v) cache.delete(k); });
  }
  return t;
}

export async function elevation(p: Pos): Promise<number | null> {
  for (const z of [Z, 11, 9]) {
    const n = 2 ** z;
    const s = Math.sin((p.lat * Math.PI) / 180);
    const fx = ((p.lon + 180) / 360) * n;
    const fy = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n;
    const [tx, ty] = [Math.floor(fx), Math.floor(fy)];
    const d = await tile(z, tx, ty);
    if (!d) continue;
    const size = Math.sqrt(d.length);
    const [px, py] = [(fx - tx) * size - 0.5, (fy - ty) * size - 0.5];
    const at = (i: number, j: number) => d[Math.min(size - 1, Math.max(0, j)) * size + Math.min(size - 1, Math.max(0, i))];
    const [i, j] = [Math.floor(px), Math.floor(py)];
    const [u, v] = [px - i, py - j];
    return (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v;
  }
  return null;
}

/** Densifica la línea y le pone altitud del terreno para dibujar el perfil. */
export async function terrain(points: Pos[], total: number, samples = 160): Promise<Pos[]> {
  const step = Math.max(total / samples, 15);
  const out: Pos[] = [];
  const m = (a: Pos, b: Pos) => Math.hypot((b.lat - a.lat) * 111_000, (b.lon - a.lon) * 111_000 * Math.cos((a.lat * Math.PI) / 180));
  points.forEach((b, i) => {
    if (i > 0) {
      const a = points[i - 1];
      const n = Math.floor(m(a, b) / step);
      for (let k = 1; k <= n; k++) {
        const f = k / (n + 1);
        out.push({ lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f });
      }
    }
    out.push({ lat: b.lat, lon: b.lon });
  });
  return Promise.all(out.map(async (p) => ({ ...p, ele: (await elevation(p)) ?? undefined })));
}
