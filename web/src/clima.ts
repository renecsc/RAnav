/** Clima: pide, guarda para usar sin señal y dibuja en el mapa. */
import { batch, computed, effect, signal } from '@preact/signals';
import type * as maplibregl from 'maplibre-gl';
import { kvGet, kvSet } from './db';
import { elevation } from './elevation';
import { log } from './log';
import { cloudFrames, cloudIndexUrl, cloudUrl, consensus, covers, type Forecast, type Grid, gridFor, gridPoints, type LatLon, type MapKind, mapUrl, nearest, painter, parsePoint, parseRain, parseWind, pointKey, pointRainUrl, pointUrl, RAIN, type RainField, type Ramp, type Raw, sample, totals, WET, WIND, type WindField, withModels } from './meteo';
import { bold, map, mapBounds, view } from './map';
import { msg, num, panel, probe, weather as layer } from './state';
import { leg } from './core';
import type { Pos } from './types';

const HOUR = 3_600_000;

const TOO_FAST = 'Demasiadas consultas seguidas al servicio del clima. Se vuelve a intentar en un minuto';
async function ask(url: string): Promise<never> {
  let r: Response;
  try { r = await fetch(url, { signal: AbortSignal.timeout(20_000) }); } catch { throw new Error('Sin conexión con el servicio del clima'); }
  if (r.status === 429 && /minutely/i.test(await r.text().catch(() => ''))) throw new Error(TOO_FAST);
  if (r.status === 429) throw new Error('El servicio del clima llegó a su límite gratuito de consultas en esta red. Prueba más tarde o con otra conexión');
  if (!r.ok) throw new Error(`El servicio del clima no responde (${r.status})`);
  return r.json() as Promise<never>;
}

// ---------- Pronóstico de un lugar ----------

export interface Saved { pos: LatLon; at: number; data: Forecast }
const KEY = 'pronosticos';
const KEPT = 6;
/** Más lejos que esto, en montaña, un pronóstico guardado ya no representa el lugar. */
const NEAR = 15_000;
export const saved = signal<Saved[]>([]);
export const loading = signal(false);
export const failure = signal<string | null>(null);
export const place = signal<Pos | null>(null);

const same = (a: LatLon, b: LatLon) => a.lat.toFixed(2) === b.lat.toFixed(2) && a.lon.toFixed(2) === b.lon.toFixed(2);
/** El pronóstico guardado más cercano a un lugar. */
export function forecastAt(p: Pos): (Saved & { away: number }) | null {
  const near = saved.value.map((s) => ({ ...s, away: same(s.pos, p) ? 0 : leg(p, s.pos).distance_m })).filter((s) => s.away <= NEAR);
  return near.sort((a, b) => a.away - b.away)[0] ?? null;
}

let started: Promise<void> | null = null;
export const openSaved = () => (started ??= kvGet<Saved[]>(KEY).then((v) => { if (v) saved.value = v; }));

export async function refresh(p: Pos, force = false) {
  await openSaved();
  const have = forecastAt(p);
  if (loading.value || (!force && have && have.away === 0 && Date.now() - have.at < HOUR)) return;
  loading.value = true;
  failure.value = null;
  try {
    const ele = await elevation(p).catch(() => null);
    const [raw, rains] = await Promise.all([ask(pointUrl(p, ele)), ask(pointRainUrl(p)).catch((e) => { log('aviso', 'clima', `Comparación de modelos: ${msg(e)}`); return null; })]);
    const one = parsePoint(raw);
    const data = rains ? withModels(one, rains) : one;
    saved.value = [{ pos: { lat: p.lat, lon: p.lon }, at: Date.now(), data: { ...data, ele: ele ?? data.ele } }, ...saved.value.filter((s) => !same(s.pos, p))].slice(0, KEPT);
    await kvSet(KEY, saved.value);
  } catch (e) {
    failure.value = msg(e);
    log('aviso', 'clima', msg(e));
  } finally {
    loading.value = false;
  }
}

// ---------- Mapa del tiempo ----------

export { layer };
export type Layer = NonNullable<typeof layer.value>;
type Stored = { lluvia: { at: number; data: RainField } | null; viento: { at: number; data: WindField } | null };
export const fields = signal<Stored>({ lluvia: null, viento: null });
/** Cuándo se consultó lo que se está mostrando. */
export const askedAt = computed(() => (layer.value && layer.value !== 'nubes' ? fields.value[layer.value]?.at ?? null : null));
export const cloudTimes = signal<number[]>([]);
export const frame = signal(0);
export const playing = signal(false);
export const busy = signal(false);
export const mapError = signal<string | null>(null);
export const frames = computed(() => (layer.value === 'nubes' ? cloudTimes.value : (layer.value && fields.value[layer.value]?.data.times) || []));

