/** La vista del grupo en el teléfono: perfil, citaciones y movilizaciones, aparte del mapa. */
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { stats } from '../core';
import { cordadaName, session } from '../equipo';
import { ANTERIOR, cuando, mio, porResponder, refrescar, sinGestion } from '../gestion';
import { Icon } from '../icons';
import { goTo, view } from '../map';
import { miHoja } from '../material';
import { abiertas, activacion, activaciones, dicho, DICHO, laFase, llevaFases, pide, respuesta, sinResponder, type Activacion } from '../movilizacion';
import { livePoints, recording } from '../sensors';
import { cambiarVista, dist, ents, enGrupo, fmtCoord, opId, panel, toast, type Panel } from '../state';
import { link, run as sync, syncText } from '../sync';
import { AlertsButton } from './avisos';
import { Row, Sheet, VistaGrupo } from './forms';
import { ActivacionForm, Anexos, CambiarFase, Disponibilidad, Fases, Nomina } from './movilizacion';

const sinConfirmar = () => (miHoja.value && !miHoja.value.recibida ? 1 : 0);
/** Lo que espera algo de esta persona. */
const pendientes = () => porResponder.value.length + sinResponder.value.length + sinConfirmar();

/** En la tarjeta del mapa: pasa a la vista del grupo. */
export function BotonGrupo({ oficina }: { oficina: boolean }) {
  const n = pendientes();
  const que = oficina ? 'Gestión' : 'Grupo';
  return <button type="button" class="avisos-boton" aria-label={n ? `${que}: ${n} por responder` : que} onClick={cambiarVista}><Icon n={oficina ? 'puesto_mando' : 'persona'} size={19} />{n > 0 && <b>{n}</b>}</button>;
}

const SECCION: Partial<Record<Panel['t'], string>> = { rolls: 'Citaciones', roll: 'Citaciones', act: 'Citaciones', mobs: 'Movilizaciones', mob: 'Movilizaciones', mob_form: 'Movilizaciones', phase: 'Movilizaciones' };

export function Grupo({ p, children }: { p: Panel; children: ComponentChildren }) {
  const m = session.value;
  const now = SECCION[p.t] ?? 'Perfil';
  const tabs: [string, string, () => void, number][] = [
    ['Mapa', 'carta', cambiarVista, 0],
    ['Perfil', 'persona', go({ t: 'profile' }), sinConfirmar()],
    ['Citaciones', 'calendario', go({ t: 'rolls' }), porResponder.value.length],
    ['Movilizaciones', 'puesto_mando', go({ t: 'mobs' }), sinResponder.value.length],
  ];
  return <div class="vista-grupo" hidden={!enGrupo.value}>
    <header>
      <p><b>Grupo</b><small>{m?.cordada ? cordadaName(m.cordada) : m ? 'Mando' : 'Sin ingresar'}</small></p>
      <AlertsButton />
      <button type="button" class={`enlace ${link.value}`} onClick={go(m ? { t: 'team' } : { t: 'login' })}><i />{syncText()}</button>
    </header>
    {recording.value && <button type="button" class="grabando" onClick={cambiarVista}><i />Grabando · {dist(livePoints.value.length ? stats(livePoints.value).distance_m : 0)}</button>}
    <VistaGrupo.Provider value={true}>{children}</VistaGrupo.Provider>
    <nav class="acciones" aria-label="Secciones del grupo">
      {tabs.map(([n, i, f, c]) => <button type="button" key={n} aria-current={now === n ? 'page' : undefined} onClick={f}><Icon n={i} />{n}{c > 0 && <b class="cuantos"><span class="oculto">, por responder: </span>{c}</b>}</button>)}
    </nav>
  </div>;
}

// ---------- Movilizaciones ----------

const go = (p: Panel) => () => { panel.value = p; };
const MOBS = { t: 'mobs' } as const;

