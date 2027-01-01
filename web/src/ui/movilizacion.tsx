/** Activaciones: las mismas piezas en el teléfono y en la ventana de gestión. */
import { useEffect, useState } from 'preact/hooks';
import { LEVELS, type Level } from '../avisos';
import { can, cordadaName, session } from '../equipo';
import { cuando, refrescar } from '../gestion';
import { download } from '../files';
import { Icon } from '../icons';
import {
  activacion, anexar, anotarRespuesta, cambiarFase, dicho, DICHO, FASES, gente, guardar, laFase, llevaFases, nomina, pide, quitarAnexo, responder, respuesta, sabeEnterado, sigueFases, traerAnexo,
  type Activacion, type Anexo, type Dicho, type Fase,
} from '../movilizacion';
import { toast } from '../state';
import { Choice, Delete, Select } from './forms';
import { Area, EXT, In, sinSenal } from './gestion';

/** Las fases en orden: cuándo empezó cada una, quién la confirmó y qué dijo. */
export function Fases({ a }: { a: Activacion }) {
  const now = FASES.findIndex((f) => f.id === a.fase);
  return <ol class="fases">{FASES.map((f, i) => {
    const c = a.fases.filter((x) => x.fase === f.id).pop();
    const past = i < now && !!c;
    return <li key={f.id} class={i === now ? 'actual' : past ? 'hecha' : ''} aria-current={i === now ? 'step' : undefined}>
      <b>{f.nombre}</b>
      {(i === now || past) && c && <small>{cuando(c.at)} · {c.por}</small>}
      {(i === now || past) && c?.mensaje && <p>{c.mensaje}</p>}
    </li>;
  })}</ol>;
}

/** Lo que la persona dice de la fase que va. Sin señal queda anotado y se envía después. */
export function Disponibilidad({ a }: { a: Activacion }) {
  const me = session.value?.id;
  const r = respuesta(a, me);
  const [note, setNote] = useState<string | null>(null);
  if (!me || a.fase === 'cerrada') return null;
  const now = dicho(a, me);
  const va = r?.va && <p class="estado">Estás en la nómina.</p>;
  if (!pide(a)) {
    const was = r?.disponible != null && <p class="nota">En la alerta respondiste: {r.disponible ? 'disponible' : 'no disponible'}. Si cambió, avisa al mando.</p>;
    if (!sabeEnterado(a)) return va || was ? <section class="citacion">{va}{was}</section> : null;
    return <section class="citacion">
      <h3>{now === 'enterado' ? 'Diste el enterado' : `${laFase(a.fase).nombre}: confirma que lo viste`}</h3>
      {va}{was}
      {now !== 'enterado' && <div class="botones"><button type="button" class="acento" onClick={() => responder(a, 'enterado')}>Enterado</button></div>}
    </section>;
  }
  const say = (d: Exclude<Dicho, 'sin_respuesta'>, n = '') => { responder(a, d, n); setNote(null); };
  const B = ({ d }: { d: Exclude<Dicho, 'sin_respuesta'> }) => <button type="button" class={now === d ? 'elegido' : now === 'sin_respuesta' && d === 'disponible' ? 'acento' : ''} aria-pressed={now === d} onClick={() => { if (now !== d) say(d, r?.nota ?? ''); }}>{DICHO[d]}</button>;
  return <section class="citacion">
    <h3>{now === 'sin_respuesta' ? '¿Estás disponible?' : `Respondiste: ${DICHO[now].toLowerCase()}`}</h3>
    {now === 'enterado' && <p class="nota">Cuando lo sepas, avisa si estás disponible.</p>}
    {now !== 'sin_respuesta' && r?.nota && <p class="nota">{r.nota}</p>}
    {va}
    {note === null ? <div class="botones">
      <B d="disponible" /><B d="no_disponible" />{sabeEnterado(a) && <B d="enterado" />}
      {now !== 'sin_respuesta' && <button type="button" onClick={() => setNote(r?.nota ?? '')}>{r?.nota ? 'Cambiar comentario' : 'Agregar comentario'}</button>}
    </div> : <form onSubmit={(e) => { e.preventDefault(); if (now !== 'sin_respuesta') say(now, note); }}>
      <In label="Comentario para el mando" hint="Desde qué hora puedes, si tienes vehículo" value={note} onInput={setNote} />
      <div class="botones"><button class="acento">Enviar comentario</button><button type="button" onClick={() => setNote(null)}>Cancelar</button></div>
    </form>}
  </section>;
}

