/** Ventana de gestión: personal, cargos, asistencia y material, para quienes los llevan desde un computador. */
import { computed, signal } from '@preact/signals';
import { useEffect, useState } from 'preact/hooks';
import { can, cordadaName, cordadas, inCordada, invitationText, ROLES, roster, session, type Cordada, type Permiso, type Person, type Role, type Scope } from '../equipo';
import { escritorio, localKey } from '../escritorio';
import {
  actos, aQuien, APTITUD, cargosDe, cita, citados, cuando, cuenta, falla, fecha, fila, guardarActo, hoy, MARCAS, miCargo, mio, motivoDe, nombreCargo, nombreDe, puedeListar, refrescar, TIPOS, urlDe, vence,
  type Acto, type Anotacion, type Cargo, type Resumen,
} from '../gestion';
import { Icon } from '../icons';
import { dismiss, settings, toast, toasts } from '../state';
import { enter, link, logout, pendingMarks, renewKey, req, saveCordada, savePerson, send, serverOrigin } from '../sync';
import { Choice, copy, Field, Select, Toggle } from './forms';
import { Anotar, ArticuloForm, DetalleArticulo, Importar, Inventario, MaterialACargo, Revisar, veBodega } from './bodega';
import { ActoForm, AsistenciaDe, CAMPOS_FICHA, DatosActo, Documentos, ESTADO, FichaMedica, FichaPersonal, In, Lista, sinSenal, Tree } from './gestion';
import { Activar, DetalleActivacion, Movilizaciones } from './activaciones';
import { sinResponder } from '../movilizacion';
import { Formulario, olvidarBorradores } from './formularios';
import { Datos, Firma, Impresa, imprimir, Membrete, olvidarHoja } from './impresion';
import { ir, planilla, vista, Volver } from './marco';

/** Resumen de cada persona según lo que puede ver quien mira. Solo en memoria. */
const resumen = signal<Resumen[]>([]);
const de = (id: string) => resumen.value.find((r) => r.id === id);
export async function cargarResumen() {
  if (can('personal').read === 'nada' && can('salud').read === 'nada') { resumen.value = []; return; }
  resumen.value = (await (await req('/api/gestion/personas')).json()) as Resumen[];
}

/** Lo que conviene saber de alguien antes de ponerlo en la nómina. */
function noApta(id: string) {
  const r = de(id);
  if (!r || r.salud === undefined) return '';
  if (!r.salud || r.salud.aptitud === 'sin_evaluar') return 'Sin evaluación médica';
  return r.salud.aptitud === 'no_apto' ? 'Ficha médica: no apto' : vence(r.salud.vence)?.mal ? `Ficha médica: ${vence(r.salud.vence)!.texto.toLowerCase()}` : '';
}

const verPersonal = computed(() => can('personal').read !== 'nada' || can('salud').read !== 'nada' || can('asistencia').read === 'todo' || can('cargos').write === 'todo');
const verLibro = computed(() => can('asistencia').read !== 'nada');

// ---------- Ingreso ----------

function Ingreso() {
  // Quien entre después parte del inicio, no de la ficha que dejó abierta otra persona.
  useEffect(() => { vista.value = { v: 'personal' }; resumen.value = []; olvidarBorradores(); olvidarHoja(); }, []);
  const [name, setName] = useState(settings.value.name);
  const [key, setKey] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async (f: () => Promise<void>) => {
    setBusy(true); setErr('');
    try { await f(); } catch (e) { setErr(sinSenal(e)); }
    setBusy(false);
  };
  return <main class="ingreso"><div>
    <h1>Gestión del grupo</h1>
    <p>Personal, cargos, asistencia, movilizaciones e inventario. Usa el mismo código y clave que en RAnav.</p>
    <form onSubmit={(e) => { e.preventDefault(); void go(() => enter(name, key)); }}>
      <label class="campo"><span>Tu código o nombre</span><input value={name} autocomplete="username" maxLength={60} placeholder="P1" onInput={(e) => setName(e.currentTarget.value)} /></label>
      <label class="campo"><span>Tu clave</span><input type="password" value={key} autocomplete="current-password" onInput={(e) => setKey(e.currentTarget.value)} /></label>
      {err && <p class="error" role="alert">{err}</p>}
      <button class="principal" disabled={busy || !name.trim() || !key}>{busy ? 'Ingresando…' : 'Ingresar'}</button>
    </form>
    {escritorio && <>
      <p class="nota">¿Es la primera vez? Este es el computador del servidor: puedes entrar como administración para crear a las personas. El sistema pedirá permiso.</p>
      <button type="button" disabled={busy} onClick={() => void go(async () => enter(name.trim() || 'Administración', await localKey()))}>Administrar desde este computador</button>
    </>}
  </div></main>;
}

// ---------- Marco ----------

