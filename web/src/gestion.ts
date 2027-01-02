/** Perfil, cargos, asistencia y material. Lo propio queda en el teléfono para verlo sin señal; lo que se marca espera en una cola hasta que llegue al servidor. */
import { computed, signal } from '@preact/signals';
import * as db from './db';
import { can, ownerName, reaches, roster, session, type Me, type Permiso, type Person, type Scope } from './equipo';
import { log } from './log';
import type { Entrada, Material } from './material';
import type { Activacion, Disponible } from './movilizacion';
import { aparte, msg, toast } from './state';
import { HttpError, pendingMarks, req, schedule, send, setOnGestion } from './sync';

export type Tipo = 'academia' | 'reunion' | 'movilizacion' | 'servicio' | 'otro' | 'entrenamiento' | 'emergencia';
export type Marca = 'presente' | 'justificado' | 'ausente';
export interface Acto {
  id: string; titulo: string; tipo: Tipo; inicio: number; duracion: number; lugar: string; objeto: string; equipo: string;
  /** Id de la cordada, `*` para todo el grupo, un equipo de `EQUIPOS` o vacío para quienes no tienen cordada. */
  cordada: string;
  /** Las listas de abono se anotan, pero no cuentan para el porcentaje. */
  obliga: boolean; estado: 'citado' | 'cerrado' | 'anulado'; actualizado: number; cerrado?: number | null; por?: string;
}
export interface Fila { acto: string; persona: string; estado: Marca | null; motivo: string; marcado: number; por: string; asiste: boolean | null; excusa: string }
export interface Libro { rev: number; actos: Acto[]; marcas: Fila[] }
export interface Cargo { id: string; nombre: string; depende: string | null; del_mapa: boolean; activo: boolean; gerencia?: boolean; mesa_tecnica?: boolean; permisos: Partial<Record<Permiso, { read: Scope; write: Scope }>> }
export interface Titular { persona: string; code: string; name: string; cargo: string; suplente: boolean; desde: number | null }
export interface Organigrama { cargos: Cargo[]; titulares: Titular[] }
export interface Personal {
  rut: string; nacionalidad: string; nacimiento: string; lugar_nacimiento: string; telefono: string; correo: string; direccion: string; comuna: string;
  emergencia_nombre: string; emergencia_parentesco: string; emergencia_telefono: string; emergencia_correo: string; emergencia_direccion: string; emergencia_comuna: string;
  cuerpo: string; compania: string; cargos_cuerpo: string; ingreso: string; talla_ropa: string; talla_calzado: string;
  ocupacion: string; empresa: string; empresa_representante: string; empresa_telefono: string; empresa_correo: string; empresa_direccion: string; empresa_comuna: string;
}
export type Aptitud = 'sin_evaluar' | 'apto' | 'con_restricciones' | 'no_apto';
export interface Medica {
  grupo_sanguineo: string; alergias: string; enfermedades: string; medicamentos: string; antecedentes: string; prevision: string; centro: string;
  aptitud: Aptitud; restricciones: string; evaluacion: string; vence: string; observaciones: string;
}
export interface Ficha<T> { datos: T | null; actualizado: number | null; por: string | null; edita: boolean }
export interface Documento { id: string; tipo: string; nombre: string; emitido: string; vence: string; sin_vencimiento?: boolean; mime: string | null; por: string; creado: number; quita: boolean }
export interface Resumen { id: string; personal?: Personal; vencimientos?: [string, string][]; salud?: { aptitud: Aptitud; vence: string } | null }
export interface Anotacion { at: number; quien: string; que: string; detalle: string }

/** Los dos últimos son de la 0.11: ya no se ofrecen, pero hay listas que los tienen. */
export const TIPOS: [Tipo, string][] = [['academia', 'Academia'], ['reunion', 'Reunión'], ['movilizacion', 'Movilización'], ['servicio', 'Servicio'], ['otro', 'Otro'], ['entrenamiento', 'Entrenamiento'], ['emergencia', 'Emergencia']];
export const tiposPara = (v: Tipo) => TIPOS.filter((t, i) => i < 5 || t[0] === v);
/** Equipos que se citan juntos. Los forman los cargos marcados para eso. */
export const EQUIPOS: [string, string, 'gerencia' | 'mesa_tecnica'][] = [['@gerencia', 'Gerencia', 'gerencia'], ['@mesa_tecnica', 'Mesa técnica', 'mesa_tecnica']];
export const MARCAS: [Marca, string][] = [['presente', 'Presente'], ['justificado', 'Justificado'], ['ausente', 'Ausente']];
export const APTITUD: [Aptitud, string][] = [['sin_evaluar', 'Sin evaluar'], ['apto', 'Apto'], ['con_restricciones', 'Apto con restricciones'], ['no_apto', 'No apto']];
export const DOCUMENTOS: [string, string][] = [['curso', 'Curso'], ['certificado', 'Certificado'], ['licencia', 'Licencia'], ['otro', 'Otro']];
export const nombreDe = <T extends string>(l: readonly (readonly [T, string])[], v: string | null | undefined) => l.find((x) => x[0] === v)?.[1] ?? '';

