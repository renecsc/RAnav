/** Cola de sincronización: envía lo pendiente y recibe lo que registró el equipo. */
import { signal } from '@preact/signals';
import * as db from './db';
import { ents, mapSources, merge, msg, opId, operations, pending, setOnLocalChange, setting, toast } from './state';
import type { Entity, MapSource } from './types';

export type Link = 'local' | 'sin_senal' | 'sincronizando' | 'al_dia' | 'error';
export const link = signal<Link>('local');
export const session = signal<string | null>(localStorage.getItem('sesion'));
export const pendingPhotos = signal(0);

function setSession(name: string | null) {
  session.value = name;
  if (name) localStorage.setItem('sesion', name);
  else localStorage.removeItem('sesion');
}

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function req(path: string, init: RequestInit & { ms?: number } = {}): Promise<Response> {
  const r = await fetch(path, { signal: AbortSignal.timeout(init.ms ?? 30_000), ...init });
  if (!r.ok) {
    const body = await r.json().catch(() => null);
    throw new HttpError(r.status, body?.error ?? `Error ${r.status}`);
  }
  return r;
}

const gzip = (s: string) => new Response(new Blob([s]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();

export async function login(name: string, key: string) {
  const r = await req('/api/entrar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, key }) });
  const me = (await r.json()).name as string;
  setSession(me);
  setting({ name: me, local: false });
  await refreshMaps();
  void run();
}

export async function logout() {
  await req('/api/salir', { method: 'POST' }).catch(() => {});
  setSession(null);
  link.value = 'local';
}

export async function refreshMaps() {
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
let running = false;
let again = false;
let timer: ReturnType<typeof setTimeout> | undefined;

export async function run(): Promise<void> {
  if (!session.value) return;
  if (running) { again = true; return; }
  running = true;
  const wasOff = link.value === 'local' || link.value === 'sin_senal';
  link.value = 'sincronizando';
  try {
    await syncEntities();
    if (wasOff) onReconnect();
    await syncPhotos();
    link.value = [...ents.value.values()].some((e) => e.error && e.dirty) ? 'error' : 'al_dia';
  } catch (e) {
    if (e instanceof HttpError && e.status === 401) {
      setSession(null);
      link.value = 'local';
      toast('La sesión terminó. Tus datos siguen en el teléfono; ingresa de nuevo para enviarlos.', 'error');
    } else {
      link.value = e instanceof HttpError ? 'error' : 'sin_senal';
      if (e instanceof HttpError) console.warn('sincronización:', msg(e));
    }
  } finally {
    running = false;
    if (again) { again = false; schedule(500); }
  }
}

async function syncEntities() {
  let more = true;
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
      cursor: (await db.kvGet<number>('cursor')) ?? 0,
      changes: batch.map(({ dirty: _d, error: _e, ...e }) => e),
    }));
    const r = await req('/api/sync', {
      method: 'POST', body, ms: 90_000, headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' },
    });
    const res = (await r.json()) as { server_id: string; cursor: number; more: boolean; changes: Entity[]; rejected: { id: string; error: string }[] };

    const known = await db.kvGet<string>('server_id');
    const rejected = new Map(res.rejected.map((x) => [x.id, x.error]));
    const updates = new Map<string, Entity>();
    for (const sent of batch) {
      const cur = ents.value.get(sent.id);
      // Si se editó mientras viajaba, sigue pendiente.
      if (cur && cur.updated_at === sent.updated_at) updates.set(sent.id, { ...cur, dirty: rejected.has(sent.id), error: rejected.get(sent.id) });
    }
    for (const remote of res.changes) {
      const cur = updates.get(remote.id) ?? ents.value.get(remote.id);
      if (cur?.dirty && cur.updated_at > remote.updated_at) continue;
      updates.set(remote.id, { ...remote, dirty: false });
    }
    await merge([...updates.values()]);
    if (known && known !== res.server_id) {
      // Servidor nuevo o restaurado: este teléfono vuelve a aportar todo lo que tiene.
      const seen = new Set(res.changes.map((c) => c.id));
      await merge([...ents.value.values()].filter((e) => !seen.has(e.id)).map((e) => ({ ...e, dirty: true, error: undefined })));
      await db.markBlobsPending();
      left = true;
    }
    await db.kvSet('server_id', res.server_id);
    await db.kvSet('cursor', res.cursor);
    if (rejected.size) toast(`El servidor rechazó ${rejected.size} elemento(s): ${res.rejected[0].error}`, 'error');
    more = res.more || left;
  }
  if (!opId.value) opId.value = operations.value.find((o) => o.data.kind === 'operation' && !o.data.closed)?.id ?? null;
}

async function syncPhotos() {
  const ids = await db.pendingBlobs();
  pendingPhotos.value = ids.length;
  for (const id of ids) {
    const e = ents.value.get(id);
    if (!e || e.deleted || e.error) { pendingPhotos.value--; continue; }
    const b = await db.getBlob(id);
    if (!b) continue;
    await req(`/api/archivos/${id}`, { method: 'PUT', body: b.blob, headers: { 'content-type': b.blob.type || 'image/jpeg' }, ms: 180_000 });
    await db.putBlob(id, b.blob, true);
    pendingPhotos.value--;
  }
}

export function schedule(ms = 1500) {
  clearTimeout(timer);
  timer = setTimeout(() => void run(), ms);
}

export function startSync() {
  setOnLocalChange(() => schedule());
  addEventListener('online', () => schedule(200));
  addEventListener('offline', () => { if (session.value) link.value = 'sin_senal'; });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) schedule(300); });
  setInterval(() => { if (!document.hidden) void run(); }, 30_000);
  void refreshMaps();
  void run();
}

export const syncText = () => {
  const n = pending.value + pendingPhotos.value;
  const q = n ? ` · ${n} por enviar` : '';
  return { local: `Solo en este teléfono`, sin_senal: `Sin señal${q}`, sincronizando: 'Sincronizando…', al_dia: n ? `${n} por enviar` : 'Al día', error: `Con errores${q}` }[link.value];
};