export function Oficina() {
  const m = session.value;
  useEffect(() => { void cargarResumen().catch(() => {}); }, [mio.value.rev, m?.id, JSON.stringify(m?.permisos)]);
  if (!m) return <><Ingreso /><Tostadas /></>;
  const v = vista.value;
  const on = (x: string) => (x === 'asistencia' ? ['asistencia', 'acto', 'citar'] : x === 'personal' ? ['personal', 'nueva', 'cordadas'] : x === 'inventario' ? ['inventario', 'articulo', 'articulo_form', 'anotar', 'revisar', 'importar'] : x === 'movilizaciones' ? ['movilizaciones', 'activacion', 'activar', 'formulario'] : ['cargos']).includes(v.v) ? 'page' : undefined;
  const mine = v.v === 'personal' && v.id === m.id;
  const estado = { local: 'Sin conexión', sin_senal: 'Sin conexión con el servidor', sincronizando: 'Actualizando…', al_dia: 'Al día', error: 'Con errores' }[link.value];
  return <div class="oficina">
    <nav aria-label="Secciones">
      <p class="marca-app"><Icon n="puesto_mando" /><b>Gestión del grupo</b></p>
      {verPersonal.value && <button type="button" aria-current={mine ? undefined : on('personal')} onClick={ir({ v: 'personal' })}><Icon n="equipo" />Personal</button>}
      <button type="button" aria-current={on('cargos')} onClick={ir({ v: 'cargos' })}><Icon n="operacion" />Cargos</button>
      <button type="button" aria-current={on('asistencia')} onClick={ir({ v: 'asistencia' })}><Icon n="calendario" />Asistencia</button>
      <button type="button" aria-current={on('movilizaciones')} onClick={ir({ v: 'movilizaciones' })}><Icon n="puesto_mando" />Movilizaciones{sinResponder.value.length > 0 && <b class="cuantos">{sinResponder.value.length}</b>}</button>
      {veBodega() && <button type="button" aria-current={on('inventario')} onClick={ir({ v: 'inventario' })}><Icon n="caja" />Inventario</button>}
      {m.id && <button type="button" aria-current={mine ? 'page' : undefined} onClick={ir({ v: 'personal', id: m.id })}><Icon n="persona" />Mi perfil</button>}
      <div class="quien">
        <b>{`${m.code} ${m.name}`.trim()}</b><small>{miCargo(m).join(', ')}</small>
        <small class={`enlace ${link.value}`}><i />{pendingMarks.value ? `${pendingMarks.value} por enviar` : estado}</small>
        <button type="button" onClick={() => void logout()}>Cerrar sesión</button>
      </div>
    </nav>
    <main>
      {falla.value && <p class="error" role="alert">{falla.value}</p>}
      <Contenido />
    </main>
    <Tostadas />
    <Impresa />
  </div>;
}

function Contenido() {
  const v = vista.value;
  switch (v.v) {
    case 'personal': {
      const p = v.id && roster.value?.people.find((x) => x.id === v.id);
      return p ? <Detalle key={p.id} p={p} tab={v.tab} /> : verPersonal.value ? <Personas /> : <Actividades />;
    }
    case 'nueva': return <Acceso />;
    case 'cordadas': return <Cordadas />;
    case 'cargos': return <Cargos id={v.id} />;
    case 'asistencia': return v.tab === 'libro' && verLibro.value ? <LibroAsistencia /> : <Actividades />;
    case 'inventario': return <Inventario tab={v.tab} />;
    case 'articulo': return <DetalleArticulo key={v.id} id={v.id} />;
    case 'articulo_form': return <ArticuloForm key={v.id ?? ''} id={v.id} />;
    case 'anotar': return <Anotar ids={v.ids} />;
    case 'revisar': return <Revisar key={v.id} id={v.id} />;
    case 'importar': return <Importar />;
    case 'movilizaciones': return <Movilizaciones />;
    case 'activacion': return <DetalleActivacion key={v.id} id={v.id} alerta={noApta} />;
    case 'activar': return <Activar id={v.id} />;
    case 'formulario': return <Formulario key={v.id} id={v.id} tipo={v.tipo} activacion={v.activacion} fichas={(p) => de(p)?.personal} />;
    case 'acto': return <Actividad key={v.id} id={v.id} />;
    case 'citar': return <section class="angosto"><Volver a={v.id ? { v: 'acto', id: v.id } : { v: 'asistencia' }} texto="Asistencia" /><h1>{v.id ? 'Editar actividad' : 'Citar a una actividad'}</h1><ActoForm key={v.id ?? ''} id={v.id} listo={(id) => { vista.value = { v: 'acto', id }; }} /></section>;
  }
}

const Tostadas = () => <div class="tostadas" role="status">{toasts.value.map((t) => <div key={t.id} class={t.kind}><span>{t.text}</span>{t.action && <button type="button" onClick={() => { t.action!.run(); dismiss(t.id); }}>{t.action.label}</button>}<button type="button" aria-label="Cerrar aviso" onClick={() => dismiss(t.id)}><Icon n="cerrar" size={18} /></button></div>)}</div>;

// ---------- Personal ----------

const cargoDe = (p: Person) => [nombreCargo(p.role), ...cargosDe(p.id).map((t) => nombreCargo(t.cargo) + (t.suplente ? ' (suplente)' : ''))].filter(Boolean).join(', ');

