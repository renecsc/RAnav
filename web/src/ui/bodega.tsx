/** Inventario, bitácoras y hojas de cargo en la ventana de gestión. */
import { useEffect, useState } from 'preact/hooks';
import { can, roster, session, type Person } from '../equipo';
import { cuando, mio, nombreDe, refrescar } from '../gestion';
import { Icon } from '../icons';
import {
  alerta, anota, articulo, articulos, categoria, categorias, clave, ESTADOS, REVISIONES, USOS,
  type Articulo, type Categoria, type Entrada, type Estado, type Hoja,
} from '../material';
import { toast } from '../state';
import { req, send } from '../sync';
import { Choice, Delete, Select } from './forms';
import { Area, In, sinSenal } from './gestion';
import { ir, planilla, vista, Volver } from './marco';
import { Anotacion, Bitacora, busca, DatosArticulo, elegidos, Elegir, Estado_, Filtros, hallados, HojaForm, kilos, MiHoja, RevisionForm, UsoForm, VerHoja } from './material';

const INVENTARIO = { v: 'inventario' } as const;
const lleva = () => can('inventario').write === 'todo';
const aCargo = (p?: Person) => { const s = can('hojas').write; return !!p && (s === 'todo' || (s === 'cordada' && !!p.cordada && p.cordada === session.value?.cordada)); };
export const veBodega = () => articulos.value.length > 0 || lleva() || !!mio.value.material?.anota.length || can('hojas').read !== 'nada';

function Cabecera({ en }: { en: 'articulos' | 'bitacoras' | 'hojas' | 'categorias' }) {
  const tabs = ([['articulos', 'Artículos', true], ['bitacoras', 'Bitácoras', can('bitacoras').read === 'todo' || !!mio.value.material?.anota.length], ['hojas', 'Hojas de cargo', can('hojas').read !== 'nada'], ['categorias', 'Categorías', lleva()]] as const).filter((t) => t[2]);
  return <>
    <header><h1>Inventario{en === 'articulos' && <> <span class="cuenta">{articulos.value.filter((a) => a.estado !== 'baja').length}</span></>}</h1>
      {lleva() && en === 'articulos' && <div class="botones"><button type="button" class="acento" onClick={ir({ v: 'articulo_form' })}><Icon n="mas" />Agregar artículo</button><button type="button" onClick={ir({ v: 'importar' })}><Icon n="archivo" />Importar planilla</button></div>}</header>
    {tabs.length > 1 && <div class="pestanas" role="tablist">{tabs.map(([t, l]) => <button type="button" role="tab" key={t} aria-selected={t === en} onClick={ir({ v: 'inventario', tab: t === 'articulos' ? undefined : t })}>{l}</button>)}</div>}
  </>;
}

export function Inventario({ tab }: { tab?: 'bitacoras' | 'hojas' | 'categorias' }) {
  return tab === 'bitacoras' ? <Bitacoras /> : tab === 'hojas' ? <Hojas /> : tab === 'categorias' ? <Categorias /> : <Articulos />;
}

// ---------- Artículos ----------

const exportar = (l: Articulo[]) => planilla('inventario', [
  ['ITEM', 'NRO. INVENTARIO', 'DESCRIPCIÓN DEL ELEMENTO', 'ACCESORIOS', 'CANTIDAD', 'PESO UNITARIO EN KG', 'PESO TOTAL EN KG', 'UBICACIÓN', 'CATEGORÍA', 'ESTADO', 'PRÓXIMO CONTROL', 'USOS', 'HORAS DE USO', 'NOTAS'],
  ...l.map((a, i) => [i + 1, a.codigo, a.nombre, a.accesorios, a.cantidad, a.peso, a.peso !== null && a.cantidad !== null ? +(a.peso * a.cantidad).toFixed(3) : null, a.ubicacion, categoria(a.categoria), nombreDe(ESTADOS, a.estado), a.proximo, a.usos, a.horas, a.notas]),
]);

