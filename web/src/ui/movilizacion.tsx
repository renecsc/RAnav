/** Activaciones: las mismas piezas en el teléfono y en la ventana de gestión. */
import { useEffect, useState } from 'preact/hooks';
import { LEVELS, type Level } from '../avisos';
import { can, cordadaName, session } from '../equipo';
import { cuando, refrescar } from '../gestion';
import { activacion, anotarRespuesta, cambiarFase, FASES, gente, guardar, laFase, llevaFases, nomina, pide, responder, respuesta, sigueFases, type Activacion, type Fase } from '../movilizacion';
import { toast } from '../state';
import { Choice, Select } from './forms';
import { Area, In, sinSenal } from './gestion';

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

/** «¿Puedes ir?». Sin señal queda anotado y se envía después. */
export function Disponibilidad({ a }: { a: Activacion }) {
  const me = session.value?.id;
  const r = respuesta(a, me);
  const [note, setNote] = useState<string | null>(null);
  if (!me || a.fase === 'cerrada') return null;
  const said = r?.disponible;
  if (said == null && !pide(a)) return null;
  const say = (ok: boolean, n = '') => { responder(a.id, ok, n); setNote(null); };
  return <section class="citacion">
    <h3>{said == null ? '¿Puedes ir?' : said ? 'Avisaste que puedes ir' : 'Avisaste que no puedes ir'}</h3>
    {said != null && r!.nota && <p class="nota">{r!.nota}</p>}
    {r?.va && <p class="estado">Estás en la nómina.</p>}
    {note === null ? <div class="botones">
      <button type="button" class={said == null ? 'acento' : ''} disabled={said === true} onClick={() => say(true)}>Puedo ir</button>
      <button type="button" disabled={said === false} onClick={() => say(false)}>No puedo ir</button>
      {said != null && <button type="button" onClick={() => setNote(r!.nota)}>{r!.nota ? 'Cambiar comentario' : 'Agregar comentario'}</button>}
    </div> : <form onSubmit={(e) => { e.preventDefault(); say(said!, note); }}>
      <In label="Comentario para el mando" hint="Desde qué hora puedes, si tienes vehículo" value={note} onInput={setNote} />
      <div class="botones"><button class="acento">Enviar comentario</button><button type="button" onClick={() => setNote(null)}>Cancelar</button></div>
    </form>}
  </section>;
}

