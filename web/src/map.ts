import { computed, effect, signal, untracked } from '@preact/signals';
import mlcontour from 'maplibre-contour';
import type * as GeoJSON from 'geojson';
import * as maplibregl from 'maplibre-gl';
import { log } from './log';
import { tileUrl } from './site';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import 'maplibre-gl/dist/maplibre-gl.css';
import * as core from './core';
import { P, pinSvg } from './icons';
import { fix, heading, livePoints, trueHeading } from './sensors';
import { bearingText, items, mapSources, ofKind, panel, preview, probe, setting, settings, target, weather, type Orient } from './state';
import { fetchBlob } from './sync';
import type { Entity, PatternGeometry, Payload, Pos, Search } from './types';

maplibregl.setWorkerUrl(workerUrl);

type FC = GeoJSON.FeatureCollection;
type Feat = GeoJSON.Feature;
const fc = (features: Feat[]): FC => ({ type: 'FeatureCollection', features });
const ll = (p: Pos): [number, number] => [p.lon, p.lat];
const feat = (geometry: GeoJSON.Geometry, properties: Record<string, unknown> = {}): Feat => ({ type: 'Feature', geometry, properties });
const lineF = (pts: Pos[], p = {}) => feat({ type: 'LineString', coordinates: pts.map(ll) }, p);
const polyF = (ring: Pos[], p = {}) => feat({ type: 'Polygon', coordinates: [[...ring, ring[0]].map(ll)] }, p);
const pointF = (q: Pos, p = {}) => feat({ type: 'Point', coordinates: ll(q) }, p);

export let map: maplibregl.Map;
/** Centro, escala y rotación actuales, para la mira y la barra de escala. */
export const view = signal({ center: { lat: -35.85, lon: -71.3 } as Pos, zoom: 9, bearing: 0, mpp: 200 });
/** El mapa acompaña la posición propia. */
export const follow = signal(false);
export const contourStep = signal<number | null>(null);

const FONT = ['B612'];
export const BOLD = ['B612 Bold'];
const THRESHOLDS: Record<number, [number, number]> = { 9: [500, 1000], 10: [200, 1000], 11: [100, 500], 12: [50, 250], 14: [20, 100] };

const TINT_DAY: [number, string][] = [
  [0, '#d5e4c8'], [300, '#e0e8c4'], [800, '#ebe3b4'], [1400, '#e2cc9a'], [2200, '#d3b78e'], [3000, '#d6c9bb'], [3800, '#f6f6f4'],
];
const TINT_NIGHT: [number, string][] = [
  [0, '#14231c'], [300, '#1a291d'], [800, '#25291b'], [1400, '#2d271b'], [2200, '#33291f'], [3000, '#38332d'], [3800, '#474a48'],
];
const ramp = (s: [number, string][]) => ['interpolate', ['linear'], ['elevation'], ...s.flat()];

const SOURCES = ['malla', 'areas', 'zonas', 'carriles', 'rutas', 'recorridos', 'puntos', 'rotulos', 'previa', 'rumbo', 'dibujo', 'exactitud', 'consulta'] as const;

