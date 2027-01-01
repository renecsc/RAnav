/** Actas y formularios de una activación, en la ventana del computador. Solo el mando los ve. */
import { signal } from '@preact/signals';
import { useEffect, useState } from 'preact/hooks';
import { can, type Person } from '../equipo';
import { inicial, MODELOS, nominaDe, ORDEN, titulo, type Casilla, type Guardado, type TipoForm } from '../formularios';
import { cargosDe, cuando, fecha, mio, nombreCargo, urlDe, type Ficha, type Medica, type Personal } from '../gestion';
import { Icon } from '../icons';
import { activacion, sigueFases, type Activacion } from '../movilizacion';
import { toast } from '../state';
import { req, send } from '../sync';
import { Delete, Field } from './forms';
import { sinSenal } from './gestion';
import { Datos, Firma, imprimir, Membrete } from './impresion';
import { ir, vista, Volver } from './marco';

type Fichas = (persona: string) => Personal | undefined;
/** Lo escrito y no guardado, para no perderlo al pasar a otra sección. Solo en memoria. */
const borradores = signal<Record<string, { activacion: string; tipo: TipoForm; datos: Record<string, string> }>>({});
export const olvidarBorradores = () => { borradores.value = {}; };
const soltar = (id: string) => { const { [id]: _, ...rest } = borradores.value; borradores.value = rest; };

const pedir = async (a: string) => (await (await req(`/api/gestion/movilizaciones/${a}/formularios`)).json()) as Guardado[];

/** El Cuerpo que más se repite en las fichas. */
function cuerpoDe(a: Activacion, fichas: Fichas) {
  const n = new Map<string, number>();
  for (const p of nominaDe(a)) { const x = fichas(p.id)?.cuerpo.trim(); if (x) n.set(x, (n.get(x) ?? 0) + 1); }
  return [...n].sort((x, y) => y[1] - x[1])[0]?.[0] ?? '';
}

/** En la activación: los que hay y los que se pueden crear. */
export function Formularios({ a }: { a: Activacion }) {
  const [l, setL] = useState<Guardado[] | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { let on = true; pedir(a.id).then((x) => { if (on) { setL(x); setErr(''); } }).catch((e) => { if (on) setErr(sinSenal(e)); }); return () => { on = false; }; }, [a.id, mio.value.rev]);
  if (!sigueFases()) return null;
  const open = (tipo: TipoForm, id: string) => ir({ v: 'formulario', activacion: a.id, tipo, id });
  const drafts = Object.entries(borradores.value).filter(([id, b]) => b.activacion === a.id && !l?.some((x) => x.id === id));
  return <section class="bloque formularios">
    <h2>Actas y formularios</h2>
    {err && <p class="error" role="alert">{err}</p>}
    {(l?.length || drafts.length) ? <div class="tabla"><table><thead><tr><th>Formulario</th><th>Último cambio</th></tr></thead><tbody>
      {drafts.map(([id, b]) => <tr key={id} onClick={open(b.tipo, id)}><td><button type="button" class="enlace-fila">{titulo(b.tipo)}</button></td><td class="mal">Sin guardar</td></tr>)}
      {l?.map((f) => <tr key={f.id} onClick={open(f.tipo, f.id)}><td><button type="button" class="enlace-fila">{titulo(f.tipo)}</button></td><td>{borradores.value[f.id] ? <span class="mal">Con cambios sin guardar</span> : `${cuando(f.actualizado)}, ${f.por}`}</td></tr>)}
    </tbody></table></div> : l && <p class="nota">Todavía no hay ninguno.</p>}
    <div class="campo nuevo-formulario"><select aria-label="Crear acta o formulario" value="" onChange={(e) => { const t = e.currentTarget.value as TipoForm; if (t) open(t, crypto.randomUUID())(); }}>
      <option value="">Crear acta o formulario…</option>{ORDEN.map((t) => <option key={t} value={t}>{titulo(t)}</option>)}
    </select></div>
    <p class="nota">Solo los ve el mando. Parten con lo que ya está en la activación, la nómina y las fichas.</p>
  </section>;
}

