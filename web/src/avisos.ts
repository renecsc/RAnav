/** Alertas e instrucciones del mando. Llegan por una espera abierta con el servidor, no con la sincronización: tardan un segundo y no treinta. */
import { computed, signal } from '@preact/signals';
import * as db from './db';
import { session } from './equipo';
import { describe, log } from './log';
import { nativo } from './nativo';
import { escritorio } from './escritorio';
import { refrescar } from './gestion';
import { opId, settings } from './state';
import { HttpError, req, run, send, setOnArrived } from './sync';
import type { Entity, Kind, Pos } from './types';

export type Level = 'informacion' | 'instruccion' | 'urgente';
export const LEVELS: [Level, string][] = [['urgente', 'Alerta urgente'], ['instruccion', 'Instrucción'], ['informacion', 'Información']];
export const levelName = (l: Level) => LEVELS.find((x) => x[0] === l)?.[1] ?? 'Aviso';
export interface Alert {
  rev: number; id: string; level: Level; text: string; cordada: string; pos: Pos | null; at: number; by: string; cancelled: boolean;
  /** Dirigida a esta persona: suena y pide confirmar. */
  mine: boolean; seen: number | null;
  /** Activación que cambió de fase. */
  activacion?: string;
}
export interface Receipt { code: string; name: string; received: number | null; seen: number | null }
interface Ack { id: string; seen: boolean; at: number }
/** Algo que registró el equipo, para el mando. */
export interface News { id: string; op: string; kind: Kind; name: string; by: string; cordada: string; at: number; read: boolean }
interface Box { who: string; cursor: number; data: number; list: Alert[]; acks: Ack[]; news: News[] }

const EMPTY: Box = { who: '', cursor: 0, data: -1, list: [], acks: [], news: [] };
const box = signal<Box>(EMPTY);
db.keep('avisos', box, (v) => ({ ...EMPTY, ...(v as Partial<Box> | undefined) }));

const RANK: Record<Level, number> = { urgente: 0, instruccion: 1, informacion: 2 };
export const alerts = computed(() => (session.value ? [...box.value.list].sort((a, b) => b.at - a.at) : []));
/** Las que esperan confirmación: primero lo urgente y después lo más antiguo. */
export const waiting = computed(() => alerts.value.filter((a) => a.mine && !a.seen && !a.cancelled).sort((a, b) => RANK[a.level] - RANK[b.level] || a.at - b.at));
/** El servidor es anterior a las alertas. */
export const unsupported = signal(false);
export const commands = computed(() => { const m = session.value; return !!m && (m.permisos ? m.permisos.alertas?.write === 'todo' : m.admin || m.role === 'lider' || m.role === 'planificacion'); });

const wait = (ms: number) => new Promise<void>((ok) => {
  const end = () => { clearTimeout(t); removeEventListener('online', end); document.removeEventListener('visibilitychange', end); ok(); };
  const t = setTimeout(end, ms);
  addEventListener('online', end);
  document.addEventListener('visibilitychange', end);
});

// ---------- Sonido ----------

let audio: AudioContext | undefined;
// Los navegadores solo dejan sonar después de un toque: sirve cualquiera.
addEventListener('pointerdown', () => { if (!audio) { audio = new AudioContext(); sound(100); } }, { passive: true });
/** Enciende el sonido solo mientras hace falta: abierto gasta batería aunque no suene nada. */
let mute: ReturnType<typeof setTimeout> | undefined;
function sound(ms: number) {
  clearTimeout(mute);
  void audio!.resume();
  mute = setTimeout(() => void audio!.suspend(), ms);
}