// ---------- Lo que guarda el teléfono ----------

interface Mio { who: string; rev: number; libro: Libro | null; cargos: Organigrama | null; ficha: Ficha<Personal> | null; salud: Ficha<Medica> | null; faltaLlave: string; docs: Documento[]; material: Material | null; movilizaciones: Activacion[] }
const EMPTY: Mio = { who: '', rev: -1, libro: null, cargos: null, ficha: null, salud: null, faltaLlave: '', docs: [], material: null, movilizaciones: [] };
export const mio = signal<Mio>(EMPTY);
db.keep('gestion', mio, (v) => ({ ...EMPTY, ...(v as Partial<Mio> | undefined) }));

interface Marcado { acto: string; persona: string; estado: Marca | null; motivo: string; at: number }
interface Respuesta { acto: string; asiste: boolean; motivo: string; at: number }
interface Cola { actos: Acto[]; marcas: Marcado[]; respuestas: Respuesta[]; entradas: Entrada[]; recibidas: { hoja: string; at: number }[]; disponibles: Disponible[] }
const VACIA: Cola = { actos: [], marcas: [], respuestas: [], entradas: [], recibidas: [], disponibles: [] };
/** Por persona y servidor: si otra ingresa en este teléfono, lo de la anterior espera a que vuelva. */
const colas = signal<Record<string, Cola>>({});
db.keep('gestion_cola', colas, (v) => Object.fromEntries(Object.entries((v ?? {}) as Record<string, Partial<Cola>>).map(([k, c]) => [k, { ...VACIA, ...c }])));

const who = () => { const m = session.value; return m ? `${m.server ?? ''} ${m.id || m.name}` : ''; };
export const cola = computed(() => colas.value[who()] ?? VACIA);
const porEnviar = computed(() => Object.values(cola.value).reduce((n, l) => n + l.length, 0));
function poner(c: Cola, k = who()) { colas.value = { ...colas.value, [k]: c }; }

/** El servidor es anterior a la gestión del grupo. */
export const sinGestion = signal(false);
export const ANTERIOR = 'El servidor del grupo es de una versión anterior: todavía no tiene perfiles, citaciones ni movilizaciones. Hay que actualizarlo.';
/** Por qué no se pudo actualizar, si falló. */
export const falla = signal('');

const get = async <T>(path: string) => (await (await req(path)).json()) as T;
export const urlDe = (persona: string, que: 'ficha' | 'salud' | 'documentos' | 'historial') => `/api/gestion/personas/${persona}/${que}`;