function Articulos() {
  const l = hallados();
  const pick = elegidos.value;
  const total = l.reduce((n, a) => n + (a.cantidad ?? 0) * (a.peso ?? 0), 0);
  return <section><Cabecera en="articulos" />
    {!articulos.value.length ? <p class="nota">{lleva() ? 'Todavía no hay artículos. Puedes importar la planilla del formulario A-AC-5 (Excel) o agregarlos uno a uno.' : 'Todavía no hay artículos.'}</p> : <>
      <div class="filtros"><Filtros /><button type="button" disabled={!l.length} onClick={() => exportar(l)}><Icon n="descarga" />Descargar (CSV)</button></div>
      <Elegir usar={(ids) => { vista.value = { v: 'anotar', ids }; }} />
      {!l.length ? <p class="nota">{busca.value.ver === 'atender' && !busca.value.q ? 'No hay nada por atender.' : 'Ningún artículo coincide con esa búsqueda.'}</p> : <div class="tabla"><table>
        <thead><tr>{pick && <th />}<th>Número</th><th>Artículo</th><th>Categoría</th><th class="n">Cantidad</th><th>Ubicación</th><th>Estado</th><th>Control</th></tr></thead>
        <tbody>{l.map((a) => { const w = alerta(a); const mark = () => { elegidos.value = pick!.includes(a.id) ? pick!.filter((x) => x !== a.id) : [...pick!, a.id]; }; return <tr key={a.id} onClick={pick ? (anota(a) ? mark : undefined) : ir({ v: 'articulo', id: a.id })}>
          {pick && <td><input type="checkbox" aria-label={`Elegir ${a.nombre}`} disabled={!anota(a)} checked={pick.includes(a.id)} onClick={(e) => e.stopPropagation()} onChange={mark} /></td>}
          <td class="mono">{a.codigo}</td><td>{pick ? <b>{a.nombre}</b> : <button type="button" class="enlace-fila">{a.nombre}</button>}</td><td>{categoria(a.categoria)}</td><td class="n">{a.cantidad ?? '—'}</td><td>{a.ubicacion}</td>
          <td class="junto"><Estado_ e={a.estado} /></td><td class={w && a.estado === 'servicio' ? 'mal' : ''}>{a.estado === 'servicio' && w ? w : a.proximo ? a.proximo.split('-').reverse().join('-') : '—'}</td></tr>; })}</tbody>
      </table></div>}
      {l.length > 0 && <p class="nota">{l.length} {l.length === 1 ? 'artículo' : 'artículos'}{total ? `, ${kilos(total)} en total` : ''}.</p>}
    </>}
  </section>;
}

export function DetalleArticulo({ id }: { id: string }) {
  const a = articulo(id);
  if (!a) return <section><Volver a={INVENTARIO} texto="Inventario" /><p class="nota">Este artículo ya no está en el inventario.</p></section>;
  return <section>
    <Volver a={INVENTARIO} texto="Inventario" />
    <header><h1>{a.nombre}</h1><div class="botones">
      {anota(a) && <><button type="button" class="acento" onClick={ir({ v: 'anotar', ids: [id] })}>Anotar uso</button><button type="button" onClick={ir({ v: 'revisar', id })}>Registrar revisión</button></>}
      {lleva() && <button type="button" onClick={ir({ v: 'articulo_form', id })}>Editar</button>}
    </div></header>
    <p class="estado mono">{a.codigo}</p>
    <div class="partido"><div class="contenido"><DatosArticulo a={a} abrir={(x) => { vista.value = { v: 'articulo', id: x }; }} /></div><div class="contenido"><Bitacora a={a} /></div></div>
  </section>;
}

