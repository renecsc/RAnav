/** Inventario, bitácoras y hojas de cargo. Lo anotado sin señal se ve de inmediato y espera en la cola de `gestion`. */
import { computed } from '@preact/signals';
import { session } from './equipo';
import { cola, encolar, hoy, mio, vence } from './gestion';

export type Estado = 'servicio' | 'revision' | 'baja';
export interface Categoria { id: string; nombre: string; encargado: string | null }
export interface Unidad { n: number; marca: string; modelo: string; serie: string; bueno: boolean; detalle: string }
export interface Entrada {
  id: string; articulo: string; tipo: 'uso' | 'revision'; fecha: string; at: number; motivo: string; horas: number; incidente: boolean; detalle: string; proximo: string; queda: Estado | ''; unidades: Unidad[];
  por: string; por_id: string; anulada: string; visto: string; visto_at: number | null;
}
export interface Articulo {
  id: string; codigo: string; nombre: string; categoria: string; accesorios: string; cantidad: number | null; peso: number | null; ubicacion: string; notas: string; estado: Estado; proximo: string;
  usos: number; horas: number; ultimas: Entrada[]; revision: Entrada | null;
}
export interface Especie { grupo: string; especie: string; tiene: boolean; talla: string; codigo: string; obs: string }
export interface Hoja { id: string; persona: string; version: number; items: Especie[]; nota: string; at: number; por: string; recibida: number | null }
export interface Material { categorias: Categoria[]; articulos: Articulo[]; anota: string[]; hoja: Hoja | null }

export const ESTADOS: [Estado, string][] = [['servicio', 'En servicio'], ['revision', 'En revisión'], ['baja', 'De baja']];
export const USOS: [string, string][] = [['entrenamiento', 'Entrenamiento'], ['academia', 'Academia'], ['emergencia', 'Emergencia'], ['servicio', 'Servicio'], ['otro', 'Otro']];
/** Los motivos del formulario «Bitácora revisión materiales». */
export const REVISIONES: [string, string][] = [['trimestral', 'Trimestral'], ['movilizacion', 'Movilización'], ['detalle', 'Detalle'], ['alta', 'Alta'], ['baja', 'Baja'], ['otro', 'Otro']];
/** Las especies del formulario «Hoja de cargo». */
export const ESPECIES: [string, string[]][] = [
  ['Uniforme de trabajo', ['Polera alta visibilidad', 'Polar alta visibilidad', 'Pantalón liviano', 'Quepi o pescador', 'Chaqueta térmica', 'Pantalón térmico']],
  ['Equipamiento', ['Casco de altura', 'Antiparras de seguridad', 'Bandana', 'Cubrepantalón', 'Guantes térmicos', 'Polainas', 'Mochila 50 litros', 'Mochila 20 litros', 'Esterilla', 'Saco de dormir', 'Bolsa seca', 'Gorro térmico']],
  ['Fungible', ['Manta térmica']],
];

export const categorias = computed(() => mio.value.material?.categorias ?? []);
export const categoria = (id: string) => categorias.value.find((c) => c.id === id)?.nombre ?? '';

/** Los del servidor con lo anotado aquí encima. */
export const articulos = computed<Articulo[]>(() => {
  const mine = [...cola.value.entradas].sort((a, b) => a.at - b.at);
  return (mio.value.material?.articulos ?? []).map((a) => {
    const l = mine.filter((e) => e.articulo === a.id && !a.ultimas.some((u) => u.id === e.id));
    if (!l.length) return a;
    const uses = l.filter((e) => e.tipo === 'uso');
    const check = l.filter((e) => e.tipo === 'revision').at(-1);
    return {
      ...a, estado: (l.filter((e) => e.queda).at(-1)?.queda || a.estado) as Estado, proximo: check ? check.proximo : a.proximo, revision: check ?? a.revision,
      usos: a.usos + uses.length, horas: uses.reduce((n, e) => n + e.horas, a.horas), ultimas: [...l.reverse(), ...a.ultimas],
    };
  });
});
export const articulo = (id: string) => articulos.value.find((a) => a.id === id);
export const anota = (a: Articulo) => !!mio.value.material?.anota.includes(a.categoria);
/** Lo que va dentro: los artículos cuya ubicación es el código de este. */
export const contenido = (a: Articulo) => articulos.value.filter((x) => x.ubicacion.toLowerCase() === a.codigo.toLowerCase() && x.id !== a.id);
/** Qué hay que atender de un artículo, si algo. */
export function alerta(a: Articulo): string {
  if (a.estado === 'baja') return '';
  if (a.estado === 'revision') return 'En revisión: no usar';
  const v = vence(a.proximo);
  return v?.mal ? (v.texto.startsWith('Venció') ? `Control vencido: ${v.texto.slice(0, 1).toLowerCase()}${v.texto.slice(1)}` : v.texto.replace('Vence', 'Control')) : '';
}

export const plano = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
/** Un número de inventario, como lo escriba cada quien. Igual que en el servidor. */
export const clave = (s: string) => plano(s).replace(/[^\p{L}\p{N}]/gu, '');

export type Nueva = Pick<Entrada, 'articulo' | 'tipo' | 'fecha' | 'motivo'> & Partial<Entrada>;
export function anotar(l: Nueva[]) {
  const m = session.value!;
  const now = Date.now();
  encolar({ entradas: l.map((e, i) => ({
    horas: 0, incidente: false, detalle: '', proximo: '', unidades: [], ...e, queda: e.tipo === 'uso' ? (e.incidente ? 'revision' : '') : e.queda ?? 'servicio',
    id: crypto.randomUUID(), at: now + i, por: `${m.code} ${m.name}`.trim(), por_id: m.id ?? '', anulada: '', visto: '', visto_at: null,
  })) });
}

/** La hoja propia, con lo que se confirmó aquí y todavía no llega. */
export const miHoja = computed<Hoja | null>(() => {
  const h = mio.value.material?.hoja;
  const r = h && !h.recibida && cola.value.recibidas.find((x) => x.hoja === h.id);
  return h ? (r ? { ...h, recibida: r.at } : h) : null;
});
export const recibir = (h: Hoja) => encolar({ recibidas: [{ hoja: h.id, at: Date.now() }] });

/** Una fecha con meses de más, sin saltarse el mes cuando el día no existe. */
export function enMeses(s: string, n: number): string {
  const [y, m, d] = (s || hoy()).split('-').map(Number);
  const last = new Date(y, m - 1 + n + 1, 0);
  const p = (x: number) => String(x).padStart(2, '0');
  return `${last.getFullYear()}-${p(last.getMonth() + 1)}-${p(Math.min(d, last.getDate()))}`;
}
