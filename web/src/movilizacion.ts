/** Activaciones por fase: en qué va cada una, si puedo ir y quiénes van. */
import { computed } from '@preact/signals';
import type { Level } from './avisos';
import { can, roster, session, type Person } from './equipo';
import { cola, mio, refrescar, responderActivacion } from './gestion';
import { req, send } from './sync';
import type { Pos } from './types';

export type Fase = 'monitoreo' | 'alerta' | 'movilizacion' | 'operaciones' | 'desmovilizacion' | 'post_mision' | 'cerrada';
export interface Cambio { id: string; fase: Fase; mensaje: string; at: number; por: string;
  /** Quiénes dieron el «Enterado». Falta con un servidor 0.11. */
  enterados?: string[] }
export interface Anexo { id: string; nombre: string; mime: string; creado: number; por: string }
export interface Convocado { persona: string; disponible: boolean | null; nota: string; respondido: number; va: boolean }
export interface Activacion {
  id: string; nombre: string; lugar: string; pos: Pos | null; detalle: string; fase: Fase;
  /** Operación del mapa. */
  operacion: string | null; creada: number; fases: Cambio[]; personas: Convocado[]; anexos?: Anexo[];
}
export type Dicho = 'disponible' | 'no_disponible' | 'enterado' | 'sin_respuesta';
/** `disponible` va además del estado: un servidor 0.11 solo entiende eso. */
export interface Disponible { activacion: string; estado?: Dicho; fase?: string; disponible?: boolean; nota: string; at: number }
export const DICHO: Record<Dicho, string> = { disponible: 'Disponible', no_disponible: 'No disponible', enterado: 'Enterado', sin_respuesta: 'Sin respuesta' };

/** Nombre, qué significa para quien la recibe y con qué fuerza conviene avisar. */
export const FASES: { id: Fase; nombre: string; que: string; nivel: Level }[] = [
  { id: 'monitoreo', nombre: 'Monitoreo', que: 'El mando sigue el incidente. Da el enterado; todavía no hay que hacer nada más.', nivel: 'informacion' },
  { id: 'alerta', nombre: 'Alerta', que: 'Se está viendo quién puede ir. Responde y deja tu equipo listo.', nivel: 'urgente' },
  { id: 'movilizacion', nombre: 'Movilización', que: 'El grupo parte al lugar.', nivel: 'urgente' },
  { id: 'operaciones', nombre: 'Operaciones', que: 'Trabajo en terreno, con la operación abierta en el mapa.', nivel: 'instruccion' },
  { id: 'desmovilizacion', nombre: 'Desmovilización', que: 'Terminó la búsqueda y el grupo regresa.', nivel: 'instruccion' },
  { id: 'post_mision', nombre: 'Post misión', que: 'Revisión del material, informe y lecciones aprendidas.', nivel: 'informacion' },
  { id: 'cerrada', nombre: 'Cerrada', que: 'La activación terminó.', nivel: 'informacion' },
];
export const laFase = (id: Fase) => FASES.find((f) => f.id === id) ?? FASES[0];
/** Cambia fases y arma la nómina. */
export const llevaFases = () => can('activaciones').write === 'todo';
/** Ve lo que respondió cada persona. */
export const sigueFases = () => can('activaciones').read === 'todo';

