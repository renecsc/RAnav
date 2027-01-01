/** Artículos, bitácoras y hojas de cargo: lo mismo en el teléfono y en la ventana de gestión. */
import { signal } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { can, session } from '../equipo';
import { cola, cuando, fecha, hoy, mio, nombreDe, refrescar, vence } from '../gestion';
import { Icon } from '../icons';
import {
  alerta, anota, anotar, articulo, articulos, categoria, categorias, contenido, enMeses, ESPECIES, ESTADOS, miHoja, plano, recibir, REVISIONES, USOS,
  type Articulo, type Entrada, type Especie, type Estado, type Hoja, type Unidad,
} from '../material';
import { toast } from '../state';
import { req, send } from '../sync';
import { Choice, Facts, Field, Num, Select, Toggle } from './forms';
import { Area, In, sinSenal } from './gestion';

const nf = (n: number, d = 1) => n.toLocaleString('es-CL', { maximumFractionDigits: d });
export const horas = (h: number) => `${nf(h)} h`;
export const kilos = (k: number | null) => (k === null ? '' : `${nf(k, 2)} kg`);
export const Estado_ = ({ e }: { e: Estado }) => <b class={`marca ${{ servicio: 'presente', revision: 'ausente', baja: '' }[e]}`}>{nombreDe(ESTADOS, e)}</b>;

// ---------- Búsqueda ----------

/** Se conserva al entrar a un artículo y volver. */
export const busca = signal({ q: '', cat: '', ver: 'uso' });
const VER: [string, string][] = [['uso', 'En uso'], ['atender', 'Por atender'], ['baja', 'De baja']];

export function hallados(): Articulo[] {
  const { q, cat, ver } = busca.value;
  const words = plano(q).split(/\s+/).filter(Boolean);
  return articulos.value.filter((a) => (ver === 'baja' ? a.estado === 'baja' : a.estado !== 'baja' && (ver === 'uso' || alerta(a))) && (!cat || a.categoria === cat)
    && words.every((w) => plano(`${a.codigo} ${a.nombre} ${a.accesorios} ${a.ubicacion} ${(a.revision?.unidades ?? []).map((u) => `${u.marca} ${u.modelo} ${u.serie}`).join(' ')}`).includes(w)));
}

export function Filtros() {
  const set = (x: Partial<typeof busca.value>) => { busca.value = { ...busca.value, ...x }; };
  const used = categorias.value.filter((c) => articulos.value.some((a) => a.categoria === c.id));
  return <>
    <Field label="Buscar"><input type="search" value={busca.value.q} placeholder="Nombre, número, serie o lugar" onInput={(e) => set({ q: e.currentTarget.value })} /></Field>
    {used.length > 1 && <Select label="Categoría" value={busca.value.cat} options={[['', 'Todas'], ...used.map((c) => [c.id, c.nombre] as const)]} onChange={(cat) => set({ cat })} />}
    <Select label="Mostrar" value={busca.value.ver} options={VER} onChange={(ver) => set({ ver })} />
  </>;
}

/** Varios artículos para anotarles el mismo uso, como al terminar un entrenamiento. Nulo cuando no se está eligiendo. */
export const elegidos = signal<string[] | null>(null);
export function Elegir({ usar }: { usar: (ids: string[]) => void }) {
  const l = elegidos.value;
  useEffect(() => () => { elegidos.value = null; }, []);
  if (!l) return articulos.value.filter(anota).length > 1 ? <button type="button" onClick={() => { elegidos.value = []; }}>Anotar uso de varios</button> : null;
  return <div class="tarjeta"><p>Marca los artículos que se usaron juntos.</p>
    <div class="botones"><button type="button" class="acento" disabled={!l.length} onClick={() => usar(l)}>{l.length ? `Anotar uso de ${l.length}` : 'Anotar uso'}</button><button type="button" onClick={() => { elegidos.value = null; }}>Cancelar</button></div></div>;
}

// ---------- Artículo ----------

