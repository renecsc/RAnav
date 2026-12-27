/** GPS, brújula, grabación de recorridos y pantalla encendida. */
import { effect, signal } from '@preact/signals';
import { leg, norths } from './core';
import * as db from './db';
import { log } from './log';
import { grabarNativo, nativo } from './nativo';
import { ents, msg, opId, put, settings, target, toast } from './state';
import type { Pos, Track } from './types';

// ---------- GPS ----------

export const fix = signal<(Pos & { t: number }) | null>(null);
export const gpsError = signal<string | null>(null);
let watch: number | null = null;

let weak = false;
/** Anota los cambios de estado del GPS, no cada lectura. */
function logFix(t: number, acc: number) {
  const prev = fix.value;
  if (!prev) log('info', 'gps', `Primera lectura, ± ${Math.round(acc)} m`);
  else if (t - prev.t > 60_000) log('aviso', 'gps', `Vuelve tras ${Math.round((t - prev.t) / 1000)} s sin lecturas, ± ${Math.round(acc)} m`);
  if (weak !== acc > MAX_ACC_M) {
    weak = !weak;
    log(weak ? 'aviso' : 'info', 'gps', weak ? `Exactitud baja: ± ${Math.round(acc)} m, el recorrido no se graba` : `Exactitud recuperada: ± ${Math.round(acc)} m`);
  }
}

export function startGps() {
  if (watch !== null) return;
  if (!('geolocation' in navigator) || !isSecureContext) {
    gpsError.value = 'El GPS requiere abrir la app con HTTPS';
    log('error', 'gps', 'No disponible: falta HTTPS o el navegador no lo ofrece');
    return;
  }
  watch = navigator.geolocation.watchPosition(
    (p) => {
      const c = p.coords;
      logFix(p.timestamp, c.accuracy);
      gpsError.value = null;
      const f = {
        lat: c.latitude, lon: c.longitude, t: Math.round(p.timestamp), acc: Math.round(c.accuracy),
        ...(c.altitude != null ? { ele: Math.round(c.altitude * 10) / 10 } : {}),
      };
      fix.value = f;
      void onFix(f);
    },
    (e) => {
      if (!gpsError.value) log(e.code === e.PERMISSION_DENIED ? 'error' : 'aviso', 'gps', `Sin lectura: código ${e.code}, ${['', 'permiso denegado', 'posición no disponible', 'tiempo agotado'][e.code]}`);
      gpsError.value = e.code === e.PERMISSION_DENIED ? 'Permiso de ubicación denegado' : 'Buscando señal GPS…';
    },
    { enableHighAccuracy: true, maximumAge: 0, timeout: 20_000 },
  );
}
/** Posición solo si es reciente: una lectura vieja llevaría a marcar en otro lugar. */
export const freshFix = (maxAge = 30_000) => (fix.value && Date.now() - fix.value.t < maxAge ? fix.value : null);

// ---------- Brújula ----------

/** Rumbo magnético del teléfono, suavizado. */
export const heading = signal<number | null>(null);
/** Error declarado por el sensor (solo iOS). */
export const headingAccuracy = signal<number | null>(null);
/** El teléfono avisa que la brújula está mal calibrada (solo en la app de Android). */
export const compassPoor = signal(false);
export const compassState = signal<'apagada' | 'activa' | 'denegada' | 'sin_sensor'>('apagada');
const rad = Math.PI / 180;
let sx = 0, sy = 0, compassOn = false;
let raw = 0, settling: ReturnType<typeof setTimeout> | undefined;

function feed(h: number) {
  raw = h;
  smooth();
}
/** El sistema deja de avisar cuando el teléfono se detiene: se sigue hasta alcanzar la última lectura. */
function smooth() {
  const h = raw;
  const k = heading.value === null ? 1 : 0.2;
  sx += k * (Math.sin(h * rad) - sx);
  sy += k * (Math.cos(h * rad) - sy);
  const v = (Math.atan2(sx, sy) / rad + 360) % 360;
  const off = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);
  if (heading.value === null || off(v, heading.value) > 0.4) heading.value = v;
  clearTimeout(settling);
  if (off(v, h) > 0.1) settling = setTimeout(smooth, 30);
  compassState.value = 'activa';
}

/** Rumbo compensando la inclinación. Acostado usa el borde superior; de pie, la cámara. */
export function headingFrom(alpha: number, beta: number, gamma: number): number {
  const [sa, ca, sb, cb, sg, cg] = [alpha, beta, gamma].flatMap((d) => [Math.sin(d * rad), Math.cos(d * rad)]);
  const upright = Math.abs(sb) > 0.77;
  const x = upright ? -(ca * sg + cg * sa * sb) : -cb * sa;
  const y = upright ? -(sa * sg - ca * cg * sb) : ca * cb;
  return (Math.atan2(x, y) / rad + 360) % 360;
}