export const Anotar = ({ ids }: { ids: string[] }) => {
  const back = ids.length === 1 ? { v: 'articulo', id: ids[0] } as const : INVENTARIO;
  return <section class="angosto"><Volver a={back} texto={ids.length === 1 ? 'Artículo' : 'Inventario'} /><h1>Anotar uso</h1><div class="contenido"><UsoForm ids={ids} listo={() => { elegidos.value = null; vista.value = back; }} /></div></section>;
};
export const Revisar = ({ id }: { id: string }) => <section class="angosto"><Volver a={{ v: 'articulo', id }} texto="Artículo" /><h1>Registrar revisión</h1><div class="contenido"><RevisionForm id={id} listo={ir({ v: 'articulo', id })} /></div></section>;

const numero = (s: string): number | null => { const n = parseFloat(s.replace(',', '.')); return s.trim() && Number.isFinite(n) ? n : null; };
export function ArticuloForm({ id }: { id?: string }) {
  const old = id ? articulo(id) : undefined;
  const [v, setV] = useState(() => ({
    codigo: old?.codigo ?? '', nombre: old?.nombre ?? '', categoria: old?.categoria ?? '', accesorios: old?.accesorios ?? '', cantidad: String(old?.cantidad ?? (old ? '' : 1)), peso: old?.peso == null ? '' : String(old.peso).replace('.', ','),
    ubicacion: old?.ubicacion ?? '', notas: old?.notas ?? '', estado: old?.estado ?? 'servicio' as Estado, proximo: old?.proximo ?? '',
  }));
  const [first] = useState(v);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (x: Partial<typeof v>) => setV((o) => ({ ...o, ...x }));
  const back = id ? { v: 'articulo', id } as const : INVENTARIO;
  const run = async (f: () => Promise<void>) => {
    setBusy(true); setErr('');
    try { await f(); } catch (e) { setErr(sinSenal(e)); }
    setBusy(false);
  };
  return <section class="angosto"><Volver a={back} texto={id ? 'Artículo' : 'Inventario'} /><h1>{id ? 'Editar artículo' : 'Agregar artículo'}</h1>
    <form class="contenido" onSubmit={(e) => { e.preventDefault(); void run(async () => {
      const cantidad = numero(v.cantidad), peso = numero(v.peso);
      if ((v.cantidad.trim() && (cantidad === null || !Number.isInteger(cantidad))) || (v.peso.trim() && peso === null)) throw new Error('La cantidad y el peso deben ser números');
      // Si el número ya existe, el servidor cambiaría ese otro artículo: al agregar se avisa.
      if (!id && articulos.value.some((a) => clave(a.codigo) === clave(v.codigo))) throw new Error('Ese número de inventario ya lo tiene otro artículo');
      // El estado y el control solo se envían si se cambiaron: si no, mandan las bitácoras.
      const r = await send<{ ids: string[] }>('/api/gestion/articulos', [{ ...v, id: id ?? '', cantidad, peso, estado: v.estado === first.estado ? null : v.estado, proximo: v.proximo === first.proximo ? null : v.proximo }]);
      await refrescar(); toast('Artículo guardado'); vista.value = { v: 'articulo', id: r.ids[0] };
    }); }}>
      <div class="dos">
        <In label="Número de inventario" max={30} value={v.codigo} onInput={(codigo) => set({ codigo })} />
        <Select label="Categoría" value={v.categoria} options={[['', 'Elegir…'], ...categorias.value.map((c) => [c.id, c.nombre] as const)]} onChange={(x) => set({ categoria: x })} />
      </div>
      <In label="Descripción" max={160} value={v.nombre} onInput={(nombre) => set({ nombre })} />
      <div class="dos">
        <In label="Cantidad" max={6} hint="Vacía si no se cuenta por unidades" value={v.cantidad} onInput={(cantidad) => set({ cantidad })} />
        <In label="Peso de cada uno, en kg" max={8} value={v.peso} onInput={(peso) => set({ peso })} />
        <In label="Ubicación" max={80} hint="Un lugar o el número del bolso en que va" value={v.ubicacion} onInput={(ubicacion) => set({ ubicacion })} />
        <In label="Accesorios" max={300} value={v.accesorios} onInput={(accesorios) => set({ accesorios })} />
      </div>
      <Area label="Notas" value={v.notas} onInput={(notas) => set({ notas })} />
      <div class="dos"><Choice label="Estado" value={v.estado} options={ESTADOS} onChange={(estado) => set({ estado })} /><In label="Próximo control" type="date" value={v.proximo} onInput={(proximo) => set({ proximo })} /></div>
      {err && <p class="error" role="alert">{err}</p>}
      <div class="botones"><button class="acento" disabled={busy || !v.codigo.trim() || !v.nombre.trim() || !v.categoria}>{busy ? 'Guardando…' : 'Guardar artículo'}</button><button type="button" onClick={ir(back)}>Cancelar</button></div>
    </form>
    {old && (old.ultimas.length ? <p class="nota">Tiene anotaciones en su bitácora, así que no se elimina: para sacarlo de uso, déjalo De baja.</p>
      : <Delete what="este artículo" onDelete={() => void run(async () => { await send(`/api/gestion/articulos/${id}/quitar`, {}); await refrescar(); toast('Artículo eliminado'); vista.value = INVENTARIO; })} />)}
  </section>;
}