export function Mobs() {
  useEffect(() => { refrescar().catch(() => {}); }, []);
  const old = activaciones.value.filter((a) => a.fase === 'cerrada');
  const row = (a: Activacion) => {
    const r = respuesta(a, session.value?.id);
    const ask = sinResponder.value.includes(a);
    return <Row key={a.id} icon="operacion" title={a.nombre} warn={ask} onClick={go({ t: 'mob', id: a.id })}
      sub={`${laFase(a.fase).nombre}${ask ? ' · responde si estás disponible' : r?.va ? ' · estás en la nómina' : pide(a) ? ` · ${DICHO[dicho(a, session.value?.id)].toLowerCase()}` : ''}${a.fase === 'cerrada' ? ` · ${cuando(a.creada)}` : ''}`} />;
  };
  return <Sheet title="Movilizaciones" tall>
    {llevaFases() && <button type="button" class="acento" onClick={go({ t: 'mob_form' })}>Nueva activación</button>}
    {!session.value ? <p class="nota">Para ver las activaciones, ingresa al servidor del grupo en Perfil.</p> : sinGestion.value ? <p class="nota">{ANTERIOR}</p> : mio.value.rev < 0 ? <p class="nota">Aún no se descargan: aparecerán la primera vez que haya señal.</p>
      : !abiertas.value.length && <p class="nota">No hay ninguna activación en curso.</p>}
    {abiertas.value.length > 0 && <section><h3>En curso</h3>{abiertas.value.map(row)}</section>}
    {old.length > 0 && <section><h3>Anteriores</h3>{old.map(row)}</section>}
  </Sheet>;
}

/** Abre la operación en el mapa. Si todavía no llega a este teléfono, la trae en ese momento. */
export async function abrirEnMapa(a: Activacion) {
  for (let i = 0; i < 3 && navigator.onLine && !ents.value.has(a.operacion!); i++) { await sync(); if (!ents.value.has(a.operacion!)) await new Promise((ok) => setTimeout(ok, 700)); }
  if (!ents.value.has(a.operacion!)) { toast('La operación todavía no llega a este teléfono. Revisa la señal y prueba otra vez.', 'error'); return; }
  opId.value = a.operacion;
  panel.value = null;
  if (a.pos) goTo(a.pos);
}

export function Mob({ id }: { id: string }) {
  const a = activacion(id);
  const [busy, setBusy] = useState(false);
  if (!a) return <Sheet title="Activación" back={MOBS}><p class="nota">Esta activación ya no está disponible.</p></Sheet>;
  return <Sheet title={a.nombre} back={MOBS} tall>
    <p class="estado"><b>{laFase(a.fase).nombre}</b>{a.lugar ? ` · ${a.lugar}` : ''}</p>
    <p class="nota">{laFase(a.fase).que}</p>
    <Disponibilidad a={a} />
    {(llevaFases() || a.operacion) && <div class="botones">
      {llevaFases() && <button type="button" class="acento" onClick={go({ t: 'phase', id })}>Cambiar fase</button>}
      {a.operacion && <button type="button" disabled={busy} onClick={() => { setBusy(true); void abrirEnMapa(a).finally(() => setBusy(false)); }}>{busy ? 'Abriendo…' : 'Abrir en el mapa'}</button>}
      {llevaFases() && <button type="button" onClick={go({ t: 'mob_form', id })}>Editar datos</button>}
    </div>}
    <Anexos a={a} />
    {a.detalle && <section><h3>Antecedentes</h3><p class="texto-libre">{a.detalle}</p></section>}
    <section><h3>Fases</h3><Fases a={a} /></section>
    <Nomina a={a} />
  </Sheet>;
}

export function Phase({ id }: { id: string }) {
  const a = activacion(id);
  const back = { t: 'mob', id } as const;
  return <Sheet title="Cambiar fase" back={back} tall>{a ? <><p class="estado">{a.nombre}: está en <b>{laFase(a.fase).nombre}</b></p><CambiarFase a={a} listo={go(back)} /></> : <p class="nota">Esta activación ya no está disponible.</p>}</Sheet>;
}
export const MobForm = ({ id }: { id?: string }) => <Sheet title={id ? 'Editar activación' : 'Nueva activación'} back={id ? { t: 'mob', id } : MOBS} tall><ActivacionForm id={id} centro={() => fmtCoord(view.value.center)} listo={(x) => { panel.value = { t: 'mob', id: x }; }} /></Sheet>;
