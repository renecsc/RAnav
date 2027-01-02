/** Fichas, documentos y listas: las mismas en el teléfono y en la ventana de gestión. */
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { can, cordadas, ownerName, roster, session, type Person } from '../equipo';
import { download } from '../files';
import {
  actos, APTITUD, aQuien, cita, citados, cuando, cuenta, DOCUMENTOS, EQUIPOS, fecha, fila, guardarActo, integra, marcable, marcar, MARCAS, mio, motivoDe, nombreDe, puedeListar, refrescar, TIPOS, tiposPara, urlDe, vence,
  type Acto, type Cargo, type Documento, type Ficha, type Marca, type Medica, type Personal, type Tipo,
} from '../gestion';
import { msg, toast } from '../state';
import { req, send } from '../sync';
import { Icon } from '../icons';
import { Choice, Delete, Facts, Field, Num, Select, Toggle } from './forms';

export const sinSenal = (e: unknown) => (!navigator.onLine || e instanceof TypeError || (e instanceof DOMException && e.name === 'TimeoutError') ? 'Necesitas señal para llegar al servidor' : msg(e));

/** Lo de una persona: lo propio sale del teléfono, lo de otra se pide cada vez y no se guarda. */
function usePedido<T>(persona: string, que: 'ficha' | 'salud' | 'documentos' | 'historial', own: T | null): { v: T | null; err: string; again: () => void } {
  const mine = persona === session.value?.id && own !== null;
  const [v, setV] = useState<T | null>(null);
  const [err, setErr] = useState('');
  const [n, setN] = useState(0);
  const rev = mio.value.rev;
  useEffect(() => {
    if (mine) return;
    let on = true;
    req(urlDe(persona, que)).then((r) => r.json()).then((x) => { if (on) { setV(x as T); setErr(''); } }).catch((e) => { if (on) setErr(sinSenal(e)); });
    return () => { on = false; };
  }, [persona, que, n, rev, mine]);
  return { v: mine ? own : v, err, again: () => setN((x) => x + 1) };
}

/** Borrador de un formulario: lo que llega del servidor no borra lo que se está escribiendo. */
function useBorrador<T extends object>(base: T) {
  const [d, setD] = useState<Partial<T>>({});
  return { v: { ...base, ...d }, set: (x: Partial<T>) => setD((o) => ({ ...o, ...x })), dirty: Object.entries(d).some(([k, x]) => x !== base[k as keyof T]), clear: () => setD({}) };
}

function Guardar({ dirty, onSave, children }: { dirty: boolean; onSave: () => Promise<void>; children?: ComponentChildren }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  return <>
    {err && <p class="error" role="alert">{err}</p>}
    <button type="button" class="principal" disabled={!dirty || busy} onClick={async () => {
      setBusy(true); setErr('');
      try { await onSave(); toast('Guardado'); } catch (e) { setErr(sinSenal(e)); }
      setBusy(false);
    }}>{busy ? 'Guardando…' : children ?? 'Guardar cambios'}</button>
  </>;
}

export const In = (p: { label: string; value: string; onInput: (v: string) => void; type?: 'date'; mode?: 'tel' | 'email'; hint?: string; off?: boolean; max?: number }) => {
  const o = { value: p.value, disabled: p.off, onInput: (e: { currentTarget: { value: string } }) => p.onInput(e.currentTarget.value) };
  return <Field label={p.label} hint={p.hint}>{p.type ? <input type="date" {...o} /> : <input inputMode={p.mode} maxLength={p.max ?? 200} autocomplete="off" {...o} />}</Field>;
};
export const Area = (p: { label: string; value: string; onInput: (v: string) => void }) => (
  <Field label={p.label}><textarea rows={2} maxLength={1000} value={p.value} onInput={(e) => p.onInput(e.currentTarget.value)} /></Field>
);
const Pie = ({ f }: { f: Ficha<unknown> }) => (f.actualizado ? <p class="nota">Última modificación: {cuando(f.actualizado)}, {f.por}.</p> : null);
const Falta = ({ err }: { err: string }) => <p class={err ? 'error' : 'nota'} role={err ? 'alert' : undefined}>{err || 'Cargando…'}</p>;
/** Deja la hoja al día después de guardar. */
const alDia = () => refrescar().catch(() => {});