function style(): maplibregl.StyleSpecification {
  const dem = new mlcontour.DemSource({
    url: tileUrl('dem'), encoding: 'terrarium', maxzoom: 13, worker: true, cacheSize: 120, timeoutMs: 25_000,
  });
  dem.setupMaplibre(maplibregl as never);
  const src = Object.fromEntries(SOURCES.map((s) => [s, { type: 'geojson', data: fc([]) }]));
  const L = (id: string, type: string, source: string, paint: object, layout: object = {}, filter?: unknown) =>
    ({ id, type, source, paint, layout, ...(filter ? { filter } : {}) });
  const round = { 'line-cap': 'round', 'line-join': 'round' };
  const arrows = (id: string, source: string, image: string, filter?: unknown) =>
    L(id, 'symbol', source, {}, {
      'symbol-placement': 'line', 'symbol-spacing': 170, 'icon-image': image, 'icon-size': 0.36, 'icon-allow-overlap': true, 'icon-rotation-alignment': 'map',
    }, filter);
  const label = (id: string, source: string, color: string, extra: object = {}, filter?: unknown) =>
    L(id, 'symbol', source, { 'text-color': color, 'text-halo-color': '#ffffff', 'text-halo-width': 1.8 }, { 'text-font': BOLD, 'text-size': 13, 'text-field': ['get', 'name'], ...extra }, filter);
  const done = ['==', ['get', 'done'], true];
  const todo = ['==', ['get', 'done'], false];
  const searchLayers = (s: string, op: number) => [
    L(`${s}-relleno`, 'fill', s, { 'fill-color': ['match', ['get', 'r'], 'cubierto', '#1a7a35', '#7a2f8a'], 'fill-opacity': ['match', ['get', 'r'], 'cubierto', 0.3, 'contorno', 0.08, 0] }, {}, ['==', ['geometry-type'], 'Polygon']),
    L(`${s}-contorno`, 'line', s, { 'line-color': '#7a2f8a', 'line-width': 2, 'line-opacity': op }, {}, ['==', ['get', 'r'], 'contorno']),
  ];
  return {
    version: 8,
    sources: {
      dem: { type: 'raster-dem', tiles: [dem.sharedDemProtocolUrl], tileSize: 256, maxzoom: 13, encoding: 'terrarium', attribution: 'Relieve: Mapzen/AWS Terrain Tiles, SRTM' },
      curvas: { type: 'vector', tiles: [dem.contourProtocolUrl({ thresholds: THRESHOLDS, overzoom: 1, contourLayer: 'c', elevationKey: 'e', levelKey: 'l' })], maxzoom: 15 },
      ...src,
    } as never,
    layers: [
      { id: 'fondo', type: 'background', paint: { 'background-color': '#e9ede6' } },
      { id: 'tinte', type: 'color-relief', source: 'dem', paint: { 'color-relief-color': ramp(TINT_DAY) } },
      { id: 'sombra', type: 'hillshade', source: 'dem', paint: { 'hillshade-exaggeration': 0.3, 'hillshade-shadow-color': '#3c4a3f', 'hillshade-highlight-color': '#ffffff', 'hillshade-illumination-anchor': 'map' } },
      { id: 'curva', type: 'line', source: 'curvas', 'source-layer': 'c', paint: { 'line-color': '#8f5a2a', 'line-width': ['match', ['get', 'l'], 1, 1.3, 0.55], 'line-opacity': 0.75 } },
      { id: 'curva-cota', type: 'symbol', source: 'curvas', 'source-layer': 'c', filter: ['>', ['get', 'l'], 0], layout: { 'symbol-placement': 'line', 'text-field': ['to-string', ['get', 'e']], 'text-font': FONT, 'text-size': 11 }, paint: { 'text-color': '#6d3f16', 'text-halo-color': '#f3eedb', 'text-halo-width': 1.5 } },
      L('malla', 'line', 'malla', { 'line-color': '#1f4e79', 'line-width': 0.8, 'line-opacity': 0.55 }),
      L('malla-cifra', 'symbol', 'malla', { 'text-color': '#173c5e', 'text-halo-color': '#ffffff', 'text-halo-width': 1.6 }, { 'symbol-placement': 'line', 'symbol-spacing': 360, 'text-field': ['get', 'name'], 'text-font': FONT, 'text-size': 12 }),
      L('areas-relleno', 'fill', 'areas', { 'fill-color': ['match', ['get', 'p'], 'alta', '#c8370a', 'media', '#b88700', '#33413a'], 'fill-opacity': 0.1 }),
      L('areas-borde', 'line', 'areas', { 'line-color': ['match', ['get', 'p'], 'alta', '#c8370a', 'media', '#8f6900', '#33413a'], 'line-width': 2.5, 'line-dasharray': [3, 1.5] }),
      ...searchLayers('zonas', 0.9),
      L('carriles-pend', 'line', 'carriles', { 'line-color': '#7a2f8a', 'line-width': 1.4, 'line-opacity': 0.85 }, {}, todo),
      L('carriles-hecho', 'line', 'carriles', { 'line-color': '#1a7a35', 'line-width': 2.8 }, round, done),
      arrows('carriles-flecha', 'carriles', 'flecha-busqueda', ['==', ['get', 'guia'], true]),
      L('rutas-borde', 'line', 'rutas', { 'line-color': '#ffffff', 'line-width': 6, 'line-opacity': 0.8 }, round),
      L('rutas', 'line', 'rutas', { 'line-color': '#1b5f94', 'line-width': 3.5 }, round),
      arrows('rutas-flecha', 'rutas', 'flecha-ruta'),
      L('recorridos-borde', 'line', 'recorridos', { 'line-color': '#ffffff', 'line-width': 5.5, 'line-opacity': 0.75 }, round),
      L('recorridos', 'line', 'recorridos', { 'line-color': '#c8370a', 'line-width': 3 }, round),
      ...searchLayers('previa', 1),
      L('previa-pend', 'line', 'previa', { 'line-color': '#7a2f8a', 'line-width': 1.5 }, {}, todo),
      L('previa-hecho', 'line', 'previa', { 'line-color': '#1a7a35', 'line-width': 3 }, round, done),
      arrows('previa-flecha', 'previa', 'flecha-busqueda', ['==', ['get', 'guia'], true]),
      label('previa-rotulo', 'previa', '#5b1f69', { 'text-allow-overlap': true }, ['has', 'name']),
      L('rumbo', 'line', 'rumbo', { 'line-color': '#c8370a', 'line-width': 3, 'line-dasharray': [1.5, 1.5] }),
      L('exactitud', 'fill', 'exactitud', { 'fill-color': '#1b5f94', 'fill-opacity': 0.14 }),
      L('dibujo-relleno', 'fill', 'dibujo', { 'fill-color': '#c8370a', 'fill-opacity': 0.12 }, {}, ['==', ['geometry-type'], 'Polygon']),
      L('dibujo', 'line', 'dibujo', { 'line-color': '#c8370a', 'line-width': 3 }, round, ['==', ['geometry-type'], 'LineString']),
      label('rotulos', 'rotulos', '#14211c', { 'text-size': 13 }),
      L('puntos', 'symbol', 'puntos', { 'text-color': '#14211c', 'text-halo-color': '#ffffff', 'text-halo-width': 1.8 }, {
        'icon-image': ['get', 'icon'], 'icon-size': 0.5, 'icon-allow-overlap': true, 'text-field': ['get', 'name'], 'text-font': BOLD, 'text-size': 13,
        'text-anchor': 'top', 'text-offset': [0, 1.3], 'text-optional': true, 'symbol-sort-key': ['get', 'o'],
      }),
      L('consulta', 'circle', 'consulta', { 'circle-radius': 7, 'circle-color': '#ffd21f', 'circle-stroke-color': '#14211c', 'circle-stroke-width': 2.5 }),
    ] as never,
  };
}

