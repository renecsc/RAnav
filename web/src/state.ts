import { computed, effect, signal } from '@preact/signals';
import { formatAll, norths } from './core';
import * as db from './db';
import { canCreate, canEdit, cordadaName, mine, session, signature, writesAll } from './equipo';
import { log } from './log';
import { applyTheme } from './temas';
import type { Entity, Kind, MapSource, Pattern, Payload, Pos } from './types';

// ---------- Ajustes del dispositivo ----------

export type NorthRef = 'magnetico' | 'verdadero' | 'cuadricula';
/** El mapa gira con el teléfono, queda con el norte arriba o se deja como lo ponga la mano. */
export type Orient = 'rumbo' | 'norte' | 'libre';
export interface Settings {
  coord: string; north: NorthRef; mils: boolean; theme: string; font: string; base: string; contours: boolean;
  grid: boolean; gridDatum: 'wgs84' | 'psad56' | 'sad69'; overlays: Record<string, number>; name: string; local: boolean;
  orient: Orient;
  /** Nombres, caminos y agua de OpenStreetMap sobre el topográfico propio. */
  labels: boolean;
  /** Imagen satelital detrás de las curvas y las leyendas, y cuánto se nota. */
  sat: boolean; satOpacity: number;
  /** Avisar en el mando lo que registra el equipo. */
  news: boolean;
  /** Con qué código y en qué servidor ingresó la última vez. */
  user: string; server: string;
  /** Enviar mi ubicación al puesto, y cada cuántos segundos. */
  share: boolean; shareEvery: number;
  /** En el puesto: mostrar al equipo en el mapa. */
  team: boolean;
}
const DEFAULTS: Settings = {
  coord: 'utm', north: 'magnetico', mils: false, theme: 'dia', font: 'B612', base: 'relieve', contours: true,
  grid: true, gridDatum: 'wgs84', overlays: {}, name: '', local: false, orient: 'rumbo',
  labels: true, sat: false, satOpacity: 1, news: true, user: '', server: '', share: false, shareEvery: 60, team: true,
};
export const settings = signal<Settings>(DEFAULTS);
db.keep('ajustes', settings, (v) => {
  const { rotate, ...s } = v as Partial<Settings> & { rotate?: boolean }; // así se guardó por unas horas en la web
  // Hasta la 0.7.0 el satélite era un mapa aparte y había dos temas.
  if (s.base === 'satelite') Object.assign(s, { base: 'relieve', sat: true });
  if (s.theme === 'sol') s.theme = 'dia';
  return { ...DEFAULTS, ...(rotate === false ? { orient: 'norte' as const } : {}), ...s };
});
export const setting = (p: Partial<Settings>) => { settings.value = { ...settings.value, ...p }; };
effect(() => applyTheme(settings.value.theme, settings.value.font));

// ---------- Datos de la operación ----------

export const ents = signal<Map<string, Entity>>(new Map());
export const opId = signal<string | null>(null);
db.keep('operacion', opId, (v) => v as string | null);
/** Sin ingresar no se ve lo que bajó del servidor: sigue guardado y vuelve al ingresar. */
const visibles = computed(() => { const l = [...ents.value.values()]; return session.value ? l : l.filter((e) => !e.rev || e.dirty); });
export const operations = computed(() =>
  visibles.value.filter((e) => !e.deleted && e.data.kind === 'operation').sort((a, b) => b.data.created_at - a.data.created_at));
/** Un invitado no registra dentro de una operación del grupo que no está viendo. */
export const soltarOculta = () => { if (!session.value && !operation.value) opId.value = null; };
export const operation = computed(() => operations.value.find((o) => o.id === opId.value));
export const items = computed(() =>
  operation.value
    ? visibles.value.filter((e) => !e.deleted && e.op_id === opId.value && e.data.kind !== 'operation')
        .sort((a, b) => b.data.created_at - a.data.created_at)
    : []);
export type Of<K extends Kind> = Entity<Extract<Payload, { kind: K }>>;
export const ofKind = <K extends Kind>(k: K) => items.value.filter((e) => e.data.kind === k) as Of<K>[];
export const pending = computed(() => [...ents.value.values()].filter((e) => e.dirty).length);

export let onLocalChange = () => {};
export const setOnLocalChange = (f: () => void) => { onLocalChange = f; };