export function DatosArticulo({ a, abrir }: { a: Articulo; abrir: (id: string) => void }) {
  const box = contenido(a);
  const warn = alerta(a);
  return <>
    {warn && <p class="error">{warn}</p>}
    <Facts rows={([
      ['Estado', <Estado_ e={a.estado} />], ['Próximo control', vence(a.proximo)?.texto ?? 'Sin fecha'], ['Cantidad', a.cantidad ?? 'Sin contar'], ['Accesorios', a.accesorios],
      ['Ubicación', a.ubicacion || 'Sin registrar'], ['Peso', a.peso === null ? '' : `${kilos(a.peso)} cada uno`], ['Categoría', categoria(a.categoria)], ['Uso anotado', a.usos ? `${a.usos} ${a.usos === 1 ? 'vez' : 'veces'}, ${horas(a.horas)}` : 'Ninguno'], ['Notas', a.notas],
    ] as [string, ComponentChildren][]).filter((x) => x[1] !== '')} />
    {box.length > 0 && <section><h3>Contiene {box.length} artículo{box.length === 1 ? '' : 's'}</h3>
      <ul class="historial">{box.map((x) => <li key={x.id}><p><button type="button" class="enlace-fila" onClick={() => abrir(x.id)}>{x.nombre}</button><small>{x.codigo}{x.cantidad === null ? '' : ` · ${x.cantidad}`}</small></p><Estado_ e={x.estado} /></li>)}</ul></section>}
    {!!a.revision?.unidades.some((u) => u.marca || u.modelo || u.serie) && <section><h3>Unidades</h3>
      <ul class="historial">{a.revision.unidades.map((u) => <li key={u.n}><p><b>{u.n}. {[u.marca, u.modelo].filter(Boolean).join(' ') || 'Sin marca'}</b><small>{[u.serie && `N° de serie ${u.serie}`, u.detalle].filter(Boolean).join(' · ')}</small></p><b class={`marca ${u.bueno ? 'presente' : 'ausente'}`}>{u.bueno ? 'Bueno' : 'Malo'}</b></li>)}</ul></section>}
  </>;
}

export const motivoEntrada = (e: Entrada) => (e.tipo === 'uso' ? `Uso: ${nombreDe(USOS, e.motivo).toLowerCase()}${e.horas ? `, ${horas(e.horas)}` : ''}` : `Revisión: ${nombreDe(REVISIONES, e.motivo).toLowerCase()}`);
export function resultado(e: Entrada): string {
  if (e.tipo === 'uso') return e.incidente ? 'Con incidente' : 'Sin incidentes';
  const bad = e.unidades.filter((u) => !u.bueno).length;
  return `${bad ? `${bad} de ${e.unidades.length} en mal estado` : e.unidades.length === 1 ? 'En buen estado' : `${e.unidades.length} en buen estado`}; quedó ${nombreDe(ESTADOS, e.queda).toLowerCase()}`;
}

