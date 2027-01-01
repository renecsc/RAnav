/** Activaciones por fase: en qué va cada una, si puedo ir y quiénes van. */
import { computed } from '@preact/signals';
import type { Level } from './avisos';
import { can, roster, session, type Person } from './equipo';
import { cola, mio, refrescar, responderActivacion } from './gestion';
import { send } from './sync';
import type { Pos } from './types';

export type Fase = 'monitoreo' | 'alerta' | 'movilizacion' | 'operaciones' | 'desmovilizacion' | 'post_mision' | 'cerrada';
export interface Cambio { id: string; fase: Fase; mensaje: string; at: number; por: string }
export interface Convocado { persona: string; disponible: boolean | null; nota: string; respondido: number; va: boolean }
export interface Activacion {
  id: string; nombre: string; lugar: string; pos: Pos | null; detalle: string; fase: Fase;
  /** Operación del mapa. */
  operacion: string | null; creada: number; fases: Cambio[]; personas: Convocado[];
}
export interface Disponible { activacion: string; disponible: boolean; nota: string; at: number }

/** Nombre, qué significa para quien la recibe y con qué fuerza conviene avisar. */
export const FASES: { id: Fase; nombre: string; que: string; nivel: Level }[] = [
  { id: 'monitoreo', nombre: 'Monitoreo', que: 'El mando sigue el incidente. Todavía no hay que hacer nada.', nivel: 'informacion' },
  { id: 'alerta', nombre: 'Alerta', que: 'Se está viendo quién puede ir. Responde y deja tu equipo listo.', nivel: 'urgente' },
  { id: 'movilizacion', nombre: 'Movilización', que: 'El grupo parte al lugar.', nivel: 'urgente' },
  { id: 'operaciones', nombre: 'Operaciones', que: 'Trabajo en terreno, con la operación abierta en el mapa.', nivel: 'instruccion' },
  { id: 'desmovilizacion', nombre: 'Desmovilización', que: 'Terminó la búsqueda y el grupo regresa.', nivel: 'instruccion' },
  { id: 'post_mision', nombre: 'Post misión', que: 'Revisión del material, informe y lecciones aprendidas.', nivel: 'informacion' },
  { id: 'cerrada', nombre: 'Cerrada', que: 'La activación terminó.', nivel: 'informacion' },
];
export const laFase = (id: Fase) => FASES.find((f) => f.id === id) ?? FASES[0];
/** En estas el grupo espera saber con quién cuenta. */
const PIDE: Fase[] = ['alerta', 'movilizacion'];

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
    const d = cola.value.disponibles.find((x) => x.activacion === a.id);
    if (!d) return a;
    const was = a.personas.find((p) => p.persona === me);
    return { ...a, personas: [...a.personas.filter((p) => p !== was), { persona: me, va: false, ...was, disponible: d.disponible, nota: d.nota, respondido: d.at }] };
  });
});
export const activacion = (id: string) => activaciones.value.find((a) => a.id === id);
export const respuesta = (a: Activacion, persona: string | undefined) => a.personas.find((p) => p.persona === persona);
export const pide = (a: Activacion) => PIDE.includes(a.fase);
/** Las que esperan que esta persona diga si puede ir. */
export const sinResponder = computed(() => (session.value?.id ? activaciones.value.filter((a) => pide(a) && respuesta(a, session.value!.id)?.disponible == null) : []));
export const abiertas = computed(() => activaciones.value.filter((a) => a.fase !== 'cerrada'));

export const responder = (a: string, disponible: boolean, nota = '') => responderActivacion({ activacion: a, disponible, nota: nota.trim(), at: Date.now() });

/** Las personas de la nómina o del grupo, en el orden de su código. */
export const gente = (a: Activacion): Person[] => (roster.value?.people ?? []).filter((p) => p.active || respuesta(a, p.id)?.va);

// ---------- Lo que hace el mando: necesita conexión, porque avisa a los demás ----------

const URL = '/api/gestion/movilizaciones';
const luego = async (f: Promise<unknown>) => { await f; await refrescar(); };
export const guardar = (d: { id: string; nombre: string; lugar: string; detalle: string; coordenadas: string }) => luego(send(URL, d));
export const cambiarFase = (a: Activacion, c: { id: string; fase: Fase; mensaje: string; avisar: Level | null }) => luego(send(`${URL}/${a.id}/fase`, { ...c, base: a.fase }));
export const nomina = (a: Activacion, personas: string[], va: boolean) => luego(send(`${URL}/${a.id}/nomina`, { personas, va }));
export async function anotarRespuesta(a: Activacion, persona: string, disponible: boolean) {
  const r = await send<{ rechazos: { error: string }[] }>(`${URL}/respuestas`, [{ activacion: a.id, persona, disponible, at: Date.now() }]);
  if (r.rechazos.length) throw new Error(r.rechazos[0].error);
  await refrescar();
}
