/** Temas de color y fuentes. Cada tema define a la vez la interfaz y el mapa. */

/** Colores de la interfaz: cada uno es una variable de style.css. */
interface Ui {
  fondo: string; panel: string; tinta: string; tinta2: string; linea: string; suave: string; acento: string; 'sobre-acento': string;
  alto: string; agua: string; bien: string; error: string; grabar: string;
}
/** Colores de lo que registra el equipo. Sobre el mapa hay que distinguirlos de un vistazo. */
export interface Ops { pendiente: string; hecho: string; ruta: string; recorrido: string; alta: string; media: string; baja: string; borde: string; rotulo: string }
/** Colores del mapa base. */
export interface Terrain {
  fondo: string; tinte: [number, string][]; sombra: string; luz: string; bosque: string; pasto: string; roca: string; hielo: string; urbano: string;
  agua: string; rio: string; aguaRotulo: string; curva: string; cota: string; via: string; viaMayor: string; viaBorde: string; senda: string; limite: string; parque: string;
  malla: string; cifra: string; rotulo: string; halo: string;
}
export interface Theme { id: string; name: string; hint: string; dark: boolean; ui: Ui; map: Terrain; ops: Ops }

const DAY_UI: Ui = {
  fondo: '#e9ede6', panel: '#ffffff', tinta: '#14211c', tinta2: '#48574f', linea: '#cdd5ce', suave: '#eef2ec', acento: '#c0350a', 'sobre-acento': '#ffffff',
  alto: '#ffd21f', agua: '#1b5f94', bien: '#1a7a35', error: '#a81e0f', grabar: '#c21f12',
};
const NIGHT_UI: Ui = {
  fondo: '#111916', panel: '#141d19', tinta: '#e6ece7', tinta2: '#a3b1a8', linea: '#2f3c36', suave: '#1d2824', acento: '#ff7a45', 'sobre-acento': '#1a0d06',
  alto: '#ffd21f', agua: '#7fb6e2', bien: '#6cc384', error: '#ff8f7d', grabar: '#ff6a55',
};
/** Con los tonos de una carta topográfica impresa: curvas café, agua azul, bosque verde. */
const DAY_MAP: Terrain = {
  fondo: '#eef0e6', tinte: [[0, '#e4ecd6'], [300, '#ebeed4'], [800, '#f1ebc9'], [1400, '#ecdcb4'], [2200, '#e2cbab'], [3000, '#e0d5ca'], [3800, '#f8f8f6']],
  sombra: '#3c4a3f', luz: '#ffffff', bosque: '#a9d18e', pasto: '#d9e8b0', roca: '#c9c4bb', hielo: '#e3f3fb', urbano: '#dcd2c6',
  agua: '#9ccbe6', rio: '#2f7fb5', aguaRotulo: '#1a5c8c', curva: '#a8672c', cota: '#7a4312', via: '#ffffff', viaMayor: '#ffc95c', viaBorde: '#6f6253', senda: '#7d2a12',
  limite: '#7b5a86', parque: '#2f7a3a', malla: '#1f4e79', cifra: '#173c5e', rotulo: '#1c2621', halo: '#ffffff',
};
const NIGHT_MAP: Terrain = {
  fondo: '#111916', tinte: [[0, '#14231c'], [300, '#1a291d'], [800, '#25291b'], [1400, '#2d271b'], [2200, '#33291f'], [3000, '#38332d'], [3800, '#474a48']],
  sombra: '#000000', luz: '#5b6a60', bosque: '#1f4527', pasto: '#2c3a20', roca: '#3d3b37', hielo: '#4a5c66', urbano: '#3a352f',
  agua: '#1c4660', rio: '#4d9ccc', aguaRotulo: '#9bd0f0', curva: '#b58350', cota: '#e0b98d', via: '#8f8a80', viaMayor: '#c79b45', viaBorde: '#0c1210', senda: '#f0a07e',
  limite: '#a98bb5', parque: '#7fbf88', malla: '#6fa3cf', cifra: '#a9cdec', rotulo: '#e9efe9', halo: '#0e1613',
};
/** Sobre la imagen satelital todo va claro y con borde oscuro, sea cual sea el tema. */
export const OVER_SAT: Partial<Terrain> = {
  curva: '#ffc98a', cota: '#ffe0b8', rio: '#6cc4f5', aguaRotulo: '#c4e8ff', via: '#ffffff', viaMayor: '#ffd777', viaBorde: '#1a1a1a', senda: '#ffb39a',
  limite: '#e3c4ee', parque: '#b5f0bd', malla: '#a5cdf0', cifra: '#d3e8fb', rotulo: '#ffffff', halo: '#101614',
};
const DAY_OPS: Ops = { pendiente: '#7a2f8a', hecho: '#1a7a35', ruta: '#1b5f94', recorrido: '#c8370a', alta: '#c8370a', media: '#8f6900', baja: '#33413a', borde: '#ffffff', rotulo: '#14211c' };
const NIGHT_OPS: Ops = { pendiente: '#d08be0', hecho: '#5fc97b', ruta: '#6db3ec', recorrido: '#ff8a5c', alta: '#ff8a5c', media: '#ffd21f', baja: '#e6ece8', borde: '#0e1613', rotulo: '#ffffff' };
/** Buscados por cálculo: simulando los tres tipos de daltonismo, ningún par se confunde. temas.mjs lo comprueba. */
const CVD_OPS: Ops = { pendiente: '#d43a03', hecho: '#074e80', ruta: '#1c1c1c', recorrido: '#a701f9', alta: '#d43a03', media: '#074e80', baja: '#1c1c1c', borde: '#ffffff', rotulo: '#111111' };
const CVD_NIGHT_OPS: Ops = { pendiente: '#f8b452', hecho: '#26a2fe', ruta: '#f7f7f2', recorrido: '#f63385', alta: '#f8b452', media: '#26a2fe', baja: '#f7f7f2', borde: '#0b0f12', rotulo: '#ffffff' };