/** Una anotación no se cambia: se anula con su motivo, y queda a la vista. */
export function Anotacion({ e, titulo }: { e: Entrada; titulo?: ComponentChildren }) {
  const [why, setWhy] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const me = session.value?.id;
  const keeper = can('inventario').write === 'todo';
  const sent = !cola.value.entradas.some((x) => x.id === e.id);
  const act = async (what: string, body: unknown) => {
    setErr('');
    try { await send(`/api/gestion/bitacora/${e.id}/${what}`, body); await refrescar(); setWhy(null); } catch (x) { setErr(sinSenal(x)); }
  };
  const bad = e.unidades.filter((u) => !u.bueno);
  return <li class={e.anulada ? 'anulada' : ''}>
    <p>{titulo}<b>{motivoEntrada(e)}</b><small>{fecha(e.fecha)} · {e.por}</small></p>
    <p class={e.incidente || bad.length ? 'mal' : ''}>{resultado(e)}</p>
    {bad.length > 0 && <small>{bad.map((u) => `Unidad ${u.n}${u.serie ? ` (serie ${u.serie})` : ''}${u.detalle ? `, ${u.detalle}` : ''}`).join('; ')}</small>}
    {e.detalle && <p class="detalle">{e.detalle}</p>}
    {!sent && <small>Guardada aquí: se enviará cuando haya señal.</small>}
    {e.visto && <small>Visto bueno de {e.visto}</small>}
    {e.anulada && <small>Anulada por {e.anulada}</small>}
    {!e.anulada && sent && why === null && (keeper || e.por_id === me) && <div class="botones">
      {e.tipo === 'revision' && keeper && me && !e.visto && e.por_id !== me && <button type="button" onClick={() => void act('visto', {})}><Icon n="listo" />Dar visto bueno</button>}
      <button type="button" onClick={() => setWhy('')}>Anular</button>
    </div>}
    {why !== null && <form class="tarjeta" onSubmit={(x) => { x.preventDefault(); void act('anular', { motivo: why }); }}>
      <In label="Por qué se anula" max={200} value={why} onInput={setWhy} />
      <div class="botones"><button class="acento" disabled={!why.trim()}>Anular anotación</button><button type="button" onClick={() => setWhy(null)}>Cancelar</button></div>
    </form>}
    {err && <p class="error" role="alert">{err}</p>}
  </li>;
}

/** Las últimas anotaciones salen del teléfono; las demás se piden. */
export function Bitacora({ a }: { a: Articulo }) {
  const [all, setAll] = useState<Entrada[] | null>(null);
  const [err, setErr] = useState('');
  const load = () => { req(`/api/gestion/articulos/${a.id}/bitacora`).then((r) => r.json()).then((l) => { setAll(l); setErr(''); }).catch((e) => setErr(sinSenal(e))); };
  useEffect(() => { if (all) load(); }, [mio.value.rev]);
  const l = all ? [...a.ultimas.filter((e) => !all.some((x) => x.id === e.id)), ...all] : a.ultimas;
  return <section><h3>Bitácora</h3>
    {!l.length && <p class="nota">Todavía no hay anotaciones.</p>}
    <ul class="bitacora">{l.map((e) => <Anotacion key={e.id} e={e} />)}</ul>
    {!all && a.ultimas.length >= 5 && <button type="button" onClick={load}>Ver toda la bitácora</button>}
    {err && <p class="error" role="alert">{err}</p>}
  </section>;
}

// ---------- Anotar ----------

export function UsoForm({ ids, listo }: { ids: string[]; listo: () => void }) {
  const l = ids.map(articulo).filter((a): a is Articulo => !!a && anota(a));
  const [v, setV] = useState({ motivo: 'entrenamiento', fecha: hoy(), horas: 2, incidente: false, detalle: '' });
  const set = (x: Partial<typeof v>) => setV((o) => ({ ...o, ...x }));
  const out = l.filter((a) => a.estado !== 'servicio');
  if (!l.length) return <p class="nota">Este artículo ya no está en el inventario.</p>;
  return <>
    <p>{l.length === 1 ? <><b>{l[0].codigo}</b> · {l[0].nombre}</> : <><b>{l.length} artículos:</b> {l.map((a) => a.nombre).join(', ')}</>}</p>
    {out.length > 0 && <p class="error">{out.length === 1 ? `${out[0].codigo} no está en servicio.` : `${out.map((a) => a.codigo).join(', ')} no están en servicio.`} Hay que revisarlo antes de volver a usarlo.</p>}
    <Choice label="Para qué se usó" value={v.motivo} options={USOS} onChange={(motivo) => set({ motivo })} />
    <div class="dos">
      <In label="Fecha" type="date" value={v.fecha} onInput={(x) => set({ fecha: x })} />
      <Num label="Tiempo de uso" unit="horas" step={0.5} max={10_000} value={v.horas} onChange={(h) => set({ horas: h })} />
    </div>
    {l.length === 1 ? <Toggle label="Hubo un incidente" hint="Caída, golpe, roce en un filo o sobrecarga. Queda en revisión hasta que alguien lo revise" value={v.incidente} onChange={(incidente) => set({ incidente })} />
      : <p class="nota">Si alguno tuvo un incidente, anótalo aparte desde ese artículo.</p>}
    <Area label={v.incidente ? 'Qué pasó y a cuál unidad' : 'Detalle'} value={v.detalle} onInput={(detalle) => set({ detalle })} />
    <button type="button" class="principal" disabled={!v.fecha || (v.incidente && !v.detalle.trim())} onClick={() => { anotar(l.map((a) => ({ ...v, articulo: a.id, tipo: 'uso' }))); toast(l.length === 1 ? 'Uso anotado' : `Uso anotado en ${l.length} artículos`); listo(); }}>Anotar uso</button>
  </>;
}

