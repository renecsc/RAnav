/** Capas del mapa, de abajo hacia arriba, según el tema, la fuente y lo que se eligió ver. */
import { OVER_SAT, type Theme } from './temas';

export interface Look { theme: Theme; font: string; own: boolean; labels: boolean; contours: boolean; sat: number }
export interface Layer { id: string; type: string; source?: string; 'source-layer'?: string; filter?: unknown; minzoom?: number; paint: Record<string, unknown>; layout: Record<string, unknown> }

const ramp = (s: [number, string][]) => ['interpolate', ['linear'], ['elevation'], ...s.flat()];
/** Valor que crece con el acercamiento. */
const byZoom = (...s: number[]) => ['interpolate', ['exponential', 1.4], ['zoom'], ...s];
const is = (...v: string[]) => ['match', ['get', 'class'], v, true, false];
const MAJOR = ['motorway', 'trunk', 'primary', 'secondary'];
const MINOR = ['tertiary', 'minor', 'service'];
/** Lo que sirve en terreno; tiendas y paraderos estorban. */
const POI_ICON: Record<string, string> = {
  campsite: 'carpa', lodging: 'casa', shelter: 'casa', hospital: 'cruz', doctors: 'cruz', clinic: 'cruz', police: 'escudo', fire_station: 'escudo', ranger_station: 'escudo',
  drinking_water: 'gota', spring: 'gota', waterfall: 'gota', hot_spring: 'gota', school: 'casa', bridge: 'punto', gate: 'punto', viewpoint: 'punto', information: 'punto', attraction: 'punto', picnic_site: 'punto', park: 'punto', cemetery: 'punto', place_of_worship: 'punto', helipad: 'punto',
};

