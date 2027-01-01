/** Lo de cada rescatista en su teléfono: perfil, fichas, citaciones, material a cargo y organigrama. El mando, además, cita y pasa lista. */
import { useEffect, useState } from 'preact/hooks';
import { can, cordadaName, roster, session } from '../equipo';
import {
  actos, APTITUD, cita, cuando, cuenta, falla, fila, guardarActo, miCargo, mio, nombreDe, porResponder, puedeListar, refrescar, responder, sinGestion, TIPOS, vence,
  type Acto, type Resumen,
} from '../gestion';
import { alerta, articulos, miHoja } from '../material';
import { panel, type Panel } from '../state';
import { pendingMarks, req } from '../sync';
import { Row, Sheet } from './forms';
import { ActoForm, AsistenciaDe, DatosActo, Documentos, ESTADO, FichaMedica, FichaPersonal, Lista, sinSenal, Tree } from './gestion';

const go = (p: Panel) => () => { panel.value = p; };
const PROFILE = { t: 'profile' } as const;

/** Responder a una citación. Sin señal queda anotado y se envía después. */
function Responder({ a }: { a: Acto }) {
  const f = fila(a.id, session.value!.id!);
  const [why, setWhy] = useState<string | null>(null);
  if (a.estado !== 'citado' || f?.estado) return null;
  return <>
    {f?.asiste != null && why === null && <p class="estado">{f.asiste ? 'Avisaste que asistes.' : `Avisaste que no asistes${f.excusa ? `: ${f.excusa}` : ''}.`}</p>}
    {why === null ? <div class="botones">
      <button type="button" class={f?.asiste ? '' : 'acento'} disabled={f?.asiste === true} onClick={() => responder(a, true)}>Asistiré</button>
      <button type="button" onClick={() => setWhy(f?.excusa ?? '')}>No podré ir</button>
    </div> : <form class="tarjeta" onSubmit={(e) => { e.preventDefault(); responder(a, false, why); setWhy(null); }}>
      <label class="campo"><span>Motivo</span><input value={why} maxLength={300} placeholder="Turno, salud, estudio…" onInput={(e) => setWhy(e.currentTarget.value)} /><small>Con un motivo la ausencia queda justificada</small></label>
      <div class="botones"><button class="acento">Avisar que no asisto</button><button type="button" onClick={() => setWhy(null)}>Cancelar</button></div>
    </form>}
  </>;
}