// ---------- Importar ----------

interface Fila { fila: number; seccion: string; codigo: string; nombre: string; accesorios: string; cantidad: number | null; peso: number | null; ubicacion: string }
interface Lectura { hoja: string; filas: Fila[]; avisos: string[]; secciones: { titulo: string; categoria: string | null }[] }
const CAMPOS = [['nombre', 'descripción'], ['accesorios', 'accesorios'], ['cantidad', 'cantidad'], ['peso', 'peso'], ['ubicacion', 'ubicación']] as const;
const frase = (s: string) => s.slice(0, 1).toUpperCase() + s.slice(1).toLowerCase();

export function Importar() {
  const [l, setL] = useState<(Lectura & { archivo: string }) | null>(null);
  const [to, setTo] = useState<Record<string, string>>({});
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const read = async (f: File) => {
    setBusy(true); setErr(''); setL(null);
    try {
      const r = await (await req('/api/gestion/inventario/leer', { method: 'POST', body: f })).json() as Lectura;
      setTo(Object.fromEntries(r.secciones.map((s) => [s.titulo, s.categoria ?? 'nueva'])));
      setL({ ...r, archivo: f.name });
    } catch (e) { setErr(sinSenal(e)); }
    setBusy(false);
  };
  const byCode = new Map(articulos.value.map((a) => [clave(a.codigo), a]));
  const inside = (l?.filas ?? []).filter((f) => to[f.seccion] !== 'no');
  const rows = inside.map((f) => {
    const old = byCode.get(clave(f.codigo));
    const diff = old ? CAMPOS.filter(([k]) => f[k] !== old[k]).map(([k, n]) => `${n}: ${old[k] === '' || old[k] === null ? 'vacío' : old[k]} → ${f[k] === '' || f[k] === null ? 'vacío' : f[k]}`) : [];
    if (old && to[f.seccion] !== old.categoria) diff.push(`categoría: ${categoria(old.categoria)} → ${to[f.seccion] === 'nueva' ? frase(f.seccion) : categoria(to[f.seccion])}`);
    return { f, old, diff };
  });
  const fresh = rows.filter((r) => !r.old), changed = rows.filter((r) => r.old && r.diff.length);
  const absent = l ? articulos.value.filter((a) => a.estado !== 'baja' && !l.filas.some((f) => clave(f.codigo) === clave(a.codigo))) : [];
  const go = async () => {
    setBusy(true); setErr('');
    const cats = { ...to };
    try {
      for (const [t, c] of Object.entries(to)) if (c === 'nueva' && [...fresh, ...changed].some((r) => r.f.seccion === t)) {
        cats[t] = (await send<{ id: string }>('/api/gestion/categorias', { nombre: frase(t) })).id;
        setTo({ ...cats });
      }
      await send('/api/gestion/articulos', [...fresh, ...changed].map(({ f, old }) => ({ id: old?.id ?? '', codigo: f.codigo, nombre: f.nombre, categoria: cats[f.seccion], accesorios: f.accesorios, cantidad: f.cantidad, peso: f.peso, ubicacion: f.ubicacion })));
      await refrescar();
      toast(`Inventario importado: ${fresh.length} nuevos y ${changed.length} con cambios`);
      vista.value = INVENTARIO;
    } catch (e) { await refrescar().catch(() => {}); setErr(sinSenal(e)); }
    setBusy(false);
  };
  return <section class="angosto"><Volver a={INVENTARIO} texto="Inventario" /><h1>Importar planilla</h1>
    <p>Lee el formulario A-AC-5 en Excel. Antes de guardar verás qué cambia.</p>
    <label class={`boton archivo${l ? '' : ' acento'}`}><Icon n="archivo" />{busy && !l ? 'Leyendo…' : l ? 'Elegir otra planilla' : 'Elegir planilla (.xlsx)'}<input type="file" accept=".xlsx" disabled={busy} onChange={(e) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (f) void read(f); }} /></label>
    {l && <div class="contenido">
      <p class="estado">{l.archivo}, hoja «{l.hoja}»: <b>{l.filas.length} artículos</b>.</p>
      {l.avisos.length > 0 && <><h3>Filas para revisar</h3><ul class="avisos">{l.avisos.map((a) => <li key={a}>{a}</li>)}</ul></>}
      <h3>En qué categoría queda cada sección</h3>
      <div class="dos amplios">{l.secciones.map((s) => <Select key={s.titulo} label={`${frase(s.titulo)} (${l.filas.filter((f) => f.seccion === s.titulo).length})`} value={to[s.titulo]}
        options={[...categorias.value.map((c) => [c.id, c.nombre] as const), ['nueva', `Crear «${frase(s.titulo)}»`], ['no', 'No importar']]} onChange={(c) => setTo({ ...to, [s.titulo]: c })} />)}</div>
      <h3>Qué va a cambiar</h3>
      <div class="cifras"><p><b>{fresh.length}</b>nuevos</p><p><b>{changed.length}</b>con cambios</p><p><b>{rows.length - fresh.length - changed.length}</b>iguales</p></div>
      {changed.length > 0 && <ul class="historial">{changed.map(({ f, diff }) => <li key={f.fila}><p><b>{f.codigo} · {f.nombre}</b><small>{diff.join('; ')}</small></p></li>)}</ul>}
      {absent.length > 0 && <p class="nota">{absent.length === 1 ? 'Un artículo del inventario no está' : `${absent.length} artículos del inventario no están`} en la planilla y no se {absent.length === 1 ? 'toca' : 'tocan'}: {absent.slice(0, 8).map((a) => a.codigo).join(', ')}{absent.length > 8 ? '…' : ''}.</p>}
      <button type="button" class="principal" disabled={busy || !(fresh.length + changed.length)} onClick={() => void go()}>{busy ? 'Guardando…' : fresh.length + changed.length ? `Importar ${fresh.length + changed.length} artículos` : 'No hay nada que importar'}</button>
    </div>}
    {err && <p class="error" role="alert">{err}</p>}
  </section>;
}