// ---------- Ficha personal ----------

/** Los campos del formato «Ficha personal» del grupo. Con `mando`, los confirma quien lleva las fichas. */
type Campo = { k: keyof Personal; l: string; t?: 'date'; m?: 'tel' | 'email'; max?: number; ancho?: boolean; area?: boolean; mando?: boolean };
const FICHA: [string, Campo[]][] = [
  ['Datos personales', [
    { k: 'rut', l: 'RUT', max: 16 }, { k: 'nacionalidad', l: 'Nacionalidad', max: 40 }, { k: 'nacimiento', l: 'Fecha de nacimiento', t: 'date' }, { k: 'lugar_nacimiento', l: 'Lugar de nacimiento', max: 80 },
    { k: 'telefono', l: 'Teléfono', m: 'tel', max: 30 }, { k: 'correo', l: 'Correo', m: 'email', max: 120 }, { k: 'direccion', l: 'Dirección' }, { k: 'comuna', l: 'Comuna', max: 60 },
  ]],
  ['En una emergencia avisar a', [
    { k: 'emergencia_nombre', l: 'Nombre del contacto', max: 80 }, { k: 'emergencia_parentesco', l: 'Parentesco', max: 40 }, { k: 'emergencia_telefono', l: 'Teléfono del contacto', m: 'tel', max: 30 }, { k: 'emergencia_correo', l: 'Correo del contacto', m: 'email', max: 120 },
    { k: 'emergencia_direccion', l: 'Dirección del contacto' }, { k: 'emergencia_comuna', l: 'Comuna del contacto', max: 60 },
  ]],
  ['Datos bomberiles', [
    { k: 'cuerpo', l: 'Cuerpo de Bomberos', max: 80, mando: true }, { k: 'compania', l: 'Compañía', max: 80, mando: true }, { k: 'ingreso', l: 'Ingreso al grupo', t: 'date', mando: true }, { k: 'cargos_cuerpo', l: 'Cargos ocupados en el cuerpo y sus períodos', area: true },
  ]],
  ['Trabajo o estudios', [
    { k: 'ocupacion', l: 'Profesión, oficio o carrera', max: 80 }, { k: 'empresa', l: 'Empresa o establecimiento', max: 120 }, { k: 'empresa_representante', l: 'Representante legal', max: 80 }, { k: 'empresa_telefono', l: 'Teléfono del trabajo o estudio', m: 'tel', max: 30 },
    { k: 'empresa_correo', l: 'Correo del trabajo o estudio', m: 'email', max: 120 }, { k: 'empresa_direccion', l: 'Dirección del trabajo o estudio' }, { k: 'empresa_comuna', l: 'Comuna del trabajo o estudio', max: 60 },
  ]],
  ['Tallas', [{ k: 'talla_ropa', l: 'Talla de ropa', max: 20 }, { k: 'talla_calzado', l: 'Talla de calzado', max: 20 }]],
];
const PERSONAL = Object.fromEntries(FICHA.flatMap(([, l]) => l.map((c) => [c.k, '']))) as unknown as Personal;
/** Nombre de cada campo, para el historial. */
export const CAMPOS_FICHA = Object.fromEntries(FICHA.flatMap(([, l]) => l.map((c) => [c.k, c.l])));
const enlace = (c: Campo, v: string) => (c.m === 'tel' ? <a href={`tel:${v.replace(/\s/g, '')}`}>{v}</a> : c.m === 'email' ? <a href={`mailto:${v}`}>{v}</a> : c.t ? fecha(v) : v);

