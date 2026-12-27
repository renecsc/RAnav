/** Almacenamiento local. El teléfono guarda todo; el servidor es la copia compartida. */
import type { Signal } from '@preact/signals';
import { openDB, type DBSchema } from 'idb';
import type { Entity, LogEntry, Pos } from './types';

interface Schema extends DBSchema {
  entities: { key: string; value: Entity };
  blobs: { key: string; value: { id: string; blob: Blob; uploaded: boolean } };
  kv: { key: string; value: unknown };
  /** Lecturas GPS del recorrido en curso: se guardan una a una por si se corta. */
  live: { key: number; value: Pos & { seg: number } };
  log: { key: number; value: LogEntry };
}

const db = openDB<Schema>('ranav', 2, {
  upgrade(d, old) {
    if (old < 2) d.createObjectStore('log', { autoIncrement: true });
    if (old >= 1) return;
    d.createObjectStore('entities', { keyPath: 'id' });
    d.createObjectStore('blobs', { keyPath: 'id' });
    d.createObjectStore('kv');
    d.createObjectStore('live', { autoIncrement: true });
  },
});

/** Lo registrado en terreno se confirma en el disco: un teléfono sin batería no debe perder la última marca. */
const SAFE = { durability: 'strict' } as const;

export const allEntities = async () => (await db).getAll('entities');
export async function putEntities(list: Entity[]) {
  const tx = (await db).transaction('entities', 'readwrite', SAFE);
  for (const e of list) void tx.store.put(e);
  await tx.done;
}
export async function dropEntities(ids: string[]) {
  const tx = (await db).transaction('entities', 'readwrite', SAFE);
  for (const id of ids) void tx.store.delete(id);
  await tx.done;
}
export const dropBlob = async (id: string) => (await db).delete('blobs', id);
export const getBlob = async (id: string) => (await db).get('blobs', id);
export async function putBlob(id: string, blob: Blob, uploaded: boolean) {
  const tx = (await db).transaction('blobs', 'readwrite', SAFE);
  void tx.store.put({ id, blob, uploaded });
  await tx.done;
}
export async function pendingBlobs(): Promise<string[]> {
  const out: string[] = [];
  let c = await (await db).transaction('blobs').store.openCursor();
  while (c) {
    if (!c.value.uploaded) out.push(c.value.id);
    c = await c.continue();
  }
  return out;
}
export async function markBlobsPending() {
  const tx = (await db).transaction('blobs', 'readwrite');
  let c = await tx.store.openCursor();
  while (c) {
    await c.update({ ...c.value, uploaded: false });
    c = await c.continue();
  }
  await tx.done;
}
export const kvGet = async <T>(k: string) => (await (await db).get('kv', k)) as T | undefined;
export async function kvSet(k: string, v: unknown) {
  const tx = (await db).transaction('kv', 'readwrite', SAFE);
  void tx.store.put(v, k);
  await tx.done;
}
export async function liveAdd(p: Pos & { seg: number }) {
  const tx = (await db).transaction('live', 'readwrite', SAFE);
  void tx.store.add(p);
  await tx.done;
}
export const liveAll = async () => (await db).getAll('live');
export const liveClear = async () => (await db).clear('live');

/**
 * Señal que se conserva entre aperturas. No va en localStorage: tarda segundos en
 * llegar al disco, y un apagón devolvería el norte o la operación a otro valor sin aviso.
 */
const kept: (() => Promise<void>)[] = [];
export function keep<T>(key: string, s: Signal<T>, read: (saved: unknown) => T) {
  kept.push(async () => {
    let v = await kvGet(key);
    if (v === undefined) {
      // La primera versión lo guardaba en localStorage: texto suelto o JSON.
      const raw = localStorage.getItem(key);
      try { if (raw !== null) v = raw.startsWith('{') ? JSON.parse(raw) : raw; } catch { /* dañado: se parte de los valores de fábrica */ }
    }
    if (v !== undefined) s.value = read(v);
    let first = true;
    s.subscribe((x) => {
      if (!first) void kvSet(key, x).catch(() => {});
      first = false;
    });
    if (localStorage.getItem(key) !== null) { await kvSet(key, s.value); localStorage.removeItem(key); }
  });
}
export const restore = () => Promise.all(kept.map((f) => f()));

export const logAdd = async (e: LogEntry) => (await db).add('log', e);
export const logAll = async () => (await db).getAll('log');
export const logClear = async () => (await db).clear('log');
/** Conserva solo lo más reciente. */
export async function logTrim(keep: number) {
  const d = await db;
  const extra = (await d.count('log')) - keep;
  if (extra <= 0) return;
  const keys = await d.getAllKeys('log', null, extra);
  await d.delete('log', IDBKeyRange.upperBound(keys.at(-1)!));
}
