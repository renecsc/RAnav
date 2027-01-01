/** Actas y formularios de una activación: qué casillas tiene cada uno y con qué parten llenas. */
import { mio, hoy, miCargo } from './gestion';
import { respuesta, type Activacion } from './movilizacion';
import { roster, session, type Person } from './equipo';

export type TipoForm = 'acta' | 'am1' | 'ac3' | 'ac3b' | 'ac7' | 'o8' | 'o9' | 'r1' | 'r2';
export interface Guardado { id: string; tipo: TipoForm; datos: Record<string, string>; creado: number; actualizado: number; por: string }
/** `s` Sí/No, `a` varias líneas, `d` fecha, `h` hora, `n` número; una lista son opciones. */
export type Casilla = { k: string; l: string; t?: 's' | 'a' | 'd' | 'h' | 'n' | string[] };
export interface Modelo { nombre: string; sigla: string; secciones: [string, Casilla[]][]; /** Agrega la tabla de la nómina. */ nomina?: 'ac3' | 'ac3b'; firma?: string }

const slug = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
/** Una casilla por texto: `Nombre`, `Nombre|tipo` o `Nombre|tipo|clave`. */
const c = (...l: (string | Casilla)[]): Casilla[] => l.map((x) => {
  if (typeof x !== 'string') return x;
  const [name, t, k] = x.split('|');
  return { l: name, k: k || slug(name), ...(t ? { t: t as 'a' } : {}) };
});
const pre = (p: string, l: Casilla[]) => l.map((x) => ({ ...x, k: `${p}_${x.k}` }));
const completado = (fecha = true): [string, Casilla[]] => ['Completado por', c('Nombre||completa', 'Cargo||completa_cargo', ...(fecha ? ['Fecha|d|completa_fecha'] : []))];