let sending: Promise<void> | undefined;
/** Envía lo marcado. Sin señal queda en la cola. */
export const enviar = () => (sending ??= flush().finally(() => { sending = undefined; }));
async function flush() {
  const k = who();
  // Lo que se marcó mientras viajaba sigue en la cola.
  const sent = (c: Cola, keys: (keyof Cola)[], rechazos: { error: string }[], what: string) => {
    const now = colas.value[k] ?? VACIA;
    poner({ ...now, ...Object.fromEntries(keys.map((f) => [f, (now[f] as unknown[]).filter((x) => !(c[f] as unknown[]).includes(x))])) }, k);
    log(rechazos.length ? 'error' : 'info', 'gestión', `Enviado, ${what}: ${keys.map((f) => `${c[f].length} ${f}`).join(', ')}; ${rechazos.length} rechazo(s)`);
    if (rechazos.length) toast(`El servidor no aceptó ${rechazos.length} cambio(s) de ${what}: ${rechazos[0].error}`, 'error');
  };
  for (let c = cola.value; session.value && who() === k && porEnviar.value; c = cola.value) {
    if (c.actos.length + c.marcas.length + c.respuestas.length) {
      const r = await send<{ rechazos: { error: string }[]; libro: Libro }>('/api/gestion/asistencia', { actos: c.actos, marcas: c.marcas, respuestas: c.respuestas });
      if (who() === k) mio.value = { ...mio.value, libro: r.libro };
      sent(c, ['actos', 'marcas', 'respuestas'], r.rechazos, 'asistencia');
    }
    if (c.entradas.length + c.recibidas.length) {
      const r = await send<{ rechazos: { error: string }[]; material: Material }>('/api/gestion/material', { entradas: c.entradas, recibidas: c.recibidas });
      if (who() === k) mio.value = { ...mio.value, material: r.material };
      sent(c, ['entradas', 'recibidas'], r.rechazos, 'material');
    }
    if (c.disponibles.length) {
      const r = await send<{ rechazos: { error: string }[]; movilizaciones: Activacion[] }>('/api/gestion/movilizaciones/respuestas', c.disponibles);
      if (who() === k) mio.value = { ...mio.value, movilizaciones: r.movilizaciones };
      sent(c, ['disponibles'], r.rechazos, 'disponibilidad');
    }
  }
}

/** Vuelve a pedir lo propio si algo cambió. */
export async function refrescar(rev?: number) {
  const m = session.value;
  if (!m || (rev !== undefined && rev === mio.value.rev)) return;
  const k = who();
  const before = new Set(mio.value.libro?.actos.map((a) => a.id));
  // Primero el libro, con su número: si algo cambia mientras llega el resto, la próxima vez se pide de nuevo.
  const libro = await get<Libro>('/api/gestion/asistencia');
  const own = async <T>(que: 'ficha' | 'salud' | 'documentos') => (m.id ? get<T>(urlDe(m.id, que)) : null);
  let faltaLlave = '';
  const [cargos, material, movilizaciones, ficha, salud, docs] = await Promise.all([
    get<Organigrama>('/api/gestion/cargos'), get<Material>('/api/gestion/material'), get<Activacion[]>('/api/gestion/movilizaciones'), own<Ficha<Personal>>('ficha'), own<Ficha<Medica>>('salud').catch((e) => { if (e instanceof HttpError && e.status === 503) { faltaLlave = e.message; return null; } throw e; }),
    own<Documento[]>('documentos'),
  ]);
  if (who() !== k) return;
  const first = mio.value.rev < 0;
  const sheet = mio.value.material?.hoja?.id;
  mio.value = { who: k, rev: libro.rev, libro, cargos, ficha, salud, faltaLlave, docs: docs ?? [], material, movilizaciones };
  if (!first && material.hoja && !material.hoja.recibida && material.hoja.id !== sheet) toast('Tienes una hoja de cargo por confirmar');
  const news = first ? [] : porResponder.value.filter((a) => !before.has(a.id));
  if (news.length) toast(news.length === 1 ? `Nueva citación: ${news[0].titulo}` : `${news.length} citaciones nuevas`);
}

/** Envía y recibe. Solo deja pasar lo que le importa a la sincronización: que no hay señal o que la sesión terminó. */
export async function sincronizar(rev: number | undefined) {
  sinGestion.value = rev === undefined;
  if (rev === undefined) return;
  try {
    await enviar();
    await refrescar(rev);
    falla.value = '';
  } catch (e) {
    if (!(e instanceof HttpError) || e.status === 401) throw e;
    falla.value = msg(e);
    log('error', 'gestión', `${e.status} ${msg(e)}`);
  }
}

let push = () => schedule(600);
export function startGestion(f?: () => void) {
  if (f) push = f;
  // Otra persona en este teléfono, u otro servidor: nada de lo anterior es suyo. Al salir, su ficha no queda aquí.
  session.subscribe(() => { if (mio.value.who !== who()) { mio.value = { ...EMPTY, who: who() }; queueMicrotask(() => { aparte.value = null; }); } });
  porEnviar.subscribe((n) => { pendingMarks.value = n; });
  setOnGestion(sincronizar);
}

// ---------- Asistencia ----------

