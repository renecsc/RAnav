/** El material en el teléfono: lo que cada persona tiene a cargo y, solo para el mando, el inventario y sus bitácoras. */
import { useEffect } from 'preact/hooks';
import { refrescar } from '../gestion';
import { alerta, anota, articulo, articulos } from '../material';
import { panel, type Panel } from '../state';
import { Row, Sheet } from './forms';
import { Bitacora, busca, DatosArticulo, elegidos, Elegir, Filtros, hallados, MiHoja, RevisionForm, UsoForm } from './material';

const go = (p: Panel) => () => { panel.value = p; };
const PROFILE = { t: 'profile' } as const;
const STOCK = { t: 'stock' } as const;

export const Gear = () => <Sheet title="Mi material a cargo" back={PROFILE} tall><MiHoja /></Sheet>;

export function Stock() {
  useEffect(() => { refrescar().catch(() => {}); }, []);
  const l = hallados();
  const pick = elegidos.value;
  return <Sheet title="Inventario y bitácoras" back={PROFILE} tall>
    {!articulos.value.length ? <p class="nota">Todavía no hay artículos en el inventario.</p> : <div class="filtros"><Filtros /></div>}
    <Elegir usar={(ids) => { panel.value = { t: 'use', ids }; }} />
    {articulos.value.length > 0 && !l.length && <p class="nota">{busca.value.ver === 'atender' && !busca.value.q ? 'No hay nada por atender.' : 'Ningún artículo coincide con esa búsqueda.'}</p>}
    {pick ? <ul class="elegir">{l.filter(anota).map((a) => <li key={a.id}><label><input type="checkbox" checked={pick.includes(a.id)} onChange={(e) => { elegidos.value = e.currentTarget.checked ? [...pick, a.id] : pick.filter((x) => x !== a.id); }} /><span><b>{a.nombre}</b><small>{a.codigo}{alerta(a) ? ` · ${alerta(a)}` : ''}</small></span></label></li>)}</ul>
      : <div>{l.map((a) => <Row key={a.id} icon="caja" title={a.nombre} sub={alerta(a) || [a.codigo, a.cantidad === null ? '' : `${a.cantidad} ${a.cantidad === 1 ? 'unidad' : 'unidades'}`, a.ubicacion].filter(Boolean).join(' · ')} warn={!!alerta(a)} onClick={go({ t: 'item', id: a.id })} />)}</div>}
  </Sheet>;
}

export function Item({ id }: { id: string }) {
  const a = articulo(id);
  if (!a) return <Sheet title="Artículo" back={STOCK}><p class="nota">Este artículo ya no está en el inventario.</p></Sheet>;
  return <Sheet title={a.nombre} back={STOCK} tall>
    <p class="estado mono">{a.codigo}</p>
    {anota(a) && <div class="botones"><button type="button" class="acento" onClick={go({ t: 'use', ids: [id] })}>Anotar uso</button><button type="button" onClick={go({ t: 'check', id })}>Registrar revisión</button></div>}
    <DatosArticulo a={a} abrir={(x) => { panel.value = { t: 'item', id: x }; }} />
    <Bitacora a={a} />
  </Sheet>;
}

export function Use({ ids }: { ids: string[] }) {
  const back: Panel = ids.length === 1 ? { t: 'item', id: ids[0] } : STOCK;
  return <Sheet title="Anotar uso" back={back} tall><UsoForm ids={ids} listo={() => { elegidos.value = null; panel.value = back; }} /></Sheet>;
}
export const Check = ({ id }: { id: string }) => <Sheet title="Registrar revisión" back={{ t: 'item', id }} tall><RevisionForm id={id} listo={go({ t: 'item', id })} /></Sheet>;