export function FichaPersonal({ persona }: { persona: string }) {
  const { v: f, err, again } = usePedido<Ficha<Personal>>(persona, 'ficha', mio.value.ficha);
  const b = useBorrador<Personal>({ ...PERSONAL, ...f?.datos });
  if (!f) return <Falta err={err} />;
  const { v, set } = b;
  if (!f.edita) return <>
    {!f.datos && <p class="nota">Esta ficha está vacía.</p>}
    {FICHA.map(([t, l]) => { const rows = l.filter((c) => v[c.k]); return rows.length > 0 && <section key={t}><h3>{t}</h3><Facts rows={rows.map((c) => [c.l, enlace(c, v[c.k])])} /></section>; })}
    <Pie f={f} />
  </>;
  const all = can('personal').write === 'todo';
  return <>
    {!f.datos && <p class="nota">Aún no hay datos. Ningún campo es obligatorio.</p>}
    {FICHA.map(([t, l]) => <section key={t} class="grupo-ficha"><h3>{t}</h3>
      <div class="dos">{l.filter((c) => !c.area).map((c) => <In key={c.k} label={c.l} type={c.t} mode={c.m} max={c.max} off={c.mando && !all} value={v[c.k]} onInput={(x) => set({ [c.k]: x })} />)}</div>
      {l.filter((c) => c.area).map((c) => <Area key={c.k} label={c.l} value={v[c.k]} onInput={(x) => set({ [c.k]: x })} />)}
      {!all && l.some((c) => c.mando) && <p class="nota">El cuerpo, la compañía y la fecha de ingreso los registra el mando.</p>}
    </section>)}
    <Guardar dirty={b.dirty} onSave={async () => { await send(urlDe(persona, 'ficha'), v); await alDia(); again(); }}>Guardar ficha</Guardar>
    <p class="nota">Lo que declares debe ser verídico y tener respaldo. Los cursos van en Cursos y documentos, y el grupo sanguíneo, en la ficha médica.</p>
    <Pie f={f} />
  </>;
}

// ---------- Ficha médica ----------