/** Lo del servidor con lo marcado aquí encima. */
export const actos = computed<Acto[]>(() => {
  const m = new Map((mio.value.libro?.actos ?? []).map((a) => [a.id, a]));
  for (const a of cola.value.actos) if (a.actualizado > (m.get(a.id)?.actualizado ?? 0)) m.set(a.id, a);
  return [...m.values()].sort((a, b) => b.inicio - a.inicio);
});
const clave = (acto: string, persona: string) => `${acto} ${persona}`;
const filas = computed(() => {
  const m = new Map((mio.value.libro?.marcas ?? []).map((f) => [clave(f.acto, f.persona), f]));
  const at = (acto: string, persona: string): Fila => m.get(clave(acto, persona)) ?? { acto, persona, estado: null, motivo: '', marcado: 0, por: '', asiste: null, excusa: '' };
  for (const x of cola.value.marcas) { const f = at(x.acto, x.persona); if (x.at > f.marcado) m.set(clave(x.acto, x.persona), { ...f, estado: x.estado, motivo: x.motivo, marcado: x.at }); }
  const me = session.value?.id;
  if (me) for (const x of cola.value.respuestas) m.set(clave(x.acto, me), { ...at(x.acto, me), asiste: x.asiste, excusa: x.motivo });
  // Al cerrar una lista, quien quedó sin marcar está ausente. El servidor hace lo mismo al recibirla.
  for (const a of cola.value.actos) if (a.estado === 'cerrado') for (const p of roster.value?.people ?? []) {
    const f = at(a.id, p.id);
    if (!p.active || f.estado || !cita(a, p)) continue;
    const avisa = f.asiste === false && !!f.excusa;
    m.set(clave(a.id, p.id), { ...f, estado: avisa ? 'justificado' : 'ausente', motivo: avisa ? f.excusa : '' });
  }
  return m;
});
export const fila = (acto: string, persona: string) => filas.value.get(clave(acto, persona));

/** Motivo de una ausencia: el que anotó quien pasó lista o, si no puso ninguno, el que la persona avisó. */
export const motivoDe = (f: Fila | undefined) => f?.motivo || (f?.estado === 'justificado' ? f.excusa : '') || '';
/** Personas que forman la gerencia o la mesa técnica. */
export function integra(equipo: string, persona: string | undefined) {
  const o = mio.value.cargos;
  const flag = EQUIPOS.find((e) => e[0] === equipo)?.[2];
  return !!o && !!flag && o.titulares.some((t) => t.persona === persona && o.cargos.some((k) => k.id === t.cargo && k.activo && k[flag]));
}
export const aQuien = (cordada: string) => (cordada === '*' ? 'Todo el grupo' : EQUIPOS.find((e) => e[0] === cordada)?.[1] ?? ownerName(cordada));
/** Si cita a esta persona. Las primeras citaciones «al mando» iban a quienes no tienen cordada. */
export const cita = (a: Acto, p: { id?: string; cordada: string | null }) => (a.cordada.startsWith('@') ? integra(a.cordada, p.id) : a.cordada === '*' || a.cordada === (p.cordada ?? ''));
export const puedeListar = (a: Pick<Acto, 'cordada'>) => { const w = can('asistencia').write; return w === 'todo' || (w === 'cordada' && a.cordada === session.value?.cordada); };
/** Citados a la actividad, y quien ya figura en ella aunque después haya cambiado de cordada o salido del grupo. */
export function citados(a: Acto): Person[] {
  const scope = can('asistencia').read;
  return (roster.value?.people ?? []).filter((p) => (reaches(scope, p.cordada) || p.id === session.value?.id) && ((p.active && cita(a, p)) || fila(a.id, p.id)?.estado));
}
export const marcable = (p: Person) => p.active && reaches(can('asistencia').write, p.cordada);

/** Citaciones vigentes que esta persona no ha respondido. */
export const porResponder = computed(() => {
  const m = session.value;
  return m?.id ? actos.value.filter((a) => a.estado === 'citado' && cita(a, m) && a.inicio + Math.max(a.duracion, 60) * 60_000 > Date.now() && fila(a.id, m.id!)?.asiste == null && !fila(a.id, m.id!)?.estado).reverse() : [];
});

/** Deja algo del material esperando para enviarse. */
export function encolar(x: Partial<Pick<Cola, 'entradas' | 'recibidas'>>) {
  const c = cola.value;
  poner({ ...c, entradas: [...c.entradas, ...(x.entradas ?? [])], recibidas: [...c.recibidas, ...(x.recibidas ?? [])] });
  push();
}

