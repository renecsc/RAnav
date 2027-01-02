/** Las activaciones en la ventana del computador, para el mando. El resto las ve igual, sin poder cambiarlas. */
import { useState } from 'preact/hooks';
import { cuando } from '../gestion';
import { Icon } from '../icons';
import { abiertas, activacion, activaciones, laFase, llevaFases, sigueFases } from '../movilizacion';
import { Formularios } from './formularios';
import { abrirEnMapa } from './grupo';
import { ActivacionForm, Anexos, CambiarFase, cuentas, Disponibilidad, Fases, Nomina } from './movilizacion';
import { ir, vista, Volver } from './marco';

const LISTA = { v: 'movilizaciones' } as const;

export function Movilizaciones() {
  const l = [...abiertas.value, ...activaciones.value.filter((a) => a.fase === 'cerrada')];
  return <section>
    <header><h1>Movilizaciones</h1>{llevaFases() && <button type="button" class="acento" onClick={ir({ v: 'activar' })}><Icon n="mas" />Nueva activación</button>}</header>
    {!l.length ? <p class="nota">Todavía no hay activaciones. Crea una cuando el Sistema Nacional de Operaciones avise, o para un simulacro.</p> : <div class="tabla"><table>
      <thead><tr><th>Incidente</th><th>Lugar</th><th>Fase</th><th>Desde</th>{sigueFases() && <th>Personas</th>}</tr></thead>
      <tbody>{l.map((a) => <tr key={a.id} onClick={ir({ v: 'activacion', id: a.id })}>
        <td><button type="button" class="enlace-fila">{a.nombre}</button></td><td>{a.lugar || '—'}</td><td class={a.fase === 'cerrada' ? '' : 'en-curso'}>{laFase(a.fase).nombre}</td><td class="junto">{cuando(a.fases[a.fases.length - 1]?.at ?? a.creada)}</td>{sigueFases() && <td>{cuentas(a)}</td>}
      </tr>)}</tbody>
    </table></div>}
  </section>;
}

export function DetalleActivacion({ id, alerta }: { id: string; alerta?: (persona: string) => string }) {
  const a = activacion(id);
  const [change, setChange] = useState(false);
  if (!a) return <section><Volver a={LISTA} texto="Movilizaciones" /><p class="nota">Esta activación ya no está disponible.</p></section>;
  return <section>
    <Volver a={LISTA} texto="Movilizaciones" />
    <header><div><h1>{a.nombre}</h1><p class="estado"><b>{laFase(a.fase).nombre}</b>{a.lugar ? ` · ${a.lugar}` : ''}{a.pos ? ` · ${a.pos.lat.toFixed(5)}, ${a.pos.lon.toFixed(5)}` : ''}</p></div>
      {llevaFases() && <div class="botones">{!change && <button type="button" class="acento" onClick={() => setChange(true)}>Cambiar fase</button>}<button type="button" onClick={ir({ v: 'activar', id })}>Editar datos</button></div>}</header>
    {change && <div class="tarjeta angosto"><h2>Cambiar fase</h2><CambiarFase a={a} listo={() => setChange(false)} /><button type="button" onClick={() => setChange(false)}>Cancelar</button></div>}
    <div class="partido activacion">
      <div class="contenido">
        {a.detalle && <><h3>Antecedentes</h3><p class="texto-libre">{a.detalle}</p></>}
        <h3>Fases</h3><Fases a={a} />
        {a.operacion && <button type="button" onClick={() => void abrirEnMapa(a)}>Abrir la operación en el mapa</button>}
        <Anexos a={a} />
        <Disponibilidad a={a} />
      </div>
      <div class="contenido"><Nomina a={a} alerta={alerta} /></div>
    </div>
    <Formularios a={a} />
  </section>;
}

export const Activar = ({ id }: { id?: string }) => <section class="angosto"><Volver a={id ? { v: 'activacion', id } : LISTA} texto={id ? 'Activación' : 'Movilizaciones'} /><h1>{id ? 'Editar activación' : 'Nueva activación'}</h1>
  <ActivacionForm key={id ?? ''} id={id} listo={(x) => { vista.value = { v: 'activacion', id: x }; }} /></section>;