const MEDICA: Medica = { grupo_sanguineo: '', alergias: '', enfermedades: '', medicamentos: '', antecedentes: '', prevision: '', centro: '', aptitud: 'sin_evaluar', restricciones: '', evaluacion: '', vence: '', observaciones: '' };
const GRUPOS = ['', 'O+', 'O-', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-'].map((g) => [g, g || 'Sin registrar'] as const);

export function FichaMedica({ persona }: { persona: string }) {
  const { v: f, err, again } = usePedido<Ficha<Medica>>(persona, 'salud', mio.value.salud);
  const b = useBorrador<Medica>({ ...MEDICA, ...f?.datos });
  const own = persona === session.value?.id;
  if (!f) return <Falta err={err || (own ? mio.value.faltaLlave : '')} />;
  const { v, set } = b;
  if (!f.edita) return <>
    {!f.datos ? <p class="nota">Esta ficha está vacía. La registra el mando o la persona encargada de salud.</p> : <>
      <Facts rows={[
        ['Grupo sanguíneo', v.grupo_sanguineo || 'Sin registrar'], ['Alergias', v.alergias || 'Sin registrar'], ['Medicamentos', v.medicamentos || 'Sin registrar'], ['Enfermedades', v.enfermedades || 'Sin registrar'],
        ['Cirugías y lesiones', v.antecedentes || 'Sin registrar'], ['Previsión', v.prevision || 'Sin registrar'], ['Centro de atención', v.centro || 'Sin registrar'], ['Aptitud', nombreDe(APTITUD, v.aptitud)],
        ...(v.restricciones ? [['Restricciones', v.restricciones] as [string, string]] : []), ['Evaluación', fecha(v.evaluacion) || 'Sin fecha'], ['Vencimiento', vence(v.vence)?.texto ?? 'Sin fecha'],
        ...(v.observaciones ? [['Observaciones', v.observaciones] as [string, string]] : []),
      ]} />
      <p class="nota">Solo la pueden ver tú, el mando y la persona encargada de salud. Si algo está mal, pídeles que lo corrijan.</p>
    </>}
    <Pie f={f} />
  </>;
  return <>
    {!f.datos && <p class="nota">Esta ficha está vacía.</p>}
    <div class="dos">
      <Select label="Grupo sanguíneo" value={v.grupo_sanguineo} options={GRUPOS.slice()} onChange={(grupo_sanguineo) => set({ grupo_sanguineo })} />
      <Select label="Aptitud" value={v.aptitud} options={APTITUD} onChange={(a) => set({ aptitud: a as Medica['aptitud'] })} />
      <In label="Fecha de la evaluación" type="date" value={v.evaluacion} onInput={(evaluacion) => set({ evaluacion })} />
      <In label="Vence" type="date" value={v.vence} onInput={(x) => set({ vence: x })} />
    </div>
    {v.aptitud === 'con_restricciones' && <Area label="Restricciones" value={v.restricciones} onInput={(restricciones) => set({ restricciones })} />}
    <Area label="Alergias" value={v.alergias} onInput={(alergias) => set({ alergias })} />
    <Area label="Medicamentos" value={v.medicamentos} onInput={(medicamentos) => set({ medicamentos })} />
    <Area label="Enfermedades" value={v.enfermedades} onInput={(enfermedades) => set({ enfermedades })} />
    <Area label="Cirugías y lesiones" value={v.antecedentes} onInput={(antecedentes) => set({ antecedentes })} />
    <div class="dos">
      <In label="Previsión" value={v.prevision} onInput={(prevision) => set({ prevision })} />
      <In label="Centro de atención" value={v.centro} onInput={(centro) => set({ centro })} />
    </div>
    <Area label="Observaciones" value={v.observaciones} onInput={(observaciones) => set({ observaciones })} />
    <Guardar dirty={b.dirty} onSave={async () => { await send(urlDe(persona, 'salud'), v); await alDia(); again(); }}>Guardar ficha médica</Guardar>
    <p class="nota">Se guarda cifrada. Queda anotado quién la abre y quién la cambia.</p>
    <Pie f={f} />
  </>;
}

// ---------- Documentos ----------

export const EXT: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

export function Documentos({ persona }: { persona: string }) {
  const own = persona === session.value?.id;
  const { v: l, err, again } = usePedido<Documento[]>(persona, 'documentos', mio.value.rev >= 0 ? mio.value.docs : null);
  const [add, setAdd] = useState(false);
  const [n, setN] = useState({ tipo: 'curso', nombre: '', emitido: '', vence: '', sin_vencimiento: false });
  const [file, setFile] = useState<File | null>(null);
  const [fail, setFail] = useState('');
  const [busy, setBusy] = useState(false);
  if (!l) return <Falta err={err} />;
  const reload = async () => { await alDia(); again(); };
  const upload = (id: string, f: File) => req(`/api/gestion/documentos/${id}`, { method: 'PUT', body: f, ms: 300_000 });
  const open = async (d: Documento) => {
    try { await download(new File([await (await req(`/api/gestion/documentos/${d.id}`, { ms: 120_000 })).blob()], `${d.nombre.replace(/[\\/:*?"<>|]/g, '-')}.${EXT[d.mime!] ?? 'bin'}`, { type: d.mime! })); } catch (e) { toast(sinSenal(e), 'error'); }
  };
  const run = async (f: () => Promise<void>) => {
    setBusy(true); setFail('');
    try { await f(); } catch (e) { setFail(sinSenal(e)); }
    setBusy(false);
  };
  return <>
    {!l.length && <p class="nota">Aún no hay cursos ni documentos.</p>}
    <ul class="documentos">{l.map((d) => { const v = vence(d.vence); return (
      <li key={d.id}>
        <p><b>{d.nombre}</b><small>{nombreDe(DOCUMENTOS, d.tipo)}{d.emitido ? ` · del ${fecha(d.emitido)}` : ''}</small>{d.sin_vencimiento ? <small>Sin vencimiento</small> : v && <small class={v.mal ? 'aviso' : ''}>{v.texto}</small>}</p>
        <div class="botones">
          {d.mime ? <button type="button" onClick={() => void open(d)}><Icon n="descarga" />Abrir archivo</button>
            : d.quita && <label class="boton">Agregar archivo<input type="file" accept="application/pdf,image/*" onChange={(e) => { const f = e.currentTarget.files?.[0]; if (f) void run(async () => { await upload(d.id, f); await reload(); }); }} /></label>}
        </div>
        {d.quita && <Delete what={d.nombre} solo onDelete={() => void run(async () => { await send(`/api/gestion/documentos/${d.id}/quitar`, {}); await reload(); })} />}
      </li>
    ); })}</ul>
    {fail && <p class="error" role="alert">{fail}</p>}
    {(own || can('personal').write === 'todo') && (add ? <form class="tarjeta" onSubmit={(e) => { e.preventDefault(); void run(async () => {
      const { id } = await send<{ id: string }>(`/api/gestion/personas/${persona}/documentos`, n);
      // El documento ya quedó anotado: si el archivo falla, se puede agregar después.
      setAdd(false); setN({ tipo: 'curso', nombre: '', emitido: '', vence: '', sin_vencimiento: false });
      try { if (file) await upload(id, file); toast('Documento guardado'); } finally { setFile(null); await reload(); }
    }); }}>
      <Choice label="Tipo" value={n.tipo} options={DOCUMENTOS} onChange={(tipo) => setN({ ...n, tipo })} />
      <In label="Nombre del documento" max={120} value={n.nombre} onInput={(nombre) => setN({ ...n, nombre })} />
      <div class="dos">
        <In label="Fecha de emisión" type="date" value={n.emitido} onInput={(emitido) => setN({ ...n, emitido })} />
        {!n.sin_vencimiento && <In label="Vence" type="date" value={n.vence} onInput={(x) => setN({ ...n, vence: x })} />}
      </div>
      <Toggle label="Sin vencimiento" value={n.sin_vencimiento} onChange={(x) => setN({ ...n, sin_vencimiento: x, vence: x ? '' : n.vence })} />
      <Field label="Archivo" hint="PDF o foto, hasta 15 MB. Puedes agregarlo después"><input type="file" accept="application/pdf,image/*" onChange={(e) => setFile(e.currentTarget.files?.[0] ?? null)} /></Field>
      <button class="principal" disabled={busy || !n.nombre.trim()}>{busy ? 'Guardando…' : 'Guardar documento'}</button>
      <button type="button" onClick={() => setAdd(false)}>Cancelar</button>
    </form> : <button type="button" onClick={() => setAdd(true)}><Icon n="mas" />Agregar curso o documento</button>)}
  </>;
}

// ---------- Actividades ----------

const pad = (n: number) => String(n).padStart(2, '0');
const toInput = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };

export function ActoForm({ id, listo }: { id?: string; listo: (id: string) => void }) {
  const old = actos.value.find((a) => a.id === id);
  const all = can('asistencia').write === 'todo';
  const mine = session.value?.cordada ?? '';
  const [v, setV] = useState<Omit<Acto, 'actualizado'>>(old ?? {
    id: crypto.randomUUID(), titulo: '', tipo: 'academia', inicio: Math.ceil(Date.now() / 1_800_000) * 1_800_000, duracion: 120, lugar: '', objeto: '', equipo: '', cordada: all ? '*' : mine, obliga: true, estado: 'citado',
  });
  const set = (x: Partial<Acto>) => setV((o) => ({ ...o, ...x }));
  const owners: [string, string][] = all ? [['*', 'Todo el grupo'], ...EQUIPOS.map((e): [string, string] => [e[0], e[1]]), ...(old?.cordada === '' ? [['', 'Solo el mando'] as [string, string]] : []), ...cordadas.value.map((c) => [c.id, `${c.code} · ${c.name}`] as [string, string])] : [[mine, ownerName(mine)]];
  const equipo = EQUIPOS.find((e) => e[0] === v.cordada);
  const solos = equipo && !(roster.value?.people ?? []).some((p) => p.active && integra(equipo[0], p.id)) ? `Todavía nadie forma ${equipo[2] === 'gerencia' ? 'la gerencia' : 'la mesa técnica'}. Se define en la ventana de Gestión: Cargos, «Integra ${equipo[2] === 'gerencia' ? 'la gerencia' : 'la mesa técnica'}».` : '';
  return <>
    <In label="Actividad" max={120} value={v.titulo} onInput={(titulo) => set({ titulo })} />
    <div class="dos">
      <Select label="Tipo de actividad" value={v.tipo} options={tiposPara(v.tipo)} onChange={(t) => set({ tipo: t as Tipo })} />
      <Select label="A quién cita" value={v.cordada} options={owners} onChange={(cordada) => set({ cordada })} />
      <Field label="Fecha y hora"><input type="datetime-local" value={toInput(v.inicio)} onInput={(e) => { const t = new Date(e.currentTarget.value).getTime(); if (Number.isFinite(t)) set({ inicio: t }); }} /></Field>
      <Num label="Duración" unit="horas" step={0.5} max={720} value={v.duracion / 60} onChange={(h) => set({ duracion: Math.round(h * 60) })} />
    </div>
    {solos && <p class="aviso-campo" role="alert">{solos}</p>}
    <In label="Lugar" value={v.lugar} onInput={(lugar) => set({ lugar })} />
    <Area label="Información / motivo" value={v.objeto} onInput={(objeto) => set({ objeto })} />
    <Area label="Equipamiento que hay que llevar" value={v.equipo} onInput={(equipo) => set({ equipo })} />
    <Toggle label="Lista de obligación" hint="Cuenta para el porcentaje de asistencia. Apagado: lista de abono" value={v.obliga} onChange={(obliga) => set({ obliga })} />
    <button type="button" class="principal" disabled={!v.titulo.trim() || !!solos} onClick={() => { guardarActo({ ...v, titulo: v.titulo.trim() }); toast(old ? 'Actividad guardada' : 'Citación creada'); listo(v.id); }}>{old ? 'Guardar actividad' : 'Crear citación'}</button>
  </>;
}