/** Quiénes van. El mando la arma y anota lo que le avisan por teléfono o radio. */
export function Nomina({ a, alerta }: { a: Activacion; alerta?: (persona: string) => string }) {
  const [pick, setVer] = useState('todas');
  const [err, setErr] = useState('');
  const all = gente(a);
  const edit = llevaFases() && a.fase !== 'cerrada';
  const van = all.filter((p) => respuesta(a, p.id)?.va);
  if (!sigueFases()) return <section><h3>Nómina <span class="cuenta">{van.length}</span></h3>
    {van.length ? <ul class="nomina">{van.map((p) => <li key={p.id}><span><b>{p.code} · {p.name}</b><small>{p.cordada ? cordadaName(p.cordada) : 'Mando'}</small></span></li>)}</ul> : <p class="nota">El mando todavía no define quiénes van.</p>}
  </section>;
  const said = (id: string) => dicho(a, id);
  const states: Dicho[] = pide(a) ? ['disponible', 'no_disponible', 'enterado', 'sin_respuesta'] : ['enterado', 'sin_respuesta'];
  const names: Record<Dicho, string> = { disponible: 'Disponibles', no_disponible: 'No disponibles', enterado: 'Enterados', sin_respuesta: 'Sin respuesta' };
  // Al cambiar la fase, un filtro que ya no existe vuelve a mostrar a todos.
  const ver = pick === 'van' || states.includes(pick as Dicho) ? pick : 'todas';
  const l = ver === 'van' ? van : ver === 'todas' ? all : all.filter((p) => said(p.id) === ver);
  const run = (f: Promise<void>) => { setErr(''); void f.catch((e) => setErr(sinSenal(e))); };
  // «Enterado» en alerta lo dice cada persona; el mando anota si está disponible o no.
  const options = (now: Dicho): Dicho[] => (pide(a) ? ['disponible', 'no_disponible', ...(now === 'enterado' ? ['enterado' as Dicho] : []), 'sin_respuesta'] : ['enterado', 'sin_respuesta']);
  return <section>
    <h3>Nómina y disponibilidad</h3>
    <Choice label="Mostrar" value={ver} options={[['todas', `Todo el grupo ${all.length}`], ...states.map((d): [string, string] => [d, `${names[d]} ${all.filter((p) => said(p.id) === d).length}`]), ['van', `En la nómina ${van.length}`]]} onChange={setVer} />
    {err && <p class="error" role="alert">{err}</p>}
    {!l.length && <p class="nota">Nadie en esta lista.</p>}
    <ul class="nomina">{l.map((p) => {
      const r = respuesta(a, p.id);
      const now = said(p.id);
      const bad = r?.va && r.disponible === false ? 'Está en la nómina, pero avisó que no está disponible' : alerta?.(p.id);
      const info = [p.cordada ? cordadaName(p.cordada) : 'Mando', !pide(a) && r?.disponible != null ? (r.disponible ? 'disponible en la alerta' : 'no disponible en la alerta') : '', r?.nota].filter(Boolean).join(' · ');
      return <li key={p.id}>
        <label><input type="checkbox" checked={!!r?.va} disabled={!edit} aria-label={`${p.name} va`} onChange={(e) => run(nomina(a, [p.id], e.currentTarget.checked))} />
          <span><b>{p.code} · {p.name}</b><small>{info}</small>{bad && <small class="aviso">{bad}</small>}</span></label>
        <select aria-label={`Respuesta de ${p.name}`} class={{ disponible: 'si', no_disponible: 'no', enterado: 'visto', sin_respuesta: '' }[now]} disabled={!edit} value={now} onChange={(e) => run(anotarRespuesta(a, p.id, e.currentTarget.value as Dicho))}>
          {options(now).map((d) => <option key={d} value={d}>{DICHO[d]}</option>)}
        </select>
      </li>;
    })}</ul>
    {edit && <p class="nota">Marca a quienes van. Si alguien te avisa por teléfono o radio, anota aquí su respuesta.</p>}
  </section>;
}

