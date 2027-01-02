/** Cola de sincronización: envía lo pendiente y recibe lo que registró el equipo. */
import { signal } from '@preact/signals';
import * as db from './db';
import { canEdit, roleName, roster, session, signature, type Cordada, type Me, type Person, type Roster } from './equipo';
import { describe, log } from './log';
import { previas } from './paquete';
import { SITE_SOURCES, SOLO } from './site';
import { ents, forget, mapSources, merge, msg, opId, operations, pending, setOnLocalChange, setting, toast } from './state';
import type { Entity, MapSource } from './types';

export type Link = 'local' | 'sin_senal' | 'sincronizando' | 'al_dia' | 'error';
export const link = signal<Link>('local');
export { session };
export const pendingPhotos = signal(0);

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

let redeeming: Promise<void> | undefined;
/** Teléfono preparado con un archivo: la primera vez que hay señal cambia la clave por una sesión. */
async function redeem(m: Me) {
  const me = await send<Me>(`${m.server}/api/entrar`, { name: m.code || m.name, key: m.key, token: true });
  session.value = { ...me, server: m.server };
  log('info', 'sesión', `Ingreso correcto: ${roleName(me.role)}`);
}

export async function req(path: string, init: RequestInit & { ms?: number } = {}): Promise<Response> {
  if (session.value?.key && !/^https?:/.test(path)) await (redeeming ??= redeem(session.value).finally(() => { redeeming = undefined; }));
  const m = session.value;
  const headers = new Headers(init.headers);
  if (m?.token && !headers.has('authorization')) headers.set('authorization', `Bearer ${m.token}`);
  const r = await fetch(/^https?:/.test(path) ? path : `${m?.server ?? ''}${path}`, { signal: AbortSignal.timeout(init.ms ?? 30_000), ...init, headers });
  if (!r.ok) {
    const body = await r.json().catch(() => null);
    throw new HttpError(r.status, body?.error ?? `Error ${r.status}`);
  }
  return r;
}