type IosEvent = DeviceOrientationEvent & { webkitCompassHeading?: number; webkitCompassAccuracy?: number };
function onOrientation(e: IosEvent) {
  const screenAngle = screen.orientation?.angle ?? 0;
  if (typeof e.webkitCompassHeading === 'number') {
    headingAccuracy.value = e.webkitCompassAccuracy ?? null;
    if ((e.webkitCompassAccuracy ?? 0) >= 0) feed(e.webkitCompassHeading + screenAngle);
  } else if (e.absolute && e.alpha !== null && e.beta !== null && e.gamma !== null) {
    // El eje absoluto de Android es el norte magnético.
    feed(headingFrom(e.alpha, e.beta, e.gamma) + screenAngle);
  }
}

/** iOS exige que el permiso se pida desde un toque del usuario. */
export async function startCompass() {
  if (compassOn) return;
  if (nativo?.brujula) {
    compassOn = true;
    addEventListener('ranav-rumbo', (e) => {
      const d = (e as CustomEvent<{ rumbo: number; calidad: number }>).detail;
      // Android gradúa la calibración de 0 a 3; 0 y 1 no sirven para orientarse.
      const bad = d.calidad === 0 || d.calidad === 1;
      if (bad !== compassPoor.value) { compassPoor.value = bad; log(bad ? 'aviso' : 'info', 'brújula', bad ? 'Sin calibrar' : 'Calibrada'); }
      feed(d.rumbo);
    });
    if (!nativo.brujula()) compassState.value = 'sin_sensor';
    return;
  }
  const D = globalThis.DeviceOrientationEvent as (typeof DeviceOrientationEvent & { requestPermission?: () => Promise<string> }) | undefined;
  if (!D) { compassState.value = 'sin_sensor'; return; }
  if (D.requestPermission) {
    try {
      if ((await D.requestPermission()) !== 'granted') { compassState.value = 'denegada'; return; }
    } catch { return; }
  }
  compassOn = true;
  addEventListener('deviceorientationabsolute' as 'deviceorientation', onOrientation as EventListener);
  addEventListener('deviceorientation', onOrientation as EventListener);
  setTimeout(() => { if (heading.value === null) compassState.value = 'sin_sensor'; }, 3000);
}
export function trueHeading(): number | null {
  if (heading.value === null) return null;
  const d = fix.value ? norths(fix.value).declination : 0;
  return (heading.value + d + 360) % 360;
}

// ---------- Grabación ----------

const MIN_MOVE_M = 5;
const MAX_WAIT_MS = 30_000;
const MAX_ACC_M = 50;
/** Sin lecturas por más de este tiempo se corta el tramo: no se inventa una recta. */
const GAP_MS = 60_000;
const FLUSH_MS = 60_000;

export interface Recording { id: string; op: string; name: string; since: number }
export const recording = signal<Recording | null>(null);
export const livePoints = signal<Pos[][]>([]);
let lastFlush = 0;

const clean = ({ seg: _s, ...p }: Pos & { seg: number }): Pos => p;

/** Decide si una lectura entra al recorrido y si abre un tramo nuevo. */
function accept(last: Pos | undefined, p: Pos & { t: number }): 'sigue' | 'corta' | null {
  if ((p.acc ?? 0) > MAX_ACC_M) return null;
  if (!last) return 'corta';
  const dt = p.t - (last.t ?? 0);
  if (dt <= 0 || (dt < MAX_WAIT_MS && leg(last, p).distance_m < MIN_MOVE_M)) return null;
  return dt > GAP_MS ? 'corta' : 'sigue';
}

/** Lecturas del servicio de Android ya incorporadas. */
let taken = 0;
/** Trae lo que el servicio grabó, también con la pantalla apagada o la app cerrada. */
function collect() {
  const r = recording.value;
  if (!nativo || !r) return;
  const segs = livePoints.value.slice();
  if (segs.length) segs.push([...segs.pop()!]);
  let changed = false;
  for (;;) {
    const list = JSON.parse(nativo.puntos(r.id, taken)) as [number, number, number, number, number | null][];
    if (!list.length) break;
    taken += list.length;
    for (const [t, lat, lon, acc, ele] of list) {
      const p = { lat, lon, t, acc: Math.round(acc), ...(ele != null ? { ele } : {}) };
      const fits = accept(segs.at(-1)?.at(-1), p);
      if (!fits) continue;
      if (fits === 'corta') segs.push([p]); else segs.at(-1)!.push(p);
      changed = true;
    }
  }
  if (changed) livePoints.value = segs;
}
if (nativo) setInterval(() => {
  if (!recording.value || document.hidden) return;
  collect();
  if (Date.now() - lastFlush > FLUSH_MS) void flush().catch((e) => toast(`El recorrido no se está guardando: ${msg(e)}`, 'error'));
}, 1500);