const setData = (id: (typeof SOURCES)[number], f: Feat[]): void => { void (map.getSource(id) as maplibregl.GeoJSONSource | undefined)?.setData(fc(f)); };

async function addImages() {
  const load = (name: string, svg: string, opt = {}) =>
    new Promise<void>((ok) => {
      const img = new Image(64, 64);
      img.onload = () => { if (!map.hasImage(name)) map.addImage(name, img, opt); ok(); };
      img.onerror = () => ok();
      img.src = `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
    });
  const pins = Object.keys(P).slice(0, 14);
  await Promise.all([
    ...pins.map((n) => load(`pin-${n}`, pinSvg(n))),
...[['busqueda', '#7a2f8a'], ['ruta', '#1b5f94']].map(([n, c]) =>
      load(`flecha-${n}`, `<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 36 36"><path d="M8 6l22 12L8 30l5-12z" fill="${c}" stroke="#fff" stroke-width="2.500"/></svg>`)),
  ]);
}

// La geometría de un patrón se recalcula solo si cambian sus datos.
const geoCache = new WeakMap<object, PatternGeometry | null>();
export function searchGeometry(s: Pick<Search, 'pattern' | 'progress'>): PatternGeometry | null {
  let g = geoCache.get(s);
  if (g === undefined) {
    try { g = core.pattern(s.pattern, s.progress); } catch { g = null; }
    geoCache.set(s, g);
  }
  return g;
}
/** Una sola línea por pasada lleva flechas: basta para leer el sentido. */
function laneFeats(g: PatternGeometry, p: Record<string, unknown> = {}): Feat[] {
  const mid = new Map<number, number>();
  for (const l of g.lines) if (!l.done) mid.set(l.phase, Math.max(mid.get(l.phase) ?? 0, l.searcher));
  return g.lines.map((l) => lineF(l.points, { ...p, done: l.done, guia: !l.done && l.searcher === Math.floor((mid.get(l.phase) ?? 0) / 2) }));
}
const labelText = (l: PatternGeometry['labels'][number]) => (l.bearing === null ? l.text : bearingText(l.bearing, l.pos));