/** Lo del servidor con lo respondido aquí encima. */
export const activaciones = computed<Activacion[]>(() => {
  const me = session.value?.id;
  const l = mio.value.movilizaciones;
  if (!me || !cola.value.disponibles.length) return l;
  return l.map((a) => {
    for (const d of cola.value.disponibles.filter((x) => x.activacion === a.id)) {
      const c = d.fase ? a.fases.find((f) => f.id === d.fase) : ultima(a);
      const estado = d.estado ?? (d.disponible ? 'disponible' : 'no_disponible');
      if (estado === 'enterado' && c) a = { ...a, fases: a.fases.map((f) => (f === c ? { ...f, enterados: [...new Set([...(f.enterados ?? []), me])] } : f)) };
      if (estado === 'enterado' && c?.fase !== 'alerta') continue;
      const was = a.personas.find((p) => p.persona === me);
      a = { ...a, personas: [...a.personas.filter((p) => p !== was), { persona: me, va: false, ...was, disponible: estado === 'enterado' ? null : estado === 'disponible', nota: d.nota, respondido: d.at }] };
    }
    return a;
  });
});
export const activacion = (id: string) => activaciones.value.find((a) => a.id === id);
export const respuesta = (a: Activacion, persona: string | undefined) => a.personas.find((p) => p.persona === persona);
export const ultima = (a: Activacion): Cambio | undefined => a.fases[a.fases.length - 1];
/** Solo en alerta se pregunta quién puede ir. En las demás fases basta el «Enterado». */
export const pide = (a: Activacion) => a.fase === 'alerta';
/** Lo que se sabe de una persona en la fase que va. */
export function dicho(a: Activacion, persona: string | undefined): Dicho {
  const d = pide(a) ? respuesta(a, persona)?.disponible : null;
  return d != null ? (d ? 'disponible' : 'no_disponible') : persona && ultima(a)?.enterados?.includes(persona) ? 'enterado' : 'sin_respuesta';
}
/** Las que esperan que esta persona diga algo sobre si puede ir. */
export const sinResponder = computed(() => (session.value?.id ? activaciones.value.filter((a) => pide(a) && dicho(a, session.value!.id) === 'sin_respuesta') : []));
export const abiertas = computed(() => activaciones.value.filter((a) => a.fase !== 'cerrada'));

const compat = (e: Dicho) => (e === 'disponible' || e === 'no_disponible' ? { disponible: e === 'disponible' } : {});
/** El «Enterado» de una fase necesita un servidor 0.12; con uno anterior queda solo el de la alerta. */
export const sabeEnterado = (a: Activacion) => !!ultima(a)?.enterados;
export function responder(a: Activacion, estado: Exclude<Dicho, 'sin_respuesta'>, nota = '') {
  if (estado === 'enterado' && !sabeEnterado(a)) return;
  responderActivacion({ activacion: a.id, estado, fase: ultima(a)?.id, ...compat(estado), nota: nota.trim(), at: Date.now() });
}

/** Las personas de la nómina o del grupo, en el orden de su código. */
export const gente = (a: Activacion): Person[] => (roster.value?.people ?? []).filter((p) => p.active || respuesta(a, p.id)?.va);

// ---------- Lo que hace el mando: necesita conexión, porque avisa a los demás ----------

const URL = '/api/gestion/movilizaciones';
const luego = async (f: Promise<unknown>) => { await f; await refrescar(); };
export const guardar = (d: { id: string; nombre: string; lugar: string; detalle: string; coordenadas: string; avisar?: Level | null }) => luego(send(URL, d));
export const cambiarFase = (a: Activacion, c: { id: string; fase: Fase; mensaje: string; avisar: Level | null }) => luego(send(`${URL}/${a.id}/fase`, { ...c, base: a.fase }));
export const nomina = (a: Activacion, personas: string[], va: boolean) => luego(send(`${URL}/${a.id}/nomina`, { personas, va }));
export async function anotarRespuesta(a: Activacion, persona: string, estado: Dicho) {
  const r = await send<{ rechazos: { error: string }[] }>(`${URL}/respuestas`, [{ activacion: a.id, persona, estado, fase: ultima(a)?.id, ...compat(estado), at: Date.now() }]);
  if (r.rechazos.length) throw new Error(r.rechazos[0].error);
  await refrescar();
}

export const anexar = (a: Activacion, f: File) => luego(req(`${URL}/${a.id}/anexos?nombre=${encodeURIComponent(f.name)}`, { method: 'POST', body: f, ms: 300_000 }));
export const quitarAnexo = (id: string) => luego(send(`/api/gestion/anexos/${id}/quitar`, {}));
export const traerAnexo = async (x: Anexo) => (await req(`/api/gestion/anexos/${x.id}`, { ms: 120_000 })).blob();