const RED: Terrain = {
  fondo: '#100303', tinte: [[0, '#140404'], [800, '#1c0605'], [2200, '#260908'], [3800, '#3a100d']], sombra: '#000000', luz: '#4a1410', bosque: '#260705', pasto: '#1e0605',
  roca: '#2c0b09', hielo: '#4a1410', urbano: '#2c0b09', agua: '#3d0d0a', rio: '#a3261d', aguaRotulo: '#e0523f', curva: '#a02c21', cota: '#e0523f', via: '#8f2a20', viaMayor: '#c8402f',
  viaBorde: '#0a0202', senda: '#ff6a55', limite: '#8f2a20', parque: '#a3261d', malla: '#6a1a14', cifra: '#a83328', rotulo: '#ff7563', halo: '#0a0202',
};

export const THEMES: Theme[] = [
  { id: 'dia', name: 'Día', hint: 'Tonos de carta topográfica', dark: false, ui: DAY_UI, map: DAY_MAP, ops: DAY_OPS },
  { id: 'noche', name: 'Noche', hint: 'Oscuro, para poca luz', dark: true, ui: NIGHT_UI, map: NIGHT_MAP, ops: NIGHT_OPS },
  {
    id: 'daltonico', name: 'Daltónicos', hint: 'Azul y naranjo, sin depender del rojo y el verde', dark: false,
    ui: { ...DAY_UI, fondo: '#edf0f3', tinta: '#10181f', tinta2: '#45525e', linea: '#c8d0d8', suave: '#edf1f5', acento: '#0b5c94', agua: '#0b5c94', bien: '#0067a8', error: '#a83c00', grabar: '#b84300', alto: '#ffd24a' },
    map: {
      ...DAY_MAP, fondo: '#f2f1ec', tinte: [[0, '#eef0ec'], [800, '#f3eee0'], [1800, '#ecdfc6'], [3000, '#e4dbd0'], [3800, '#fafafa']], bosque: '#d0dccb', pasto: '#e9ecdf', agua: '#7fbbe6', rio: '#1f6fae',
      curva: '#8a6a45', cota: '#5e4320', senda: '#1c1c1c', viaMayor: '#f2c14e', parque: '#3f6d78', limite: '#5a5a78',
    },
    ops: CVD_OPS,
  },
  {
    id: 'daltonico-noche', name: 'Daltónicos, noche', hint: 'La misma paleta sobre fondo oscuro', dark: true,
    ui: { ...NIGHT_UI, fondo: '#0f1418', panel: '#141b21', tinta: '#e8edf1', tinta2: '#a5b2bd', linea: '#2e3943', suave: '#1c252d', acento: '#56b4e9', 'sobre-acento': '#06121b', agua: '#8fcdf2', bien: '#56b4e9', error: '#f5a05c', grabar: '#f08a3c' },
    map: { ...NIGHT_MAP, fondo: '#0f1418', bosque: '#26322b', pasto: '#282f28', agua: '#17496b', senda: '#f2efe4', parque: '#8fb8c2', viaMayor: '#d6ab4a' },
    ops: CVD_NIGHT_OPS,
  },
  {
    id: 'contraste', name: 'Sol fuerte', hint: 'Blanco y negro, el máximo contraste', dark: false,
    ui: { fondo: '#ffffff', panel: '#ffffff', tinta: '#000000', tinta2: '#262626', linea: '#6b6b6b', suave: '#efefef', acento: '#9a2400', 'sobre-acento': '#ffffff', alto: '#ffdd00', agua: '#003f73', bien: '#005c1e', error: '#8f0f00', grabar: '#b00d00' },
    map: {
      ...DAY_MAP, fondo: '#ffffff', tinte: [[0, '#ffffff'], [3800, '#ffffff']], sombra: '#555555', bosque: '#cfe6bf', pasto: '#f3f7e6', urbano: '#e0e0e0', agua: '#8cc4ea', rio: '#00508f', aguaRotulo: '#003f73',
      curva: '#7a3b00', cota: '#4f2600', viaBorde: '#000000', viaMayor: '#ffb300', senda: '#6b0f00', malla: '#003a66', cifra: '#00294a', rotulo: '#000000',
    },
    ops: { ...DAY_OPS, pendiente: '#5b1170', hecho: '#005c1e', ruta: '#003f73', recorrido: '#b02a00', alta: '#b02a00', media: '#6b4d00', baja: '#000000', rotulo: '#000000' },
  },
  {
    id: 'cordillera', name: 'Cordillera', hint: 'Verde pino y nieve', dark: false,
    ui: { ...DAY_UI, fondo: '#e4ece9', panel: '#fbfdfc', tinta: '#12261f', tinta2: '#456057', linea: '#c2d2cb', suave: '#e8f0ec', acento: '#17604a', agua: '#17607f', bien: '#17604a' },
    map: { ...DAY_MAP, fondo: '#eaf0ee', tinte: [[0, '#d6e6d9'], [600, '#e0eadc'], [1400, '#e6e8e0'], [2200, '#e4e6e8'], [3000, '#eef2f5'], [3800, '#ffffff']], bosque: '#8fc0a0', curva: '#7c6a58', cota: '#55432f' },
    ops: DAY_OPS,
  },
  {
    id: 'rojo', name: 'Visión nocturna', hint: 'Todo en rojo: no encandila al volver a mirar el terreno', dark: true,
    ui: { fondo: '#0a0202', panel: '#120404', tinta: '#ff7563', tinta2: '#dd5b4b', linea: '#3d100c', suave: '#210706', acento: '#d8392a', 'sobre-acento': '#120404', alto: '#ff5a45', agua: '#e0523f', bien: '#e0523f', error: '#ff8a78', grabar: '#ff4a35' },
    map: RED,
    // Un solo color: aquí mandan el brillo, el grosor y la forma del trazo.
    ops: { pendiente: '#b8392c', hecho: '#ff9d8f', ruta: '#ff5a45', recorrido: '#ff7f6e', alta: '#ff9d8f', media: '#e0523f', baja: '#a8332a', borde: '#0a0202', rotulo: '#ff9d8f' },
  },
];
export const themeOf = (id: string) => THEMES.find((t) => t.id === id) ?? THEMES[0];