type Borrador = { motivo: string; fecha: string; proximo: string; queda: Estado | ''; detalle: string; unidades: (Omit<Unidad, 'bueno'> & { bueno: boolean | null })[] };
/** Una revisión a medias no se pierde al volver atrás. */
const borradores = new Map<string, Borrador>();
const MAX = 200;

export function RevisionForm({ id, listo }: { id: string; listo: () => void }) {
  const a = articulo(id);
  const unit = (n: number): Borrador['unidades'][number] => ({ n, marca: '', modelo: '', serie: '', detalle: '', bueno: null });
  const [v, setV] = useState<Borrador>(() => {
    const last = a?.revision?.unidades ?? [];
    const n = Math.min(MAX, Math.max(1, a?.cantidad ?? last.length));
    return borradores.get(id) ?? { motivo: 'trimestral', fecha: hoy(), proximo: enMeses(hoy(), 3), queda: '', detalle: '', unidades: Array.from({ length: n }, (_, i) => (last[i] ? { ...last[i], n: i + 1, detalle: '', bueno: null } : unit(i + 1))) };
  });
  const [open, setOpen] = useState<number | null>(null);
  const set = (x: Partial<Borrador>) => setV((o) => { const n = { ...o, ...x }; borradores.set(id, n); return n; });
  const put = (n: number, x: Partial<Borrador['unidades'][number]>) => set({ unidades: v.unidades.map((u) => (u.n === n ? { ...u, ...x } : u)) });
  if (!a) return <p class="nota">Este artículo ya no está en el inventario.</p>;
  const left = v.unidades.filter((u) => u.bueno === null).length;
  const bad = v.unidades.some((u) => u.bueno === false);
  const queda: Estado = v.queda || (v.motivo === 'baja' ? 'baja' : bad ? 'revision' : 'servicio');
  const first = v.unidades[0];
  return <>
    <p><b>{a.codigo}</b> · {a.nombre}</p>
    <Choice label="Motivo de la revisión" value={v.motivo} options={REVISIONES} onChange={(motivo) => set({ motivo })} />
    <div class="dos">
      <In label="Fecha de la revisión" type="date" value={v.fecha} onInput={(x) => set({ fecha: x })} />
      <In label="Próximo control" type="date" value={v.proximo} onInput={(proximo) => set({ proximo })} />
    </div>
    <h3>Inspección visual</h3>
    {left > 1 && <button type="button" onClick={() => set({ unidades: v.unidades.map((u) => ({ ...u, bueno: u.bueno ?? true })) })}>Marcar las {left} restantes como buenas</button>}
    <ol class="lista-asistencia unidades">{v.unidades.map((u) => <li key={u.n}>
      <p><b>{u.n}. {[u.marca, u.modelo].filter(Boolean).join(' ') || 'Sin marca'}</b><small>{u.serie ? `N° de serie ${u.serie}` : 'Sin número de serie'}</small></p>
      <div class="marcas dos-marcas" role="group" aria-label={`Unidad ${u.n}`}>
        <button type="button" class="presente" aria-pressed={u.bueno === true} onClick={() => put(u.n, { bueno: true })}>Bueno</button>
        <button type="button" class="ausente" aria-pressed={u.bueno === false} onClick={() => put(u.n, { bueno: false })}>Malo</button>
        <button type="button" aria-expanded={open === u.n} onClick={() => setOpen(open === u.n ? null : u.n)}>Datos</button>
      </div>
      {open === u.n && <div class="dos">
        <In label="Marca" max={60} value={u.marca} onInput={(marca) => put(u.n, { marca })} />
        <In label="Modelo" max={60} value={u.modelo} onInput={(modelo) => put(u.n, { modelo })} />
        <In label="N° de serie" max={60} value={u.serie} onInput={(serie) => put(u.n, { serie })} />
      </div>}
      {(u.bueno === false || open === u.n) && <In label="Qué se observó" value={u.detalle} onInput={(detalle) => put(u.n, { detalle })} />}
    </li>)}</ol>
    <div class="botones">
      {(first.marca || first.modelo) && v.unidades.some((u) => !u.marca && !u.modelo) && <button type="button" onClick={() => set({ unidades: v.unidades.map((u) => (u.marca || u.modelo ? u : { ...u, marca: first.marca, modelo: first.modelo })) })}>Usar la marca y el modelo de la 1 en las que faltan</button>}
      {v.unidades.length < MAX && <button type="button" onClick={() => set({ unidades: [...v.unidades, unit(v.unidades.length + 1)] })}><Icon n="mas" />Agregar unidad</button>}
      {v.unidades.length > 1 && <button type="button" onClick={() => set({ unidades: v.unidades.slice(0, -1) })}>Quitar la última</button>}
    </div>
    <Choice label="El artículo queda" value={queda} options={ESTADOS} onChange={(x) => set({ queda: x })} />
    <Area label="Observaciones" value={v.detalle} onInput={(detalle) => set({ detalle })} />
    {left > 0 && <p class="nota">Falta marcar {left} unidad{left === 1 ? '' : 'es'}.</p>}
    <button type="button" class="principal" disabled={left > 0 || !v.fecha} onClick={() => { anotar([{ articulo: id, tipo: 'revision', motivo: v.motivo, fecha: v.fecha, proximo: v.proximo, detalle: v.detalle, queda, unidades: v.unidades as Unidad[] }]); borradores.delete(id); toast('Revisión guardada'); listo(); }}>Guardar revisión</button>
  </>;
}