export function responderActivacion(d: Disponible) {
  const c = cola.value;
  poner({ ...c, disponibles: [...c.disponibles.filter((x) => x.activacion !== d.activacion || x.fase !== d.fase), d] });
  push();
}

export function responder(a: Acto, asiste: boolean, motivo = '') {
  const c = cola.value;
  poner({ ...c, respuestas: [...c.respuestas.filter((x) => x.acto !== a.id), { acto: a.id, asiste, motivo: motivo.trim(), at: Date.now() }] });
  push();
}
export function marcar(a: Acto, personas: string[], estado: Marca | null, motivo?: string) {
  const c = cola.value;
  const add = personas.map((persona): Marcado => {
    const f = fila(a.id, persona);
    return { acto: a.id, persona, estado, motivo: motivo ?? (estado === 'justificado' ? f?.motivo || f?.excusa || '' : ''), at: Math.max(Date.now(), (f?.marcado ?? 0) + 1) };
  });
  poner({ ...c, marcas: [...c.marcas.filter((x) => x.acto !== a.id || !personas.includes(x.persona)), ...add] });
  push();
}
export function guardarActo(a: Omit<Acto, 'actualizado'>) {
  const c = cola.value;
  const prev = actos.value.find((x) => x.id === a.id);
  poner({ ...c, actos: [...c.actos.filter((x) => x.id !== a.id), { ...a, actualizado: Math.max(Date.now(), (prev?.actualizado ?? 0) + 1) }] });
  push();
}

export interface Cuenta { total: number; presentes: number; justificadas: number; ausentes: number; abono: number; pct: number | null; seguidas: number }
/** Asistencia de una persona: cuentan las listas de obligación ya cerradas en que figura. */
export function cuenta(persona: string, desde = 0, hasta = Infinity): Cuenta {
  const c: Cuenta = { total: 0, presentes: 0, justificadas: 0, ausentes: 0, abono: 0, pct: null, seguidas: 0 };
  let run = true;
  for (const a of actos.value) { // de la más nueva a la más antigua
    const e = a.estado === 'cerrado' && a.inicio >= desde && a.inicio < hasta ? fila(a.id, persona)?.estado : null;
    if (!e) continue;
    if (!a.obliga) { if (e === 'presente') c.abono++; continue; }
    c.total++;
    if (e === 'presente') c.presentes++; else if (e === 'justificado') c.justificadas++; else c.ausentes++;
    if (e !== 'ausente') run = false;
    if (run) c.seguidas++;
  }
  if (c.total) c.pct = Math.round((c.presentes / c.total) * 100);
  return c;
}

// ---------- Fechas ----------

const p2 = (n: number) => String(n).padStart(2, '0');
export const hoy = () => { const d = new Date(); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
/** Una fecha `AAAA-MM-DD` es un día, no un instante: sin esto, al oeste de Greenwich se vería el día anterior. */
const local = (s: string) => new Date(`${s}T12:00:00`);
export const fecha = (s: string) => (s ? local(s).toLocaleDateString('es-CL', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
export const dias = (s: string) => Math.round((local(s).getTime() - local(hoy()).getTime()) / 86_400_000);
export const cuando = (ms: number) => new Date(ms).toLocaleString('es-CL', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false, ...(new Date(ms).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
/** Estado de un vencimiento: a dos meses ya hay que moverse para renovarlo. */
export function vence(s: string): { texto: string; mal: boolean } | null {
  if (!s) return null;
  const d = dias(s);
  return d < 0 ? { texto: `Venció el ${fecha(s)}`, mal: true } : d <= 60 ? { texto: d === 0 ? 'Vence hoy' : `Vence en ${d} día${d === 1 ? '' : 's'}`, mal: true } : { texto: `Vence el ${fecha(s)}`, mal: false };
}

// ---------- Cargos ----------

/** Cargos de una persona además del de base. */
export const cargosDe = (persona: string) => {
  const o = mio.value.cargos;
  return (o?.titulares ?? []).filter((t) => t.persona === persona && !o!.cargos.find((k) => k.id === t.cargo)?.del_mapa);
};
export const nombreCargo = (id: string) => mio.value.cargos?.cargos.find((k) => k.id === id)?.nombre ?? '';
export const miCargo = (m: Me) => [...(m.role ? [nombreCargo(m.role)] : ['Administración']), ...(m.id ? cargosDe(m.id).map((t) => nombreCargo(t.cargo) + (t.suplente ? ' (suplente)' : '')) : [])].filter(Boolean);