export const MODELOS: Record<TipoForm, Modelo> = {
  acta: { nombre: 'Acta', sigla: '', firma: 'Firma de quien la redacta', secciones: [
    ['Reunión', c({ k: 'tipo', l: 'Tipo de acta', t: ['Activación', 'Coordinación', 'Post misión', 'Otra'] }, 'Fecha|d', 'Hora de inicio|h', 'Hora de término|h', 'Lugar', 'Preside', 'Asistentes|a')],
    ['Contenido', c('Temas tratados|a', 'Acuerdos|a', 'Responsables y plazos|a', 'Observaciones|a')], completado(false)] },
  am1: { nombre: 'Hoja de datos del grupo', sigla: 'A-M-1', secciones: [
    ['Grupo', c('Cuerpo de Bomberos de||cuerpo', 'Número de personas|n|personas', 'Período operacional (días)|n|periodo', { k: 'nivel', l: 'Nivel', t: ['1 Liviano', '2 Mediano', '3 Pesado'] })],
    ['Componentes (cantidad)', c('Patrón|n', 'Salvavidas aguas torrentosas|n', 'Buzo mediano|n', 'Buzo pesado|n', 'Operador de trauma|n', 'Operador de equipos|n', 'Otros componentes')],
    ['Búsqueda técnica', c('ROV|s', 'Cámara sumergible|s', 'Kit de levantamiento hasta 3 T|s', 'Scooter VVP|s', 'Equipos bibotellas|s')],
    ['Arribo', c('Fecha estimada|d|arribo_fecha', 'Hora estimada|h|arribo_hora', 'Punto de arribo||arribo_punto')],
    ['Apoyo que se necesita', c('Gasolina (L/día)|n', 'Compresor de aire (psi)|n', 'Diésel (L/día)|n', 'Cámara hiperbárica a (m)|n', 'Espacio para la base (m²)|n', 'Otro apoyo|a')],
    ...([1, 2] as const).map((n): [string, Casilla[]] => [`Contacto ${n}`, pre(`contacto${n}`, c('Nombre', 'Celular', 'Teléfono satelital', 'Correo'))]),
    ['Base de operaciones', c('Frecuencia de radio', 'Coordenadas (WGS-84)||coordenadas')], completado()] },
  ac3: { nombre: 'Lista de chequeo del personal concurrente', sigla: 'AC-3', nomina: 'ac3', secciones: [
    ['Datos generales', c('Lugar de concurrencia||lugar', 'Cuerpo de Bomberos de||cuerpo', 'Teléfono del Cuerpo', 'Oficial a cargo del grupo||a_cargo', 'Móvil del oficial', 'Teléfono fijo', 'Contacto en el Cuerpo', 'Móvil del contacto')], completado()] },
  ac3b: { nombre: 'Registro de antecedentes del personal', sigla: 'AC-3B', nomina: 'ac3b', secciones: [['Datos generales', c('Cuerpo de Bomberos de||cuerpo')], completado()] },
  ac7: { nombre: 'Plan de traslado', sigla: 'AC-7', firma: 'Firma de quien lidera', secciones: [
    ['Objetivo y destino', c('Objetivo|a', 'Ciudad', 'Comuna', 'Región', 'Coordenadas||coordenadas')],
    ...([1, 2] as const).map((n): [string, Casilla[]] => [`Vehículo ${n}`, pre(`vehiculo${n}`, c('Uso', 'Clase', 'Capacidad', 'Combustible', 'Conductor', 'Placa', 'Fecha de salida|d', 'Hora de salida|h', 'Observación|a'))]),
    ['Seguridad', c('Condiciones mecánicas y documentación|s', 'Condiciones físicas del personal|s', 'Charla de seguridad|s', 'Botiquín|s', 'Revisión de la carga|s', 'Oficial de seguridad')],
    ['Rutas', c('Ruta principal|a', 'Tiempo por la principal', 'Ruta alterna|a', 'Tiempo por la alterna', 'Riesgos potenciales|a')],
    ['Comunicación', c('Responsable||com_responsable', 'Equipos||com_equipos', 'Contacto por vehículo', 'Períodos de reporte', 'Contacto del grupo')],
    ['Contactos', c('Falla mecánica', 'En el lugar de destino', 'Accidente', 'Médico')],
    ['Necesidades', c('Alquiler de vehículos', 'Estacionamiento', 'Peajes', 'Alimentación', 'Combustible||nec_combustible', 'Transporte adicional', 'Otras necesidades|a')],
    ['Responsable del grupo', c('Nombre||completa', 'Cargo||completa_cargo', 'Teléfono||completa_fono')]] },
  o8: { nombre: 'Reporte del lugar de trabajo', sigla: 'O-8', secciones: [
    ['Lugar', c('Comandante del incidente', 'Reporte N°', 'Coordenadas||coordenadas', 'Localización||lugar', 'Límites del lugar de trabajo|a')],
    ['Operación', c('Fecha de inicio|d', 'Grupos en operación y número de personas|a|grupos', 'Rescates con vida|n', 'Fallecidos recuperados|n', 'Desaparecidos|n', 'Contactos con vida en progreso|n', 'Asignación completada|s', 'Fecha de término|d', 'Hora de término|h')],
    ['Recursos y seguridad', c('Recursos para el retiro|a', 'Protección y seguridad|a', 'Necesidades logísticas|a')],
    ['Próximo período', c('Plan para el próximo período|a', 'Fecha estimada de finalización|d', 'Hora estimada de finalización|h', 'Formularios de extracción completos|s')], completado()] },
  o9: { nombre: 'Extracción de víctima', sigla: 'O-9', secciones: [
    ['Lugar', c('Identificación del lugar', 'Víctima N°', 'Coordenadas||coordenadas', 'Lugar', 'Grupo o Cuerpo||cuerpo', 'Fecha|d', 'Hora|h')],
    ['Ubicación de la víctima', c('Nivel del suelo', 'Altitud (m)|n', 'Superficial o en cerro (m)', 'Tiempo total de la extracción')],
    ['Estado y entrega', c({ k: 'estado', l: 'Estado', t: ['Con vida', 'Fallecida'] }, { k: 'lesiones', l: 'Lesiones', t: ['Ninguna', 'Estable', 'Crítica'] }, { k: 'entregada', l: 'Entregada a', t: ['Locales o familia', 'Ambulancia', 'Grupo médico', 'Hospital de campaña', 'Helicóptero', 'Hospital', 'Morgue', 'Otro'] }, 'Contacto de quien la recibe', 'Otra información|a')], completado()] },
  r1: { nombre: 'Desmovilización', sigla: 'R-1', firma: 'Firma del comandante del incidente', secciones: [
    ['Partida', c('Cuerpo de Bomberos de||cuerpo', 'Fecha|d', 'Hora|h', 'Punto de partida', 'Transporte', 'Número de personas|n|personas', 'Otras informaciones|a')], completado(), ['Comandante del incidente', c('Nombre||comandante')]] },
  r2: { nombre: 'Reporte resumido de la misión', sigla: 'R-2', secciones: [
    ['Grupo', c('Cuerpo de Bomberos de||cuerpo', 'Persona de contacto||completa', 'Teléfono', 'Correo')],
    ['Misión', c('Fecha de llegada|d', 'Hora de llegada|h', 'Fecha de partida|d', 'Hora de partida|h', 'Áreas asignadas|a', 'Víctimas extraídas con vida|n', 'Fallecidos recuperados|n', 'Cambios sugeridos al procedimiento|a')]] },
};
export const ORDEN = Object.keys(MODELOS) as TipoForm[];
export const titulo = (t: TipoForm) => `${MODELOS[t].sigla ? `${MODELOS[t].sigla} · ` : ''}${MODELOS[t].nombre}`;
export const casillas = (t: TipoForm) => MODELOS[t].secciones.flatMap((s) => s[1]);

/** Quienes van, en el orden de su código. */
export const nominaDe = (a: Activacion): Person[] => (roster.value?.people ?? []).filter((p) => respuesta(a, p.id)?.va);

/** Lo que ya se sabe. Solo llena casillas que el formulario tiene. */
export function inicial(t: TipoForm, a: Activacion, cuerpo: string): Record<string, string> {
  const me = session.value;
  const now = new Date();
  const o = mio.value.cargos;
  const lider = o?.titulares.find((x) => x.cargo === 'lider' && !x.suplente)?.name ?? '';
  const coords = a.pos ? `${a.pos.lat.toFixed(5)}, ${a.pos.lon.toFixed(5)}` : '';
  const known: Record<string, string> = {
    fecha: hoy(), hora: `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`, completa_fecha: hoy(),
    lugar: a.lugar, coordenadas: coords, cuerpo, personas: String(nominaDe(a).length || ''), a_cargo: lider, preside: lider, objetivo: a.nombre, nivel: '2 Mediano',
    completa: me?.id ? me.name : '', completa_cargo: me?.id ? miCargo(me)[0] ?? '' : '',
    asistentes: t === 'acta' ? nominaDe(a).map((p) => p.name).join(', ') : '',
  };
  return Object.fromEntries(casillas(t).filter((x) => known[x.k]).map((x) => [x.k, known[x.k]]));
}