async function onFix(p: Pos & { t: number }) {
  advance(p);
  if (!recording.value || nativo) return;
  const segs = livePoints.value;
  const fits = accept(segs.at(-1)?.at(-1), p);
  if (!fits) return;
  livePoints.value = fits === 'corta' ? [...segs, [p]] : [...segs.slice(0, -1), [...segs.at(-1)!, p]];
  try {
    await db.liveAdd({ ...p, seg: livePoints.value.length - 1 });
    if (Date.now() - lastFlush > FLUSH_MS) await flush();
  } catch (e) {
    toast(`El recorrido no se está guardando: ${msg(e)}`, 'error');
  }
}

async function flush() {
  const r = recording.value;
  if (!r || !livePoints.value.length) return;
  lastFlush = Date.now();
  const prev = ents.value.get(r.id)?.data as Track | undefined;
  await put({
    kind: 'track', search_id: null, notes: '', created_at: r.since, ...prev, name: prev?.name ?? r.name, segments: livePoints.value,
  } as Track, r.id, r.op);
}

export async function startRecording() {
  if (!opId.value) throw new Error('Primero crea o elige una operación');
  startGps();
  await db.liveClear();
  const now = Date.now();
  const hhmm = new Date(now).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit', hour12: false });
  const r = { id: crypto.randomUUID(), op: opId.value, name: `${settings.value.name || 'Recorrido'} ${hhmm}`, since: now };
  await db.kvSet('grabando', r);
  if (nativo) {
    try { await grabarNativo(r.id); } catch (e) { await db.kvSet('grabando', null); log('error', 'recorrido', msg(e)); throw e; }
  }
  taken = 0;
  livePoints.value = [];
  lastFlush = now;
  recording.value = r;
  log('info', 'recorrido', 'Comienza la grabación');
  if (!nativo && freshFix()) await onFix(freshFix()!);
}

export async function stopRecording(): Promise<string | null> {
  const r = recording.value;
  if (!r) return null;
  nativo?.detener();
  collect();
  const has = livePoints.value.some((s) => s.length > 1);
  if (has) await flush();
  log('info', 'recorrido', `Termina la grabación: ${livePoints.value.flat().length} puntos en ${livePoints.value.length} tramos${has ? '' : ', sin movimiento'}`);
  recording.value = null;
  livePoints.value = [];
  await db.kvSet('grabando', null);
  await db.liveClear();
  nativo?.olvidar(r.id); // solo después de guardar la ficha
  return has ? r.id : null;
}

/** Tras un cierre inesperado retoma el recorrido en un tramo nuevo. */
export async function resumeRecording() {
  const r = await db.kvGet<Recording>('grabando');
  if (nativo) {
    if (!r) { nativo.detener(); return; }
    const running = nativo.activo() === r.id;
    livePoints.value = [];
    taken = 0;
    recording.value = r;
    collect();
    startGps();
    log(running ? 'info' : 'aviso', 'recorrido', `${running ? 'Sigue la grabación' : 'Se retoma la grabación'}, con ${livePoints.value.flat().length} puntos guardados`);
    await grabarNativo(r.id);
    return;
  }
  if (!r) return;
  const segs: Pos[][] = [];
  for (const p of await db.liveAll()) (segs[p.seg] ??= []).push(clean(p));
  livePoints.value = segs.filter(Boolean);
  recording.value = r;
  startGps();
  log('aviso', 'recorrido', `Se retoma tras un cierre, con ${livePoints.value.flat().length} puntos guardados`);
  toast('Se retomó la grabación del recorrido');
}

// ---------- Navegación ----------

export const ARRIVE_M = 25;
function advance(p: Pos) {
  const t = target.value;
  if (!t) return;
  const d = leg(p, t.points[t.index]).distance_m;
  if (d > Math.max(ARRIVE_M, Math.min(p.acc ?? 0, 50))) return;
  navigator.vibrate?.([200, 100, 200]);
  if (t.index < t.points.length - 1) target.value = { ...t, index: t.index + 1 };
  else {
    toast(`Llegaste a ${t.name}`);
    target.value = null;
  }
}

// ---------- Pantalla encendida ----------

let lock: WakeLockSentinel | null = null;
/** Se está bajando una zona: con la pantalla apagada el sistema cortaría la descarga. */
export const downloading = signal(false);
async function keepAwake() {
  if (nativo) { nativo.pantalla(!!target.value || downloading.value); return; }
  const want = !!recording.value || !!target.value || downloading.value;
  try {
    if (want && !document.hidden && (!lock || lock.released)) lock = await navigator.wakeLock?.request('screen') ?? null;
    if (!want && lock) { await lock.release(); lock = null; }
  } catch (e) {
    // Con batería baja el sistema puede negarlo.
    log('aviso', 'pantalla', `No se pudo mantener encendida: ${msg(e)}`);
  }
}
effect(() => { if (compassState.value !== 'apagada') log(compassState.value === 'activa' ? 'info' : 'aviso', 'brújula', compassState.value); });
effect(() => { void recording.value; void target.value; void downloading.value; void keepAwake(); });
document.addEventListener('visibilitychange', () => {
  void keepAwake();
  if (!document.hidden) collect();
  if (document.hidden && recording.value) void flush();
});