export function boundsOf(pts: Pos[]) {
  const b = new maplibregl.LngLatBounds();
  pts.forEach((p) => b.extend(ll(p)));
  return b;
}
export function pointsOf(d: Payload): Pos[] {
  switch (d.kind) {
    case 'waypoint': return [d.pos];
    case 'photo': return d.pos ? [d.pos] : [];
    case 'route': return d.points;
    case 'track': return d.segments.flat();
    case 'area': return d.ring;
    case 'overlay': return d.corners;
    case 'search': return searchGeometry(d)?.outline ?? [];
    default: return [];
  }
}
const isWide = () => matchMedia('(min-width: 900px)').matches;
export function fit(pts: Pos[], sheet = !!panel.value) {
  if (!pts.length || !map) return;
  follow.value = false;
  const bottom = !isWide() && sheet ? Math.round(Math.min(innerHeight * 0.54, 620)) + 90 : 170;
  map.fitBounds(boundsOf(pts), { padding: { top: 175, bottom, left: 45, right: 70 }, maxZoom: 16.5, duration: 500, bearing: map.getBearing() });
}
export function goTo(p: Pos, zoom?: number) {
  follow.value = false;
  map.easeTo({ center: ll(p), zoom: zoom ?? Math.max(map.getZoom(), 14), duration: 500 });
}
export const mapBounds = () => {
  const b = map.getBounds();
  return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()] as [number, number, number, number];
};

// ---------- Dibujo ----------

export interface Draw {
  mode: 'punto' | 'linea' | 'poligono'; title: string; points: Pos[]; min: number; done: (pts: Pos[]) => void; cancel?: () => void;
}
export const draw = signal<Draw | null>(null);
export function startDraw(d: Omit<Draw, 'points' | 'min'> & { points?: Pos[] }) {
  probe.value = null;
  draw.value = { ...d, points: d.points ?? [], min: d.mode === 'punto' ? 1 : d.mode === 'linea' ? 2 : 3 };
}
/** Pide un punto y devuelve null si se cancela. */
export const pickPoint = (title: string) =>
  new Promise<Pos | null>((ok) => startDraw({ mode: 'punto', title, done: (p) => ok(p[0]), cancel: () => ok(null) }));
export const pickLine = (title: string, mode: 'linea' | 'poligono', points?: Pos[]) =>
  new Promise<Pos[] | null>((ok) => startDraw({ mode, title, points, done: ok, cancel: () => ok(null) }));
export function addVertex(p: Pos) {
  const d = draw.value;
  if (!d) return;
  const q = { lat: p.lat, lon: p.lon };
  if (d.mode === 'punto') {
    draw.value = null;
    d.done([p.ele !== undefined ? { ...q, ele: p.ele } : q]);
  } else draw.value = { ...d, points: [...d.points, q] };
}

let handles: maplibregl.Marker[] = [];
function renderDraw() {
  const d = draw.value;
  const pts = d?.points ?? [];
  const f: Feat[] = [];
  if (d?.mode === 'poligono' && pts.length > 2) f.push(polyF(pts));
  if (pts.length > 1) f.push(lineF(d?.mode === 'poligono' ? [...pts, pts[0]] : pts));
  setData('dibujo', f);
  if (handles.length !== pts.length || !d) {
    handles.forEach((h) => h.remove());
    handles = pts.map((_, i) => {
      const el = document.createElement('div');
      el.className = 'vertice';
      const m = new maplibregl.Marker({ element: el, draggable: true }).setLngLat(ll(pts[i])).addTo(map);
      m.on('drag', () => {
        const c = m.getLngLat();
        const cur = draw.value;
        if (cur) draw.value = { ...cur, points: cur.points.map((p, k) => (k === i ? { lat: c.lat, lon: c.lng } : p)) };
      });
      return m;
    });
  } else pts.forEach((p, i) => handles[i].setLngLat(ll(p)));
}

// ---------- Datos → capas ----------