export function Profile() {
  const m = session.value;
  useEffect(() => { refrescar().catch(() => {}); }, []);
  if (!m) return <Sheet title="Mi perfil" back={{ t: 'menu' }}><p>Para ver tu ficha, tus citaciones y tu asistencia, ingresa al servidor del grupo.</p><button type="button" class="acento" onClick={go({ t: 'login' })}>Ingresar al servidor del equipo</button></Sheet>;
  if (sinGestion.value) return <Sheet title="Mi perfil" back={{ t: 'menu' }}><p class="nota">El servidor del grupo es de una versión anterior y todavía no tiene perfiles ni asistencia. Hay que actualizarlo.</p></Sheet>;
  const c = m.id ? cuenta(m.id) : null;
  const med = mio.value.salud?.datos;
  const v = med && vence(med.vence);
  const docs = mio.value.docs.filter((d) => vence(d.vence)?.mal).length;
  const lists = can('asistencia').read !== 'nada';
  const gear = miHoja.value;
  const has = gear?.items.filter((i) => i.tiene).length ?? 0;
  const stock = articulos.value.length > 0 || !!mio.value.material?.anota.length;
  const attend = articulos.value.filter(alerta).length;
  return (
    <Sheet title={m.name} back={{ t: 'menu' }} tall>
      <p class="estado">{m.code && <b>{m.code} · </b>}{miCargo(m).join(', ')}{m.cordada ? ` · ${cordadaName(m.cordada)}` : ''}</p>
      {mio.value.rev < 0 && <p class="nota">Aún no se descarga tu perfil: se completará la primera vez que haya señal.</p>}
      {falla.value && <p class="error">{falla.value}</p>}
      {pendingMarks.value > 0 && <p class="nota">{pendingMarks.value} {pendingMarks.value === 1 ? 'cambio' : 'cambios'} por enviar.</p>}
      {porResponder.value.map((a) => <section key={a.id} class="citacion"><h3>{a.titulo}</h3><p class="nota">{cuando(a.inicio)}{a.lugar ? `, ${a.lugar}` : ''}</p>{a.equipo && <p class="nota">Llevar: {a.equipo}</p>}<Responder a={a} /></section>)}
      <div>
        {m.id && <>
          <Row icon="listo" title="Mi asistencia" sub={c!.pct === null ? 'Sin listas cerradas' : `${c!.pct}% · ${c!.presentes} de ${c!.total}`} warn={c!.seguidas >= 3} onClick={go({ t: 'attendance' })} />
          <Row icon="editar" title="Ficha personal" sub={mio.value.ficha?.datos ? 'Contacto, emergencia, trabajo y tallas' : 'Falta completarla'} warn={mio.value.rev >= 0 && !mio.value.ficha?.datos} onClick={go({ t: 'sheet' })} />
          <Row icon="salud" title="Ficha médica" sub={mio.value.faltaLlave ? 'No disponible en el servidor' : med ? `${nombreDe(APTITUD, med.aptitud)}${v ? ` · ${v.texto}` : ''}` : 'Sin registrar'} warn={!!v?.mal} onClick={go({ t: 'health' })} />
          <Row icon="documento" title="Cursos y documentos" sub={docs ? `${docs} vencido${docs === 1 ? '' : 's'} o por vencer` : `${mio.value.docs.length} guardado${mio.value.docs.length === 1 ? '' : 's'}`} warn={docs > 0} onClick={go({ t: 'docs' })} />
          <Row icon="casco" title="Mi material a cargo" sub={!gear ? 'Sin hoja de cargo' : gear.recibida ? `${has} ${has === 1 ? 'especie' : 'especies'}` : 'Falta que confirmes que lo recibiste'} warn={!!gear && !gear.recibida} onClick={go({ t: 'gear' })} />
        </>}
        <Row icon="calendario" title={lists ? 'Citaciones y listas' : 'Citaciones'} sub={can('asistencia').write !== 'nada' ? 'Citar y pasar lista' : 'Actividades del grupo'} onClick={go({ t: 'rolls' })} />
        {stock && <Row icon="caja" title="Inventario y bitácoras" sub={attend ? `${attend} por atender` : 'Anotar usos y revisiones'} warn={attend > 0} onClick={go({ t: 'stock' })} />}
        {can('personal').read !== 'nada' && <Row icon="equipo" title={can('personal').read === 'todo' ? 'Contactos del grupo' : 'Contactos de mi cordada'} sub="Teléfonos y a quién avisar" onClick={go({ t: 'contacts' })} />}
        <Row icon="operacion" title="Organigrama" sub="Quién cumple cada cargo" onClick={go({ t: 'org' })} />
      </div>
      {!m.id && <p class="nota">Entraste con la clave de administración: no corresponde a una persona, por eso no tiene ficha.</p>}
    </Sheet>
  );
}

export const MySheet = () => <Sheet title="Ficha personal" back={PROFILE} tall><FichaPersonal persona={session.value!.id!} /></Sheet>;
export const MyHealth = () => <Sheet title="Ficha médica" back={PROFILE} tall><FichaMedica persona={session.value!.id!} /></Sheet>;
export const MyDocs = () => <Sheet title="Cursos y documentos" back={PROFILE} tall><Documentos persona={session.value!.id!} /></Sheet>;
export const MyAttendance = () => <Sheet title="Mi asistencia" back={PROFILE} tall><AsistenciaDe persona={session.value!.id!} /></Sheet>;

