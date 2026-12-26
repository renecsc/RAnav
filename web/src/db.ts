/** Almacenamiento local. El teléfono guarda todo; el servidor es la copia compartida. */
import { openDB, type DBSchema } from 'idb';
import type { Entity, Pos } from './types';

interface Schema extends DBSchema {
  entities: { key: string; value: Entity };
  blobs: { key: string; value: { id: string; blob: Blob; uploaded: boolean } };
  kv: { key: string; value: unknown };
  /** Lecturas GPS del recorrido en curso: se guardan una a una por si se corta. */
  live: { key: number; value: Pos & { seg: number } };
}

const db = openDB<Schema>('ranav', 1, {
  upgrade(d) {
    d.createObjectStore('entities', { keyPath: 'id' });
    d.createObjectStore('blobs', { keyPath: 'id' });
    d.createObjectStore('kv');
    d.createObjectStore('live', { autoIncrement: true });
  },
});

export const allEntities = async () => (await db).getAll('entities');
export async function putEntities(list: Entity[]) {
  const tx = (await db).transaction('entities', 'readwrite');
  for (const e of list) void tx.store.put(e);
  await tx.done;
}
export const getBlob = async (id: string) => (await db).get('blobs', id);
export const putBlob = async (id: string, blob: Blob, uploaded: boolean) => (await db).put('blobs', { id, blob, uploaded });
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
export const kvSet = async (k: string, v: unknown) => (await db).put('kv', v, k);
export const liveAdd = async (p: Pos & { seg: number }) => (await db).add('live', p);
export const liveAll = async () => (await db).getAll('live');
export const liveClear = async () => (await db).clear('live');