/** Quiénes van. El mando la arma y anota lo que le avisan por teléfono o radio. */
export function Nomina({ a, alerta }: { a: Activacion; alerta?: (persona: string) => string }) {
  const [ver, setVer] = useState('todas');
  const [err, setErr] = useState('');
  const all = gente(a);
  const edit = llevaFases() && a.fase !== 'cerrada';
  const van = all.filter((p) => respuesta(a, p.id)?.va);
  if (!sigueFases()) return <section><h3>Nómina <span class="cuenta">{van.length}</span></h3>
    {van.length ? <ul class="nomina">{van.map((p) => <li key={p.id}><span><b>{p.code} · {p.name}</b><small>{p.cordada ? cordadaName(p.cordada) : 'Mando'}</small></span></li>)}</ul> : <p class="nota">El mando todavía no define quiénes van.</p>}
  </section>;
  const is = { todas: () => true, si: (d: boolean | null | undefined) => d === true, no: (d: boolean | null | undefined) => d === false, falta: (d: boolean | null | undefined) => d == null };
  const n = (k: keyof typeof is) => all.filter((p) => is[k](respuesta(a, p.id)?.disponible)).length;
  const l = ver === 'van' ? van : all.filter((p) => is[ver as keyof typeof is](respuesta(a, p.id)?.disponible));
  const run = (f: Promise<void>) => { setErr(''); void f.catch((e) => setErr(sinSenal(e))); };
  return <section>
    <h3>Nómina y disponibilidad</h3>
    <Choice label="Mostrar" value={ver} options={[['todas', `Todo el grupo ${all.length}`], ['si', `Pueden ${n('si')}`], ['no', `No pueden ${n('no')}`], ['falta', `Sin respuesta ${n('falta')}`], ['van', `En la nómina ${van.length}`]]} onChange={setVer} />
    {err && <p class="error" role="alert">{err}</p>}
    {!l.length && <p class="nota">Nadie en esta lista.</p>}
    <ul class="nomina">{l.map((p) => {
      const r = respuesta(a, p.id);
      const bad = r?.va && r.disponible === false ? 'Está en la nómina, pero avisó que no puede' : alerta?.(p.id);
      return <li key={p.id}>
        <label><input type="checkbox" checked={!!r?.va} disabled={!edit} aria-label={`${p.name} va`} onChange={(e) => run(nomina(a, [p.id], e.currentTarget.checked))} />
          <span><b>{p.code} · {p.name}</b><small>{p.cordada ? cordadaName(p.cordada) : 'Mando'}{r?.nota ? ` · ${r.nota}` : ''}</small>{bad && <small class="aviso">{bad}</small>}</span></label>
        <select aria-label={`Disponibilidad de ${p.name}`} class={r?.disponible == null ? '' : r.disponible ? 'si' : 'no'} disabled={!edit} value={r?.disponible == null ? '' : r.disponible ? 'si' : 'no'} onChange={(e) => run(anotarRespuesta(a, p.id, e.currentTarget.value === 'si'))}>
          <option value="" disabled>Sin respuesta</option><option value="si">Puede ir</option><option value="no">No puede</option>
        </select>
      </li>;
    })}</ul>
    {edit && <p class="nota">Marca a quienes van. Si alguien te avisa por teléfono o radio, anota aquí su respuesta.</p>}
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
    {err && <p class="error" role="alert">{err}</p>}
    <button class="principal" disabled={busy}>{busy ? 'Enviando…' : fase === 'cerrada' ? 'Cerrar activación' : `Pasar a ${f.nombre}`}</button>
  </form>;
}

export function ActivacionForm({ id, centro, listo }: { id?: string; centro?: () => string; listo: (id: string) => void }) {
  const old = id ? activacion(id) : undefined;
  const [v, setV] = useState({ id: id ?? crypto.randomUUID(), nombre: old?.nombre ?? '', lugar: old?.lugar ?? '', detalle: old?.detalle ?? '', coordenadas: old?.pos ? `${old.pos.lat.toFixed(5)}, ${old.pos.lon.toFixed(5)}` : '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  return <form class="contenido" onSubmit={(e) => { e.preventDefault(); setBusy(true); setErr(''); guardar(v).then(() => listo(v.id)).catch((x) => setErr(sinSenal(x))).finally(() => setBusy(false)); }}>
    <In label="Qué pasó" max={80} hint="Con este nombre la verá el grupo y quedará la operación" value={v.nombre} onInput={(nombre) => setV({ ...v, nombre })} />
    <In label="Lugar" max={120} value={v.lugar} onInput={(lugar) => setV({ ...v, lugar })} />
    <In label="Coordenadas" max={100} hint="UTM, MGRS o grados. Puedes agregarlas después" value={v.coordenadas} onInput={(coordenadas) => setV({ ...v, coordenadas })} />
    {centro && <button type="button" onClick={() => setV({ ...v, coordenadas: centro() })}>Usar el centro del mapa</button>}
    <Area label="Antecedentes" value={v.detalle} onInput={(detalle) => setV({ ...v, detalle })} />
    {!id && <p class="nota">Parte en Monitoreo y solo la ve el mando. El grupo la conoce cuando pases a Alerta.</p>}
    {err && <p class="error" role="alert">{err}</p>}
    <button class="principal" disabled={busy || !v.nombre.trim()}>{busy ? 'Guardando…' : id ? 'Guardar cambios' : 'Crear activación'}</button>
  </form>;
}

/** Cuántos pueden y cuántos van, para la lista. */
export const cuentas = (a: Activacion) => `${a.personas.filter((p) => p.disponible).length} pueden · ${a.personas.filter((p) => p.va).length} en la nómina`;