function Personas() {
  const [q, setQ] = useState('');
  const [c, setC] = useState('todas');
  const [off, setOff] = useState(false);
  const all = roster.value?.people ?? [];
  const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const l = all.filter((p) => (off ? !p.active : p.active) && (c === 'todas' || (p.cordada ?? '') === c) && norm(`${p.code} ${p.name} ${cargoDe(p)}`).includes(norm(q.trim())));
  const contact = can('personal').read !== 'nada', health = can('salud').read !== 'nada', list = verLibro.value;
  const out = all.filter((p) => !p.active).length;
  return <section>
    <header><h1>Personal <span class="cuenta">{all.filter((p) => p.active).length}</span></h1>
      {can('personal').write === 'todo' && <button type="button" class="acento" onClick={ir({ v: 'nueva' })}><Icon n="mas" />Agregar persona</button>}</header>
    {can('cargos').write === 'todo' && <PestanasPersonal en="personal" />}
    <div class="filtros">
      <Field label="Buscar"><input type="search" value={q} placeholder="Nombre, código o cargo" onInput={(e) => setQ(e.currentTarget.value)} /></Field>
      <Select label="Cordada" value={c} options={[['todas', 'Todas'], ['', 'Mando'], ...cordadas.value.map((x) => [x.id, `${x.code} · ${x.name}`] as const)]} onChange={setC} />
      {out > 0 && <Toggle label={`Sin acceso (${out})`} value={off} onChange={setOff} />}
    </div>
    {!all.length ? <p class="nota">Todavía no hay personas. Crea primero las cordadas y después agrega a cada integrante.</p> : !l.length && <p class="nota">Nadie coincide con esa búsqueda.</p>}
    {l.length > 0 && <div class="tabla"><table>
      <thead><tr><th>Código</th><th>Nombre</th><th>Cargo</th><th>Cordada</th>{contact && <th>Teléfono</th>}{list && <th class="n">Asistencia</th>}{health && <th>Ficha médica</th>}{contact && <th>Documentos</th>}</tr></thead>
      <tbody>{l.map((p) => {
        const r = de(p.id);
        const a = cuenta(p.id);
        const med = r?.salud && vence(r.salud.vence);
        const docs = (r?.vencimientos ?? []).filter((x) => vence(x[1])?.mal);
        return <tr key={p.id} onClick={ir({ v: 'personal', id: p.id })}>
          <td class="mono">{p.code}</td><td class="junto"><button type="button" class="enlace-fila">{p.name}</button></td><td>{cargoDe(p)}</td><td>{p.cordada ? cordadaName(p.cordada) : 'Mando'}</td>
          {contact && <td class="junto">{r?.personal?.telefono || <small>Sin registrar</small>}</td>}
          {list && <td class={`n${a.pct !== null && a.pct < MINIMO ? ' mal' : ''}`}>{a.pct === null ? '—' : `${a.pct}%`}</td>}
          {health && <td class={med?.mal || r?.salud?.aptitud === 'no_apto' ? 'mal' : ''}>{r?.salud === undefined ? '—' : r.salud === null ? 'Vacía' : `${nombreDe(APTITUD, r.salud.aptitud)}${med ? `. ${med.texto}` : ''}`}</td>}
          {contact && <td class={docs.length ? 'mal' : ''}>{docs.length ? docs.map((d) => `${d[0]}: ${vence(d[1])!.texto.toLowerCase()}`).join('; ') : r?.vencimientos?.length ? 'Al día' : '—'}</td>}
        </tr>;
      })}</tbody>
    </table></div>}
  </section>;
}

const PestanasPersonal = ({ en }: { en: 'personal' | 'cordadas' }) => <div class="pestanas" role="tablist">{([['personal', 'Personas'], ['cordadas', 'Cordadas']] as const).map(([v, l]) => <button type="button" role="tab" key={v} aria-selected={en === v} onClick={ir({ v })}>{l}</button>)}</div>;

function Cordadas() {
  const all = roster.value?.cordadas ?? [];
  const [e, setE] = useState<Partial<Cordada> | null>(null);
  const [err, setErr] = useState('');
  const people = (id: string) => (roster.value?.people ?? []).filter((p) => p.active && p.cordada === id);
  return <section>
    <header><h1>Personal</h1><button type="button" class="acento" onClick={() => setE({ name: '', code: '', active: true })}><Icon n="mas" />Agregar cordada</button></header>
    <PestanasPersonal en="cordadas" />
    {e && <form class="tarjeta angosto" onSubmit={async (ev) => {
      ev.preventDefault(); setErr('');
      try { const c = await saveCordada({ ...e, id: e.id ?? '' }); toast(`Guardada: ${c.code} ${c.name}`); setE(null); } catch (x) { setErr(sinSenal(x)); }
    }}>
      <div class="dos"><In label="Nombre de la cordada" max={60} hint="Vacío: Cordada y su número" value={e.name ?? ''} onInput={(name) => setE({ ...e, name })} /><In label="Código" max={12} hint="Vacío: C1, C2, C3…" value={e.code ?? ''} onInput={(code) => setE({ ...e, code })} /></div>
      {e.id && <Toggle label="En servicio" hint="Lo que registró se conserva" value={!!e.active} onChange={(active) => setE({ ...e, active })} />}
      {err && <p class="error" role="alert">{err}</p>}
      <div class="botones"><button class="acento">Guardar cordada</button><button type="button" onClick={() => setE(null)}>Cancelar</button></div>
    </form>}
    {!all.length ? <p class="nota">Todavía no hay cordadas.</p> : <div class="tabla"><table><thead><tr><th>Código</th><th>Nombre</th><th>Integrantes</th><th>Estado</th></tr></thead>
      <tbody>{all.map((c) => <tr key={c.id} onClick={() => setE(c)}><td class="mono">{c.code}</td><td><button type="button" class="enlace-fila">{c.name}</button></td><td>{people(c.id).map((p) => p.name).join(', ') || 'Nadie'}</td><td>{c.active ? 'En servicio' : 'Fuera de servicio'}</td></tr>)}</tbody></table></div>}
  </section>;
}

function Detalle({ p, tab }: { p: Person; tab?: string }) {
  const own = p.id === session.value?.id;
  const tabs = ([
    ['ficha', 'Ficha personal', own || can('personal').read !== 'nada'],
    ['salud', 'Ficha médica', own || can('salud').read !== 'nada' || !session.value?.id],
    ['documentos', 'Cursos y documentos', own || can('personal').read !== 'nada'],
    ['material', 'Hoja de cargo', own || can('hojas').read !== 'nada'],
    ['asistencia', 'Asistencia', own || verLibro.value],
    ['acceso', 'Acceso y cargos', can('cargos').write === 'todo' || can('personal').write === 'todo'],
    ['historial', 'Historial', own || can('cargos').read === 'todo'],
  ] as [string, string, boolean][]).filter((t) => t[2]);
  const t = tabs.find((x) => x[0] === tab)?.[0] ?? tabs[0]?.[0];
  return <section class="angosto">
    {!own && <Volver a={{ v: 'personal' }} texto="Personal" />}
    <h1>{p.name}</h1>
    <p class="estado"><b>{p.code}</b> · {cargoDe(p)}{p.cordada ? ` · ${cordadaName(p.cordada)}` : ''}{p.active ? '' : ' · sin acceso'}</p>
    <div class="pestanas" role="tablist">{tabs.map(([id, l]) => <button type="button" role="tab" key={id} aria-selected={t === id} onClick={ir({ v: 'personal', id: p.id, tab: id })}>{l}</button>)}</div>
    <div class="contenido" role="tabpanel" key={t}>
      {t === 'ficha' && <FichaPersonal persona={p.id} />}
      {t === 'salud' && <FichaMedica persona={p.id} />}
      {t === 'documentos' && <Documentos persona={p.id} />}
      {t === 'material' && <MaterialACargo p={p} />}
      {t === 'asistencia' && <AsistenciaDe persona={p.id} />}
      {t === 'acceso' && <><DatosAcceso p={p} />{can('cargos').write === 'todo' && <OtrosCargos p={p} />}</>}
      {t === 'historial' && <Historial persona={p.id} />}
    </div>
  </section>;
}

