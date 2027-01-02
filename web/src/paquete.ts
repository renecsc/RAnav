/**
 * Archivo de operación (.ranav): todo lo registrado, con fotos, para juntarlo en otro equipo sin red.
 *
 * Es un ZIP sin comprimir las fotos. Se arma y se lee por trozos: una operación con cientos de fotos no
 * cabe en la memoria de un teléfono. Las reglas para juntar son las del servidor: cada ficha tiene su
 * identificador y gana la edición más reciente, así que repetir un archivo no duplica nada.
 */
import { checkPackage, crc32, sign } from './core';
import * as db from './db';
import { canEdit, cordadaName, mine, roster, session, signature, type Cordada, type Me } from './equipo';
import { log } from './log';
import { ents, merge, onLocalChange, operations, opId, settings, setting } from './state';
import type { Entity, Sobre } from './types';

/** Ficha en tránsito: suelta si el servidor ya la tiene, o en el sobre firmado por su autor. */
type Wire = Partial<Entity> & { id: string; updated_by: string };
/** Todo lo que un teléfono sin señal necesita para trabajar a nombre de una persona. */
export interface Identity { me: Me; key: string; server: string }
interface Manifest {
  formato: 'ranav'; v: number; creado: number; de: string; server_id: string | null; op: string | null; nombre: string;
  cordadas: Cordada[]; enviadas: string[]; entities: Wire[]; previas: Wire[]; persona?: Identity;
}

export const MIME = 'application/vnd.ranav+zip';
const VERSION = 1;
const BAD = 'El archivo está dañado o incompleto: pide que lo envíen de nuevo';

// ---------- ZIP ----------

async function crcOf(b: Blob) {
  let c = 0;
  for (let i = 0; i < b.size; i += 1 << 20) c = crc32(c, new Uint8Array(await b.slice(i, i + (1 << 20)).arrayBuffer()));
  return c;
}
const pipe = (b: Blob, t: GenericTransformStream) => new Response(b.stream().pipeThrough(t as ReadableWritablePair<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>));

async function zip(files: { name: string; blob: Blob; deflate?: boolean }[]): Promise<Blob> {
  const parts: BlobPart[] = [];
  const dir: BlobPart[] = [];
  let at = 0;
  let dirSize = 0;
  for (const f of files) {
    const name = new TextEncoder().encode(f.name);
    const body = f.deflate ? await pipe(f.blob, new CompressionStream('deflate-raw')).blob() : f.blob;
    const crc = await crcOf(f.blob);
    const head = (central: boolean) => {
      const v = new DataView(new ArrayBuffer(central ? 46 : 30));
      let o = 0;
      const u16 = (x: number) => { v.setUint16(o, x, true); o += 2; };
      const u32 = (x: number) => { v.setUint32(o, x, true); o += 4; };
      u32(central ? 0x02014b50 : 0x04034b50);
      if (central) u16(20);
      u16(20); u16(0x0800); u16(f.deflate ? 8 : 0); u16(0); u16(0x21); // 1 de enero de 1980: la fecha va adentro
      u32(crc); u32(body.size); u32(f.blob.size); u16(name.length); u16(0);
      if (central) { u16(0); u16(0); u16(0); u32(0); u32(at); }
      return v.buffer;
    };
    dir.push(head(true), name);
    dirSize += 46 + name.length;
    parts.push(head(false), name, body);
    at += 30 + name.length + body.size;
  }
  if (at + dirSize > 0xffff_0000 || files.length > 0xfff0) throw new Error('La operación es demasiado grande para un archivo: expórtala sin fotos');
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, dirSize, true);
  end.setUint32(16, at, true);
  return new Blob([...parts, ...dir, end.buffer], { type: MIME });
}