export function ring(l: Level) {
  navigator.vibrate?.(l === 'urgente' ? [600, 200, 600, 200, 600] : [200, 100, 200]);
  audio ??= new AudioContext();
  sound(3000);
  const tones = l === 'urgente' ? [880, 660, 880, 660, 880, 660] : l === 'instruccion' ? [660, 880] : [660];
  tones.forEach((f, i) => {
    const o = audio!.createOscillator(), g = audio!.createGain(), t = audio!.currentTime + i * 0.28;
    o.type = l === 'urgente' ? 'square' : 'sine';
    o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.5, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
    o.connect(g).connect(audio!.destination);
    o.start(t);
    o.stop(t + 0.26);
  });
}

/** Cuando RAnav no está a la vista, el aviso lo muestra el sistema. En la app de Android lo hace su propio servicio. */
function outside(title: string, body: string, tag: string, urgent = false) {
  if (escritorio) { if (document.hidden || !document.hasFocus()) escritorio(`aviso:${JSON.stringify({ title, body, urgent })}`); return; }
  if (nativo || !document.hidden || !('Notification' in globalThis) || Notification.permission !== 'granted') return;
  const o = { body, tag, icon: './icono-192.png', requireInteraction: urgent };
  void navigator.serviceWorker?.getRegistration().then((r) => { if (r) return r.showNotification(title, o); new Notification(title, o); }).catch(() => {});
}
export const canAskSystem = () => !nativo && !escritorio && 'Notification' in globalThis && Notification.permission === 'default';

// ---------- Lo que registra el equipo ----------

export const news = computed(() => (commands.value ? box.value.news : []));
export const unread = computed(() => news.value.filter((n) => !n.read).length);
/** Las últimas que todavía se muestran sobre el mapa. */
export const fresh = signal<News[]>([]);
let hide: ReturnType<typeof setTimeout> | undefined;
export const readNews = (id?: string) => {
  fresh.value = id ? fresh.value.filter((n) => n.id !== id) : [];
  if (box.value.news.some((n) => !n.read && (!id || n.id === id))) box.value = { ...box.value, news: box.value.news.map((n) => (!id || n.id === id ? { ...n, read: true } : n)) };
};

function arrivals(l: Entity[]) {
  if (!commands.value || !settings.value.news) return;
  const add = l.filter((e) => e.data.kind !== 'operation').map((e): News => ({ id: e.id, op: e.op_id, kind: e.data.kind, name: e.data.name, by: e.updated_by, cordada: e.cordada ?? '', at: Date.now(), read: false }));
  if (!add.length) return;
  box.value = { ...box.value, news: [...add.reverse(), ...box.value.news].slice(0, 200) };
  fresh.value = [...add, ...fresh.value];
  clearTimeout(hide);
  hide = setTimeout(() => { fresh.value = []; }, 15_000);
  log('info', 'avisos', `El equipo registró ${add.length} elemento(s)`);
  ring('informacion');
  outside(add.length === 1 ? `${add[0].by} registró` : `${add.length} registros nuevos`, add.slice(0, 5).map((n) => (add.length === 1 ? n.name : `${n.by}: ${n.name}`)).join('\n'), 'registros');
}
export const openNews = (n: News) => { opId.value = n.op; readNews(n.id); };

// ---------- Recepción ----------

interface Page { cursor: number; more: boolean; alerts: Alert[]; data?: number }
function take(page: Page, reset: boolean) {
  const old = new Map((reset ? [] : box.value.list).map((a) => [a.id, a]));
  const known = new Map(box.value.list.map((a) => [a.id, a]));
  const acks = [...box.value.acks];
  for (const a of page.alerts) {
    const was = known.get(a.id);
    // Lo confirmado sin señal todavía no lo sabe el servidor.
    old.set(a.id, { ...a, seen: a.seen ?? was?.seen ?? null });
    if (was || !a.mine || a.seen) continue;
    acks.push({ id: a.id, seen: false, at: Date.now() });
    if (a.cancelled) continue;
    log('info', 'avisos', `Llegó: ${levelName(a.level)}, ${Math.round((Date.now() - a.at) / 1000)} s después de enviada`);
    // Con la app de Android oculta, suena su servicio.
    if (!(nativo?.avisosActivos?.() && document.hidden)) ring(a.level);
    outside(levelName(a.level), a.text, a.id, a.level === 'urgente');
  }
  box.value = { ...box.value, cursor: page.cursor, data: page.data ?? -1, list: [...old.values()].sort((a, b) => a.rev - b.rev).slice(-200), acks };
  // La fase nueva y la pregunta de si puede ir aparecen junto con el aviso, no en la próxima sincronización.
  if (page.alerts.some((a) => a.activacion && !known.has(a.id))) refrescar().catch(() => {});
}