const Acceso = () => <section class="angosto"><Volver a={{ v: 'personal' }} texto="Personal" /><h1>Agregar persona</h1><DatosAcceso /></section>;

/** Crear a alguien o cambiar su cargo de base, su cordada y su acceso. Reglas del servidor: solo quien administra da mando o quita accesos. */
function DatosAcceso({ p: old }: { p?: Person }) {
  const boss = can('cargos').write === 'todo';
  const [p, setP] = useState<Partial<Person> & { role: Role }>(old ?? { name: '', code: '', role: 'rescatista', cordada: cordadas.value.length === 1 ? cordadas.value[0].id : null, admin: false, active: true });
  const [made, setMade] = useState<{ person: Person; key: string } | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (x: Partial<Person>) => setP((v) => ({ ...v, ...x }));
  const run = async (f: () => Promise<void>) => {
    setBusy(true); setErr('');
    try { await f(); await refrescar(); } catch (e) { setErr(sinSenal(e)); }
    setBusy(false);
  };
  if (made) return <div class="tarjeta">
    <p>Envíale su invitación ahora: <b>la clave no se vuelve a mostrar.</b></p>
    {/^http:/.test(serverOrigin()) && <p class="error">Esta invitación solo sirve en este computador: falta publicar el servidor en internet.</p>}
    <dl class="datos"><div><dt>Código</dt><dd>{made.person.code}</dd></div><div><dt>Clave</dt><dd class="mono">{made.key}</dd></div></dl>
    <div class="botones"><button type="button" class="acento" onClick={() => void copy(invitationText(serverOrigin(), made.person, made.key))}>Copiar invitación</button>
      <button type="button" onClick={() => { setMade(null); vista.value = { v: 'personal', id: made.person.id, tab: old ? 'acceso' : 'ficha' }; }}>{old ? 'Listo' : 'Completar su ficha'}</button></div>
  </div>;
  const needs = inCordada(p.role);
  return <>
    <div class="dos">
      <In label="Nombre" max={60} value={p.name ?? ''} onInput={(name) => set({ name })} />
      {boss ? <Select label="Cargo principal" value={p.role} options={ROLES.map(([r, l]) => [r, nombreCargo(r) || l] as const)} onChange={(role) => set({ role: role as Role })} />
        : <Field label="Cargo principal"><input disabled value={nombreCargo(p.role)} /></Field>}
      {needs && <Select label="Cordada" value={p.cordada ?? ''} options={[['', 'Elegir…'], ...cordadas.value.map((c) => [c.id, `${c.code} · ${c.name}`] as const)]} onChange={(c) => set({ cordada: c || null })} />}
      <In label="Código" max={16} hint={old ? undefined : 'Vacío: se asigna según el cargo'} value={p.code ?? ''} onInput={(code) => set({ code })} />
    </div>
    {needs && !cordadas.value.length && <button type="button" class="volver" onClick={ir({ v: 'cordadas' })}>Primero crea una cordada</button>}
    {boss && old && <Toggle label="Con acceso" hint="Al quitarlo deja de sincronizar y de recibir citaciones. Su historial se conserva" value={!!p.active} onChange={(active) => set({ active })} />}
    {boss && <Toggle label="Administra el sistema" hint="Crea personas, da claves y cambia permisos, sin importar su cargo. No da acceso a fichas médicas" value={!!p.admin} onChange={(admin) => set({ admin })} />}
    {err && <p class="error" role="alert">{err}</p>}
    <button type="button" class="principal" disabled={busy || !p.name?.trim() || (needs && !p.cordada)} onClick={() => run(async () => {
      const r = await savePerson({ ...p, cordada: needs ? p.cordada : null });
      if (r.key) setMade({ person: r.person, key: r.key }); else { setP(r.person); toast(`Guardado: ${r.person.code} ${r.person.name}`); }
    })}>{old ? 'Guardar cambios' : 'Crear acceso'}</button>
    {old && boss && <><button type="button" disabled={busy} onClick={() => run(async () => { const r = await renewKey(old.id); setMade({ person: old, key: r.key }); })}>Generar clave nueva</button>
      <p class="nota">La clave nueva cierra su sesión en el teléfono anterior: úsala si lo pierde.</p></>}
  </>;
}

const asignar = async (persona: string, l: { cargo: string; suplente: boolean }[]) => { await send(`/api/gestion/personas/${persona}/cargos`, l); await refrescar(); };
const actuales = (persona: string) => cargosDe(persona).map((t) => ({ cargo: t.cargo, suplente: t.suplente }));

function OtrosCargos({ p }: { p: Person }) {
  const now = actuales(p.id);
  const [err, setErr] = useState('');
  const put = async (cargo: string, how: string) => {
    setErr('');
    try { await asignar(p.id, [...now.filter((x) => x.cargo !== cargo), ...(how === 'no' ? [] : [{ cargo, suplente: how === 'suplente' }])]); toast('Cargos guardados'); } catch (e) { setErr(sinSenal(e)); }
  };
  return <div class="bloque"><h2>Otros cargos</h2>
    <p class="nota">Sus permisos se suman a los del cargo principal. Los cargos que deja quedan en su historial.</p>
    {err && <p class="error" role="alert">{err}</p>}
    {(mio.value.cargos?.cargos ?? []).filter((k) => !k.del_mapa && k.activo).map((k) => { const x = now.find((n) => n.cargo === k.id); return (
      <Choice key={k.id} label={k.nombre} value={x ? (x.suplente ? 'suplente' : 'titular') : 'no'} options={[['no', 'No'], ['titular', 'Titular'], ['suplente', 'Suplente']]} onChange={(h) => void put(k.id, h)} />
    ); })}
  </div>;
}