// ---------- Hoja de cargo ----------

const grupos = (items: Especie[]) => [...new Set(items.map((i) => i.grupo))].map((g) => [g, items.filter((i) => i.grupo === g)] as const);

export function VerHoja({ h, vieja, mia }: { h: Hoja; vieja?: boolean; mia?: boolean }) {
  const has = h.items.filter((i) => i.tiene);
  return <>
    {!has.length && <p class="nota">{mia ? 'No tienes material a cargo.' : 'No tiene material a cargo.'}</p>}
    {grupos(has).map(([g, l]) => <section key={g}><h3>{g || 'Otros'}</h3>
      <ul class="historial">{l.map((i, n) => <li key={n}><p><b>{i.especie}</b>{(i.codigo || i.obs) && <small>{[i.codigo, i.obs].filter(Boolean).join(' · ')}</small>}</p><small>{i.talla && `Talla ${i.talla}`}</small></li>)}</ul></section>)}
    {h.nota && <p>{h.nota}</p>}
    <p class="nota">Entregó {h.por}, {cuando(h.at)}. {h.recibida ? `Recibido conforme: ${cuando(h.recibida)}.` : vieja ? 'No se alcanzó a confirmar.' : mia ? '' : 'Falta que la persona confirme que lo recibió.'}</p>
  </>;
}

/** «Recibí conforme» en el teléfono de quien recibe. */
export function MiHoja() {
  const h = miHoja.value;
  if (!h) return <p class="nota">Todavía no tienes una hoja de cargo. La crea el mando cuando te entrega material.</p>;
  return <>
    {!h.recibida && <section class="citacion"><h3>Revisa tu material</h3>
      <p>Al confirmar declaras que recibiste lo que aparece abajo, que lo cuidarás y que lo devolverás cuando te lo pidan o dejes el grupo. Si lo pierdes o se daña por mal uso, respondes por su reparación o reposición.</p>
      <button type="button" class="acento" onClick={() => { recibir(h); toast('Confirmado'); }}>Confirmar que lo recibí</button>
      <p class="nota">Si algo no corresponde, no confirmes y avisa al mando.</p></section>}
    <VerHoja h={h} mia />
  </>;
}