let sending = false;
async function flush() {
  if (sending || !session.value) return;
  sending = true;
  try {
    while (box.value.acks.length) {
      const l = box.value.acks;
      await send('/api/avisos/acuse', l);
      box.value = { ...box.value, acks: box.value.acks.filter((x) => !l.includes(x)) };
    }
  } catch { /* sin señal: siguen en la cola */ } finally { sending = false; }
}

export function confirm(id: string) {
  const at = Date.now();
  box.value = { ...box.value, list: box.value.list.map((a) => (a.id === id ? { ...a, seen: at } : a)), acks: [...box.value.acks, { id, seen: true, at }] };
  nativo?.avisoVisto?.(id);
  void flush();
}

const who = () => { const m = session.value; return m ? `${m.server ?? ''} ${m.id || m.name}` : ''; };

export function startAlerts() {
  setOnArrived(arrivals);
  let cut: AbortController | undefined;
  // Otra persona en este teléfono, u otro servidor: nada de lo anterior es suyo.
  session.subscribe(() => { if (box.value.who !== who()) { box.value = { ...EMPTY, who: who() }; cut?.abort(); } });
  if (nativo?.sesionAvisos) session.subscribe((m) => nativo!.sesionAvisos!(m?.token && m.id ? m.server ?? '' : '', m?.token && m.id ? m.token : ''));
  // Al volver la señal o abrir la app, una espera vieja puede estar muerta sin saberlo.
  const again = () => { if (!document.hidden) cut?.abort(); };
  addEventListener('online', again);
  document.addEventListener('visibilitychange', again);
  void (async () => {
    for (let fails = 0; ;) {
      if (!session.value) { await new Promise<void>((ok) => { const off = session.subscribe((m) => { if (m) { queueMicrotask(() => off()); ok(); } }); }); continue; }
      const me = who();
      const mine = cut = new AbortController();
      let late = false;
      const limit = setTimeout(() => { late = true; mine.abort(); }, 70_000);
      try {
        await flush();
        const since = box.value.cursor;
        const r = await req(`/api/avisos?desde=${since}&espera=50${commands.value ? `&datos=${box.value.data}` : ''}`, { signal: mine.signal });
        const page = (await r.json()) as Page;
        unsupported.value = false;
        fails = 0;
        if (me !== who()) continue;
        const changed = page.data !== undefined && page.data !== box.value.data;
        take(page, page.cursor < since);
        if (changed) await run();
      } catch (e) {
        if (mine.signal.aborted && !late) continue;
        const old = e instanceof HttpError && e.status === 404;
        if (old && !unsupported.value) { unsupported.value = true; log('aviso', 'avisos', 'El servidor es anterior a las alertas'); }
        if (!fails++ && !old) log('aviso', 'avisos', `Sin espera de alertas: ${describe(e).split('\n')[0]}`);
        await wait(old ? 600_000 : Math.min(60_000, 2000 * 2 ** fails));
      } finally { clearTimeout(limit); }
    }
  })();
}

// ---------- Envío ----------

export const sendAlert = (a: { id: string; level: Level; text: string; cordada: string; pos: Pos | null }) => send<void>('/api/avisos', a);
export const cancelAlert = (id: string) => send<void>(`/api/avisos/${id}/anular`, {});
export const receipts = async (id: string) => (await (await req(`/api/avisos/${id}/acuses`)).json()) as Receipt[];