export const FONTS: { id: string; hint: string }[] = [
  { id: 'B612', hint: 'Hecha para pantallas de cabina de avión' },
  { id: 'Atkinson Hyperlegible Next', hint: 'Hecha para baja visión: no confunde letras parecidas' },
  { id: 'Lexend', hint: 'Letra ancha, para leer más rápido' },
  { id: 'Overpass', hint: 'Como la señalética de carreteras' },
  { id: 'Barlow Semi Condensed', hint: 'Angosta: caben más nombres en el mapa' },
];
export const fontOf = (id: string) => (FONTS.find((f) => f.id === id) ?? FONTS[0]).id;

export function applyTheme(theme: string, font: string) {
  const t = themeOf(theme);
  const r = document.documentElement;
  r.dataset.theme = t.id;
  r.style.colorScheme = t.dark ? 'dark' : 'light';
  for (const [k, v] of Object.entries(t.ui)) r.style.setProperty(`--${k}`, v);
  r.style.setProperty('--sombra', t.dark ? `0 0 0 1px ${t.ui.linea}, 0 4px 14px rgb(0 0 0 / 0.5)` : '0 1px 3px rgb(0 0 0 / 0.28), 0 4px 14px rgb(0 0 0 / 0.2)');
  r.style.setProperty('--letra', `'${fontOf(font)}'`);
}
