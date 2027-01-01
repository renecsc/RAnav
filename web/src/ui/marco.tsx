/** Lo común de las vistas de la ventana de gestión: por dónde se anda y cómo sale una planilla. */
import { signal } from '@preact/signals';
import { save } from '../files';
import type { TipoForm } from '../formularios';
import { Icon } from '../icons';

export type Vista =
  | { v: 'personal'; id?: string; tab?: string } | { v: 'nueva' } | { v: 'cordadas' } | { v: 'cargos'; id?: string } | { v: 'asistencia'; tab?: 'libro' } | { v: 'acto'; id: string } | { v: 'citar'; id?: string }
  | { v: 'inventario'; tab?: 'bitacoras' | 'hojas' | 'categorias' } | { v: 'articulo'; id: string } | { v: 'articulo_form'; id?: string } | { v: 'anotar'; ids: string[] } | { v: 'revisar'; id: string } | { v: 'importar' }
  | { v: 'movilizaciones' } | { v: 'activacion'; id: string } | { v: 'activar'; id?: string } | { v: 'formulario'; activacion: string; tipo: TipoForm; id: string };
export const vista = signal<Vista>({ v: 'personal' });
export const ir = (v: Vista) => () => { vista.value = v; };
export const Volver = ({ a, texto }: { a: Vista; texto: string }) => <button type="button" class="volver" onClick={ir(a)}><Icon n="volver" />{texto}</button>;

/** Planilla para Excel: separada por punto y coma, con decimales con coma. */
export function planilla(name: string, rows: (string | number | null)[][]) {
  const q = (x: string | number | null) => {
    if (typeof x === 'number') return `"${String(x).replace('.', ',')}"`;
    const s = x ?? '';
    // Un texto que empieza como fórmula no debe ejecutarse al abrirlo.
    return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
  };
  void save(`\ufeff${rows.map((r) => r.map(q).join(';')).join('\r\n')}\r\n`, 'csv', name, 'text/csv;charset=utf-8');
}