function Entrada({ f, v, set }: { f: Casilla; v: string; set: (v: string) => void }) {
  const on = (e: { currentTarget: { value: string } }) => set(e.currentTarget.value);
  const o = { maxLength: 300, autocomplete: 'off', value: v, onInput: on } as const;
  const opts = f.t === 's' ? ['Sí', 'No'] : Array.isArray(f.t) ? f.t : null;
  return <Field label={f.l}>{opts ? <select value={v} onChange={on}><option value="">Sin indicar</option>{opts.map((o) => <option key={o}>{o}</option>)}</select>
    : f.t === 'a' ? <textarea rows={3} maxLength={4000} value={v} onInput={on} />
      : f.t === 'd' ? <input type="date" {...o} /> : f.t === 'h' ? <input type="time" {...o} /> : <input inputMode={f.t === 'n' ? 'decimal' : 'text'} {...o} />}</Field>;
}

const especialidad = (p: Person) => cargosDe(p.id).map((t) => nombreCargo(t.cargo))[0] || nombreCargo(p.role);
/** Filas de la nómina con lo que hay en las fichas en este momento. No se guardan con el formulario. */
function filas(t: 'ac3' | 'ac3b', a: Activacion, fichas: Fichas, sangre: Record<string, string>): { cab: string[]; rows: string[][] } {
  const l = nominaDe(a);
  return t === 'ac3'
    ? { cab: ['N°', 'Nombre', 'RUT', 'Especialidad', 'Grupo de sangre'], rows: l.map((p, i) => [`${i + 1}`, p.name, fichas(p.id)?.rut ?? '', especialidad(p), sangre[p.id] ?? '']) }
    : { cab: ['N°', 'Nombre', 'RUT', 'Especialidad', 'Compañía', 'Grupo de sangre', 'Vacunas', 'Dirección', 'Teléfono', 'Teléfono laboral', 'Correo', 'Contacto de emergencia', 'Teléfono del contacto', 'Parentesco'],
      rows: l.map((p, i) => { const f = fichas(p.id); return [`${i + 1}`, p.name, f?.rut ?? '', especialidad(p), f?.compania ?? '', sangre[p.id] ?? '', '', [f?.direccion, f?.comuna].filter(Boolean).join(', '), f?.telefono ?? '', f?.empresa_telefono ?? '', f?.correo ?? '', f?.emergencia_nombre ?? '', f?.emergencia_telefono ?? '', f?.emergencia_parentesco ?? '']; }) };
}

const Tabla = ({ cab, rows }: { cab: string[]; rows: string[][] }) => <table><thead><tr>{cab.map((h) => <th key={h}>{h}</th>)}</tr></thead><tbody>{rows.map((r, i) => <tr key={i}>{r.map((x, j) => <td key={j}>{x}</td>)}</tr>)}</tbody></table>;