interface Packed { blob: Blob; method: number; crc: number; size: number }
async function unzip(file: Blob): Promise<Map<string, Packed>> {
  const view = async (from: number, to: number) => new DataView(await file.slice(from, to).arrayBuffer());
  const start = Math.max(0, file.size - 65_557);
  const tail = await view(start, file.size);
  let e = tail.byteLength - 22;
  while (e >= 0 && tail.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error(BAD);
  const size = tail.getUint32(e + 12, true), at = tail.getUint32(e + 16, true);
  if (at + size > start + e) throw new Error(BAD);
  const d = await view(at, at + size);
  const out = new Map<string, Packed>();
  for (let o = 0; o + 46 <= d.byteLength;) {
    if (d.getUint32(o, true) !== 0x02014b50) throw new Error(BAD);
    const n = d.getUint16(o + 28, true);
    const local = d.getUint32(o + 42, true), packed = d.getUint32(o + 20, true);
    if (o + 46 + n > d.byteLength || local + 30 > at) throw new Error(BAD);
    const name = new TextDecoder().decode(new Uint8Array(d.buffer, o + 46, n));
    const h = await view(local, local + 30);
    const from = local + 30 + h.getUint16(26, true) + h.getUint16(28, true);
    if (h.getUint32(0, true) !== 0x04034b50 || from + packed > at) throw new Error(BAD);
    out.set(name, { blob: file.slice(from, from + packed), method: d.getUint16(o + 10, true), crc: d.getUint32(o + 16, true), size: d.getUint32(o + 24, true) });
    o += 46 + n + d.getUint16(o + 30, true) + d.getUint16(o + 32, true);
  }
  return out;
}

const MAX_JSON = 256 << 20;
async function inflate(p: Packed): Promise<string> {
  if (p.size > MAX_JSON) throw new Error('El archivo es demasiado grande');
  if (p.method !== 0 && p.method !== 8) throw new Error(BAD);
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let n = 0;
  try {
    const r = (p.method ? pipe(p.blob, new DecompressionStream('deflate-raw')) : new Response(p.blob)).body!.getReader();
    for (let x; !(x = await r.read()).done;) {
      n += x.value.length;
      if (n > p.size) throw new Error(BAD);
      chunks.push(x.value);
    }
  } catch { throw new Error(BAD); }
  const b = new Blob(chunks);
  if (n !== p.size || (await crcOf(b)) !== p.crc) throw new Error(BAD);
  return b.text();
}

/** La imagen si llegó entera y es de verdad una imagen. */
async function picture(p: Packed | undefined): Promise<Blob | null> {
  if (!p || p.method !== 0 || p.blob.size > 64 << 20 || (await crcOf(p.blob)) !== p.crc) return null;
  const bytes = await p.blob.arrayBuffer();
  const h = String.fromCharCode(...new Uint8Array(bytes.slice(0, 12)));
  const type = h.startsWith('\xff\xd8\xff') ? 'image/jpeg' : h.startsWith('\x89PNG') ? 'image/png' : h.startsWith('RIFF') && h.endsWith('WEBP') ? 'image/webp' : '';
  return type ? new Blob([bytes], { type }) : null;
}

// ---------- Preparar ----------

function wire(e: Entity): Wire {
  const { id, op_id, updated_at, deleted, cordada, data } = e;
  const updated_by = e.updated_by || (e.ajeno ? '' : settings.value.name); // lo hecho antes de escribir el nombre
  const plain = { id, op_id, updated_at, updated_by, deleted, cordada, data };
  if (!e.dirty && e.rev > 0) return { ...plain, rev: e.rev };
  if (e.sobre) return { id, updated_by, sobre: e.sobre };
  if (e.ajeno) return { ...plain, rev: 0, ajeno: true };
  const m = session.value;
  if (!m?.sign) return { ...plain, rev: 0 };
  const texto = JSON.stringify({ id, op_id, updated_at, deleted, cordada, data });
  return { id, updated_by: signature(m), sobre: { de: m.id ?? '', texto, firma: sign(m.sign, texto) } };
}

const hasImage = (e: Entity) => e.data.kind === 'photo' || e.data.kind === 'overlay';
/** Lo que lee una persona. Sin `me`, quien aún no ingresa: lo ve todo. */
export const reads = (me: Me | null, e: Entity) =>
  !me || me.read === 'todo' || (me.read === 'cordada' && (e.data.kind === 'operation' || e.cordada === '*' || (!!me.cordada && e.cordada === me.cordada)));

export interface Choose { photos: boolean; cordada?: string; identity?: Identity }
/** Lo que iría en el archivo: `cordada` lo limita a lo que esa cordada puede ver. */
export function contents(c: Choose): Entity[] {
  const me = c.identity?.me ?? (c.cordada ? ({ read: 'cordada', cordada: c.cordada } as Me) : null);
  return [...ents.value.values()].filter((e) => e.op_id === opId.value && !e.error && reads(me, e));
}

export async function pack(c: Choose, image: (id: string) => Promise<Blob | null>): Promise<{ blob: Blob; count: number; missing: number }> {
  const list = contents(c);
  const all = !c.cordada && (!c.identity || c.identity.me.read === 'todo');
  const entities = list.map((e) => {
    if (all || e.data.kind !== 'operation') return wire(e);
    const { sobre: _s, ...w } = { ...e, data: { ...e.data, notes: '' }, rev: e.dirty ? 0 : e.rev }; // las notas son del mando
    return { id: w.id, op_id: w.op_id, updated_at: w.updated_at, updated_by: w.updated_by, deleted: w.deleted, cordada: w.cordada, data: w.data, rev: w.rev };
  });
  const files: { name: string; blob: Blob; deflate?: boolean }[] = [];
  const enviadas: string[] = [];
  let missing = 0;
  if (c.photos) for (const e of list.filter((x) => hasImage(x) && !x.deleted)) {
    const b = await image(e.id);
    if (!b) { missing++; continue; }
    files.push({ name: `fotos/${e.id}`, blob: b });
    if ((await db.getBlob(e.id))?.uploaded) enviadas.push(e.id);
  }
  const op = opId.value ? ents.value.get(opId.value) : undefined;
  const m: Manifest = {
    formato: 'ranav', v: VERSION, creado: Date.now(), de: session.value ? signature(session.value) : settings.value.name, server_id: (await db.kvGet<string>('server_id')) ?? null,
    op: op?.id ?? null, nombre: op?.data.name ?? '', cordadas: roster.value?.cordadas ?? [], enviadas, entities,
    previas: all ? (await previas()).filter((w) => op && opOf(w) === op.id) : [], persona: c.identity,
  };
  files.unshift({ name: 'paquete.json', blob: new Blob([JSON.stringify(m)]), deflate: true });
  const blob = await zip(files);
  const count = list.filter((e) => !e.deleted && e.data.kind !== 'operation').length;
  log('info', 'archivos', `Prepara archivo de operación: ${count} elementos, ${files.length - 1} fotos, ${Math.round(blob.size / 1024)} KB${missing ? `, faltan ${missing} fotos` : ''}`);
  return { blob, count, missing };
}

// ---------- Versiones reemplazadas ----------

/** Ediciones que perdieron ante otra más nueva al juntar archivos. El servidor las guarda en su historial. */
export const previas = async () => (await db.kvGet<Wire[]>('previas')) ?? [];
const at = (w: Wire) => w.updated_at ?? (JSON.parse(w.sobre!.texto) as Entity).updated_at;
const opOf = (w: Wire) => w.op_id ?? (JSON.parse(w.sobre!.texto) as Entity).op_id;
async function keepOld(list: Wire[]) {
  if (!list.length) return;
  const m = new Map((await previas()).map((w) => [`${w.id} ${at(w)}`, w]));
  for (const w of list) m.set(`${w.id} ${at(w)}`, w);
  await db.kvSet('previas', [...m.values()]);
}

// ---------- Leer y juntar ----------

export interface Package { m: Manifest; entities: Entity[]; previas: Entity[]; invalid: number; zip: Map<string, Packed> }

/** Abre y revisa el archivo. No cambia nada todavía. */
export async function read(file: Blob): Promise<Package> {
  const z = await unzip(file);
  const p = z.get('paquete.json');
  if (!p) throw new Error('No es un archivo de operación de RAnav');
  let m: Manifest;
  try { m = JSON.parse(await inflate(p)) as Manifest; } catch { throw new Error(BAD); }
  if (m?.formato !== 'ranav' || !Array.isArray(m.entities)) throw new Error('No es un archivo de operación de RAnav');
  if (m.v > VERSION) throw new Error('El archivo es de una versión más nueva: actualiza RAnav y ábrelo otra vez');
  const { entities, invalid } = checkPackage(m.entities);
  const old = checkPackage(Array.isArray(m.previas) ? m.previas : []);
  const text = (v: unknown) => (typeof v === 'string' ? v.slice(0, 130) : '');
  return {
    m: { ...m, de: text(m.de), nombre: text(m.nombre), cordadas: Array.isArray(m.cordadas) ? m.cordadas.filter((c) => typeof c?.id === 'string' && typeof c.code === 'string' && typeof c.name === 'string') : [], enviadas: Array.isArray(m.enviadas) ? m.enviadas : [] },
    entities, previas: old.entities, invalid, zip: z,
  };
}

export interface Options {
  /** Operación de este equipo donde juntar la del archivo; vacío la deja aparte. */
  into?: string;
  /** Cordada de lo que registró alguien que no había ingresado al equipo. */
  owner?: string;
}
export interface Plan {
  list: Entity[]; old: Entity[]; added: number; updated: number; same: number; hidden: number;
  /** Fichas que dos personas cambiaron por separado. */
  both: string[];
  photos: string[]; loose: number; op: string | null;
}

export async function plan(p: Package, o: Options): Promise<Plan> {
  const me = session.value;
  const known = await db.kvGet<string>('server_id');
  const same = !!p.m.server_id && (known === p.m.server_id || (!known && !me));
  const r: Plan = { list: [], old: [], added: 0, updated: 0, same: 0, hidden: 0, both: [], photos: [], loose: 0, op: o.into || p.m.op };
  // El sobre conserva quién escribió. Si algo de la ficha cambia aquí, ya no vale y responde quien la junta.
  const open = ({ sobre: _s, ...e }: Entity): Entity => ({ ...e, ajeno: true });
  for (let e of p.entities) {
    const prev = ents.value.get(e.id);
    if (o.into && e.data.kind === 'operation' && e.id !== o.into) continue;
    const loose = e.cordada === undefined && !e.sobre && e.data.kind !== 'operation';
    const op_id = prev?.op_id ?? (e.op_id === p.m.op && o.into ? o.into : e.op_id);
    if (op_id !== e.op_id) e = { ...open(e), op_id };
    if (loose && me) e = { ...e, cordada: prev?.cordada ?? o.owner ?? mine() };
    if (!reads(me, e)) { r.hidden++; continue; }
    if (loose && !prev) r.loose++;
    // Lo que el servidor de este equipo ya tiene no se vuelve a enviar.
    const saved = e.rev > 0 && same;
    if (!saved) e = { ...e, rev: prev?.rev ?? 0, ...(e.sobre || (me && e.updated_by === signature(me)) ? {} : { ajeno: true }) };
    const n = { ...e, dirty: !saved && (!!e.sobre || !me || canEdit({ ...e, rev: 1 })) };
    if (hasImage(n) && !n.deleted && p.zip.has(`fotos/${n.id}`) && !(await db.getBlob(n.id))) r.photos.push(n.id);
    if (prev && prev.updated_at >= n.updated_at) {
      if (prev.updated_at > n.updated_at && prev.updated_by !== n.updated_by && !saved) { r.old.push(n); r.both.push(n.data.name); }
      r.same++;
      continue;
    }
    if (prev?.dirty && prev.updated_by !== n.updated_by) { r.old.push(prev); r.both.push(n.data.name); }
    if (prev) r.updated++; else if (!n.deleted && n.data.kind !== 'operation') r.added++;
    r.list.push(n);
  }
  return r;
}

export async function join(p: Package, r: Plan): Promise<{ photos: number; broken: number }> {
  if (p.m.server_id && !session.value && !(await db.kvGet('server_id'))) await db.kvSet('server_id', p.m.server_id);
  if (!roster.value && p.m.cordadas.length) roster.value = { rev: 0, cordadas: p.m.cordadas, people: [], roles: {} as never };
  await keepOld([...r.old.map(wire), ...p.previas.map(wire)]);
  let photos = 0;
  let broken = 0;
  // Primero la imagen: una ficha sin su foto no se nota, y el archivo puede borrarse después.
  for (const id of r.photos) {
    const b = await picture(p.zip.get(`fotos/${id}`));
    if (!b) { broken++; continue; }
    const e = r.list.find((x) => x.id === id) ?? ents.value.get(id)!;
    await db.putBlob(id, b, p.m.enviadas.includes(id) || !canEdit({ ...e, rev: 1 }));
    photos++;
  }
  await merge(r.list);
  if (!session.value) setting({ local: true }); // sin ingresar sigue como invitado, con lo que acaba de juntar
  if (r.op && operations.value.some((x) => x.id === r.op)) opId.value = r.op;
  log('info', 'archivos', `Junta un archivo de operación: ${r.added} nuevos, ${r.updated} actualizados, ${r.same} repetidos, ${r.hidden} ajenos, ${p.invalid} no válidos, ${r.both.length} cambiados por ambos, ${photos} fotos${broken ? `, ${broken} dañadas` : ''}`);
  onLocalChange();
  return { photos, broken };
}

/** El teléfono queda a nombre de la persona. La clave se cambia por una sesión la primera vez que haya señal. */
export function adopt(i: Identity) {
  const me = i.me;
  if (typeof me?.name !== 'string' || typeof i.key !== 'string' || !/^https?:\/\//.test(i.server)) throw new Error(BAD);
  session.value = { ...me, server: i.server, key: i.key, token: undefined };
  log('info', 'sesión', `Acceso preparado por archivo: ${me.code} ${cordadaName(me.cordada)}`);
}
export type { Sobre };