/** Lo que dice una citación: cuándo, dónde, para qué, con qué y por cuánto. */
export const DatosActo = ({ a }: { a: Acto }) => (
  <Facts rows={([
    ['Cuándo', cuando(a.inicio)], ['Duración', a.duracion ? `${String(a.duracion / 60).replace('.', ',')} h` : ''], ['Dónde', a.lugar], ['Información / motivo', a.objeto], ['Equipamiento', a.equipo],
    ['Citados', aQuien(a.cordada)], ['Lista', a.obliga ? 'De obligación' : 'De abono'], ...(a.por ? [['Citó', a.por]] : []),
  ] as [string, string][]).filter((x) => x[1])} />
);

function Persona({ a, p, edit }: { a: Acto; p: Person; edit: boolean }) {
  const f = fila(a.id, p.id);
  const said = f?.asiste === true ? 'Avisó que asiste' : f?.asiste === false ? `Avisó que no asiste${f.excusa ? `: ${f.excusa}` : ''}` : '';
  return (
    <li>
      <p><b>{p.code} · {p.name}</b>{said && <small>{said}</small>}</p>
      {edit ? <div class="marcas" role="group" aria-label={`Asistencia de ${p.name}`}>{MARCAS.map(([m, l]) => (
        <button type="button" key={m} class={m} aria-pressed={f?.estado === m} onClick={() => marcar(a, [p.id], f?.estado === m && a.estado !== 'cerrado' ? null : m)}>{l}</button>
      ))}</div> : <b class={`marca ${f?.estado ?? ''}`}>{nombreDe(MARCAS, f?.estado) || 'Sin marcar'}</b>}
      {edit && f?.estado === 'justificado' ? <input aria-label={`Motivo de ${p.name}`} placeholder="Motivo" maxLength={300} value={motivoDe(f)} onChange={(e) => marcar(a, [p.id], 'justificado', e.currentTarget.value)} /> : motivoDe(f) && <small>Motivo: {motivoDe(f)}</small>}
    </li>
  );
}

/** La lista de una actividad: se pasa también sin señal. */
export function Lista({ a }: { a: Acto }) {
  const [ask, setAsk] = useState(false);
  const people = citados(a);
  const mineW = can('asistencia').write;
  const open = a.estado === 'citado' || (a.estado === 'cerrado' && mineW === 'todo');
  const can_ = (p: Person) => open && marcable(p) && (mineW === 'todo' || cita(a, p));
  const left = people.filter((p) => can_(p) && !fila(a.id, p.id)?.estado);
  const n = (m: Marca) => people.filter((p) => fila(a.id, p.id)?.estado === m).length;
  const close = puedeListar(a);
  return <>
    <p class="totales" aria-live="polite">{MARCAS.map(([m, l], i) => <span key={m}>{i ? ' · ' : ''}<b>{n(m)}</b> {l.toLowerCase()}{n(m) === 1 ? '' : 's'}</span>)}{left.length ? <> · <b>{left.length}</b> sin marcar</> : ''}</p>
    {a.estado === 'anulado' && <p class="error">Esta actividad se anuló.</p>}
    {left.length > 1 && a.estado === 'citado' && <button type="button" onClick={() => marcar(a, left.map((p) => p.id), 'presente')}>Marcar a los {left.length} restantes como presentes</button>}
    <ul class="lista-asistencia">{people.map((p) => <Persona key={p.id} a={a} p={p} edit={can_(p)} />)}</ul>
    {!people.length && <p class="nota">No hay personas citadas.</p>}
    {close && a.estado === 'citado' && (ask ? <div class="confirmar" role="alertdialog" aria-label="¿Cerrar la lista?">
      <p>¿Cerrar la lista?{left.length ? ` Quedan ${left.length} sin marcar: figurarán ausentes, o justificados si avisaron su motivo.` : ''}</p>
      <div class="botones"><button type="button" class="acento" onClick={() => { guardarActo({ ...a, estado: 'cerrado' }); setAsk(false); }}>Cerrar lista</button><button type="button" onClick={() => setAsk(false)}>Seguir marcando</button></div>
    </div> : <button type="button" class="acento" onClick={() => setAsk(true)}>Cerrar lista</button>)}
    {a.estado === 'cerrado' && <p class="nota">Lista cerrada{a.cerrado ? ` el ${cuando(a.cerrado)}` : ''}.{mineW === 'todo' ? ' Si corriges una marca, queda anotado.' : ''}</p>}
    {a.estado === 'cerrado' && mineW === 'todo' && <button type="button" onClick={() => guardarActo({ ...a, estado: 'citado' })}>Volver a abrir la lista</button>}
  </>;
}