const QUE: Record<string, string> = {
  vio_salud: 'Abrió la ficha médica', ficha_medica: 'Cambió la ficha médica', ficha_personal: 'Cambió la ficha personal', documento: 'Agregó un documento', quita_documento: 'Quitó un documento',
  cargos: 'Cambió sus otros cargos', marca_tras_cierre: 'Cambió su asistencia en una lista cerrada', hoja_cargo: 'Cambió su hoja de cargo', recibe_cargo: 'Confirmó que recibió su material',
  nomina: 'Entró a la nómina de una activación', sale_nomina: 'Salió de la nómina de una activación', disponibilidad: 'El mando anotó su respuesta',
};
const CAMPO: Record<string, string> = {
  ...CAMPOS_FICHA, grupo_sanguineo: 'grupo sanguíneo', evaluacion: 'evaluación', vence: 'vencimiento', prevision: 'previsión',
};
function Historial({ persona }: { persona: string }) {
  const [l, setL] = useState<Anotacion[] | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { req(urlDe(persona, 'historial')).then((r) => r.json()).then(setL).catch((e) => setErr(sinSenal(e))); }, [persona, mio.value.rev]);
  if (!l) return <p class={err ? 'error' : 'nota'}>{err || 'Cargando…'}</p>;
  if (!l.length) return <p class="nota">Todavía no hay cambios.</p>;
  return <ul class="historial">{l.map((x, i) => <li key={i}><p><b>{QUE[x.que] ?? x.que}</b>
    {x.detalle && <small>{x.que.startsWith('ficha_') ? x.detalle.split(', ').map((c) => CAMPO[c] ?? c).join(', ') : x.detalle}</small>}</p><small>{x.quien}<br />{cuando(x.at)}</small></li>)}</ul>;
}

// ---------- Cargos ----------

const PERMISOS: [Permiso, string, string][] = [
  ['personal', 'Fichas personales y documentos', 'Contacto, emergencia, cursos'], ['salud', 'Fichas médicas', 'Cada apertura queda anotada'], ['asistencia', 'Asistencia', 'Citar, pasar lista y ver el libro'],
  ['cargos', 'Cargos y accesos', 'Crear personas, dar claves y cambiar permisos'], ['alertas', 'Alertas del mando', 'Enviarlas desde RAnav'], ['activaciones', 'Movilizaciones', 'Abrirlas, cambiar la fase y armar la nómina'],
  ['inventario', 'Inventario', 'Agregar, editar e importar artículos'], ['bitacoras', 'Bitácoras del material', 'Anotar usos y revisiones'], ['hojas', 'Hojas de cargo', 'Entregar y recibir material de cada persona'],
];

type Puesto = Pick<Cargo, 'id' | 'nombre' | 'depende' | 'activo'>;
/** Los cargos en el orden en que se leen, con su profundidad. */
function enOrden(l: Puesto[]): (Puesto & { nivel: number })[] {
  const out: (Puesto & { nivel: number })[] = [];
  const put = (parent: string | null, nivel: number) => {
    for (const k of l) if (!out.some((x) => x.id === k.id) && (parent === null ? !k.depende || !l.some((x) => x.id === k.depende) : k.depende === parent)) { out.push({ ...k, nivel }); put(k.id, nivel + 1); }
  };
  put(null, 0);
  return out;
}
/** Este cargo y todo lo que cuelga de él. */
const rama = (l: Puesto[], id: string): string[] => [id, ...l.filter((k) => k.depende === id).flatMap((k) => rama(l, k.id))];