const GRID_KEY = 'mapa-tiempo-2';
const NEAREST = (ts: number[], t: number) => ts.reduce((best, x, i) => (Math.abs(x - t) < Math.abs(ts[best] - t) ? i : best), 0);

let before: maplibregl.CameraOptions | null = null;
export async function openMap(l: Layer, p: Pos) {
  panel.value = null;
  probe.value = null;
  before = { center: map.getCenter(), zoom: map.getZoom(), bearing: map.getBearing() };
  map.jumpTo({ center: [p.lon, p.lat], zoom: Math.min(map.getZoom(), 8), bearing: 0 });
  const old = await kvGet<Stored>(GRID_KEY).catch(() => undefined);
  if (old) fields.value = { lluvia: fields.value.lluvia ?? old.lluvia, viento: fields.value.viento ?? old.viento };
  show(l);
}
export function closeMap() {
  layer.value = null;
  playing.value = false;
  if (before) map.jumpTo(before);
  before = null;
}
export function show(l: Layer) {
  const t = layer.value === 'nubes' ? undefined : frames.value[frame.value];
  // De una vez: un estado a medias dibujaría, y descargaría, una hora que nadie pidió.
  batch(() => {
    layer.value = l;
    playing.value = false;
    mapError.value = null;
    if (l === 'nubes') cloudTimes.value = [];
    frame.value = frames.value.length ? NEAREST(frames.value, t ?? Date.now()) : 0;
  });
  // El satélite ve a 1 o 2 km por píxel: de lejos se distinguen los frentes.
  if (l === 'nubes' && map.getZoom() > 5.5) map.jumpTo({ zoom: 5.5 });
  void (l === 'nubes' ? loadClouds() : loadField(l));
}

/** Puntos ya consultados en esta hora: al mover el mapa se piden solo los que faltan. */
const cells: Record<MapKind, Map<string, Raw>> = { lluvia: new Map(), viento: new Map() };
const KEPT_CELLS = 2000;
let cellsHour = 0;
async function gather(kind: MapKind, g: Grid): Promise<Raw[]> {
  const pts = gridPoints(g);
  const hour = Math.floor(Date.now() / HOUR);
  if (hour !== cellsHour) { cells.lluvia.clear(); cells.viento.clear(); cellsHour = hour; }
  const have = cells[kind];
  if (have.size > KEPT_CELLS) have.clear();
  const missing = pts.filter((p) => !have.has(pointKey(p)));
  const got = new Map(have);
  if (missing.length) {
    const raw: Raw | Raw[] = await ask(mapUrl(kind, missing));
    const list = Array.isArray(raw) ? raw : [raw];
    if (list.length !== missing.length) throw new Error('El servicio del clima respondió algo inesperado');
    missing.forEach((p, i) => { got.set(pointKey(p), list[i]); have.set(pointKey(p), list[i]); });
  }
  const all = pts.map((p) => got.get(pointKey(p))!);
  // Si el servicio cambió de hora entre dos consultas, las columnas no calzan: se pide todo otra vez.
  if (all.some((c) => c.hourly?.time?.[0] !== all[0].hourly?.time?.[0])) {
    const stale = missing.length < pts.length;
    have.clear();
    if (!stale) throw new Error('El servicio del clima respondió algo inesperado');
    return gather(kind, g);
  }
  return all;
}

let asked: { kind: MapKind; g: Grid } | null = null;
let retry = 0;
async function loadField(kind: MapKind) {
  clearTimeout(retry);
  const b = mapBounds();
  const f = fields.value[kind];
  let g: Grid;
  try { g = gridFor(b); } catch (e) { mapError.value = msg(e); return; }
  if (f && Date.now() - f.at < HOUR && covers(f.data.grid, b) && f.data.grid.step <= g.step) { mapError.value = null; return; }
  if (asked?.kind === kind && covers(asked.g, b) && asked.g.step <= g.step) return;
  const mine = (asked = { kind, g });
  busy.value = true;
  try {
    const all = await gather(kind, g);
    if (asked !== mine) return; // el mapa ya se movió a otra parte
    const data = kind === 'lluvia' ? parseRain(all, g) : parseWind(all, g);
    const t = layer.value === kind ? frames.value[frame.value] ?? Date.now() : null;
    batch(() => {
      fields.value = { ...fields.value, [kind]: { at: Date.now(), data } };
      if (t !== null) { frame.value = NEAREST(data.times, t); mapError.value = null; }
    });
    await kvSet(GRID_KEY, fields.value);
  } catch (e) {
    if (asked === mine && layer.value === kind) {
      mapError.value = msg(e);
      if (msg(e) === TOO_FAST) retry = window.setTimeout(() => { if (layer.value === kind) void loadField(kind); }, 61_000);
    }
    log('aviso', 'clima', msg(e));
  } finally {
    if (asked === mine) { asked = null; busy.value = false; }
  }
}