/** Entregar o recibir de vuelta: siempre crea una versión nueva. */
export function HojaForm({ persona, actual, listo, cancelar }: { persona: string; actual?: Hoja; listo: () => void; cancelar: () => void }) {
  const [items, setItems] = useState<Especie[]>(() => {
    const now = actual?.items ?? [];
    const base = ESPECIES.flatMap(([grupo, l]) => l.map((especie): Especie => now.find((i) => i.especie === especie) ?? { grupo, especie, tiene: false, talla: '', codigo: '', obs: '' }));
    return [...base, ...now.filter((i) => !base.some((b) => b.especie === i.especie))];
  });
  const [nota, setNota] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const put = (i: Especie, x: Partial<Especie>) => setItems((l) => l.map((y) => (y === i ? { ...y, ...x } : y)));
  return <form onSubmit={async (e) => {
    e.preventDefault(); setBusy(true); setErr('');
    try { await send(`/api/gestion/personas/${persona}/hojas`, { items, nota, base: actual?.version ?? 0 }); await refrescar(); toast('Hoja de cargo guardada'); listo(); } catch (x) { setErr(sinSenal(x)); }
    setBusy(false);
  }} class="contenido">
    <p class="nota">Marca lo que queda a cargo de la persona y desmarca lo que devuelve. Le llegará a su teléfono para que confirme.</p>
    <datalist id="codigos">{articulos.value.map((a) => <option key={a.id} value={a.codigo}>{a.nombre}</option>)}</datalist>
    <div class="tabla"><table class="especies"><thead><tr><th>Especie</th><th>Talla</th><th>Código</th><th>Observaciones</th></tr></thead>
      {grupos(items).map(([g, l]) => <tbody key={g}><tr class="grupo"><th colSpan={4} scope="colgroup">{g}</th></tr>{l.map((i) => { const fixed = ESPECIES.some((x) => x[1].includes(i.especie)); return <tr key={items.indexOf(i)}>
        <td>{fixed ? <label class="tilde"><input type="checkbox" checked={i.tiene} onChange={(e) => put(i, { tiene: e.currentTarget.checked })} />{i.especie}</label>
          : <span class="tilde"><input type="checkbox" aria-label={`Tiene ${i.especie || 'la especie nueva'}`} checked={i.tiene} onChange={(e) => put(i, { tiene: e.currentTarget.checked })} /><input aria-label="Especie" maxLength={80} value={i.especie} onInput={(e) => put(i, { especie: e.currentTarget.value })} /></span>}</td>
        {(['talla', 'codigo', 'obs'] as const).map((k) => <td key={k}><input aria-label={`${{ talla: 'Talla', codigo: 'Código', obs: 'Observaciones' }[k]} de ${i.especie}`} list={k === 'codigo' ? 'codigos' : undefined} maxLength={k === 'obs' ? 200 : 30} disabled={!i.tiene} value={i[k]} onInput={(e) => put(i, { [k]: e.currentTarget.value })} /></td>)}
      </tr>; })}</tbody>)}
    </table></div>
    <button type="button" onClick={() => setItems([...items, { grupo: 'Otros', especie: '', tiene: true, talla: '', codigo: '', obs: '' }])}><Icon n="mas" />Agregar otra especie</button>
    <Area label="Nota" value={nota} onInput={setNota} />
    {err && <p class="error" role="alert">{err}</p>}
    <div class="botones"><button class="acento" disabled={busy}>{busy ? 'Guardando…' : 'Guardar hoja de cargo'}</button><button type="button" onClick={cancelar}>Cancelar</button></div>
  </form>;
}
