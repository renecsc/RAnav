/**
 * Ubicación de cada rescatista para el Puesto de Comando.
 * En Android la envía un servicio propio, también con la pantalla apagada. En el navegador, mientras RAnav está abierto.
 */
import { computed, effect, signal } from '@preact/signals';
import { commands } from './avisos';
import * as db from './db';
import { session } from './equipo';
import { log } from './log';
import { nativo } from './nativo';
import { freshFix, gpsError, startGps } from './sensors';
import { setting, settings, toast } from './state';
import { HttpError, req, send, setBeforeLogout } from './sync';
import type { Pos } from './types';

// ---------- Compartir la propia ----------

export const EVERY: [number, string][] = [[30, '30 s'], [60, '1 min'], [300, '5 min']];
/** Quien administra con la cuenta del servidor no es una persona en terreno. */
export const canShare = computed(() => !!session.value?.id);
export const sharing = computed(() => canShare.value && settings.value.share);
/** Último envío que recibió el servidor, y por qué no sale el siguiente. */
export const shared = signal<{ at: number; error: string }>({ at: 0, error: '' });

const service = nativo?.compartirUbicacion ? nativo : null;
/** Falta avisarle al servidor que borre la posición. */
const forget = signal(false);
db.keep('ubicacion_borrar', forget, (v) => !!v);

export async function share(on: boolean) {
  if (on) { forget.value = false; shared.value = { at: 0, error: '' }; }
  setting({ share: on });
  log('info', 'ubicación', on ? `Se comparte cada ${settings.value.shareEvery} s` : 'Se dejó de compartir');
  if (!on) await letGo();
}
/** Antes de cerrar la sesión: después ya no se podría borrar. */
export async function letGo() {
  if (service) service.compartirUbicacion!(0);
  if (!session.value?.id) return;
  forget.value = true;
  while (busy) await new Promise((ok) => setTimeout(ok, 50)); // un envío en camino la volvería a poner
  try { await send('/api/ubicacion/detener', {}); forget.value = false; } catch { /* sin señal: se repite al volver */ }
}

let busy = false, sent = 0, tried = 0;
async function report() {
  const f = freshFix(settings.value.shareEvery * 1000 + 30_000);
  if (busy || !f || f.t <= sent) { if (!f) shared.value = { ...shared.value, error: gpsError.value ?? 'Buscando señal GPS…' }; return; }
  busy = true;
  tried = Date.now();
  try {
    await send('/api/ubicacion', { lat: f.lat, lon: f.lon, acc: f.acc, ele: f.ele, hace: Math.max(0, Date.now() - f.t), cada: settings.value.shareEvery });
    sent = f.t;
    shared.value = { at: Date.now(), error: '' };
  } catch (e) { shared.value = { ...shared.value, error: why(e) }; } finally { busy = false; }
}
const why = (e: unknown) => (e instanceof HttpError ? (e.status === 404 ? 'El servidor es de una versión anterior: hay que actualizarlo' : e.message) : 'Sin conexión con el puesto');

/** Lo que dice el servicio del teléfono. También se apaga desde su notificación. */
function ask() {
  if (!service || !settings.value.share) return;
  const s = JSON.parse(service.estadoUbicacion!()) as { cada: number; ultima: number; error: string };
  if (!s.cada) { void share(false); return; }
  if (s.ultima !== shared.value.at || s.error !== shared.value.error) shared.value = { at: s.ultima, error: s.error };
}

// ---------- El equipo, en el puesto ----------

export interface Member {
  id: string; code: string; name: string; cordada: string | null;
  pos: (Pos & { at: number; cada: number; bateria: number | null }) | null;
}
export const team = signal<Member[]>([]);
export const teamError = signal('');
/** Avanza solo, para que envejezca lo que dejó de llegar. */
export const now = signal(Date.now());
export const located = computed(() => (commands.value ? team.value.filter((m) => m.pos) : []));
/** Se saltó dos envíos: está sin señal, sin GPS o con el teléfono apagado. */
export const late = (m: Member) => !!m.pos && now.value - m.pos.at > Math.max(120_000, m.pos.cada * 2500);
export const age = (ms: number) => {
  const min = Math.floor(Math.max(0, ms) / 60_000);
  return min < 1 ? 'recién' : min < 60 ? `hace ${min} min` : `hace ${Math.floor(min / 60)} h ${min % 60} min`;
};

let loading = false;
export async function refreshTeam() {
  if (loading || !commands.value) return;
  loading = true;
  const who = session.value;
  try {
    const l = (await (await req('/api/ubicaciones')).json()) as (Omit<Member, 'pos'> & { pos: (Pos & { hace: number; cada: number; bateria: number | null }) | null })[];
    if (session.value?.id !== who?.id) return;
    const t = Date.now();
    team.value = l.map((m) => ({ ...m, pos: m.pos && { ...m.pos, at: t - m.pos.hace } }));
    now.value = t;
    teamError.value = '';
  } catch (e) { teamError.value = why(e); } finally { loading = false; }
}

export function startPlaces() {
  setBeforeLogout(async () => { if (settings.value.share || forget.value) await share(false); });
  let who = session.value?.id;
  session.subscribe((m) => {
    if (m?.id === who) return;
    who = m?.id;
    team.value = [];
    // Otra persona en este teléfono: que decida por sí misma.
    forget.value = false;
    if (settings.value.share) { setting({ share: false }); service?.compartirUbicacion!(0); }
  });
  addEventListener('ranav-ubicacion', (e) => {
    const { error } = (e as CustomEvent<{ error: string | null }>).detail;
    if (error) { toast(error, 'error'); void share(false); }
  });
  // El servicio se apagó desde su notificación con la app cerrada: no hay que volver a encenderlo.
  if (service && settings.value.share && !(JSON.parse(service.estadoUbicacion!()) as { cada: number }).cada) void share(false);
  effect(() => {
    if (!sharing.value) return;
    const s = settings.value.shareEvery;
    if (service) { service.compartirUbicacion!(s); const t = setInterval(ask, 3000); return () => clearInterval(t); }
    startGps();
    sent = tried = 0;
    const t = setInterval(() => { if (Date.now() - tried >= (shared.value.error ? Math.min(s, 15) : s) * 1000) void report(); }, 2000);
    return () => clearInterval(t);
  });
  const again = () => {
    if (forget.value && !settings.value.share) void letGo();
    if (!service && sharing.value && shared.value.error) void report();
    if (!document.hidden) void refreshTeam();
  };
  addEventListener('online', again);
  document.addEventListener('visibilitychange', again);
  void again();
  effect(() => {
    if (!commands.value) { team.value = []; return; }
    void refreshTeam();
    const t = setInterval(() => { now.value = Date.now(); if (!document.hidden) void refreshTeam(); }, 10_000);
    return () => clearInterval(t);
  });
  setInterval(() => { if (forget.value && !settings.value.share) void letGo(); }, 30_000);
}