export function Rolls() {
  const now = Date.now();
  const l = actos.value;
  const next = l.filter((a) => a.estado === 'citado').sort((a, b) => a.inicio - b.inicio);
  const old = l.filter((a) => a.estado !== 'citado');
  const row = (a: Acto) => <Row key={a.id} icon={a.tipo === 'emergencia' ? 'aviso' : 'lista'} title={a.titulo} sub={`${nombreDe(TIPOS, a.tipo)} · ${cuando(a.inicio)}${a.estado === 'citado' ? a.inicio < now && puedeListar(a) ? ' · falta cerrar' : '' : ` · ${ESTADO[a.estado].toLowerCase()}`}`} onClick={go({ t: 'roll', id: a.id })} />;
  return (
    <Sheet title="Citaciones y listas" back={PROFILE} tall>
      {can('asistencia').write !== 'nada' && <button type="button" class="acento" onClick={go({ t: 'act' })}>Citar a una actividad</button>}
      {!l.length && <p class="nota">Aún no hay actividades.</p>}
      {next.length > 0 && <section><h3>Abiertas</h3>{next.map(row)}</section>}
      {old.length > 0 && <section><h3>Anteriores</h3>{old.map(row)}</section>}
    </Sheet>
  );
}

export function Roll({ id }: { id: string }) {
  const a = actos.value.find((x) => x.id === id);
  const back = { t: 'rolls' } as const;
  if (!a) return <Sheet title="Lista" back={back}><p class="nota">Esta actividad ya no está disponible.</p></Sheet>;
  const m = session.value!;
  const edit = puedeListar(a);
  return (
    <Sheet title={a.titulo} back={back} tall>
      <DatosActo a={a} />
      {m.id && cita(a, m.cordada) && <Responder a={a} />}
      {can('asistencia').read !== 'nada' ? <Lista a={a} /> : a.estado === 'cerrado' && <p class="nota">Lista cerrada.</p>}
      {edit && a.estado === 'citado' && <div class="botones">
        <button type="button" onClick={go({ t: 'act', id: a.id })}>Editar actividad</button>
        <button type="button" onClick={() => { guardarActo({ ...a, estado: 'anulado' }); panel.value = back; }}>Anular actividad</button>
      </div>}
    </Sheet>
  );
}
export const Act = ({ id }: { id?: string }) => <Sheet title={id ? 'Editar actividad' : 'Citar a una actividad'} back={id ? { t: 'roll', id } : { t: 'rolls' }} tall><ActoForm id={id} listo={(x) => { panel.value = { t: 'roll', id: x }; }} /></Sheet>;

/** Se pide cada vez y no se guarda: los datos de otras personas no quedan en este teléfono. */
export function Contacts() {
  const [l, setL] = useState<Resumen[] | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { req('/api/gestion/personas').then((r) => r.json()).then(setL).catch((e) => setErr(sinSenal(e))); }, []);
  const tel = (t: string) => <a class="boton" href={`tel:${t.replace(/\s/g, '')}`}>{t}</a>;
  return (
    <Sheet title="Contactos" back={PROFILE} tall>
      {err ? <p class="error" role="alert">{err}</p> : !l && <p class="nota">Cargando…</p>}
      <ul class="contactos">{(roster.value?.people ?? []).filter((p) => p.active).map((p) => { const f = l?.find((x) => x.id === p.id)?.personal; return !l?.some((x) => x.id === p.id) ? null : (
        <li key={p.id}><p><b>{p.code} · {p.name}</b>{!f?.telefono && <small>Sin teléfono registrado</small>}</p>{f?.telefono && tel(f.telefono)}
          {f?.emergencia_telefono && <p class="emergencia"><small>En una emergencia avisar a {[f.emergencia_nombre, f.emergencia_parentesco].filter(Boolean).join(', ') || 'su contacto'}</small>{tel(f.emergencia_telefono)}</p>}</li>
      ); })}</ul>
    </Sheet>
  );
}

export const Org = () => <Sheet title="Organigrama" back={PROFILE} tall><Tree /></Sheet>;