export function Formulario({ id, tipo, activacion: aid, fichas }: { id: string; tipo: TipoForm; activacion: string; fichas: Fichas }) {
  const a = activacion(aid);
  const m = MODELOS[tipo];
  const [old, setOld] = useState<Guardado | null | undefined>(undefined);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [sangre, setSangre] = useState<Record<string, string>>({});
  // Con qué partió: así lo prellenado no cuenta como escrito ni cambia mientras se escribe.
  const [base, setBase] = useState<Record<string, string>>({});
  const back = { v: 'activacion', id: aid } as const;
  const load = async () => {
    try {
      const f = (await pedir(aid)).find((x) => x.id === id) ?? null;
      setBase(f?.datos ?? (a ? inicial(tipo, a, cuerpoDe(a, fichas)) : {})); setOld(f); setErr('');
    } catch (e) { setErr(sinSenal(e)); }
  };
  useEffect(() => { void load(); }, [id]);
  if (!a) return <section><Volver a={back} texto="Activación" /><p class="nota">Esta activación ya no está disponible.</p></section>;
  if (old === undefined) return <section><Volver a={back} texto={a.nombre} /><p class={err ? 'error' : 'nota'}>{err || 'Cargando…'}</p></section>;
  const draft = borradores.value[id];
  const v = draft?.datos ?? base;
  const set = (k: string, x: string) => { borradores.value = { ...borradores.value, [id]: { activacion: aid, tipo, datos: { ...v, [k]: x } } }; };
  const run = async (f: () => Promise<void>) => { setBusy(true); setErr(''); try { await f(); } catch (e) { setErr(sinSenal(e)); } setBusy(false); };
  const save = () => run(async () => {
    const r = await send<{ actualizado: number }>(`/api/gestion/movilizaciones/${aid}/formularios`, { id, tipo, datos: v, actualizado: old?.actualizado ?? 0 });
    setOld({ id, tipo, datos: v, creado: old?.creado ?? r.actualizado, actualizado: r.actualizado, por: '' }); setBase(v);
    // Lo que se escribió mientras viajaba sigue pendiente.
    if (!borradores.value[id] || borradores.value[id] === draft) soltar(id);
    toast('Formulario guardado');
  });
  const people = m.nomina && filas(m.nomina, a, fichas, sangre);
  const blood = () => run(async () => {
    const l = await Promise.all(nominaDe(a).map(async (p) => [p.id, ((await (await req(urlDe(p.id, 'salud'))).json()) as Ficha<Medica>).datos?.grupo_sanguineo ?? ''] as const));
    setSangre(Object.fromEntries(l));
  });
  const print = () => imprimir(`${m.sigla || 'Acta'} ${a.nombre}`, <article class={m.nomina === 'ac3b' ? 'ancha' : ''}>
    <Membrete titulo={m.nombre} sigla={m.sigla} cuerpo={v.cuerpo || cuerpoDe(a, fichas)}><p>{a.nombre}{a.lugar ? ` · ${a.lugar}` : ''}</p></Membrete>
    {m.secciones.map(([t, l], i) => <>
      {people && i === m.secciones.length - 1 && <section><h2>Personal</h2><Tabla {...people} /></section>}
      <section><h2>{t}</h2><Datos rows={l.map((x): [string, string] => [x.l, x.t === 'd' ? fecha(v[x.k] ?? '') : v[x.k] ?? ''])} /></section>
    </>)}
    <Firma>{m.firma ?? 'Firma'}</Firma>
  </article>);
  return <section class="angosto">
    <Volver a={back} texto={a.nombre} />
    <header><h1>{titulo(tipo)}</h1><button type="button" onClick={print}><Icon n="documento" />Imprimir o guardar PDF</button></header>
    {m.secciones.map(([t, l]) => <section key={t} class="grupo-ficha"><h3>{t}</h3>
      <div class="dos casillas">{l.filter((x) => x.t !== 'a').map((x) => <Entrada key={x.k} f={x} v={v[x.k] ?? ''} set={(y) => set(x.k, y)} />)}</div>
      {l.filter((x) => x.t === 'a').map((x) => <Entrada key={x.k} f={x} v={v[x.k] ?? ''} set={(y) => set(x.k, y)} />)}
    </section>)}
    {people && <section class="grupo-ficha"><h3>Personal de la nómina</h3>
      {!people.rows.length ? <p class="nota">Nadie en la nómina todavía: se marca en la activación.</p> : <div class="tabla fija"><Tabla {...people} /></div>}
      <p class="nota">Sale de las fichas en este momento. Para corregir algo, cambia la ficha de la persona.</p>
      {people.rows.length > 0 && can('salud').read === 'todo' && <><button type="button" disabled={busy} onClick={() => void blood()}>Traer grupos sanguíneos</button><p class="nota">Abre la ficha médica de cada persona, y eso queda anotado.</p></>}
    </section>}
    {err && <p class="error" role="alert">{err}</p>}
    <div class="botones"><button type="button" class="acento" disabled={busy || (!!old && !draft)} onClick={() => void save()}>{busy ? 'Un momento…' : 'Guardar formulario'}</button>
      {draft && <button type="button" disabled={busy} onClick={() => { soltar(id); void load(); }}>Descartar mis cambios</button>}</div>
    {draft && old && <p class="nota">Hay cambios sin guardar.</p>}
    {old && <Delete what="este formulario" solo onDelete={() => void run(async () => { await send(`/api/gestion/formularios/${id}/quitar`, {}); soltar(id); vista.value = back; })} />}
  </section>;
}