/** Documentos que acompañan la activación. Los ve todo el que ve la activación. */
export function Anexos({ a, suelto }: { a: Activacion; suelto?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const edit = llevaFases() && !!a.anexos;
  const l = a.anexos ?? [];
  if (!l.length && !edit) return null;
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true); setErr('');
    try { await f(); } catch (e) { setErr(sinSenal(e)); }
    setBusy(false);
  };
  const open = (x: Anexo) => run(async () => {
    const ext = EXT[x.mime] ?? 'bin';
    await download(new File([await traerAnexo(x)], `${x.nombre.replace(/[\\/:*?"<>|]/g, '-').replace(/\.(pdf|jpe?g|png|webp)$/i, '')}.${ext}`, { type: x.mime }));
  });
  return <section class="anexos">
    <h3>Documentos anexos</h3>
    {l.length > 0 && <ul class="documentos">{l.map((x) => <li key={x.id}>
      <p><b>{x.nombre}</b><small>{x.por} · {cuando(x.creado)}</small></p>
      <div class="botones"><button type="button" disabled={busy} onClick={() => void open(x)}><Icon n="descarga" />Abrir archivo</button></div>
      {edit && !suelto && <Delete what={x.nombre} solo onDelete={() => void run(() => quitarAnexo(x.id))} />}
    </li>)}</ul>}
    {edit && <label class="boton">{busy ? 'Un momento…' : <><Icon n="mas" />Anexar documento</>}<input type="file" accept="application/pdf,image/*" disabled={busy} onChange={(e) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (f) void run(() => anexar(a, f)); }} /></label>}
    {edit && <p class="nota">PDF o foto, hasta 15 MB. {a.fases.some((x) => !['monitoreo', 'cerrada'].includes(x.fase)) ? 'Lo ve todo el grupo.' : 'El grupo lo verá cuando pases a Alerta.'}</p>}
    {err && <p class="error" role="alert">{err}</p>}
  </section>;
}