export function layersFor(k: Look): Layer[] {
  const { theme } = k;
  const sat = k.own ? k.sat : 0;
  // Con la imagen tenue mandan todavía los colores del tema.
  const overSat = sat >= 0.45 && theme.id !== 'rojo';
  const c = overSat ? { ...theme.map, ...OVER_SAT } : theme.map;
  const o = theme.ops;
  const dark = theme.dark || overSat;
  const regular = [k.font], bold = [`${k.font} Bold`];
  const L = (id: string, type: string, source: string, paint: object, layout: object = {}, filter?: unknown): Layer =>
    ({ id, type, source, paint: { ...paint }, layout: { visibility: 'visible', ...layout }, ...(filter ? { filter } : {}) });
  const show = (v: boolean, l: Layer): Layer => ({ ...l, layout: { ...l.layout, visibility: v ? 'visible' : 'none' } });
  /** Capa de OpenStreetMap: del agua, los caminos y los nombres. */
  const T = (id: string, type: string, part: string, paint: object, layout: object = {}, filter?: unknown, minzoom?: number): Layer =>
    show(k.own && k.labels, { ...L(id, type, 'leyendas', paint, layout, filter), 'source-layer': part, ...(minzoom ? { minzoom } : {}) });
  const round = { 'line-cap': 'round', 'line-join': 'round' };
  const halo = (color: string, width = 1.6) => ({ 'text-color': color, 'text-halo-color': c.halo, 'text-halo-width': width });
  const name = ['get', 'name'];
  const arrows = (id: string, source: string, color: string, filter?: unknown) =>
    L(id, 'symbol', source, { 'icon-color': color, 'icon-halo-color': o.borde, 'icon-halo-width': 1 }, {
      'symbol-placement': 'line', 'symbol-spacing': 170, 'icon-image': 'flecha', 'icon-size': 0.36, 'icon-allow-overlap': true, 'icon-rotation-alignment': 'map',
    }, filter);
  const done = ['==', ['get', 'done'], true];
  const todo = ['==', ['get', 'done'], false];
  const searchLayers = (s: string, op: number) => [
    L(`${s}-relleno`, 'fill', s, { 'fill-color': ['match', ['get', 'r'], 'cubierto', o.hecho, o.pendiente], 'fill-opacity': ['match', ['get', 'r'], 'cubierto', 0.3, 'contorno', 0.08, 0] }, {}, ['==', ['geometry-type'], 'Polygon']),
    L(`${s}-contorno`, 'line', s, { 'line-color': o.pendiente, 'line-width': 2, 'line-opacity': op }, {}, ['==', ['get', 'r'], 'contorno']),
  ];
  const byPriority = ['match', ['get', 'p'], 'alta', o.alta, 'media', o.media, o.baja];

  return [
    { id: 'fondo', type: 'background', paint: { 'background-color': c.fondo }, layout: {} },
    show(k.own, L('tinte', 'color-relief', 'dem', { 'color-relief-color': ramp(c.tinte) })),
    T('suelo', 'fill', 'landcover', {
      'fill-color': ['match', ['get', 'class'], 'wood', c.bosque, 'ice', c.hielo, ['rock', 'sand'], c.roca, c.pasto],
      'fill-opacity': ['match', ['get', 'class'], 'wood', 0.6, 'ice', 0.8, ['rock', 'sand'], 0.5, 0.45],
    }),
    T('urbano', 'fill', 'landuse', { 'fill-color': c.urbano, 'fill-opacity': 0.6 }, {}, is('residential', 'industrial', 'commercial')),
    T('laguna', 'fill', 'water', { 'fill-color': c.agua }),
    show(k.own, L('sombra', 'hillshade', 'dem', { 'hillshade-exaggeration': 0.32, 'hillshade-shadow-color': c.sombra, 'hillshade-highlight-color': c.luz, 'hillshade-illumination-anchor': 'map' })),
    show(sat > 0, L('satelite', 'raster', 'satelite', { 'raster-opacity': sat, 'raster-brightness-max': theme.id === 'noche' || theme.id === 'daltonico-noche' ? 0.65 : 1, 'raster-fade-duration': 0 })),

    { ...show(k.contours, L('curva', 'line', 'curvas', { 'line-color': c.curva, 'line-width': ['match', ['get', 'l'], 1, 1.4, 0.6], 'line-opacity': ['match', ['get', 'l'], 1, 0.95, 0.75] })), 'source-layer': 'c' },
    T('orilla', 'line', 'water', { 'line-color': c.rio, 'line-width': 0.8 }),
    T('quebrada', 'line', 'waterway', { 'line-color': c.rio, 'line-width': byZoom(11, 0.5, 14, 1, 18, 2.6), 'line-dasharray': [3, 1.2] }, {}, ['==', ['get', 'intermittent'], 1]),
    T('estero', 'line', 'waterway', { 'line-color': c.rio, 'line-width': ['interpolate', ['exponential', 1.4], ['zoom'], 9, ['match', ['get', 'class'], 'river', 0.9, 0.4], 14, ['match', ['get', 'class'], 'river', 2.2, 1.1], 18, ['match', ['get', 'class'], 'river', 6, 3]] }, round, ['!=', ['get', 'intermittent'], 1]),
    T('limite-parque', 'line', 'park', { 'line-color': c.parque, 'line-width': 1.6, 'line-opacity': 0.75, 'line-dasharray': [5, 2] }, {}, undefined, 8),
    T('limite', 'line', 'boundary', { 'line-color': c.limite, 'line-width': ['match', ['get', 'admin_level'], 2, 2, 0.9], 'line-dasharray': [6, 2, 1.5, 2] }, {}, ['<=', ['get', 'admin_level'], 6]),
    T('via-menor-borde', 'line', 'transportation', { 'line-color': c.viaBorde, 'line-width': byZoom(11, 0.9, 14, 3.2, 18, 11) }, round, is(...MINOR), 11),
    T('via-mayor-borde', 'line', 'transportation', { 'line-color': c.viaBorde, 'line-width': byZoom(6, 0.8, 12, 3.4, 18, 16) }, round, is(...MAJOR)),
    T('via-menor', 'line', 'transportation', { 'line-color': c.via, 'line-width': byZoom(11, 0.4, 14, 2, 18, 9) }, round, is(...MINOR), 12),
    T('via-mayor', 'line', 'transportation', { 'line-color': c.viaMayor, 'line-width': byZoom(6, 0.4, 12, 2, 18, 13) }, round, is(...MAJOR)),
    T('riel', 'line', 'transportation', { 'line-color': c.viaBorde, 'line-width': 1.8, 'line-dasharray': [2, 1] }, {}, is('rail', 'transit'), 10),
    // Las huellas para vehículo van segmentadas y largas; los senderos, punteados.
    T('huella-borde', 'line', 'transportation', { 'line-color': c.halo, 'line-width': byZoom(11, 1.6, 14, 3.4, 18, 7), 'line-opacity': 0.75 }, round, is('track', 'path'), 11),
    T('huella', 'line', 'transportation', { 'line-color': c.senda, 'line-width': byZoom(11, 0.9, 14, 1.8, 18, 4), 'line-dasharray': [5, 1.6] }, {}, is('track'), 11),
    T('sendero', 'line', 'transportation', { 'line-color': c.senda, 'line-width': byZoom(11, 0.9, 14, 1.8, 18, 4), 'line-dasharray': [1.6, 1.2] }, {}, is('path'), 11),
    T('filo', 'line', 'mountain_peak', { 'line-color': c.cota, 'line-width': 1.2, 'line-opacity': 0.6, 'line-dasharray': [1, 2] }, {}, is('ridge', 'arete'), 12),

    { ...show(k.contours, L('curva-cota', 'symbol', 'curvas', { ...halo(c.cota, 1.5) }, { 'symbol-placement': 'line', 'symbol-spacing': 300, 'text-field': ['to-string', ['get', 'e']], 'text-font': regular, 'text-size': 11 }, ['>', ['get', 'l'], 0])), 'source-layer': 'c' },
    L('malla', 'line', 'malla', { 'line-color': c.malla, 'line-width': 0.8, 'line-opacity': 0.55 }),

    T('quebrada-nombre', 'symbol', 'waterway', halo(c.aguaRotulo), { 'symbol-placement': 'line', 'symbol-spacing': 320, 'text-field': name, 'text-font': regular, 'text-size': byZoom(12, 11, 18, 15), 'text-letter-spacing': 0.04, 'text-max-angle': 38 }, ['has', 'name'], 11),
    T('laguna-nombre', 'symbol', 'water_name', halo(c.aguaRotulo), { 'text-field': name, 'text-font': regular, 'text-size': 12.5, 'text-max-width': 7 }),
    T('via-nombre', 'symbol', 'transportation_name', halo(c.rotulo), { 'symbol-placement': 'line', 'symbol-spacing': 380, 'text-field': ['coalesce', name, ['get', 'ref'], ''], 'text-font': regular, 'text-size': byZoom(12, 10.5, 18, 14) }, undefined, 12),
    T('parque-nombre', 'symbol', 'park', halo(c.parque), { 'text-field': name, 'text-font': regular, 'text-size': 12, 'text-max-width': 9, 'text-padding': 12 }, ['all', ['==', ['geometry-type'], 'Point'], ['has', 'name']], 9),
    T('interes', 'symbol', 'poi', { ...halo(c.rotulo), 'icon-color': c.rotulo, 'icon-halo-color': c.halo, 'icon-halo-width': 1 }, {
      'icon-image': ['match', ['get', 'subclass'], ['alpine_hut', 'wilderness_hut', 'shelter'], 'casa', ['match', ['get', 'class'], ...Object.entries(POI_ICON).flat(), 'punto']], 'icon-size': 0.3,
      'text-field': name, 'text-font': regular, 'text-size': 11.5, 'text-anchor': 'top', 'text-offset': [0, 0.8], 'text-max-width': 8, 'text-optional': true,
    }, ['any', ['in', ['get', 'class'], ['literal', Object.keys(POI_ICON)]], ['in', ['get', 'subclass'], ['literal', ['alpine_hut', 'wilderness_hut', 'shelter', 'camp_site']]]], 13),
    T('caserio', 'symbol', 'place', halo(c.rotulo), { 'text-field': name, 'text-font': regular, 'text-size': byZoom(11, 11, 17, 15), 'text-max-width': 8 }, is('hamlet', 'isolated_dwelling', 'neighbourhood', 'suburb', 'quarter', 'locality', 'farm'), 11),
    T('cumbre', 'symbol', 'mountain_peak', { ...halo(c.cota), 'icon-color': c.cota, 'icon-halo-color': c.halo, 'icon-halo-width': 1 }, {
      'icon-image': ['match', ['get', 'class'], 'volcano', 'volcan', 'saddle', 'portezuelo', 'cumbre'], 'icon-size': 0.32,
      'text-field': ['case', ['has', 'ele'], ['concat', ['coalesce', name, ''], '\n', ['to-string', ['get', 'ele']], ' m'], ['coalesce', name, '']],
      'text-font': bold, 'text-size': byZoom(9, 10.5, 16, 14), 'text-anchor': 'top', 'text-offset': [0, 0.7], 'text-max-width': 8, 'text-optional': true, 'symbol-sort-key': ['get', 'rank'],
    }, is('peak', 'volcano', 'saddle'), 8),
    T('poblado', 'symbol', 'place', halo(c.rotulo, 1.8), { 'text-field': name, 'text-font': bold, 'text-size': ['interpolate', ['linear'], ['zoom'], 6, ['match', ['get', 'class'], 'city', 14, 11], 14, ['match', ['get', 'class'], 'city', 20, 'town', 17, 14]], 'text-max-width': 8 }, is('city', 'town', 'village')),
    L('malla-cifra', 'symbol', 'malla', halo(c.cifra), { 'symbol-placement': 'line', 'symbol-spacing': 360, 'text-field': name, 'text-font': regular, 'text-size': 12 }),

    // Lo que registra el equipo.
    L('guardadas', 'line', 'guardadas', { 'line-color': o.hecho, 'line-width': 2.5, 'line-dasharray': [2, 1.5] }),
    L('areas-relleno', 'fill', 'areas', { 'fill-color': byPriority, 'fill-opacity': 0.1 }),
    L('areas-borde', 'line', 'areas', { 'line-color': byPriority, 'line-width': 2.5, 'line-dasharray': [3, 1.5] }),
    ...searchLayers('zonas', 0.9),
    L('carriles-pend', 'line', 'carriles', { 'line-color': o.pendiente, 'line-width': 1.4, 'line-opacity': 0.85 }, {}, todo),
    L('carriles-hecho', 'line', 'carriles', { 'line-color': o.hecho, 'line-width': 2.8 }, round, done),
    arrows('carriles-flecha', 'carriles', o.pendiente, ['==', ['get', 'guia'], true]),
    L('rutas-borde', 'line', 'rutas', { 'line-color': o.borde, 'line-width': 6, 'line-opacity': 0.8 }, round),
    L('rutas', 'line', 'rutas', { 'line-color': o.ruta, 'line-width': 3.5 }, round),
    arrows('rutas-flecha', 'rutas', o.ruta),
    L('recorridos-borde', 'line', 'recorridos', { 'line-color': o.borde, 'line-width': 5.5, 'line-opacity': 0.75 }, round),
    L('recorridos', 'line', 'recorridos', { 'line-color': o.recorrido, 'line-width': 3 }, round),
    ...searchLayers('previa', 1),
    L('previa-pend', 'line', 'previa', { 'line-color': o.pendiente, 'line-width': 1.5 }, {}, todo),
    L('previa-hecho', 'line', 'previa', { 'line-color': o.hecho, 'line-width': 3 }, round, done),
    arrows('previa-flecha', 'previa', o.pendiente, ['==', ['get', 'guia'], true]),
    L('previa-rotulo', 'symbol', 'previa', { 'text-color': o.rotulo, 'text-halo-color': c.halo, 'text-halo-width': 1.8 }, { 'text-font': bold, 'text-size': 13, 'text-field': name, 'text-allow-overlap': true }, ['has', 'name']),
    L('rumbo', 'line', 'rumbo', { 'line-color': o.recorrido, 'line-width': 3, 'line-dasharray': [1.5, 1.5] }),
    L('exactitud', 'fill', 'exactitud', { 'fill-color': theme.ui.agua, 'fill-opacity': 0.14 }),
    L('dibujo-relleno', 'fill', 'dibujo', { 'fill-color': o.recorrido, 'fill-opacity': 0.12 }, {}, ['==', ['geometry-type'], 'Polygon']),
    L('dibujo', 'line', 'dibujo', { 'line-color': o.recorrido, 'line-width': 3 }, round, ['==', ['geometry-type'], 'LineString']),
    L('rotulos', 'symbol', 'rotulos', { 'text-color': overSat ? '#ffffff' : o.rotulo, 'text-halo-color': c.halo, 'text-halo-width': 1.8 }, { 'text-font': bold, 'text-size': 13, 'text-field': name }),
    L('puntos', 'symbol', 'puntos', { 'text-color': overSat ? '#ffffff' : o.rotulo, 'text-halo-color': c.halo, 'text-halo-width': 1.8 }, {
      'icon-image': ['get', 'icon'], 'icon-size': 0.5, 'icon-allow-overlap': true, 'text-field': name, 'text-font': bold, 'text-size': 13,
      'text-anchor': 'top', 'text-offset': [0, 1.3], 'text-optional': true, 'symbol-sort-key': ['get', 'o'],
    }),
    L('equipo', 'circle', 'equipo', { 'circle-radius': 9, 'circle-color': ['case', ['get', 'old'], theme.ui.panel, theme.ui.agua] as never, 'circle-stroke-color': ['case', ['get', 'old'], theme.ui.agua, theme.ui.panel] as never, 'circle-stroke-width': 3 }),
    L('equipo-nombre', 'symbol', 'equipo', { 'text-color': overSat ? '#ffffff' : o.rotulo, 'text-halo-color': c.halo, 'text-halo-width': 1.8 }, {
      'text-field': name, 'text-font': bold, 'text-size': 13, 'text-anchor': 'bottom', 'text-offset': [0, -0.9], 'text-allow-overlap': true,
    }),
    L('consulta', 'circle', 'consulta', { 'circle-radius': 7, 'circle-color': theme.ui.alto, 'circle-stroke-color': dark ? '#0a0a0a' : '#14211c', 'circle-stroke-width': 2.5 }),
  ];
}

/** Dibujos de un solo color: MapLibre los tiñe según el tema. */
export const GLYPHS: Record<string, string> = {
  flecha: 'M16 10l44 24-44 24 10-24z',
  cumbre: 'M34 12l22 40H12z',
  volcan: 'M26 14h16l16 38H10zM30 20l4 8 4-8z',
  portezuelo: 'M10 14h9c0 12 6 18 15 18s15-6 15-18h9c0 18-10 28-24 28S10 32 10 14z',
  casa: 'M34 10l26 22h-8v24H16V32H8z',
  carpa: 'M34 12l28 44H42l-8-16-8 16H6z',
  gota: 'M34 8c12 15 18 25 18 34a18 18 0 0 1-36 0c0-9 6-19 18-34z',
  cruz: 'M26 10h16v16h16v16H42v16H26V42H10V26h16z',
  escudo: 'M34 8l24 8v16c0 14-10 24-24 28C20 56 10 46 10 32V16z',
  punto: 'M34 20a14 14 0 1 1 0 28 14 14 0 0 1 0-28z',
};