function renderItems() {
  const areas: Feat[] = [], zones: Feat[] = [], lanes: Feat[] = [], routes: Feat[] = [], tracks: Feat[] = [], pts: Feat[] = [], labels: Feat[] = [];
  items.value.forEach((e, o) => {
    const d = e.data;
    const id = { id: e.id };
    if (d.kind === 'waypoint') pts.push(pointF(d.pos, { ...id, name: d.name, icon: `pin-${P[d.category] ? d.category : 'otro'}`, o }));
    else if (d.kind === 'photo' && d.pos) pts.push(pointF(d.pos, { ...id, name: '', icon: 'pin-foto', o: o + 1e6 }));
    else if (d.kind === 'route') {
      routes.push(lineF(d.points, id));
      labels.push(pointF(d.points[0], { name: d.name }));
    } else if (d.kind === 'track') d.segments.forEach((s) => s.length > 1 && tracks.push(lineF(s, id)));
    else if (d.kind === 'area') {
      areas.push(polyF(d.ring, { ...id, p: d.priority }));
      labels.push(pointF(top(d.ring), { name: d.name }));
    } else if (d.kind === 'search') {
      const g = searchGeometry(d);
      if (!g) return;
      zones.push(polyF(g.outline, { ...id, r: 'contorno' }));
      if (g.covered.length) zones.push(polyF(g.covered, { ...id, r: 'cubierto' }));
      lanes.push(...laneFeats(g, id));
      labels.push(pointF(top(g.outline), { name: `${d.name} ${Math.round(d.progress)}%` }));
      g.labels.forEach((l) => labels.push(pointF(l.pos, { name: labelText(l) })));
    }
  });
  setData('areas', areas);
  setData('zonas', zones);
  setData('carriles', lanes);
  setData('rutas', routes);
  staticTracks = tracks;
  untracked(renderTracks);
  setData('puntos', pts);
  setData('rotulos', labels);
}
const top = (r: Pos[]) => r.reduce((a, b) => (b.lat > a.lat ? b : a));
let staticTracks: Feat[] = [];
const renderTracks = () => setData('recorridos', [...staticTracks, ...livePoints.value.filter((s) => s.length > 1).map((s) => lineF(s))]);

function renderPreview() {
  const p = preview.value;
  if (!p) return setData('previa', []);
  const g = searchGeometry(p);
  if (!g) return setData('previa', []);
  setData('previa', [
    polyF(g.outline, { r: 'contorno' }),
    ...(g.covered.length ? [polyF(g.covered, { r: 'cubierto' })] : []),
    ...laneFeats(g),
    ...g.labels.map((l) => pointF(l.pos, { name: labelText(l) })),
  ]);
}

function renderGrid() {
  if (!settings.value.grid) return setData('malla', []);
  const b = mapBounds();
  const mpp = view.value.mpp;
  const step = [100, 1000, 10_000, 100_000].find((s) => s / mpp >= 55);
  if (!step || b[2] - b[0] > 8) return setData('malla', []);
  const c = view.value.center;
  const zone = Math.floor((c.lon + 180) / 6) + 1;
  try {
    setData('malla', core.utmGrid(b, step, zone, settings.value.gridDatum).map((l) => lineF(l.points, { name: l.label + l.axis })));
  } catch {
    setData('malla', []);
  }
}

function renderLayers() {
  const s = settings.value;
  const vis = (id: string, v: boolean) => map.getLayer(id) && map.setLayoutProperty(id, 'visibility', v ? 'visible' : 'none');
  const own = s.base === 'relieve';
  const night = s.theme === 'noche';
  // Sobre la imagen satelital, oscura, los trazos usan los colores claros de la noche.
  const dark = night || s.base === 'satelite';
  vis('tinte', own);
  vis('sombra', own);
  vis('curva', s.contours);
  vis('curva-cota', s.contours);
  map.setPaintProperty('fondo', 'background-color', night ? '#111916' : '#e9ede6');
  map.setPaintProperty('tinte', 'color-relief-color', ramp(night ? TINT_NIGHT : TINT_DAY) as never);
  map.setPaintProperty('sombra', 'hillshade-highlight-color', night ? '#5b6a60' : '#ffffff');
  map.setPaintProperty('sombra', 'hillshade-shadow-color', night ? '#000000' : '#3c4a3f');
  map.setPaintProperty('curva', 'line-color', dark ? '#b58350' : '#8f5a2a');
  map.setPaintProperty('curva-cota', 'text-color', dark ? '#e0b98d' : '#6d3f16');
  map.setPaintProperty('curva-cota', 'text-halo-color', dark ? '#14211c' : '#f3eedb');
  map.setPaintProperty('malla', 'line-color', dark ? '#6fa3cf' : '#1f4e79');
  map.setPaintProperty('malla-cifra', 'text-color', dark ? '#a9cdec' : '#173c5e');
  map.setPaintProperty('malla-cifra', 'text-halo-color', dark ? '#111916' : '#ffffff');

  const lane = dark ? '#d08be0' : '#7a2f8a';
  const swept = dark ? '#5fc97b' : '#1a7a35';
  for (const z of ['zonas', 'previa']) {
    map.setPaintProperty(`${z}-relleno`, 'fill-color', ['match', ['get', 'r'], 'cubierto', swept, lane]);
    map.setPaintProperty(`${z}-contorno`, 'line-color', lane);
  }
  for (const z of ['carriles', 'previa']) {
    map.setPaintProperty(`${z}-pend`, 'line-color', lane);
    map.setPaintProperty(`${z}-hecho`, 'line-color', swept);
  }

  map.setPaintProperty('areas-borde', 'line-color', ['match', ['get', 'p'], 'alta', dark ? '#ff8a5c' : '#c8370a', 'media', dark ? '#ffd21f' : '#8f6900', dark ? '#e6ece8' : '#33413a']);
  const src = mapSources.value.find((m) => m.id === s.base && m.kind === 'raster');
  const cur = map.getSource('base') as (maplibregl.RasterTileSource & { tiles?: string[] }) | undefined;
  const url = src && tileUrl(src.id);
  if (cur && cur.tiles?.[0] !== url) {
    map.removeLayer('base');
    map.removeSource('base');
  }
  if (src && url && !map.getSource('base')) {
    map.addSource('base', {
      type: 'raster', tiles: [url], tileSize: 256, minzoom: src.minzoom, maxzoom: src.maxzoom, attribution: src.attribution,
      ...(src.bounds ? { bounds: src.bounds as [number, number, number, number] } : {}),
    });
    map.addLayer({ id: 'base', type: 'raster', source: 'base' }, 'tinte');
  }
  if (map.getLayer('base')) map.setPaintProperty('base', 'raster-brightness-max', night ? 0.5 : 1);
}