// ---------- Bitácoras ----------

function Bitacoras() {
  const [l, setL] = useState<Entrada[] | null>(null);
  const [err, setErr] = useState('');
  const [ver, setVer] = useState('todas');
  useEffect(() => { req('/api/gestion/bitacora').then((r) => r.json()).then((x) => { setL(x); setErr(''); }).catch((e) => setErr(sinSenal(e))); }, [mio.value.rev]);
  const waits = (e: Entrada) => e.tipo === 'revision' && !e.visto && !e.anulada;
  const shown = (l ?? []).filter((e) => (ver === 'todas' ? true : ver === 'visto' ? waits(e) : ver === 'incidente' ? (e.incidente || e.unidades.some((u) => !u.bueno)) && !e.anulada : e.tipo === ver));
  const n = (l ?? []).filter(waits).length;
  const csv = () => planilla('bitacoras', [
    ['FECHA', 'NRO. INVENTARIO', 'ELEMENTO', 'TIPO', 'MOTIVO', 'HORAS', 'INCIDENTE', 'UNIDADES', 'EN MAL ESTADO', 'QUEDA', 'PRÓXIMO CONTROL', 'OBSERVACIONES', 'ANOTÓ', 'VISTO BUENO', 'ANULADA'],
    ...shown.map((e) => { const a = articulo(e.articulo); return [e.fecha, a?.codigo ?? '', a?.nombre ?? '', e.tipo === 'uso' ? 'Uso' : 'Revisión', nombreDe(e.tipo === 'uso' ? USOS : REVISIONES, e.motivo), e.tipo === 'uso' ? e.horas : null, e.incidente ? 'Sí' : '', e.unidades.length || null, e.unidades.filter((u) => !u.bueno).length || null, e.queda ? nombreDe(ESTADOS, e.queda) : '', e.proximo, e.detalle, e.por, e.visto, e.anulada]; }),
  ]);
  return <section><Cabecera en="bitacoras" />
    <div class="filtros"><Select label="Mostrar" value={ver} options={[['todas', 'Todas'], ['uso', 'Usos'], ['revision', 'Revisiones'], ['incidente', 'Incidentes y mal estado'], ['visto', `Sin visto bueno (${n})`]]} onChange={setVer} /><button type="button" disabled={!shown.length} onClick={csv}><Icon n="descarga" />Descargar (CSV)</button></div>
    {err && <p class="error" role="alert">{err}</p>}
    {!l ? !err && <p class="nota">Cargando…</p> : !shown.length && <p class="nota">No hay anotaciones que mostrar. Se hacen desde cada artículo, aquí o en RAnav.</p>}
    <ul class="bitacora angosto">{shown.map((e) => { const a = articulo(e.articulo); return <Anotacion key={e.id} e={e} titulo={a && <button type="button" class="enlace-fila" onClick={ir({ v: 'articulo', id: a.id })}>{a.nombre} <span class="mono">{a.codigo}</span></button>} />; })}</ul>
  </section>;
}