export async function loadLocal() {
  await db.restore();
  ents.value = new Map((await db.allEntities()).map((e) => [e.id, e]));
}

/** Un archivo hecho por otro programa puede no declarar el estado ni el avance. */
const complete = (e: Entity): Entity => ((e.data.kind === 'search' || e.data.kind === 'area') && !e.data.status
  ? { ...e, data: { ...e.data, status: 'planificada', ...(e.data.kind === 'search' ? { progress: e.data.progress ?? 0 } : {}) } as Payload } : e);

export async function merge(raw: Entity[]) {
  const list = raw.map(complete);
  const m = new Map(ents.value);
  for (const e of list) m.set(e.id, e);
  ents.value = m;
  await db.putEntities(list);
}

/** Borra del teléfono lo que dejó de corresponderle a esta persona. Una foto que no alcanzó a enviarse se conserva hasta que llegue. */
export async function forget(ids: string[]) {
  if (!ids.length) return;
  const m = new Map(ents.value);
  for (const id of ids) m.delete(id);
  ents.value = m;
  await db.dropEntities(ids);
  for (const id of ids) if ((await db.getBlob(id))?.uploaded) await db.dropBlob(id);
}

function stamp(prev: Entity | undefined): number {
  // Editar sobre una versión siempre la supera, aunque su autor tuviera el reloj adelantado.
  return Math.max(Date.now(), (prev?.updated_at ?? 0) + 1);
}

const author = () => (session.value ? signature(session.value) : settings.value.name);
/** Crea o modifica un elemento en el teléfono y lo deja en cola para enviar. */
export async function put(data: Payload, id: string = crypto.randomUUID(), op?: string, owner?: string): Promise<string> {
  const prev = ents.value.get(id);
  if (prev ? !canEdit(prev) : data.kind === 'operation' && !canCreate('operation')) {
    const no = prev ? 'Esto no es de tu cordada: solo puedes verlo' : 'Tu rol no permite crear operaciones';
    toast(no, 'error');
    throw new Error(no);
  }
  // La foto de un punto es de quien es el punto.
  const parent = data.kind === 'photo' && data.waypoint_id && writesAll.value ? ents.value.get(data.waypoint_id)?.cordada : undefined;
  const cordada = owner ?? prev?.cordada ?? (session.value ? parent ?? mine() : undefined);
  if ((data.kind === 'area' || data.kind === 'search') && cordada && cordada !== prev?.cordada) data = { ...data, team: cordadaName(cordada) || data.team };
  const op_id = data.kind === 'operation' ? id : op ?? prev?.op_id ?? opId.value;
  if (!op_id) throw new Error('Primero crea o elige una operación');
  try {
    await merge([{ id, op_id, updated_at: stamp(prev), updated_by: author(), deleted: false, rev: prev?.rev ?? 0, data, dirty: true, ...(cordada === undefined ? {} : { cordada }) }]);
  } catch (e) {
    toast(`No se pudo guardar en el teléfono: ${msg(e)}`, 'error');
    throw e;
  }
  log('info', 'datos', `${prev ? 'Edita' : 'Crea'} ${data.kind} ${id.slice(0, 8)}`);
  onLocalChange();
  return id;
}
/** Modifica campos sobre la versión vigente: la que tiene la pantalla puede ir un paso atrás. */
export const patch = <P extends Payload>(e: Entity<P>, p: Partial<P>) =>
  put({ ...(ents.value.get(e.id)?.data ?? e.data), ...p } as Payload, e.id);
/** Entrega una ficha a una cordada, a todas o al mando. */
export const assign = (e: Entity, owner: string) => { const v = ents.value.get(e.id) ?? e; return put(v.data, e.id, undefined, owner); };
export async function remove(id: string) {
  const e = ents.value.get(id);
  if (!e) return;
  if (!canEdit(e)) { toast('Esto no es de tu cordada: solo puedes verlo', 'error'); return; }
  const { sobre: _s, ajeno: _a, error: _e, ...own } = e;
  await merge([{ ...own, deleted: true, updated_at: stamp(e), updated_by: author(), dirty: true }]);
  log('info', 'datos', `Elimina ${e.data.kind} ${id.slice(0, 8)}`);
  onLocalChange();
}

// ---------- Interfaz ----------