const overlayUrls = new Map<string, string>();
async function renderOverlays() {
  const want = new Map(ofKind('overlay').map((e) => [e.id, e]));
  const op = settings.value.overlays;
  for (const id of overlayUrls.keys()) {
    if (want.has(id) && op[id] !== 0) continue;
    if (map.getLayer(`carta-${id}`)) map.removeLayer(`carta-${id}`);
    if (map.getSource(`carta-${id}`)) map.removeSource(`carta-${id}`);
    URL.revokeObjectURL(overlayUrls.get(id)!);
    overlayUrls.delete(id);
  }
  for (const [id, e] of want) {
    const o = op[id] ?? 0.85;
    if (o === 0) continue;
    if (!overlayUrls.has(id)) {
      overlayUrls.set(id, '');
      const b = await fetchBlob(id);
      if (!b) { overlayUrls.delete(id); continue; }
      const url = URL.createObjectURL(b);
      overlayUrls.set(id, url);
      map.addSource(`carta-${id}`, { type: 'image', url, coordinates: e.data.corners.map(ll) as never });
      map.addLayer({ id: `carta-${id}`, type: 'raster', source: `carta-${id}`, paint: { 'raster-fade-duration': 0 } }, 'malla');
    }
    if (map.getLayer(`carta-${id}`)) map.setPaintProperty(`carta-${id}`, 'raster-opacity', o);
  }
}

// ---------- Posición propia ----------

let me: maplibregl.Marker | null = null;
function renderMe() {
  const f = fix.value;
  if (!f) return;
  if (!me) {
    const el = document.createElement('div');
    el.className = 'yo';
    el.innerHTML = '<svg viewBox="0 0 60 60" width="60" height="60"><path class="cono" d="M30 30L17 5a28 28 0 0 1 26 0z"/><circle cx="30" cy="30" r="9.500"/></svg>';
    me = new maplibregl.Marker({ element: el, rotationAlignment: 'map', pitchAlignment: 'map' }).setLngLat(ll(f)).addTo(map);
  }
  me.setLngLat(ll(f));
  const acc = f.acc ?? 0;
  setData('exactitud', acc > 8 ? [polyF(circle(f, acc))] : []);
  const t = target.value;
  setData('rumbo', t ? [lineF([f, ...t.points.slice(t.index)])] : []);
}

/** Aparte de la posición: el rumbo cambia muchas veces por segundo y no debe redibujar el mapa. */
function renderHeading() {
  if (!fix.value || !me) return;
  const h = trueHeading();
  me.getElement().classList.toggle('con-rumbo', h !== null);
  if (h !== null) me.setRotation(h);
}

// ---------- Giro y seguimiento ----------