// ---------- Hojas de cargo ----------

function Hojas() {
  const [l, setL] = useState<Hoja[] | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { req('/api/gestion/hojas').then((r) => r.json()).then((x) => { setL(x); setErr(''); }).catch((e) => setErr(sinSenal(e))); }, [mio.value.rev]);
  const people = (roster.value?.people ?? []).filter((p) => p.active || l?.some((h) => h.persona === p.id));
  return <section><Cabecera en="hojas" />
    {err ? <p class="error" role="alert">{err}</p> : !l && <p class="nota">Cargando…</p>}
    {l && <div class="tabla"><table><thead><tr><th>Código</th><th>Nombre</th><th>Material a cargo</th><th>Entregado</th><th>Confirmación</th></tr></thead>
      <tbody>{people.map((p) => { const h = l.find((x) => x.persona === p.id); const has = h?.items.filter((i) => i.tiene) ?? []; return <tr key={p.id} onClick={ir({ v: 'personal', id: p.id, tab: 'material' })}>
        <td class="mono">{p.code}</td><td class="junto"><button type="button" class="enlace-fila">{p.name}</button></td><td>{h ? has.length ? `${has.length} ${has.length === 1 ? 'especie' : 'especies'}` : 'Nada a cargo' : 'Sin hoja de cargo'}</td>
        <td>{h ? cuando(h.at) : '—'}</td><td class={h && !h.recibida ? 'mal' : ''}>{!h ? '—' : h.recibida ? `Recibió conforme, ${cuando(h.recibida)}` : 'Falta que confirme'}</td></tr>; })}</tbody></table></div>}
  </section>;
}

