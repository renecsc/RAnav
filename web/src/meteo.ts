/**
 * Pronóstico de Open-Meteo: qué se pide y cómo se interpreta. Sin navegador ni estado,
 * para poder contrastarlo con el servicio real (e2e/clima-real.mjs).
 */
const API = 'https://api.open-meteo.com/v1/forecast';
const COMMON = 'past_hours=3&timeformat=unixtime&timezone=UTC';
const POINT = ['temperature_2m', 'apparent_temperature', 'relative_humidity_2m', 'precipitation', 'precipitation_probability', 'snowfall', 'weather_code',
  'cloud_cover', 'visibility', 'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'freezing_level_height', 'pressure_msl', 'is_day'] as const;
const WINDS = ['wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m'] as const;
/**
 * Modelos globales que se comparan para la lluvia. Contra lo medido en seis estaciones chilenas, la mediana
 * de los cinco se equivoca menos que cualquiera de ellos solo: ver tools/comparar_lluvia.py y PRUEBAS.md.
 */
export const MODELS = [['ecmwf_ifs', 'ECMWF (Europa)'], ['gfs_global', 'GFS (EE. UU.)'], ['icon_global', 'ICON (Alemania)'], ['gem_global', 'GEM (Canadá)'], ['ukmo_global_deterministic_10km', 'UKMO (Reino Unido)']] as const;
const RAINS = MODELS.map(([m]) => `precipitation_${m}` as const);
const BY_MODEL = `hourly=precipitation&models=${MODELS.map(([m]) => m).join()}`;
/** Desde cuántos mm por hora se cuenta que un modelo da lluvia. */
export const WET = 0.1;

export interface LatLon { lat: number; lon: number }
/** Una hora. Lluvia, nieve y ráfagas corresponden a la hora que termina en `t`. */
export interface Hour {
  t: number; temp: number | null; feels: number | null; humidity: number | null; rain: number | null; prob: number | null; snow: number | null; code: number | null;
  /** Mínimo y máximo entre modelos, y cuántos dan lluvia de los que tienen dato. */
  lo?: number; hi?: number; wet?: number; of?: number;
  cloud: number | null; vis: number | null; wind: number | null; dir: number | null; gust: number | null; zero: number | null; press: number | null; day: boolean;
}
/** `models`: lluvia por hora de cada modelo de MODELS; falta si no se pudo comparar. */
export interface Forecast { hours: Hour[]; ele: number | null; models?: (number | null)[][] }

export type Raw = { elevation?: number; hourly?: Record<string, (number | null)[]> };
const n3 = (v: number) => String(Math.round(v * 1000) / 1000);

export const pointUrl = (p: LatLon, ele: number | null) =>
  `${API}?latitude=${p.lat.toFixed(2)}&longitude=${p.lon.toFixed(2)}${ele === null ? '' : `&elevation=${Math.round(ele)}`}&hourly=${POINT.join()}&forecast_hours=120&${COMMON}`;

export const pointRainUrl = (p: LatLon) => `${API}?latitude=${p.lat.toFixed(2)}&longitude=${p.lon.toFixed(2)}&${BY_MODEL}&forecast_hours=120&${COMMON}`;

export type MapKind = 'lluvia' | 'viento';
export const mapUrl = (kind: MapKind, pts: LatLon[]) =>
  `${API}?latitude=${pts.map((p) => n3(p.lat)).join()}&longitude=${pts.map((p) => n3(p.lon)).join()}&${kind === 'lluvia' ? BY_MODEL : `hourly=${WINDS.join()}`}&forecast_hours=48&cell_selection=nearest&${COMMON}`;
export const pointKey = (p: LatLon) => `${n3(p.lat)},${n3(p.lon)}`;

function columns<K extends string>(raw: Raw, names: readonly K[]) {
  const h = raw?.hourly;
  const time = h?.time;
  if (!h || !Array.isArray(time) || !time.length || names.some((n) => !Array.isArray(h[n]) || h[n].length !== time.length)) throw new Error('El servicio del clima respondió algo inesperado');
  return h as Record<K | 'time', (number | null)[]>;
}

export function parsePoint(raw: Raw): Forecast {
  const h = columns(raw, POINT);
  return {
    ele: raw.elevation ?? null,
    hours: h.time.map((t, i) => ({
      t: t! * 1000, temp: h.temperature_2m[i], feels: h.apparent_temperature[i], humidity: h.relative_humidity_2m[i], rain: h.precipitation[i], prob: h.precipitation_probability[i],
      snow: h.snowfall[i], code: h.weather_code[i], cloud: h.cloud_cover[i], vis: h.visibility[i], wind: h.wind_speed_10m[i], dir: h.wind_direction_10m[i], gust: h.wind_gusts_10m[i],
      zero: h.freezing_level_height[i], press: h.pressure_msl[i], day: h.is_day[i] !== 0,
    })),
  };
}

/** Resume lo que dicen los modelos; null si ninguno tiene dato. */
export function consensus(values: (number | null)[]) {
  const v = values.filter((x): x is number => x !== null && !Number.isNaN(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = v.length >> 1;
  return { mid: v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2, lo: v[0], hi: v[v.length - 1], wet: v.filter((x) => x >= WET).length, of: v.length };
}

/** Pone en cada hora la mediana de los modelos en vez de la lluvia de uno solo. */
export function withModels(f: Forecast, raw: Raw): Forecast {
  const h = columns(raw, RAINS);
  const at = new Map(h.time.map((t, i) => [t! * 1000, i]));
  const models = RAINS.map((k) => f.hours.map((x) => h[k][at.get(x.t) ?? -1] ?? null));
  return {
    ...f, models,
    hours: f.hours.map((x, i) => {
      const c = consensus(models.map((m) => m[i]));
      return c ? { ...x, rain: c.mid, lo: c.lo, hi: c.hi, wet: c.wet, of: c.of } : x;
    }),
  };
}

/** Total de un tramo según cada modelo que lo cubre entero: sumar medianas de cada hora daría otra cosa. */
export const totals = (models: (number | null)[][], from: number, to: number) =>
  models.map((m) => (to > from && to <= m.length && m.slice(from, to).every((v) => v !== null && !Number.isNaN(v)) ? m.slice(from, to).reduce<number>((a, v) => a + v!, 0) : null));

// ---------- Interpretación ----------

const SKY: [number[], string, string][] = [
  [[0], 'Despejado', 'sol'], [[1], 'Casi despejado', 'sol'], [[2], 'Parcialmente nublado', 'parcial'], [[3], 'Nublado', 'nube'], [[45, 48], 'Niebla', 'niebla'],
  [[51, 53, 55], 'Llovizna', 'lluvia'], [[56, 57], 'Llovizna que se congela', 'nieve'], [[61], 'Lluvia débil', 'lluvia'], [[63], 'Lluvia', 'lluvia'], [[65], 'Lluvia fuerte', 'lluvia'],
  [[66, 67], 'Lluvia que se congela', 'nieve'], [[71], 'Nieve débil', 'nieve'], [[73, 77], 'Nieve', 'nieve'], [[75], 'Nieve fuerte', 'nieve'],
  [[80, 81], 'Chubascos', 'lluvia'], [[82], 'Chubascos fuertes', 'lluvia'], [[85, 86], 'Chubascos de nieve', 'nieve'], [[95], 'Tormenta eléctrica', 'tormenta'], [[96, 99], 'Tormenta con granizo', 'tormenta'],
];
export function skyOf(code: number | null, day = true): { text: string; icon: string } {
  const s = SKY.find(([c]) => code !== null && c.includes(code));
  if (!s) return { text: 'Sin dato', icon: 'nube' };
  return { text: s[1], icon: s[2] === 'sol' && !day ? 'luna' : s[2] };
}

const ROSE = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSO', 'SO', 'OSO', 'O', 'ONO', 'NO', 'NNO'];
/** De dónde viene el viento, con el oeste como O. */
export const compass = (deg: number) => ROSE[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];

/** Umbrales de los avisos. Son referenciales, no una norma. */
export const LIMITS = { gust: 50, rain: 2, vis: 1000, cold: -5, heat: 32 };
export type Kind = 'tormenta' | 'rafagas' | 'lluvia' | 'nieve' | 'niebla' | 'frio' | 'calor' | 'isoterma';
export function risks(h: Hour, ele: number | null): Kind[] {
  const r: Kind[] = [];
  if (h.code !== null && h.code >= 95) r.push('tormenta');
  if (h.gust !== null && h.gust >= LIMITS.gust) r.push('rafagas');
  if (h.snow !== null && h.snow > 0) r.push('nieve');
  if (h.rain !== null && h.rain >= LIMITS.rain) r.push('lluvia');
  if (h.vis !== null && h.vis < LIMITS.vis) r.push('niebla');
  if (h.feels !== null && h.feels <= LIMITS.cold) r.push('frio');
  if (h.feels !== null && h.feels >= LIMITS.heat) r.push('calor');
  if (h.zero !== null && ele !== null && h.zero < ele) r.push('isoterma');
  return r;
}

/** Avisos de un tramo: cuándo empieza cada riesgo y su peor valor. */
export function alerts(hours: Hour[], ele: number | null) {
  const out: { kind: Kind; from: number; worst: Hour }[] = [];
  const worse: Record<Kind, (a: Hour, b: Hour) => boolean> = {
    tormenta: (a, b) => a.code! > b.code!, rafagas: (a, b) => a.gust! > b.gust!, lluvia: (a, b) => a.rain! > b.rain!, nieve: (a, b) => a.snow! > b.snow!,
    niebla: (a, b) => a.vis! < b.vis!, frio: (a, b) => a.feels! < b.feels!, calor: (a, b) => a.feels! > b.feels!, isoterma: (a, b) => a.zero! < b.zero!,
  };
  for (const h of hours) {
    for (const kind of risks(h, ele)) {
      const a = out.find((x) => x.kind === kind);
      if (!a) out.push({ kind, from: h.t, worst: h });
      else if (worse[kind](h, a.worst)) a.worst = h;
    }
  }
  const order: Kind[] = ['tormenta', 'rafagas', 'nieve', 'lluvia', 'niebla', 'isoterma', 'frio', 'calor'];
  return out.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
}

// ---------- Mapa ----------

/** Cuadrícula regular en grados; filas de sur a norte. */
export interface Grid { west: number; south: number; step: number; cols: number; rows: number }
export interface Field { grid: Grid; times: number[] }
/** `by[modelo][hora]`; `mid`, `lo`, `hi` y `wet` resumen los modelos en cada punto. */
export interface RainField extends Field { by: Float32Array[][]; mid: Float32Array[]; lo: Float32Array[]; hi: Float32Array[]; wet: Float32Array[]; of: Float32Array[] }
export interface WindField extends Field { u: Float32Array[]; v: Float32Array[]; gust: Float32Array[] }
const MAX_POINTS = 300;

/**
 * La cuadrícula más fina que cubre el encuadre sin pasarse de puntos: cada uno cuenta en la cuota del servicio.
 * Parte en 0,1°, cerca de lo que resuelven los modelos. Cada paso contiene al siguiente: al alejarse se reutilizan puntos.
 */
export function gridFor(b: [number, number, number, number]): Grid {
  for (const step of [0.1, 0.2, 0.4, 0.8, 1.6, 3.2, 6.4]) {
    const c0 = Math.floor(b[0] / step), c1 = Math.ceil(b[2] / step), r0 = Math.floor(b[1] / step), r1 = Math.ceil(b[3] / step);
    const g = { west: c0 * step, south: r0 * step, step, cols: Math.max(2, c1 - c0 + 1), rows: Math.max(2, r1 - r0 + 1) };
    if (g.cols * g.rows <= MAX_POINTS) return g;
  }
  throw new Error('Acerca el mapa para ver el tiempo');
}
export const gridPoints = (g: Grid): LatLon[] =>
  Array.from({ length: g.cols * g.rows }, (_, i) => ({ lat: g.south + Math.floor(i / g.cols) * g.step, lon: g.west + (i % g.cols) * g.step }));
export const covers = (g: Grid, b: [number, number, number, number]) =>
  g.west <= b[0] && g.south <= b[1] && g.west + (g.cols - 1) * g.step >= b[2] && g.south + (g.rows - 1) * g.step >= b[3];

function gridCells<K extends string>(all: Raw[], grid: Grid, names: readonly K[]) {
  if (all.length !== grid.cols * grid.rows) throw new Error('El servicio del clima respondió algo inesperado');
  const cells = all.map((r) => columns(r, names));
  const times = cells[0].time.map((t) => t! * 1000);
  const per = (f: (c: (typeof cells)[number], i: number) => number | null | undefined) => times.map((_, i) => Float32Array.from(cells, (c) => f(c, i) ?? NaN));
  return { times, per };
}
export function parseRain(all: Raw[], grid: Grid): RainField {
  const { times, per } = gridCells(all, grid, RAINS);
  const by = RAINS.map((k) => per((c, i) => c[k][i]));
  const sum = times.map((_, i) => all.map((_, k) => consensus(by.map((m) => m[i][k]))));
  const pick = (key: 'mid' | 'lo' | 'hi' | 'wet' | 'of') => sum.map((cells) => Float32Array.from(cells, (c) => c?.[key] ?? NaN));
  return { grid, times, by, mid: pick('mid'), lo: pick('lo'), hi: pick('hi'), wet: pick('wet'), of: pick('of') };
}
export function parseWind(all: Raw[], grid: Grid): WindField {
  const { times, per } = gridCells(all, grid, WINDS);
  // Hacia dónde sopla: la dirección informada es de dónde viene.
  const part = (trig: (x: number) => number) => per((c, i) => (c.wind_speed_10m[i] === null || c.wind_direction_10m[i] === null ? null : -c.wind_speed_10m[i]! * trig((c.wind_direction_10m[i]! * Math.PI) / 180)));
  return { grid, times, u: part(Math.sin), v: part(Math.cos), gust: per((c, i) => c.wind_gusts_10m[i]) };
}

/** Interpolación bilineal; NaN fuera de la cuadrícula o sin dato. */
export function sample(g: Grid, a: Float32Array, lat: number, lon: number): number {
  const x = (lon - g.west) / g.step, y = (lat - g.south) / g.step;
  if (!(x >= 0 && y >= 0 && x <= g.cols - 1 && y <= g.rows - 1)) return NaN;
  const i = Math.min(g.cols - 2, Math.floor(x)), j = Math.min(g.rows - 2, Math.floor(y)), fx = x - i, fy = y - j, k = j * g.cols + i;
  return (a[k] * (1 - fx) + a[k + 1] * fx) * (1 - fy) + (a[k + g.cols] * (1 - fx) + a[k + g.cols + 1] * fx) * fy;
}

/** El valor del punto más cercano, sin mezclar; NaN fuera. */
export function nearest(g: Grid, a: Float32Array, lat: number, lon: number): number {
  const i = Math.round((lon - g.west) / g.step), j = Math.round((lat - g.south) / g.step);
  return i >= 0 && j >= 0 && i < g.cols && j < g.rows ? a[j * g.cols + i] : NaN;
}

/** Colores por valor; entre dos se mezclan. La lluvia sigue el orden habitual de los radares. */
export type Ramp = [number, string][];
export const RAIN: Ramp = [[0.1, '#b5dcf6'], [0.5, '#5aa7ec'], [1, '#2768c9'], [2, '#25a35a'], [4, '#ffe14a'], [7, '#ff922b'], [10, '#e0301e'], [15, '#b3154f'], [25, '#7a1a9e']];
export const WIND: Ramp = [[10, '#bfe3df'], [20, '#7cc4a4'], [30, '#ffe58a'], [40, '#ffb14d'], [50, '#f0643c'], [70, '#c0243f'], [90, '#7a1a6e']];
const rgb = (c: string) => [1, 3, 5].map((k) => parseInt(c.slice(k, k + 2), 16));
/** Función de color de una escala: null bajo el primer valor o sin dato. */
export function painter(ramp: Ramp) {
  const stops = ramp.map(([v, c]) => [v, rgb(c)] as const);
  return (v: number): number[] | null => {
    if (!(v >= stops[0][0])) return null;
    let i = stops.length - 1;
    while (stops[i][0] > v) i--;
    const [a, ca] = stops[i], next = stops[i + 1];
    return next ? ca.map((x, k) => Math.round(x + ((next[1][k] - x) * (v - a)) / (next[0] - a))) : ca;
  };
}

// ---------- Nubes: satélite GOES-East, vía NASA GIBS ----------

const GIBS = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best';
const CLOUDS = 'GOES-East_ABI_GeoColor';
const SET = 'GoogleMapsCompatible_Level7';
const FRAMES = 7;
const EVERY = 30 * 60_000;
const iso = (t: number) => `${new Date(t).toISOString().slice(0, 19)}Z`;
export const cloudUrl = (t: number) => `${GIBS}/${CLOUDS}/default/${iso(t)}/${SET}/{z}/{y}/{x}.png`;
/** Índice de las imágenes de las últimas 12 horas. */
export const cloudIndexUrl = (now: number) => `${GIBS}/1.0.0/${CLOUDS}/default/${SET}/all/${iso(now - 12 * 3_600_000)}--${iso(now)}.xml`;

/** Horas con imagen hasta `until`, según el índice de NASA GIBS: «inicio/fin/PT10M» separados por comas. */
export function cloudFrames(xml: string, until = Infinity): number[] {
  const text = /<Domain>([^<]*)<\/Domain>/.exec(xml)?.[1] ?? '';
  const spans = text.split(',').map((s) => s.split('/').slice(0, 2).map((d) => Date.parse(d))).filter(([a, b]) => a <= b);
  const end = Math.min(until, Math.max(...spans.map(([, b]) => b)));
  if (!Number.isFinite(end)) return [];
  return Array.from({ length: FRAMES }, (_, i) => end - (FRAMES - 1 - i) * EVERY).filter((t) => spans.some(([a, b]) => t >= a && t <= b));
}