export const ESTADO: Record<Acto['estado'], string> = { citado: 'Abierta', cerrado: 'Cerrada', anulado: 'Anulada' };

/** Asistencia de una persona, con su historial. */
export function AsistenciaDe({ persona }: { persona: string }) {
  const c = cuenta(persona);
  const l = actos.value.filter((a) => a.estado === 'cerrado' && fila(a.id, persona)?.estado);
  return <>
    <div class="cifras">
      <p><b>{c.pct === null ? '—' : `${c.pct}%`}</b><small>Asistencia a listas de obligación</small></p>
      <p><b>{c.presentes}</b><small>de {c.total} presente</small></p>
      <p><b>{c.justificadas}</b><small>justificadas</small></p>
      <p><b>{c.abono}</b><small>de abono</small></p>
    </div>
    {c.seguidas >= 3 && <p class="error">{c.seguidas} ausencias seguidas sin justificar.</p>}
    {!l.length && <p class="nota">Todavía no hay listas cerradas.</p>}
    <ul class="historial">{l.map((a) => { const f = fila(a.id, persona)!; return (
      <li key={a.id}><p><b>{a.titulo}</b><small>{nombreDe(TIPOS, a.tipo)} · {cuando(a.inicio)}{a.obliga ? '' : ' · abono'}</small>{motivoDe(f) && <small>Motivo: {motivoDe(f)}</small>}</p><b class={`marca ${f.estado}`}>{nombreDe(MARCAS, f.estado)}</b></li>
    ); })}</ul>
  </>;
}

// ---------- Organigrama ----------

/** Cargos con quienes los cumplen, cada uno debajo de aquel del que depende. */
export function Tree({ pick, current }: { pick?: (k: Cargo) => void; current?: string }) {
  const o = mio.value.cargos;
  if (!o) return <p class="nota">El organigrama se descargará cuando haya señal.</p>;
  const shown = o.cargos.filter((k) => k.activo || pick);
  const level = (parent: string | null, seen: string[]): ComponentChildren => {
    // Un cargo cuyo superior se cerró queda arriba: nadie desaparece del organigrama.
    const l = shown.filter((k) => !seen.includes(k.id) && (parent === null ? !k.depende || !shown.some((x) => x.id === k.depende) : k.depende === parent));
    return l.length ? <ul>{l.map((k) => { const who = o.titulares.filter((t) => t.cargo === k.id); const body = <>
      <b>{k.nombre}{k.activo ? '' : ' (cerrado)'}</b>
      <small>{who.length ? who.map((t) => `${t.name}${t.suplente ? ' (suplente)' : ''}`).join(', ') : 'Sin asignar'}</small>
    </>; return <li key={k.id}>{pick ? <button type="button" aria-pressed={current === k.id} onClick={() => pick(k)}>{body}</button> : <p>{body}</p>}{level(k.id, [...seen, k.id])}</li>; })}</ul> : null;
  };
  return <div class="organigrama">{level(null, [])}</div>;
}