const cloudReady = async (t: number) => (await fetch(cloudUrl(t).replace('{z}/{y}/{x}', '0/0/0'), { signal: AbortSignal.timeout(20_000) })).ok;
async function loadClouds() {
  busy.value = true;
  try {
    const r = await fetch(cloudIndexUrl(Date.now()), { signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(String(r.status));
    const xml = await r.text();
    let ts = cloudFrames(xml);
    // El índice anuncia imágenes que todavía no se pueden bajar: se retrocede hasta una que sí, una hora a lo más.
    for (let i = 0; ts.length && !(await cloudReady(ts.at(-1)!)); i++) ts = i < 6 ? cloudFrames(xml, ts.at(-1)! - 10 * 60_000) : [];
    if (!ts.length) throw new Error('sin imágenes');
    if (layer.value === 'nubes') batch(() => { cloudTimes.value = ts; frame.value = ts.length - 1; mapError.value = null; });
  } catch (e) {
    if (layer.value === 'nubes') mapError.value = 'No llegan las imágenes del satélite. Necesitan señal';
    log('aviso', 'clima', `Satélite: ${msg(e)}`);
  } finally {
    busy.value = false;
  }
}

/** Viento bajo la mira a la hora elegida. */
export const windHere = computed(() => {
  const f = fields.value.viento?.data;
  const i = frame.value;
  const c = view.value.center;
  if (!f || !f.times[i]) return null;
  const at = (a: Float32Array) => sample(f.grid, a, c.lat, c.lon);
  const u = at(f.u[i]), v = at(f.v[i]);
  return { gust: at(f.gust[i]), wind: Math.hypot(u, v), dir: ((Math.atan2(-u, -v) * 180) / Math.PI + 360) % 360 };
});
/** Lluvia bajo la mira, hora por hora, y el total de 24 horas según cada modelo. */
export const rainHere = computed(() => {
  const f = fields.value.lluvia?.data;
  const c = view.value.center;
  if (!f) return null;
  const at = (a: Float32Array) => sample(f.grid, a, c.lat, c.lon);
  const hours = f.times.map((t, i) => ({ t, mid: at(f.mid[i]), lo: at(f.lo[i]), hi: at(f.hi[i]), wet: nearest(f.grid, f.wet[i], c.lat, c.lon), of: nearest(f.grid, f.of[i], c.lat, c.lon) }));
  if (hours.every((h) => Number.isNaN(h.mid))) return null;
  const now = f.times.findIndex((t) => t > Date.now());
  return { hours, day: now < 0 ? null : consensus(totals(f.by.map((m) => m.map(at)), now, now + 24)) };
});

const canvas = document.createElement('canvas');
canvas.width = canvas.height = 256;
const merc = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
function paint(g: Grid, value: (lat: number, lon: number) => number, ramp: Ramp) {
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(canvas.width, canvas.height);
  const color = painter(ramp);
  const y0 = merc(g.south), y1 = merc(g.south + (g.rows - 1) * g.step);
  for (let y = 0; y < canvas.height; y++) {
    const lat = (Math.atan(Math.exp(y1 - ((y + 0.5) / canvas.height) * (y1 - y0))) * 360) / Math.PI - 90;
    for (let x = 0; x < canvas.width; x++) {
      const c = color(value(lat, g.west + ((x + 0.5) / canvas.width) * (g.cols - 1) * g.step));
      if (!c) continue;
      const k = (y * canvas.width + x) * 4;
      img.data[k] = c[0]; img.data[k + 1] = c[1]; img.data[k + 2] = c[2]; img.data[k + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
}

/** La cifra de cada punto calculado: el color entre ellos es interpolado. */
function renderNumbers(f: RainField | undefined, i: number) {
  const data = {
    type: 'FeatureCollection' as const,
    features: !f?.mid[i] ? [] : gridPoints(f.grid).flatMap((p, k) => (f.mid[i][k] >= WET
      ? [{ type: 'Feature' as const, properties: { mm: num(f.mid[i][k], f.mid[i][k] < 10 ? 1 : 0) }, geometry: { type: 'Point' as const, coordinates: [p.lon, p.lat] } }] : [])),
  };
  const src = map.getSource('tiempo-cifras') as maplibregl.GeoJSONSource | undefined;
  if (src) { src.setData(data); return; }
  if (!data.features.length) return;
  map.addSource('tiempo-cifras', { type: 'geojson', data });
  map.addLayer({ id: 'tiempo-cifras', type: 'symbol', source: 'tiempo-cifras', layout: { 'text-field': ['get', 'mm'], 'text-font': bold(), 'text-size': 12, 'text-padding': 3 }, paint: { 'text-color': '#10202e', 'text-halo-color': '#ffffff', 'text-halo-width': 1.5 } });
}

function renderField() {
  const { lluvia, viento } = fields.value;
  const f = layer.value === 'lluvia' ? lluvia?.data : layer.value === 'viento' ? viento?.data : undefined;
  const i = frame.value;
  const src = map.getSource('tiempo') as maplibregl.CanvasSource | undefined;
  renderNumbers(layer.value === 'lluvia' ? lluvia?.data : undefined, i);
  if (!f || !f.times[i]) { if (src) map.setLayoutProperty('tiempo', 'visibility', 'none'); return; }
  const g = f.grid;
  if ('mid' in f) paint(g, (a, o) => sample(g, (f as RainField).mid[i], a, o), RAIN);
  else paint(g, (a, o) => Math.hypot(sample(g, (f as WindField).u[i], a, o), sample(g, (f as WindField).v[i], a, o)), WIND);
  const e = g.west + (g.cols - 1) * g.step, n = g.south + (g.rows - 1) * g.step;
  const coordinates: [[number, number], [number, number], [number, number], [number, number]] = [[g.west, n], [e, n], [e, g.south], [g.west, g.south]];
  if (!src) {
    map.addSource('tiempo', { type: 'canvas', canvas, coordinates, animate: false });
    map.addLayer({ id: 'tiempo', type: 'raster', source: 'tiempo', paint: { 'raster-opacity': 0.62, 'raster-fade-duration': 0 } }, 'malla');
  } else {
    src.setCoordinates(coordinates);
    // Una vuelta de reproducción basta para subir la imagen nueva.
    src.play();
    src.pause();
    map.setLayoutProperty('tiempo', 'visibility', 'visible');
  }
}

/** Una capa por hora. Las demás horas se piden solo al reproducir o mover la línea de tiempo: cada una pesa cerca de 0,5 MB. */
const shown = new Set<string>();
function renderClouds() {
  const on = layer.value === 'nubes';
  const ts = cloudTimes.value;
  const want = on ? ts.map((t) => `nubes-${t}`) : [];
  for (const id of [...shown]) {
    if (want.includes(id)) continue;
    map.removeLayer(id);
    map.removeSource(id);
    shown.delete(id);
  }
  if (!on || !ts[frame.value]) return;
  const need = playing.value ? ts : [ts[frame.value]];
  for (const t of need) {
    const id = `nubes-${t}`;
    if (shown.has(id)) continue;
    map.addSource(id, {
      type: 'raster', tileSize: 512, maxzoom: 7, attribution: '<a href="https://earthdata.nasa.gov/gibs" target="_blank">NASA EOSDIS GIBS</a> · NOAA GOES-East',
      tiles: [cloudUrl(t)],
    });
    map.addLayer({ id, type: 'raster', source: id, paint: { 'raster-opacity': 0, 'raster-opacity-transition': { duration: 0 }, 'raster-fade-duration': 0 } }, 'malla');
    shown.add(id);
  }
  for (const id of shown) map.setPaintProperty(id, 'raster-opacity', id === `nubes-${ts[frame.value]}` ? 1 : 0);
}

// ---------- Partículas de viento ----------

const air = document.createElement('canvas');
air.className = 'aire';
air.setAttribute('aria-hidden', 'true');
const CELL = 24;
let flow: { w: number; h: number; cols: number; v: Float32Array } | null = null;
let raf = 0;
const calm = matchMedia('(prefers-reduced-motion: reduce)');

/** Viento por casilla de pantalla: proyectar cada partícula en cada cuadro agotaría la batería. */
function buildFlow() {
  cancelAnimationFrame(raf);
  flow = null;
  const f = fields.value.viento?.data;
  const i = frame.value;
  const on = layer.value === 'viento' && !!f?.times[i] && !map.isMoving();
  air.hidden = !on;
  if (!on || !f) return;
  const { clientWidth: w, clientHeight: h } = map.getContainer();
  const k = Math.min(devicePixelRatio, 2);
  air.width = w * k;
  air.height = h * k;
  air.getContext('2d')!.scale(k, k);
  const cols = Math.ceil(w / CELL) + 1, rows = Math.ceil(h / CELL) + 1;
  const v = new Float32Array(cols * rows * 2);
  const turn = (map.getBearing() * Math.PI) / 180;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const p = map.unproject([c * CELL, r * CELL]);
      const e = sample(f.grid, f.u[i], p.lat, p.lng), n = sample(f.grid, f.v[i], p.lat, p.lng);
      v[(r * cols + c) * 2] = e * Math.cos(turn) - n * Math.sin(turn);
      v[(r * cols + c) * 2 + 1] = -(e * Math.sin(turn) + n * Math.cos(turn));
    }
  }
  flow = { w, h, cols, v };
  if (calm.matches) arrows(); else animate();
}
const at = (x: number, y: number): [number, number] => {
  const k = (Math.round(y / CELL) * flow!.cols + Math.round(x / CELL)) * 2;
  return [flow!.v[k], flow!.v[k + 1]];
};
function animate() {
  const ctx = air.getContext('2d')!;
  const { w, h } = flow!;
  const born = () => ({ x: Math.random() * w, y: Math.random() * h, age: Math.random() * 90 });
  const ps = Array.from({ length: Math.round((w * h) / 900) }, born);
  let last = 0;
  const step = (now: number) => {
    if (!flow) return;
    raf = requestAnimationFrame(step);
    if (now - last < 32) return; // 30 cuadros por segundo bastan
    last = now;
    ctx.globalCompositeOperation = 'destination-in';
    ctx.fillStyle = 'rgb(0 0 0 / 0.93)';
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = 'rgb(20 33 28 / 0.75)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (const p of ps) {
      const [vx, vy] = at(p.x, p.y);
      const x = p.x + vx * 0.07, y = p.y + vy * 0.07;
      if (++p.age > 90 || !(x >= 0 && y >= 0 && x <= w && y <= h)) { Object.assign(p, born(), { age: 0 }); continue; }
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(x, y);
      p.x = x;
      p.y = y;
    }
    ctx.stroke();
  };
  raf = requestAnimationFrame(step);
}
/** Quien pidió menos movimiento en su teléfono ve flechas quietas. */
function arrows() {
  const ctx = air.getContext('2d')!;
  ctx.strokeStyle = '#14211c';
  ctx.lineWidth = 2;
  for (let y = 28; y < flow!.h; y += 52) {
    for (let x = 28; x < flow!.w; x += 52) {
      const [vx, vy] = at(x, y);
      if (!(Math.hypot(vx, vy) > 0)) continue;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(Math.atan2(vy, vx));
      ctx.beginPath();
      ctx.moveTo(-11, 0); ctx.lineTo(11, 0); ctx.moveTo(4, -6); ctx.lineTo(11, 0); ctx.lineTo(4, 6);
      ctx.stroke();
      ctx.restore();
    }
  }
}

let timer = 0;
export function startWeather() {
  map.getContainer().append(air);
  air.hidden = true;
  effect(renderField);
  effect(renderClouds);
  effect(() => { void [layer.value, fields.value.viento, frame.value]; buildFlow(); });
  effect(() => {
    clearInterval(timer);
    if (playing.value) timer = window.setInterval(() => { frame.value = (frame.value + 1) % Math.max(1, frames.value.length); }, 700);
  });
  let wait = 0;
  map.on('movestart', () => { if (layer.value === 'viento') buildFlow(); });
  map.on('moveend', () => {
    if (!layer.value || layer.value === 'nubes') return;
    buildFlow();
    clearTimeout(wait);
    wait = window.setTimeout(() => { if (layer.value && layer.value !== 'nubes') void loadField(layer.value); }, 700);
  });
  // Nada animado con la app fuera de la vista.
  document.addEventListener('visibilitychange', () => { if (document.hidden) { playing.value = false; cancelAnimationFrame(raf); } else buildFlow(); });
}
