/** Hojas para imprimir o guardar como PDF desde la ventana de gestión. En pantalla no se ven. */
import { signal } from '@preact/signals';
import type { ComponentChildren } from 'preact';

const hoja = signal<{ nombre: string; node: ComponentChildren } | null>(null);
export const Impresa = () => (hoja.value ? <div class="impresa">{hoja.value.node}</div> : null);
/** Lo impreso puede tener datos de personas: no queda para quien ingrese después. */
export const olvidarHoja = () => { hoja.value = null; };

export function imprimir(nombre: string, node: ComponentChildren) {
  hoja.value = { nombre, node };
  // El navegador propone el título como nombre del PDF.
  const was = document.title;
  addEventListener('afterprint', () => { document.title = was; }, { once: true });
  requestAnimationFrame(() => setTimeout(() => { document.title = nombre; window.print(); }, 50));
}

export const Membrete = ({ titulo, sigla, cuerpo, children }: { titulo: string; sigla?: string; cuerpo?: string; children?: ComponentChildren }) => <header>
  <div><small>{cuerpo ? `${/^cuerpo/i.test(cuerpo) ? '' : 'Cuerpo de Bomberos de '}${cuerpo} · ` : ''}Grupo de Búsqueda y Rescate en Áreas Agrestes</small><h1>{titulo}</h1>{children}</div>{sigla && <b>{sigla}</b>}
</header>;
export const Datos = ({ rows }: { rows: [string, string][] }) => <dl>{rows.map(([l, v]) => <div key={l}><dt>{l}</dt><dd>{v || '\u00a0'}</dd></div>)}</dl>;
export const Firma = ({ children }: { children: ComponentChildren }) => <p class="firma">{children}</p>;