const gzip = (s: string) => new Response(new Blob([s]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();

export const send = async <T>(path: string, body: unknown): Promise<T> => {
  const r = await req(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return (r.status === 204 ? undefined : await r.json()) as T;
};

/** `server` solo cuando la app no viene del servidor: entonces guarda ella el identificador de sesión. */
export async function enter(name: string, key: string, server = '') {
  const me = await send<Me>(`${server}/api/entrar`, { name, key, token: !!server });
  session.value = server ? { ...me, server } : me;
  log('info', 'sesión', `Ingreso correcto: ${roleName(me.role)}`);
  setting({ name: me.name, local: false });
}
export async function login(name: string, key: string, server = '') {
  await enter(name, key, server);
  await refreshMaps();
  void run();
}

/** Crea la cuenta de administración, o le pone otra contraseña, con la clave que guarda el computador del servidor. */
export async function makeAdmin(clave: string, nombre: string, password: string) {
  session.value = await send<Me>('/api/admin', { clave, nombre, password });
  log('info', 'sesión', 'Cuenta de administración lista');
  setting({ local: false });
  await refreshMaps();
  void run();
}
export async function changePassword(actual: string, nueva: string) {
  const server = session.value?.server;
  const me = await send<Me>('/api/admin/contrasena', { actual, nueva, token: !!server });
  session.value = server ? { ...me, server } : me;
}

/** Lo que hay que retirar del servidor mientras la sesión todavía vale. */
let beforeLogout = async () => {};
export const setBeforeLogout = (f: () => Promise<void>) => { beforeLogout = f; };
export async function logout() {
  await beforeLogout();
  await req('/api/salir', { method: 'POST' }).catch(() => {});
  setting({ local: false });
  session.value = null;
  roster.value = null;
  link.value = 'local';
  log('info', 'sesión', 'Cierre de sesión');
}

export async function refreshMaps() {
  if (SOLO) { mapSources.value = SITE_SOURCES; return; }
  try {
    mapSources.value = (await (await req('/api/mapas')).json()) as MapSource[];
    await db.kvSet('mapas', mapSources.value);
  } catch {
    mapSources.value = (await db.kvGet<MapSource[]>('mapas')) ?? mapSources.value;
  }
}

export async function uploadMap(f: File): Promise<MapSource> {
  const r = await req(`/api/mapas?name=${encodeURIComponent(f.name)}`, { method: 'POST', body: f, ms: 3_600_000 });
  await refreshMaps();
  return r.json();
}

// ---------- Equipo ----------

export const serverOrigin = () => (session.value?.server || roster.value?.public?.replace(/\/+$/, '') || location.origin);
export async function refreshRoster() {
  roster.value = (await (await req('/api/equipo')).json()) as Roster;
}
export async function saveCordada(c: Partial<Cordada>) { const r = await send<Cordada>('/api/equipo/cordadas', c); await refreshRoster(); return r; }
/** Al crear a alguien entrega también su clave: es la única vez que se ve. */
export async function savePerson(p: Partial<Person>) { const r = await send<{ person: Person; key: string | null; me: Me | null }>('/api/equipo/personas', p); await refreshRoster(); return r; }
export const renewKey = (id: string) => send<{ key: string; me: Me }>(`/api/equipo/personas/${id}/clave`, {});
export async function saveRoles(roles: Roster['roles']) { await send('/api/equipo/roles', roles); await refreshRoster(); }

/** El servidor dice en cada sincronización quién soy: administración pudo cambiarlo. */
export async function update(me: Me, rev: number) {
  const old = session.value;
  if (!old) return;
  const now = { ...me, server: old.server, token: old.token };
  if (JSON.stringify(now) !== JSON.stringify({ ...old, server: old.server, token: old.token })) {
    session.value = now;
    if (old.role !== me.role || old.cordada !== me.cordada || old.read !== me.read || old.write !== me.write) {
      toast(`Cambió tu acceso: ${roleName(me.role)}${me.code ? `, ${me.code}` : ''}`);
      log('info', 'sesión', `Acceso: ${roleName(me.role)}, lee ${me.read}, escribe ${me.write}`);
    }
  }
  if (roster.value?.rev !== rev) await refreshRoster();
}

/** Imagen por id: primero la copia local, después el servidor. */
export async function fetchBlob(id: string): Promise<Blob | null> {
  const local = await db.getBlob(id);
  if (local) return local.blob;
  if (!session.value) return null;
  try {
    const b = await (await req(`/api/archivos/${id}`, { ms: 60_000 })).blob();
    await db.putBlob(id, b, true);
    return b;
  } catch {
    return null;
  }
}

const BATCH_BYTES = 8_000_000;
/** Se dispara al recuperar el servidor, para volver a pedir teselas. */
let onReconnect = () => {};
export const setOnReconnect = (f: () => void) => { onReconnect = f; };
/** Lo que otras personas registraron desde la última vez. */
let arrived = (_: Entity[]) => {};
export const setOnArrived = (f: typeof arrived) => { arrived = f; };
/** Perfil y asistencia van con la misma sincronización. Sin número, el servidor es anterior a ellos. */
let onGestion = async (_: number | undefined) => {};
export const setOnGestion = (f: typeof onGestion) => { onGestion = f; };
/** Marcas de asistencia y respuestas por enviar. */
export const pendingMarks = signal(0);
let running = false;
let again = false;
let timer: ReturnType<typeof setTimeout> | undefined;

export async function run(): Promise<void> {
  if (!session.value) return;
  if (running) { again = true; return; }
  running = true;
  const wasSynced = link.value === 'al_dia';
  const wasOff = link.value === 'local' || link.value === 'sin_senal';
  link.value = 'sincronizando';
  try {
    await syncOld();
    const rev = await syncEntities();
    if (wasOff) { log('info', 'enlace', 'Conectado al servidor'); onReconnect(); }
    await onGestion(rev);
    await syncPhotos();
    link.value = [...ents.value.values()].some((e) => e.error && e.dirty) ? 'error' : 'al_dia';
  } catch (e) {
    if (e instanceof HttpError && e.status === 401) {
      session.value = null;
      setting({ local: false }); // pide ingresar, aunque antes haya trabajado como invitado
      link.value = 'local';
      log('aviso', 'sesión', 'El servidor ya no reconoce la sesión');
      toast('La sesión terminó. Tus datos siguen en el teléfono; ingresa de nuevo para enviarlos.', 'error');
    } else {
      link.value = e instanceof HttpError ? 'error' : 'sin_senal';
      if (e instanceof HttpError) log('error', 'enlace', `Falló la sincronización: ${e.status} ${msg(e)}`);
      else if (wasSynced) log('aviso', 'enlace', `Sin respuesta del servidor: ${describe(e).split('\n')[0]}`);
    }
  } finally {
    running = false;
    if (again) { again = false; schedule(500); }
  }
}

/** Lo reemplazado al juntar archivos: el servidor lo deja en su historial. */
async function syncOld() {
  const old = await previas();
  if (!old.length) return;
  // Con el cursor al final no devuelve cambios: esos los pide la sincronización normal.
  const body = await gzip(JSON.stringify({ server_id: await db.kvGet<string>('server_id'), scope: await db.kvGet<string>('alcance'), cursor: Number.MAX_SAFE_INTEGER, changes: old }));
  await req('/api/sync', { method: 'POST', body, ms: 90_000, headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' } });
  await db.kvSet('previas', (await previas()).slice(old.length));
  log('info', 'enlace', `Versiones anteriores enviadas: ${old.length}`);
}

async function syncEntities(): Promise<number | undefined> {
  let more = true;
  let gestion: number | undefined;
  const first = !(await db.kvGet<number>('cursor')); // la primera carga no es novedad
  // Si cambió lo que puedo leer, el servidor manda todo de nuevo. Hasta tenerlo completo no se anota el avance:
  // un corte a la mitad dejaría en el teléfono lo que ya no me corresponde.
  let redo: { seen: Set<string>; scope: string; cursor: number } | null = null;
  while (more) {
    // Lo rechazado no se reintenta hasta que alguien lo edite.
    const batch: Entity[] = [];
    let bytes = 0;
    let left = false;
    for (const e of ents.value.values()) {
      if (!e.dirty || e.error) continue;
      if (bytes > BATCH_BYTES) { left = true; break; }
      batch.push(e);
      bytes += JSON.stringify(e.data).length;
    }
    const body = await gzip(JSON.stringify({
      server_id: await db.kvGet<string>('server_id'),
      cursor: redo?.cursor ?? (await db.kvGet<number>('cursor')) ?? 0,
      scope: redo?.scope ?? (await db.kvGet<string>('alcance')),
      changes: batch.map(({ dirty: _d, error: _e, ...e }) => (e.sobre ? { id: e.id, updated_by: e.updated_by, sobre: e.sobre } : e)),
    }));
    const r = await req('/api/sync', {
      method: 'POST', body, ms: 90_000, headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' },
    });
    const res = (await r.json()) as { server_id: string; cursor: number; more: boolean; reset: boolean; scope: string; gone: string[]; me: Me; team_rev: number; gestion_rev?: number; changes: Entity[]; rejected: { id: string; error: string }[] };

    await update(res.me, res.team_rev);
    gestion = res.gestion_rev;
    if (res.reset) redo = { seen: new Set(), scope: res.scope, cursor: 0 };
    const known = await db.kvGet<string>('server_id');
    const rejected = new Map(res.rejected.map((x) => [x.id, x.error]));
    const updates = new Map<string, Entity>();
    for (const sent of batch) {
      const cur = ents.value.get(sent.id);
      // Si se editó mientras viajaba, sigue pendiente.
      if (cur && cur.updated_at === sent.updated_at) updates.set(sent.id, rejected.has(sent.id) ? { ...cur, error: rejected.get(sent.id) } : { ...cur, dirty: false, error: undefined, sobre: undefined, ajeno: undefined });
    }
    for (const remote of res.changes) {
      const cur = updates.get(remote.id) ?? ents.value.get(remote.id);
      if (cur?.dirty && cur.updated_at > remote.updated_at) continue;
      updates.set(remote.id, { ...remote, dirty: false });
    }
    if (!redo && !first) arrived(res.changes.filter((e) => !e.deleted && !ents.value.has(e.id) && e.updated_by !== signature(res.me)));
    await merge([...updates.values()]);
    // Lo que tenga ediciones sin enviar se queda: el servidor las rechazará y la persona podrá verlas.
    await forget(res.gone.filter((id) => ents.value.has(id) && !ents.value.get(id)!.dirty));
    if (known && known !== res.server_id) {
      // Servidor nuevo o restaurado: este teléfono vuelve a aportar todo lo que tiene.
      const seen = new Set(res.changes.map((c) => c.id));
      await merge([...ents.value.values()].filter((e) => !seen.has(e.id) && canEdit(e)).map((e) => ({ ...e, dirty: true, error: undefined })));
      await db.markBlobsPending();
      left = true;
    }
    if (batch.length || res.changes.length) log(rejected.size ? 'error' : 'info', 'enlace', `Enviados ${batch.length}, recibidos ${res.changes.length}, rechazados ${rejected.size}${[...rejected].map(([id, m]) => `; ${id.slice(0, 8)}: ${m}`).join('')}`);
    await db.kvSet('server_id', res.server_id);
    if (redo) {
      for (const c of res.changes) redo.seen.add(c.id);
      redo.cursor = res.cursor;
    }
    if (!redo || !res.more) {
      if (redo) await forget([...ents.value.values()].filter((e) => !e.dirty && !redo!.seen.has(e.id)).map((e) => e.id));
      redo = null;
      await db.kvSet('cursor', res.cursor);
      await db.kvSet('alcance', res.scope);
    }
    if (rejected.size) toast(`El servidor rechazó ${rejected.size} elemento(s): ${res.rejected[0].error}`, 'error');
    more = res.more || left;
  }
  if (!opId.value) opId.value = operations.value.find((o) => o.data.kind === 'operation' && !o.data.closed)?.id ?? null;
  return gestion;
}

async function syncPhotos() {
  const ids = await db.pendingBlobs();
  pendingPhotos.value = ids.length;
  for (const id of ids) {
    const e = ents.value.get(id);
    if (e?.deleted || e?.error) { pendingPhotos.value--; continue; }
    const b = await db.getBlob(id);
    if (!b) continue;
    try {
      await req(`/api/archivos/${id}`, { method: 'PUT', body: b.blob, headers: { 'content-type': b.blob.type || 'image/jpeg' }, ms: 180_000 });
    } catch (x) {
      // Una foto que ya no me corresponde no traba a las demás; la imagen sigue en el teléfono.
      if (!(x instanceof HttpError) || ![403, 404].includes(x.status)) throw x;
      log('error', 'enlace', `Foto no aceptada ${id.slice(0, 8)}: ${x.message}`);
      pendingPhotos.value--;
      continue;
    }
    if (e) await db.putBlob(id, b.blob, true); else await db.dropBlob(id); // cambió de cordada antes de enviarse
    log('info', 'enlace', `Foto enviada ${id.slice(0, 8)}, ${Math.round(b.blob.size / 1024)} KB`);
    pendingPhotos.value--;
  }
}

export function schedule(ms = 1500) {
  clearTimeout(timer);
  timer = setTimeout(() => void run(), ms);
}

export function startSync() {
  if (SOLO) addEventListener('online', () => onReconnect());
  setOnLocalChange(() => schedule());
  addEventListener('online', () => schedule(200));
  addEventListener('offline', () => { if (session.value) link.value = 'sin_senal'; });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) schedule(300); });
  setInterval(() => { if (!document.hidden) void run(); }, 30_000);
  void refreshMaps();
  void run();
}

/** Registro del servidor; undefined si no hay cuenta o no responde. */
export async function serverLog(): Promise<string | undefined> {
  if (!session.value?.admin) return undefined;
  try {
    return await (await req('/api/registro', { ms: 10_000 })).text();
  } catch (e) {
    return `No se pudo obtener: ${msg(e)}`;
  }
}

export const syncText = () => {
  const n = pending.value + pendingPhotos.value + pendingMarks.value;
  const q = n ? ` · ${n} por enviar` : '';
  return { local: session.value ? 'Conectando…' : 'Invitado', sin_senal: `Sin señal${q}`, sincronizando: 'Sincronizando…', al_dia: n ? `${n} por enviar` : 'Al día', error: `Con errores${q}` }[link.value];
};