/** El mapa está girando con el teléfono. */
export const turning = computed(() => settings.value.orient === 'rumbo' && heading.value !== null);
/** Lo que el mapa hace de verdad: sin lectura de brújula no puede seguir el rumbo. */
export const orient = computed(() => (settings.value.orient === 'rumbo' && !turning.value ? 'libre' : settings.value.orient));
export function setOrient(o: Orient) {
  setting({ orient: o });
  if (o === 'libre') follow.value = false; // libre: el mapa no se mueve solo
}
/** Con la mano sobre el mapa la cámara no se mueve sola: cortaría el gesto. */
const fingers = new Set<number>();
let holdUntil = 0;
let ticking = false, lastTick = 0, swinging = false;
/** Más que esto entre cuadros es un equipo que no da abasto: se le deja aire para atender los toques. */
const SLOW_MS = 60;
let rested = false;
const EASE_MS = 120;
/** Un temblor de la mano no redibuja el mapa, que gasta batería: lo chico se corrige una vez por segundo. */
const SHAKE_DEG = 2, FINE_DEG = 0.5, FINE_MS = 1000;
let steadySince = 0, recheck: ReturnType<typeof setTimeout> | undefined;

/** Hojas que se usan mirando el mapa. Detrás de las demás no gira: gastaría batería y frenaría lo que se escribe. */
const WITH_MAP = new Set(['compass', 'detail', 'search', 'layers']);
/** El mapa se deja quieto al dibujar, en el del tiempo y con otra hoja abierta. */
const frozen = () => !!draw.value || !!weather.value || (!!panel.value && !WITH_MAP.has(panel.value.t));
function chase() {
  if (ticking) return;
  ticking = true;
  lastTick = performance.now();
  requestAnimationFrame(tick);
}
function tick(now: number) {
  ticking = false;
  if (frozen()) return;
  if (fingers.size || now < holdUntil || map.isMoving()) { ticking = true; lastTick = now; requestAnimationFrame(tick); return; }
  const took = now - lastTick;
  if (took > SLOW_MS && !rested) { rested = ticking = true; setTimeout(() => requestAnimationFrame(tick), Math.min(took, 400)); return; }
  rested = false;
  const k = 1 - Math.exp(-Math.min(took, 400) / EASE_MS);
  lastTick = now;
  const at = map.getBearing();
  const goal = orient.value === 'norte' ? 0 : turning.value ? trueHeading()! : at;
  const left = ((goal - at + 540) % 360 + 360) % 360 - 180;
  const was = swinging;
  const fine = now - steadySince > FINE_MS;
  swinging = Math.abs(left) > (!turning.value ? 0.1 : was ? 0.3 : fine ? FINE_DEG : SHAKE_DEG);
  if (was && !swinging) steadySince = now;
  if (!swinging && !fine) { clearTimeout(recheck); recheck = setTimeout(chase, FINE_MS); }
  const f = follow.value ? fix.value : null;
  const c = map.getCenter();
  const px = f ? map.project(ll(f)).dist(map.project(c)) : 0;
  const sliding = px > 0.5;
  if (!swinging && !sliding) return;
  // Lejos se llega de una vez; cerca se desliza.
  const s = px > innerHeight ? 1 : k;
  map.jumpTo({
    ...(swinging ? { bearing: Math.abs(left) * (1 - k) < 0.2 ? goal : at + left * k } : {}),
    ...(sliding && f ? { center: px < 1 ? ll(f) : [c.lng + (f.lon - c.lng) * s, c.lat + (f.lat - c.lat) * s] as [number, number] } : {}),
  }, { auto: true });
  ticking = true;
  requestAnimationFrame(tick);
}
function circle(p: Pos, r: number): Pos[] {
  const k = Math.cos((p.lat * Math.PI) / 180);
  return Array.from({ length: 40 }, (_, i) => {
    const a = (i / 40) * 2 * Math.PI;
    return { lat: p.lat + (Math.cos(a) * r) / 111_320, lon: p.lon + (Math.sin(a) * r) / (111_320 * k) };
  });
}

/** Vuelve a pedir lo que falló: MapLibre no reintenta una tesela por su cuenta. */
export function refreshTiles() {
  for (const id of ['dem', 'curvas', 'base']) if (map?.getSource(id)) map.refreshTiles(id);
}

// ---------- Inicio ----------

const CLICKABLE = ['puntos', 'recorridos', 'rutas', 'carriles-pend', 'carriles-hecho', 'zonas-contorno', 'zonas-relleno', 'areas-borde'];