export type Panel =
  | { t: 'menu' } | { t: 'ops' } | { t: 'list' } | { t: 'detail'; id: string } | { t: 'search'; id?: string; pattern?: Pattern }
  | { t: 'compass' } | { t: 'coords' } | { t: 'scale' } | { t: 'triangulate' } | { t: 'io' } | { t: 'receive'; files: File[] } | { t: 'offline' } | { t: 'chart' }
  | { t: 'settings' } | { t: 'look' } | { t: 'layers' } | { t: 'login' } | { t: 'team' } | { t: 'person'; id?: string } | { t: 'cordada'; id?: string } | { t: 'roles' } | { t: 'alerts' } | { t: 'place' } | { t: 'places'; id?: string }
  | { t: 'profile' } | { t: 'sheet' } | { t: 'health' } | { t: 'docs' } | { t: 'attendance' } | { t: 'rolls' } | { t: 'roll'; id: string } | { t: 'act'; id?: string } | { t: 'contacts' } | { t: 'org' }
  | { t: 'gear' } | { t: 'stock' } | { t: 'item'; id: string } | { t: 'use'; ids: string[] } | { t: 'check'; id: string }
  | { t: 'mobs' } | { t: 'mob'; id: string } | { t: 'mob_form'; id?: string } | { t: 'phase'; id: string }
  | { t: 'logs' } | { t: 'weather' } | { t: 'photo'; files: File[]; waypoint?: string; at: Pos | null; heading: number | null };
export const panel = signal<Panel | null>(null);

/** El grupo tiene su propia vista, aparte del mapa: cada una conserva lo que tenía abierto. */
const DEL_GRUPO = ['profile', 'sheet', 'health', 'docs', 'attendance', 'rolls', 'roll', 'act', 'contacts', 'org', 'gear', 'stock', 'item', 'use', 'check', 'mobs', 'mob', 'mob_form', 'phase'];
/** Se abren sobre la vista en que se esté. */
const DE_AMBAS = ['alerts', 'team', 'person', 'cordada', 'roles', 'login'];
export const enGrupo = signal(false);
/** Lo que quedó abierto en la vista que no se está mirando. */
export const aparte = signal<Panel | null>(null);
let antes: Panel | null = null;
panel.subscribe((p) => {
  const va = !!p && (DEL_GRUPO.includes(p.t) || (enGrupo.peek() && DE_AMBAS.includes(p.t)));
  if (va !== enGrupo.peek()) { aparte.value = antes; enGrupo.value = va; }
  antes = p;
});
/** Pasa del mapa al grupo, o al revés, tal como estaban. */
export function cambiarVista() {
  const p = aparte.value ?? (enGrupo.value ? null : { t: 'profile' as const });
  aparte.value = panel.value;
  enGrupo.value = !enGrupo.value;
  panel.value = p;
}
/** Capa del mapa del tiempo, si está abierto. */
export const weather = signal<'lluvia' | 'viento' | 'nubes' | null>(null);
export const mapSources = signal<MapSource[]>([]);

export interface Toast { id: number; text: string; kind: 'info' | 'error'; action?: { label: string; run: () => void } }
export const toasts = signal<Toast[]>([]);
let tid = 0;
export function toast(text: string, kind: Toast['kind'] = 'info', action?: Toast['action']) {
  if (kind === 'error') log('error', 'aviso', text);
  const t = { id: ++tid, text, kind, action };
  toasts.value = [...toasts.value.slice(-2), t];
  setTimeout(() => dismiss(t.id), action ? 9000 : kind === 'error' ? 7000 : 3500);
}
export const dismiss = (id: number) => { toasts.value = toasts.value.filter((t) => t.id !== id); };
export const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Navegación activa hacia un punto o por los vértices de una ruta. */
export const target = signal<{ name: string; points: Pos[]; index: number } | null>(null);
/** Punto consultado al tocar el mapa. */
export const probe = signal<Pos | null>(null);
/** Búsqueda en edición: se dibuja antes de guardar. */
export const preview = signal<{ pattern: Pattern; progress: number } | null>(null);

// ---------- Formato ----------