/** Mover cargos en el organigrama: arrastrando, o con los botones. Nada cambia hasta guardar. */
function Estructura({ listo }: { listo: () => void }) {
  const [l, setL] = useState<Puesto[]>(() => enOrden(mio.value.cargos!.cargos));
  const [drag, setDrag] = useState('');
  const [over, setOver] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const shown = enOrden(l);
  const depend = (id: string, depende: string | null) => {
    if (depende === id || (depende && rama(l, id).includes(depende))) return;
    const k = l.find((x) => x.id === id)!;
    setL([...l.filter((x) => x.id !== id), { ...k, depende }]);
  };
  const siblings = (k: Puesto) => shown.filter((x) => x.nivel === shown.find((y) => y.id === k.id)!.nivel && (x.depende ?? '') === (k.depende ?? ''));
  const move = (k: Puesto, d: -1 | 1) => {
    const s = siblings(k);
    const other = s[s.findIndex((x) => x.id === k.id) + d];
    if (!other) return;
    const n = [...l];
    const [i, j] = [n.findIndex((x) => x.id === k.id), n.findIndex((x) => x.id === other.id)];
    [n[i], n[j]] = [n[j], n[i]];
    setL(n);
  };
  const drop = (to: string | null) => (e: DragEvent) => { e.preventDefault(); if (drag) depend(drag, to); setDrag(''); setOver(''); };
  const hover = (id: string) => (e: DragEvent) => { if (drag && !rama(l, drag).includes(id)) { e.preventDefault(); setOver(id); } };
  const save = async () => {
    setBusy(true); setErr('');
    try { await send('/api/gestion/cargos/orden', enOrden(l).map((k) => ({ id: k.id, depende: k.depende }))); await refrescar(); toast('Organigrama guardado'); listo(); } catch (e) { setErr(sinSenal(e)); }
    setBusy(false);
  };
  return <section>
    <header><h1>Modificar organigrama</h1><div class="botones"><button type="button" class="acento" disabled={busy} onClick={() => void save()}>{busy ? 'Guardando…' : 'Guardar organigrama'}</button><button type="button" disabled={busy} onClick={listo}>Cancelar</button></div></header>
    <p class="nota">Arrastra un cargo sobre aquel del que dependerá, o elígelo en la lista. Lo que cuelga de él se mueve también. Los permisos no cambian.</p>
    {err && <p class="error" role="alert">{err}</p>}
    <ul class="estructura">{shown.map((k) => { const s = siblings(k); const own = rama(l, k.id); return (
      <li key={k.id} draggable class={`${over === k.id ? 'destino' : ''}${drag === k.id ? ' moviendo' : ''}`} style={{ marginLeft: `${k.nivel * 28}px` }}
        onDragStart={(e) => { setDrag(k.id); e.dataTransfer?.setData('text/plain', k.id); }} onDragEnd={() => { setDrag(''); setOver(''); }} onDragOver={hover(k.id)} onDrop={drop(k.id)}>
        <b>{k.nombre}{k.activo ? '' : ' (cerrado)'}</b>
        <select aria-label={`${k.nombre} depende de`} value={k.depende ?? ''} onChange={(e) => depend(k.id, e.currentTarget.value || null)}><option value="">No depende de nadie</option>{shown.filter((x) => !own.includes(x.id)).map((x) => <option key={x.id} value={x.id}>Depende de {x.nombre}</option>)}</select>
        <button type="button" aria-label={`Subir ${k.nombre}`} disabled={s[0]?.id === k.id} onClick={() => move(k, -1)}>↑</button>
        <button type="button" aria-label={`Bajar ${k.nombre}`} disabled={s.at(-1)?.id === k.id} onClick={() => move(k, 1)}>↓</button>
      </li>); })}
    </ul>
    {drag && <p class={`suelta ${over === '-' ? 'destino' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver('-'); }} onDrop={drop(null)}>Suelta aquí para que no dependa de nadie</p>}
  </section>;
}

function Cargos({ id }: { id?: string }) {
  const edit = can('cargos').write === 'todo';
  const [move, setMove] = useState(false);
  const o = mio.value.cargos;
  const k = o?.cargos.find((x) => x.id === id);
  if (move && edit && o) return <Estructura listo={() => setMove(false)} />;
  return <section>
    <header><h1>Cargos</h1>{edit && <div class="botones"><button type="button" class="acento" onClick={ir({ v: 'cargos', id: 'nuevo' })}><Icon n="mas" />Crear cargo</button>{o && <button type="button" onClick={() => setMove(true)}>Modificar organigrama</button>}</div>}</header>
    <div class="partido">
      <Tree pick={edit ? (x) => { vista.value = { v: 'cargos', id: x.id }; } : undefined} current={id} />
      {edit && (k || id === 'nuevo' ? <Cargo_ key={id} k={k} /> : <p class="nota">Elige un cargo para ver y cambiar lo que permite hacer.</p>)}
    </div>
  </section>;
}

function Cargo_({ k }: { k?: Cargo }) {
  const o = mio.value.cargos!;
  const [v, setV] = useState<Cargo>(k ?? { id: '', nombre: '', depende: 'lider', del_mapa: false, activo: true, permisos: {} });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (x: Partial<Cargo>) => setV((a) => ({ ...a, ...x }));
  const run = async (f: () => Promise<unknown>, ok: string) => {
    setBusy(true); setErr('');
    try { await f(); await refrescar(); toast(ok); } catch (e) { setErr(sinSenal(e)); }
    setBusy(false);
  };
  const who = o.titulares.filter((t) => t.cargo === k?.id);
  const perm = (p: Permiso, x: { read?: Scope; write?: Scope }) => {
    const old = v.permisos[p] ?? { read: 'nada', write: 'nada' };
    const now = { ...old, ...x };
    // Quien registra, ve: si se quita ver, se quita registrar.
    const ORDER: Scope[] = ['nada', 'cordada', 'todo'];
    if (ORDER.indexOf(now.write) > ORDER.indexOf(now.read)) { if (x.write) now.read = now.write; else now.write = now.read; }
    set({ permisos: { ...v.permisos, [p]: now } });
  };
  return <div class="tarjeta">
    <h2>{k ? k.nombre : 'Cargo nuevo'}</h2>
    <In label="Nombre del cargo" max={60} value={v.nombre} onInput={(nombre) => set({ nombre })} />
    <Select label="Depende de" value={v.depende ?? ''} options={[['', 'Nadie'], ...o.cargos.filter((x) => x.id !== k?.id && x.activo).map((x) => [x.id, x.nombre] as const)]} onChange={(d) => set({ depende: d || null })} />
    <table class="permisos"><thead><tr><th>Permiso</th><th>Ver</th><th>Registrar</th></tr></thead><tbody>{PERMISOS.map(([p, l, hint]) => {
      const x = v.permisos[p] ?? { read: 'nada', write: 'nada' };
      const levels = (['nada', 'cordada', 'todo'] as Scope[]).filter((s) => s !== 'cordada' || !['cargos', 'alertas', 'activaciones', 'inventario', 'bitacoras'].includes(p)).map((s) => <option key={s} value={s}>{{ nada: 'No', cordada: 'Su cordada', todo: 'Todo el grupo' }[s]}</option>);
      return <tr key={p}><th scope="row">{l}<small>{hint}</small></th>
        <td><select aria-label={`Ver: ${l}`} value={x.read} onChange={(e) => perm(p, { read: e.currentTarget.value as Scope })}>{levels}</select></td>
        <td><select aria-label={`Registrar: ${l}`} value={x.write} onChange={(e) => perm(p, { write: e.currentTarget.value as Scope })}>{levels}</select></td></tr>;
    })}</tbody></table>
    <Toggle label="Integra la gerencia" hint="Se cita al elegir «Gerencia»" value={!!v.gerencia} onChange={(gerencia) => set({ gerencia })} />
    <Toggle label="Integra la mesa técnica" hint="Se cita al elegir «Mesa técnica»" value={!!v.mesa_tecnica} onChange={(mesa_tecnica) => set({ mesa_tecnica })} />
    {k && !k.del_mapa && <Toggle label="Cargo en uso" hint="Al cerrarlo deja de dar permisos. Su historial se conserva" value={v.activo} onChange={(activo) => set({ activo })} />}
    {err && <p class="error" role="alert">{err}</p>}
    <button type="button" class="principal" disabled={busy || !v.nombre.trim()} onClick={() => run(async () => { const r = await send<{ id: string }>('/api/gestion/cargos', v); if (!k) vista.value = { v: 'cargos', id: r.id }; }, 'Cargo guardado')}>{k ? 'Guardar cargo' : 'Crear cargo'}</button>
    {k && <div class="bloque"><h2>Quién lo cumple</h2>
      {!who.length && <p class="nota">Sin asignar.</p>}
      <ul class="historial">{who.map((t) => <li key={t.persona}><p><b>{t.code} · {t.name}</b>{t.suplente && <small>Suplente</small>}</p>
        {k.del_mapa ? <button type="button" onClick={ir({ v: 'personal', id: t.persona, tab: 'acceso' })}>Cambiar</button>
          : <button type="button" disabled={busy} onClick={() => run(() => asignar(t.persona, actuales(t.persona).filter((x) => x.cargo !== k.id)), 'Cargo quitado')}>Quitar</button>}</li>)}</ul>
      {k.del_mapa ? <p class="nota">Es un cargo principal: cada persona tiene uno. Se cambia en su ficha, en Acceso y cargos.</p>
        : k.activo && <Select label="Asignar a" value="" options={[['', 'Elegir persona…'], ...(roster.value?.people ?? []).filter((p) => p.active && !who.some((t) => t.persona === p.id)).map((p) => [p.id, `${p.code} · ${p.name}`] as const)]}
          onChange={(id) => { if (id) void run(() => asignar(id, [...actuales(id), { cargo: k.id, suplente: false }]), 'Cargo asignado'); }} />}
    </div>}
  </div>;
}

// ---------- Asistencia ----------

/** Bajo este porcentaje el reglamento del grupo pide revisar la permanencia. */
const MINIMO = 30;

const Cabecera = ({ libro }: { libro: boolean }) => <>
  <header><h1>Asistencia</h1>{can('asistencia').write !== 'nada' && <button type="button" class="acento" onClick={ir({ v: 'citar' })}><Icon n="mas" />Citar</button>}</header>
  {verLibro.value && <div class="pestanas" role="tablist"><button type="button" role="tab" aria-selected={!libro} onClick={ir({ v: 'asistencia' })}>Actividades</button><button type="button" role="tab" aria-selected={libro} onClick={ir({ v: 'asistencia', tab: 'libro' })}>Libro de asistencia</button></div>}
</>;

function Actividades() {
  const l = actos.value;
  const counts = (a: Acto) => {
    const people = (roster.value?.people ?? []).filter((p) => (p.active && cita(a, p)) || fila(a.id, p.id)?.estado);
    const n = (f: (p: Person) => boolean) => people.filter(f).length;
    return a.estado === 'citado' ? `${n((p) => fila(a.id, p.id)?.asiste === true)} asisten, ${n((p) => fila(a.id, p.id)?.asiste === false)} no, ${n((p) => fila(a.id, p.id)?.asiste == null)} sin responder`
      : a.estado === 'cerrado' ? `${n((p) => fila(a.id, p.id)?.estado === 'presente')} de ${people.length} presentes` : '';
  };
  return <section><Cabecera libro={false} />
    {!l.length && <p class="nota">Todavía no hay actividades. Al citar, cada persona lo verá en RAnav y podrá avisar si asiste.</p>}
    {l.length > 0 && <div class="tabla"><table><thead><tr><th>Fecha</th><th>Actividad</th><th>Tipo</th><th>Citados</th><th>Lista</th>{verLibro.value && <th>Respuestas y asistencia</th>}<th>Estado</th></tr></thead>
      <tbody>{l.map((a) => <tr key={a.id} onClick={ir({ v: 'acto', id: a.id })}><td>{cuando(a.inicio)}</td><td><button type="button" class="enlace-fila">{a.titulo}</button></td><td>{nombreDe(TIPOS, a.tipo)}</td>
        <td>{aQuien(a.cordada)}</td><td>{a.obliga ? 'Obligación' : 'Abono'}</td>{verLibro.value && <td>{counts(a)}</td>}<td>{ESTADO[a.estado]}{a.estado === 'citado' && a.inicio < Date.now() && puedeListar(a) ? ', falta cerrar' : ''}</td></tr>)}</tbody></table></div>}
  </section>;
}

/** Con lo marcado hasta ahora, o en blanco para firmar a mano. */
function imprimirLista(a: Acto) {
  imprimir(`Lista ${a.titulo}`, <article><Membrete titulo="Lista de asistencia"><p>{a.titulo}</p></Membrete>
    <section><Datos rows={[['Tipo de actividad', nombreDe(TIPOS, a.tipo)], ['Fecha y hora', cuando(a.inicio)], ['Lugar', a.lugar], ['Citados', aQuien(a.cordada)], ['Información / motivo', a.objeto], ['Lista', a.obliga ? 'De obligación' : 'De abono']]} /></section>
    <table class="para-firmar"><thead><tr>{['N°', 'Código', 'Nombre', 'Cordada', 'Asistencia', 'Motivo', 'Firma'].map((h) => <th key={h}>{h}</th>)}</tr></thead>
      <tbody>{citados(a).map((p, i) => { const f = fila(a.id, p.id); return <tr key={p.id}>{[i + 1, p.code, p.name, p.cordada ? cordadaName(p.cordada) : 'Mando', nombreDe(MARCAS, f?.estado), motivoDe(f), ''].map((x, j) => <td key={j}>{x}</td>)}</tr>; })}</tbody></table>
    <Firma>Firma de quien pasó la lista</Firma></article>);
}

function Actividad({ id }: { id: string }) {
  const a = actos.value.find((x) => x.id === id);
  if (!a) return <section><Volver a={{ v: 'asistencia' }} texto="Asistencia" /><p class="nota">Esta actividad ya no está disponible.</p></section>;
  return <section>
    <Volver a={{ v: 'asistencia' }} texto="Asistencia" />
    <header><h1>{a.titulo}</h1>{verLibro.value && <div class="botones"><button type="button" onClick={() => imprimirLista(a)}><Icon n="documento" />Imprimir lista</button></div>}{puedeListar(a) && a.estado === 'citado' && <div class="botones"><button type="button" onClick={ir({ v: 'citar', id })}>Editar actividad</button><button type="button" onClick={() => guardarActo({ ...a, estado: 'anulado' })}>Anular actividad</button></div>}</header>
    <div class="partido"><div class="contenido"><DatosActo a={a} /></div>{verLibro.value && <div class="contenido"><Lista a={a} /></div>}</div>
  </section>;
}

const LETRA = { presente: 'P', justificado: 'J', ausente: 'A' } as const;
function LibroAsistencia() {
  const years = [...new Set(actos.value.map((a) => new Date(a.inicio).getFullYear()))].sort((a, b) => b - a);
  const [y, setY] = useState(String(years[0] ?? new Date().getFullYear()));
  const [from, to] = y === 'todo' ? [0, Infinity] : [new Date(+y, 0, 1).getTime(), new Date(+y + 1, 0, 1).getTime()];
  const l = actos.value.filter((a) => a.estado === 'cerrado' && a.inicio >= from && a.inicio < to).reverse();
  const people = (roster.value?.people ?? []).filter((p) => p.active || l.some((a) => fila(a.id, p.id)?.estado));
  const day = (ms: number) => new Date(ms).toLocaleDateString('es-CL', { day: '2-digit', month: '2-digit' });
  const csv = () => planilla(`libro-de-asistencia-${y}`, [
    ['Código', 'Nombre', 'Cargo', 'Cordada', 'Asistencia %', 'Asistencia N°', 'Total listas N°', 'Justificadas', 'Ausentes', 'Abono', ...l.map((a) => `${new Date(a.inicio).toLocaleDateString('es-CL')} ${a.titulo}${a.obliga ? '' : ' (abono)'}`)],
    ...people.map((p) => { const c = cuenta(p.id, from, to); return [p.code, p.name, cargoDe(p), p.cordada ? cordadaName(p.cordada) : 'Mando', c.pct, c.presentes, c.total, c.justificadas, c.ausentes, c.abono, ...l.map((a) => { const e = fila(a.id, p.id)?.estado; return e ? LETRA[e] : ''; })]; }),
  ]);
  // En papel caben las fechas de un año de listas; si son más, queda el resumen.
  const shown = l.length <= 14 ? l : [];
  const print = () => imprimir(`Libro de asistencia ${y}`, <article class="ancha"><Membrete titulo={`Libro de asistencia ${y === 'todo' ? '' : y}`}><p>Al {fecha(hoy())}</p></Membrete>
    <table><thead><tr>{['Código', 'Nombre', 'Cargo', 'Asistencia %', 'Asistencia N°', 'Total listas N°', ...shown.map((a) => day(a.inicio))].map((h, i) => <th key={i}>{h}</th>)}</tr></thead>
      <tbody>{people.map((p) => { const c = cuenta(p.id, from, to); return <tr key={p.id}>{[p.code, p.name, cargoDe(p), c.pct === null ? '—' : `${c.pct}%`, c.presentes, c.total, ...shown.map((a) => { const e = fila(a.id, p.id)?.estado; return e ? LETRA[e] : ''; })].map((x, i) => <td key={i}>{x}</td>)}</tr>; })}</tbody></table>
    <p>P: presente. J: ausencia justificada. A: ausente. El porcentaje cuenta solo las listas de obligación.</p>
  </article>);
  return <section><Cabecera libro />
    <div class="filtros"><Select label="Período" value={y} options={[...years.map((x) => [String(x), String(x)] as const), ['todo', 'Todo']]} onChange={setY} /><button type="button" disabled={!l.length} onClick={csv}><Icon n="descarga" />Descargar libro (CSV)</button><button type="button" disabled={!l.length} onClick={print}><Icon n="documento" />Imprimir libro</button></div>
    {!l.length ? <p class="nota">No hay listas cerradas en este período.</p> : <><div class="tabla libro"><table>
      <thead><tr><th>Nombre</th><th class="n">Asistencia %</th><th class="n">Asistencia N°</th><th class="n">Total listas N°</th>{l.map((a) => <th key={a.id} class="n" title={a.titulo}><button type="button" class="enlace-fila" aria-label={`${a.titulo}, ${day(a.inicio)}`} onClick={ir({ v: 'acto', id: a.id })}>{day(a.inicio)}</button></th>)}</tr></thead>
      <tbody>{people.map((p) => { const c = cuenta(p.id, from, to); return <tr key={p.id} onClick={ir({ v: 'personal', id: p.id, tab: 'asistencia' })}><th scope="row">{p.code} · {p.name}{c.seguidas >= 3 && <small class="mal">{c.seguidas} ausencias seguidas</small>}</th>
        <td class={`n${c.pct !== null && c.pct < MINIMO ? ' mal' : ''}`}>{c.pct === null ? '—' : `${c.pct}%`}</td><td class="n">{c.presentes}</td><td class="n">{c.total}</td>
        {l.map((a) => { const e = fila(a.id, p.id)?.estado; return <td key={a.id} class={`n marca ${e ?? ''}`}>{e ? LETRA[e] : ''}</td>; })}</tr>; })}</tbody>
    </table></div><p class="nota">P: presente. J: ausencia justificada. A: ausente. El porcentaje cuenta solo las listas de obligación; en rojo, bajo {MINIMO}%.</p></>}
  </section>;
}
