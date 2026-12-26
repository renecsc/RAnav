/**
 * Registro de diagnóstico: qué hizo la app y qué falló, para exportarlo después.
 * Vive en el teléfono y funciona sin señal. No guarda la clave, posiciones ni
 * nombres de fichas: el archivo puede salir del equipo sin exponer una búsqueda.
 */
import * as db from './db';
import type { LogEntry, LogLevel } from './types';

const KEEP = 4000;
/** Identifica la compilación: el nombre del archivo cambia con su contenido. */
export const BUILD = /-([\w-]{8})\.js/.exec(import.meta.url)?.[1] ?? 'desarrollo';

/** Red de seguridad: tacha coordenadas y nombres de archivo que vengan en un mensaje ajeno. */
export const scrub = (s: string) => s
  .replace(/^.{1,250}\.(gpx|kml|kmz|geojson|json|mbtiles)(?=: )/i, '[archivo]')
  .replace(/-?\d{1,3}[.,]\d{4,}/g, '[coord]')
  .replace(/\b\d{6}(?:[.,]\d+)?( ?m?E?[ ,;]+)\d{7}\b/gi, '[coord]')
  .replace(/\b\d{1,2}[C-X] ?[A-Z]{2} ?\d{4,5} ?\d{4,5}\b/g, '[coord]');

let last = '';
let repeat = 0;
export function log(level: LogLevel, area: string, text: string) {
  const e = { t: Date.now(), level, area, text: scrub(text).slice(0, 1500) };
  // Un error en bucle no debe expulsar el resto del historial.
  const k = `${level}|${area}|${e.text}`;
  if (k === last) { if (++repeat > 3) return; } else { last = k; repeat = 0; }
  // Si no se puede guardar, el aviso al usuario lo da quien falló.
  void db.logAdd(e).catch(() => {});
}
export const describe = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}${e.stack ? `\n${e.stack}` : ''}` : String(e));

const pad = (n: number, l = 2) => String(Math.abs(n)).padStart(l, '0');
function stamp(ms: number) {
  const d = new Date(ms);
  const z = -d.getTimezoneOffset();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}${z < 0 ? '-' : '+'}${pad(Math.trunc(z / 60))}:${pad(z % 60)}`;
}
export const line = (e: LogEntry) => `${stamp(e.t)} ${e.level.toUpperCase().padEnd(5)} ${e.area.padEnd(9)} ${e.text.replace(/\n/g, '\n    ')}`;

export function startLog() {
  addEventListener('error', (e) => log('error', 'app', e.error ? describe(e.error) : e.message));
  addEventListener('unhandledrejection', (e) => log('error', 'app', `Promesa sin atender: ${describe(e.reason)}`));
  addEventListener('online', () => log('info', 'red', 'Vuelve la conexión'));
  addEventListener('offline', () => log('aviso', 'red', 'Sin conexión'));
  // Explica los cortes del GPS: en segundo plano el navegador lo detiene.
  document.addEventListener('visibilitychange', () => log('info', 'pantalla', document.hidden ? 'App oculta o pantalla apagada' : 'App visible'));
  log('info', 'app', `Inicio ${BUILD}${matchMedia('(display-mode: standalone)').matches ? ' instalada' : ' en el navegador'}, ${navigator.onLine ? 'con' : 'sin'} conexión`);
  void db.logTrim(KEEP).catch(() => {});
}

/** Archivo completo: equipo, estado y eventos. Si se pasa, agrega el del servidor. */
export async function logText(state: [string, string][], server?: string): Promise<string> {
  const head: [string, string][] = [
    ['Generado', stamp(Date.now())], ['Compilación', BUILD], ['Navegador', navigator.userAgent],
    ['Pantalla', `${innerWidth}×${innerHeight} @${devicePixelRatio}`], ...state,
  ];
  const events = (await db.logAll()).map(line);
  return [
    'REGISTRO DE RANAV', 'No incluye la clave, posiciones ni nombres de fichas.', '',
    ...head.map(([k, v]) => `${k}: ${v}`), '', `== TELÉFONO (${events.length} eventos) ==`, ...events,
    ...(server === undefined ? [] : ['', '== SERVIDOR ==', server.trimEnd() || '(sin eventos)']), '',
  ].join('\n');
}