export const fmtCoord = (p: Pos) => {
  const all = formatAll(p);
  return (all.find((f) => f.id === settings.value.coord) ?? all[0]).text;
};
export const coordLabel = (id: string) =>
  ({ utm: 'UTM WGS84', mgrs: 'MGRS', dd: 'Grados decimales', dm: 'Grados y minutos', dms: 'Grados, min. y seg.', utm_psad56: 'UTM PSAD56', utm_sad69: 'UTM SAD69' })[id] ?? id;
const nf = (d: number) => new Intl.NumberFormat('es-CL', { minimumFractionDigits: d, maximumFractionDigits: d });
export const num = (v: number, d = 0) => nf(d).format(v);
export const dist = (m: number) => (m < 1000 ? `${num(m)} m` : `${num(m / 1000, m < 10_000 ? 2 : 1)} km`);
export const areaText = (m2: number) => (m2 < 1e6 ? `${num(m2 / 1e4, 1)} ha` : `${num(m2 / 1e6, 2)} km²`);
export const hours = (h: number) => { const m = Math.round(h * 60); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`; };
export const when = (ms: number) => new Date(ms).toLocaleString('es-CL', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });

const norm = (d: number) => ((d % 360) + 360) % 360;
export const NORTH_SHORT: Record<NorthRef, string> = { magnetico: 'M', verdadero: 'V', cuadricula: 'C' };
export const NORTH_NAME: Record<NorthRef, string> = { magnetico: 'magnético', verdadero: 'verdadero', cuadricula: 'de cuadrícula' };
function offsetOf(ref: NorthRef, at: Pos) {
  if (ref === 'verdadero') return 0;
  const n = norths(at);
  return ref === 'magnetico' ? n.declination : n.convergence;
}
/** Todo se guarda como rumbo verdadero; la conversión ocurre solo al mostrar o leer. */
export const fromTrue = (b: number, at: Pos, ref = settings.value.north) => norm(b - offsetOf(ref, at));
export const toTrue = (b: number, at: Pos, ref = settings.value.north) => norm(b + offsetOf(ref, at));
export function bearingText(b: number, at: Pos) {
  const v = fromTrue(b, at);
  const u = settings.value.mils ? `${String(Math.round((v * 6400) / 360) % 6400).padStart(4, '0')} mils` : `${String(Math.round(v) % 360).padStart(3, '0')}°`;
  return `${u} ${NORTH_SHORT[settings.value.north]}`;
}

export const CATEGORIES: [string, string][] = [
  ['ultimo_avistamiento', 'Último avistamiento'], ['indicio', 'Indicio'], ['hallazgo', 'Hallazgo'], ['peligro', 'Peligro'],
  ['puesto_mando', 'Puesto de Comando (PC)'], ['campamento', 'Campamento'], ['helipunto', 'Helipunto'], ['agua', 'Agua'],
  ['refugio', 'Refugio'], ['vehiculo', 'Vehículo'], ['acceso', 'Acceso'], ['radio', 'Radio / señal'], ['otro', 'Punto'],
];
export const categoryName = (id: string) => CATEGORIES.find((c) => c[0] === id)?.[1] ?? 'Punto';
export const STATUS: [string, string][] = [['planificada', 'Planificada'], ['en_curso', 'En curso'], ['completada', 'Completada'], ['suspendida', 'Suspendida']];
export const statusName = (s: string) => STATUS.find((x) => x[0] === s)?.[1] ?? s;
export const PATTERNS: [Pattern['type'], string, string][] = [
  ['rastrillo', 'Rastrillo', 'Líneas paralelas sobre un área'],
  ['espiral', 'Espiral', 'Vueltas crecientes desde un punto'],
  ['abanico', 'Abanico', 'Un sector barrido desde un punto'],
  ['cuadrado', 'Cuadrado', 'Tramos rectos crecientes desde un punto'],
  ['corredor', 'Corredor', 'Faja a lo largo de una senda o quebrada'],
];
export const patternName = (t: string) => PATTERNS.find((p) => p[0] === t)?.[1] ?? t;

/** Hasta la versión 0.5.0 la calibración usaba un tamaño de imagen distinto del que se veía: esas cartas quedaron a otra escala. */
export const BAD_CHART = 'Mal ubicada: bórrala y vuelve a calibrarla';
export const badCharts = computed(() => ofKind('overlay').filter((e) => !e.data.scale_ok && settings.value.overlays[e.id] !== 0));