/** El mando confirma la fase que indicó el Sistema Nacional de Operaciones. */
export function CambiarFase({ a, listo }: { a: Activacion; listo: () => void }) {
  const next = FASES[FASES.findIndex((f) => f.id === a.fase) + 1] ?? FASES[1];
  const [fase, setFase] = useState<Fase>(next.id);
  const [msg, setMsg] = useState('');
  const alerts = can('alertas').write === 'todo';
  const [level, setLevel] = useState<Level | ''>(alerts ? next.nivel : '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  // Reintentar tras un corte usa el mismo identificador: no avisa dos veces.
  const [id] = useState(() => crypto.randomUUID());
  const last = a.fases[a.fases.length - 1];
  // Otra persona del mando la cambió mientras se escribía: se avisa y no se pierde el mensaje.
  const [base, setBase] = useState(a.fase);
  useEffect(() => {
    if (a.fase === base || last?.id === id) return;
    setBase(a.fase); setFase(next.id); setLevel(alerts ? next.nivel : '');
    setErr(`${last?.por ?? 'Otra persona'} la pasó a ${laFase(a.fase).nombre}. Revisa la fase antes de confirmar.`);
  }, [a.fase]);
  const f = laFase(fase);
  const known = a.fases.some((x) => !['monitoreo', 'cerrada'].includes(x.fase)) || !['monitoreo', 'cerrada'].includes(fase);
  const go = async () => {
    setBusy(true); setErr('');
    try {
      await cambiarFase(a, { id, fase, mensaje: msg, avisar: level || null }).catch(async (e) => {
        // Si la respuesta se perdió pero el cambio quedó guardado, está hecho.
        await refrescar().catch(() => {});
        if (!activacion(a.id)?.fases.some((x) => x.id === id)) throw e;
      });
      toast(level ? `${f.nombre}: avisado ${known ? 'a todo el grupo' : 'al mando'}` : `${f.nombre}: confirmada sin avisar`);
      listo();
    } catch (e) { setErr((was) => was || sinSenal(e)); } finally { setBusy(false); }
  };
  return <form class="contenido" onSubmit={(e) => { e.preventDefault(); void go(); }}>
    <Select label="Fase" value={fase} options={FASES.filter((x) => x.id !== a.fase).map((x) => [x.id, x.nombre] as const)} onChange={(v) => { setFase(v as Fase); setLevel(alerts ? laFase(v as Fase).nivel : ''); }} />
    <p class="nota">{f.que}{fase === 'movilizacion' && !a.operacion ? ' Se creará la operación en el mapa.' : ''}</p>
    <label class="campo"><span>Mensaje</span><textarea rows={3} maxLength={300} value={msg} placeholder="Hora y lugar de presentación, equipo que llevar" onInput={(e) => setMsg(e.currentTarget.value)} /></label>
    {alerts && <Select label="Aviso" value={level} options={[...LEVELS, ['', 'No avisar']]} onChange={(v) => setLevel(v as Level | '')} />}
    <p class="nota">{!level ? 'No sonará en ningún teléfono.' : known ? 'Llegará a todo el grupo.' : 'Llegará solo al mando: el grupo todavía no conoce esta activación.'}</p>
    <Anexos a={a} suelto />
    {err && <p class="error" role="alert">{err}</p>}
    <button class="principal" disabled={busy}>{busy ? 'Enviando…' : fase === 'cerrada' ? 'Cerrar activación' : `Pasar a ${f.nombre}`}</button>
  </form>;
}

export function ActivacionForm({ id, centro, listo }: { id?: string; centro?: () => string; listo: (id: string) => void }) {
  const old = id ? activacion(id) : undefined;
  const [v, setV] = useState({ id: id ?? crypto.randomUUID(), nombre: old?.nombre ?? '', lugar: old?.lugar ?? '', detalle: old?.detalle ?? '', coordenadas: old?.pos ? `${old.pos.lat.toFixed(5)}, ${old.pos.lon.toFixed(5)}` : '' });
  const alerts = !id && can('alertas').write === 'todo';
  const [level, setLevel] = useState<Level | ''>(FASES[0].nivel);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  return <form class="contenido" onSubmit={(e) => { e.preventDefault(); setBusy(true); setErr(''); guardar({ ...v, avisar: (alerts && level) || null }).then(() => listo(v.id)).catch((x) => setErr(sinSenal(x))).finally(() => setBusy(false)); }}>
    <In label="Nombre del incidente" max={80} hint="Con este nombre la verá el grupo y quedará la operación" value={v.nombre} onInput={(nombre) => setV({ ...v, nombre })} />
    <In label="Lugar del incidente" max={120} value={v.lugar} onInput={(lugar) => setV({ ...v, lugar })} />
    <In label="Coordenadas" max={100} hint="UTM, MGRS o grados. Puedes agregarlas después" value={v.coordenadas} onInput={(coordenadas) => setV({ ...v, coordenadas })} />
    {centro && <button type="button" onClick={() => setV({ ...v, coordenadas: centro() })}>Usar el centro del mapa</button>}
    <Area label="Antecedentes" value={v.detalle} onInput={(detalle) => setV({ ...v, detalle })} />
    {alerts && <Select label="Aviso al mando" value={level} options={[...LEVELS, ['', 'No avisar']]} onChange={(x) => setLevel(x as Level | '')} />}
    {!id && <p class="nota">Parte en Monitoreo.{alerts && level ? ' Les sonará al líder, planificación y operaciones, menos a ti.' : ''} El grupo la conoce cuando pases a Alerta.</p>}
    {err && <p class="error" role="alert">{err}</p>}
    <button class="principal" disabled={busy || !v.nombre.trim()}>{busy ? 'Guardando…' : id ? 'Guardar cambios' : 'Crear activación'}</button>
  </form>;
}

/** Cuántos pueden y cuántos van, para la lista. */
export const cuentas = (a: Activacion) => `${a.personas.filter((p) => p.disponible).length} disponibles · ${a.personas.filter((p) => p.va).length} en la nómina`;