/** En el perfil de una persona: su hoja vigente, entregar o devolver, y las anteriores. */
export function MaterialACargo({ p }: { p: Person }) {
  const own = p.id === session.value?.id;
  const [l, setL] = useState<Hoja[] | null>(null);
  const [err, setErr] = useState('');
  const [edit, setEdit] = useState(false);
  useEffect(() => { req(`/api/gestion/personas/${p.id}/hojas`).then((r) => r.json()).then((x) => { setL(x); setErr(''); }).catch((e) => setErr(sinSenal(e))); }, [p.id, mio.value.rev]);
  if (edit) return <HojaForm persona={p.id} actual={l?.[0]} listo={() => setEdit(false)} cancelar={() => setEdit(false)} />;
  return <>
    {err && <p class="error" role="alert">{err}</p>}
    {own ? <MiHoja /> : l ? l[0] ? <VerHoja h={l[0]} /> : <p class="nota">Todavía no tiene una hoja de cargo.</p> : !err && <p class="nota">Cargando…</p>}
    {l && aCargo(p) && <button type="button" class="principal" onClick={() => setEdit(true)}>{l[0] ? 'Entregar o recibir material' : 'Crear hoja de cargo'}</button>}
    {l && l.length > 1 && <section><h3>Hojas anteriores</h3>{l.slice(1).map((h) => <details key={h.id}><summary>{cuando(h.at)}: {h.items.filter((i) => i.tiene).length} especies</summary><div class="contenido"><VerHoja h={h} vieja /></div></details>)}</section>}
  </>;
}

// ---------- Categorías ----------

function Categorias() {
  const [e, setE] = useState<Partial<Categoria> | null>(null);
  const [err, setErr] = useState('');
  const cargos = (mio.value.cargos?.cargos ?? []).filter((k) => k.activo);
  const who = (id: string | null) => cargos.find((k) => k.id === id)?.nombre;
  return <section><Cabecera en="categorias" />
    <p class="nota angosto">El cargo que lleva una categoría puede anotar sus usos y revisiones, aunque no tenga permiso sobre las demás.</p>
    {e ? <form class="tarjeta angosto" onSubmit={async (ev) => {
      ev.preventDefault(); setErr('');
      try { await send('/api/gestion/categorias', { id: e.id ?? '', nombre: e.nombre ?? '', encargado: e.encargado || null }); await refrescar(); toast('Categoría guardada'); setE(null); } catch (x) { setErr(sinSenal(x)); }
    }}>
      <div class="dos"><In label="Nombre de la categoría" max={60} value={e.nombre ?? ''} onInput={(nombre) => setE({ ...e, nombre })} /><Select label="Cargo que la lleva" value={e.encargado ?? ''} options={[['', 'Ninguno en especial'], ...cargos.map((k) => [k.id, k.nombre] as const)]} onChange={(x) => setE({ ...e, encargado: x || null })} /></div>
      {err && <p class="error" role="alert">{err}</p>}
      <div class="botones"><button class="acento" disabled={!e.nombre?.trim()}>Guardar categoría</button><button type="button" onClick={() => setE(null)}>Cancelar</button></div>
    </form> : <button type="button" onClick={() => setE({ nombre: '' })}><Icon n="mas" />Agregar categoría</button>}
    <div class="tabla"><table><thead><tr><th>Categoría</th><th>Cargo que la lleva</th><th class="n">Artículos</th></tr></thead>
      <tbody>{categorias.value.map((c) => <tr key={c.id} onClick={() => setE(c)}><td><button type="button" class="enlace-fila">{c.nombre}</button></td><td>{who(c.encargado) ?? '—'}</td><td class="n">{articulos.value.filter((a) => a.categoria === c.id).length}</td></tr>)}</tbody></table></div>
  </section>;
}
