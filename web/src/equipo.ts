/** Quién usa este teléfono, su cordada y lo que su rol le permite. El servidor lo comprueba siempre; aquí solo se evita ofrecer lo que va a rechazar. */
import { computed, signal } from '@preact/signals';
import * as db from './db';
import type { Entity, Kind } from './types';

export type Role = 'lider' | 'planificacion' | 'operaciones' | 'jefe' | 'navegacion' | 'rescatista';
export type Scope = 'todo' | 'cordada' | 'nada';
/** Lo que dan los cargos en la gestión del grupo. */
export type Permiso = 'personal' | 'salud' | 'asistencia' | 'cargos' | 'alertas' | 'activaciones' | 'inventario' | 'bitacoras' | 'hojas';
export interface Me {
  name: string; code: string; role: Role | null; cordada: string | null; admin: boolean; read: Scope; write: Scope;
  /** Solo cuando la app no viene del servidor (Android o sitio de GitHub). */
  server?: string; token?: string;
  /** Con qué firma lo que entrega en archivos. Faltan hasta sincronizar con un servidor 0.9.0. */
  id?: string; sign?: string;
  /** Falta con un servidor anterior a la gestión del grupo. */
  permisos?: Partial<Record<Permiso, { read: Scope; write: Scope }>>;
  /** Entra a Gestión en el computador: administración, el mando y salud. Falta con un servidor anterior. */
  gestion?: boolean;
  /** Solo en un teléfono preparado con un archivo que aún no llega al servidor. */
  key?: string;
}
export interface Cordada { id: string; code: string; name: string; active: boolean }
export interface Person { id: string; code: string; name: string; role: Role; cordada: string | null; admin: boolean; active: boolean }
export interface Roster { rev: number; cordadas: Cordada[]; people: Person[]; roles: Record<Role, { read: Scope; write: Scope }>; public?: string | null }

export const ROLES: [Role, string][] = [
  ['lider', 'Líder del grupo'], ['planificacion', 'Planificación'], ['operaciones', 'Operaciones'], ['jefe', 'Jefatura de cordada'], ['navegacion', 'Navegación de cordada'], ['rescatista', 'Navegante o rescatista'],
];
export const roleName = (r: Role | null) => ROLES.find((x) => x[0] === r)?.[1] ?? 'Administración';
/** Los demás roles son del mando y no pertenecen a una cordada. */
export const inCordada = (r: Role) => r !== 'lider' && r !== 'planificacion' && r !== 'operaciones';

export const session = signal<Me | null>(null);
// Hasta la 0.7.0 se guardaba solo el nombre, y todos entraban con la clave única.
db.keep('sesion', session, (v) => (typeof v === 'string' ? { name: v, code: '', role: null, cordada: null, admin: true, read: 'todo', write: 'todo' } : v) as Me | null);
export const roster = signal<Roster | null>(null);
db.keep('equipo', roster, (v) => v as Roster | null);

export const signature = (m: Me) => `${m.code} ${m.name}`.trim();
export const cordadas = computed(() => roster.value?.cordadas.filter((c) => c.active) ?? []);
export const cordadaName = (id: string | null | undefined) => roster.value?.cordadas.find((c) => c.id === id)?.name ?? '';
/** De quién es una ficha, para mostrarlo. */
export const ownerName = (c: string | undefined) => (c === '*' ? 'Todas las cordadas' : c ? cordadaName(c) || 'Otra cordada' : 'Solo el mando');
/** Etiqueta corta para listas: C1, Todas o Mando. */
export const ownerTag = (c: string | undefined) => (c === '*' ? 'Todas' : c ? roster.value?.cordadas.find((x) => x.id === c)?.code ?? '?' : 'Mando');

/** Escribe todo: el mando, las jefaturas y navegación, salvo que administración lo cambie. */
export const writesAll = computed(() => !session.value || session.value.write === 'todo');
/** Se pregunta de quién es una ficha solo a quien puede elegirlo. */
export const assigns = computed(() => !!session.value && writesAll.value && cordadas.value.length > 0);
export const canCreate = (k: Kind) => writesAll.value || (k !== 'operation' && session.value!.write === 'cordada');
export function canEdit(e: Entity): boolean {
  const m = session.value;
  if (!m || m.write === 'todo') return true;
  if (e.rev === 0 && !e.sobre && !e.ajeno) return true; // aún no sale de este teléfono
  return m.write === 'cordada' && e.data.kind !== 'operation' && !!m.cordada && e.cordada === m.cordada;
}
/** Cordada de lo que esta persona crea, si no dice otra cosa. */
export const mine = () => (session.value ? session.value.cordada ?? '' : undefined);

export interface Invitation { server: string; code: string; key: string }
export function readInvitation(text: string): Invitation | null {
  const m = /(https?:\/\/[^\s#/]+)\/?#codigo=([^&\s]+)&clave=([\w-]+)/.exec(text);
  return m && { server: m[1], code: decodeURIComponent(m[2]), key: m[3] };
}
export const invitationText = (server: string, p: { name: string; code: string }, key: string) =>
  `RAnav: acceso de ${p.name} (${p.code})\n${server}/#codigo=${encodeURIComponent(p.code)}&clave=${key}\n\nÁbrelo en el teléfono, o cópialo y pégalo en RAnav: Más, Equipo, Ingresar.\nEs personal: no lo reenvíes.`;
const NONE = { read: 'nada', write: 'nada' } as const;
export const can = (p: Permiso): { read: Scope; write: Scope } => session.value?.permisos?.[p] ?? NONE;
/** El alcance llega hasta alguien de esta cordada. */
export const reaches = (s: Scope, cordada: string | null) => s === 'todo' || (s === 'cordada' && !!cordada && cordada === session.value?.cordada);

/** Invitación con la que se abrió la app. */
export const invited = signal<Invitation | null>(null);