export async function createMap(container: HTMLElement) {
  // Los rótulos se dibujan con la fuente local: debe estar cargada antes.
  await Promise.all([document.fonts.load('13px B612'), document.fonts.load('13px "B612 Bold"')]).catch(() => {});
  const saved = JSON.parse(localStorage.getItem('vista') ?? 'null') as { c: [number, number]; z: number; b?: number } | null;
  map = new maplibregl.Map({
    container, style: style(), center: saved?.c ?? [-71.35, -35.92], zoom: saved?.z ?? 9.5, bearing: orient.value === 'libre' ? saved?.b ?? 0 : 0, maxZoom: 19, minZoom: 3,
    attributionControl: { compact: true }, maxPitch: 0, pitchWithRotate: false, touchPitch: false, fadeDuration: 0,
  });
  // Las teselas ausentes son normales sin señal: no deben ensuciar la consola.
  let failures = 0;
  map.on('error', (e) => {
    const text = String(e.error?.message ?? e.error);
    // Sin señal faltan teselas a montones: basta con dejar constancia de las primeras.
    if (!/AJAX|fetch|50\d|40[14]|timeout|abort/i.test(text)) log('error', 'mapa', text);
    else if (!/abort|401/i.test(text) && ++failures <= 5) log('aviso', 'mapa', `No llega una parte del mapa: ${text}`);
  });
  const onMove = () => {
    const c = map.getCenter();
    const z = map.getZoom();
    view.value = { center: { lat: c.lat, lon: c.lng }, zoom: z, bearing: map.getBearing(), mpp: (40_075_016.686 * Math.cos((c.lat * Math.PI) / 180)) / (512 * 2 ** z) };
    const k = Object.keys(THRESHOLDS).map(Number).filter((t) => t <= Math.floor(z)).pop();
    contourStep.value = k ? THRESHOLDS[k][0] : null;
  };
  map.on('move', onMove);
  const settle = () => {
    renderGrid();
    const c = view.value.center;
    localStorage.setItem('vista', JSON.stringify({ c: [c.lon, c.lat], z: view.value.zoom, b: view.value.bearing }));
  };
  // Al girar termina un movimiento por cuadro: la cuadrícula se rehace unas pocas veces por segundo.
  let later: ReturnType<typeof setTimeout> | undefined;
  map.on('moveend', (e) => {
    if (!('auto' in e)) { clearTimeout(later); later = undefined; settle(); } else later ??= setTimeout(() => { later = undefined; settle(); }, 300);
  });
  map.on('dragstart', () => { follow.value = false; });
  container.addEventListener('pointerdown', (e) => { fingers.add(e.pointerId); }, true);
  for (const t of ['pointerup', 'pointercancel'] as const) addEventListener(t, (e) => {
    if (fingers.delete(e.pointerId)) holdUntil = performance.now() + 350; // deja pasar el doble toque
  }, true);
  map.on('click', (e) => {
    const p = { lat: e.lngLat.lat, lon: e.lngLat.lng };
    if (draw.value) return addVertex(p);
    if (weather.value) { map.easeTo({ center: ll(p) }); return; }
    const { x, y } = e.point;
    const hit = map.queryRenderedFeatures([[x - 10, y - 10], [x + 10, y + 10]], { layers: CLICKABLE.filter((l) => map.getLayer(l)) }).find((f) => f.properties.id);
    if (hit) {
      probe.value = null;
      panel.value = { t: 'detail', id: hit.properties.id };
    } else if (panel.value?.t !== 'search') probe.value = p;
  });
  await new Promise<void>((ok) => { map.once('style.load', () => ok()); });
  await addImages();
  onMove();
  effect(renderItems);
  effect(renderTracks);
  effect(renderPreview);
  effect(renderDraw);
  effect(renderLayers);
  effect(() => { void settings.value; untracked(renderGrid); });
  effect(() => { void renderOverlays(); });
  effect(renderMe);
  effect(renderHeading);
  effect(() => {
    void settings.value.orient; void heading.value; void fix.value; void follow.value;
    if (!frozen()) chase();
  });
  // Girar con los dedos solo sirve sin brújula: con ella manda el rumbo, y el norte fijo no se suelta por accidente.
  effect(() => {
    const free = orient.value === 'libre';
    for (const h of [map.touchZoomRotate, map.keyboard]) if (free) h.enableRotation(); else h.disableRotation();
    if (free) map.dragRotate.enable(); else map.dragRotate.disable();
  });
  effect(() => setData('consulta', probe.value ? [pointF(probe.value)] : []));
  new ResizeObserver(() => map.resize()).observe(container);
}
export type { Entity };
