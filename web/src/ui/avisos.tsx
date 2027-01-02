import { useEffect, useState } from 'preact/hooks';
import {
  alerts, cancelAlert, canAskSystem, commands, confirm, fresh, LEVELS, levelName, news, openNews, readNews, receipts, ring, sendAlert, unread, unsupported, waiting,
  type Alert, type Level, type News, type Receipt,
} from '../avisos';
import { cordadas, ownerName, session } from '../equipo';
import { Icon } from '../icons';
import { goTo, view } from '../map';
import { activacion, responder, sinResponder } from '../movilizacion';
import { nativo } from '../nativo';
import { ents, fmtCoord, msg, panel, probe, setting, settings, toast, when } from '../state';
import { KIND } from './detail';
import { Row, Select, Sheet, Toggle } from './bits';

const show = (a: Alert) => { probe.value = a.pos; panel.value = null; goTo(a.pos!, 15); };

/** Por encima de todo hasta que la persona confirma. */
export function AlertDialog() {
  const a = waiting.value[0];
  // Lo urgente insiste dos minutos.
  useEffect(() => {
    if (!a) return;
    document.querySelector<HTMLElement>('.alerta')?.focus();
    if (a.level !== 'urgente') return;
    let n = 0;
    const t = setInterval(() => { if (++n > 24) clearInterval(t); else if (!document.hidden) ring('urgente'); }, 5000);
    return () => clearInterval(t);
  }, [a?.id]);
  if (!a) return null;
  // Si pregunta por una activación, se responde aquí mismo.
  const ask = a.activacion ? sinResponder.value.find((x) => x.id === a.activacion) : undefined;
  const docs = a.activacion ? activacion(a.activacion)?.anexos?.length ?? 0 : 0;
  const verMapa = a.pos && <button type="button" onClick={() => { confirm(a.id); show(a); }}>Enterado y ver en el mapa</button>;
  return (
    <div class={`alerta-fondo ${a.level}`}>
      <section class={`alerta ${a.level}`} role="alertdialog" aria-modal={a.level === 'urgente'} aria-label={levelName(a.level)} tabIndex={-1}>
        <h2><Icon n="aviso" />{levelName(a.level)}</h2>
        <p class="texto">{a.text}</p>
        <p class="nota">{a.by} · {when(a.at)} · {ownerName(a.cordada)}</p>
        {docs > 0 && <p class="nota">Trae {docs === 1 ? 'un documento' : `${docs} documentos`}. Ábrelo{docs === 1 ? '' : 's'} en Grupo, Movilizaciones.</p>}
        {!ask && verMapa}
        {ask ? <>
          <button type="button" class="principal" onClick={() => { confirm(a.id); responder(ask, 'disponible'); }}>Disponible</button>
          <button type="button" onClick={() => { confirm(a.id); responder(ask, 'no_disponible'); }}>No disponible</button>
          <button type="button" onClick={() => { confirm(a.id); responder(ask, 'enterado'); }}>Enterado</button>
        </> : <button type="button" class="principal" onClick={() => confirm(a.id)}>Enterado</button>}
        {ask && verMapa}
        {waiting.value.length > 1 && <p class="nota">Quedan {waiting.value.length - 1} más</p>}
      </section>
    </div>
  );
}

/** Botón de la tarjeta superior, con lo que falta confirmar. */
export function AlertsButton() {
  if (!session.value) return null;
  const n = waiting.value.length + unread.value;
  return <button type="button" class="avisos-boton" aria-label={n ? `Avisos: ${n} sin ver` : 'Avisos'} onClick={() => { panel.value = { t: 'alerts' }; }}><Icon n="aviso" size={19} />{n > 0 && <b>{n}</b>}</button>;
}

// Los puntos se marcan primero y se nombran después: vale el nombre de ahora.
const nameOf = (n: News) => ents.value.get(n.id)?.data.name || n.name;
const view1 = (n: News) => { openNews(n); panel.value = { t: 'detail', id: n.id }; };
const icon = (n: News) => { const d = ents.value.get(n.id)?.data; return d?.kind === 'waypoint' ? d.category : KIND[n.kind].icon; };

/** Aparece en el puesto cuando alguien del equipo registra algo. Tocarla lo abre. */
export function NewsCard() {
  const l = fresh.value;
  if (!l.length) return null;
  const who = [...new Set(l.map((n) => n.by))];
  return (
    <div class="novedad" role="status">
      <button type="button" onClick={() => (l.length === 1 ? view1(l[0]) : (panel.value = { t: 'alerts' }))}>
        <Icon n={l.length === 1 ? icon(l[0]) : 'equipo'} />
        <span><b>{l.length === 1 ? nameOf(l[0]) : `${l.length} registros nuevos`}</b><small>{l.length === 1 ? `${l[0].by} registró: ${KIND[l[0].kind].name}` : who.slice(0, 3).join(', ') + (who.length > 3 ? ` y ${who.length - 3} más` : '')}</small></span>
      </button>
      <button type="button" class="icono" aria-label="Ocultar" onClick={() => { fresh.value = []; }}><Icon n="cerrar" /></button>
    </div>
  );
}

function NewsList() {
  const [all, setAll] = useState(false);
  const l = news.value;
  return (
    <section>
      <h3>Registrado por el equipo {unread.value > 0 && <span class="cuenta">{unread.value} sin ver</span>}</h3>
      <Toggle label="Avisar cuando registren algo" value={settings.value.news} onChange={(v) => setting({ news: v })} />
      {!l.length && <p class="nota">Aquí aparecerá cada punto, foto, búsqueda o recorrido nuevo del equipo.</p>}
      {(all ? l : l.slice(0, 5)).map((n) => <Row key={n.id} icon={icon(n)} title={`${n.read ? '' : '● '}${nameOf(n)}`} sub={`${n.by} · ${ownerName(n.cordada)} · ${when(n.at)}`} onClick={() => view1(n)} />)}
      {l.length > 5 && !all && <button type="button" onClick={() => setAll(true)}>Ver los {l.length}</button>}
      {unread.value > 0 && <button type="button" onClick={() => readNews()}>Marcar todo como visto</button>}
    </section>
  );
}

function Compose() {
  const [level, setLevel] = useState<Level>('instruccion');
  const [to, setTo] = useState('*');
  const [text, setText] = useState('');
  const [here, setHere] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  // Reintentar tras un corte usa el mismo identificador: no se envía dos veces.
  const [id, setId] = useState(() => crypto.randomUUID());
  const go = async () => {
    setBusy(true); setErr('');
    try {
      await sendAlert({ id, level, text, cordada: to, pos: here ? view.value.center : null });
      setText(''); setHere(false); setId(crypto.randomUUID());
      toast(`Enviado a ${to === '*' ? 'todas las cordadas' : to ? ownerName(to) : 'el mando'}`);
    } catch (e) { setErr(e instanceof TypeError || (e as Error).name === 'TimeoutError' ? 'No se envió: sin conexión con el servidor. Prueba otra vez.' : `No se envió: ${msg(e)}`); } finally { setBusy(false); }
  };
  return (
    <fieldset class="posicion"><legend>Enviar</legend>
      <Select label="Tipo" value={level} options={LEVELS} onChange={(v) => setLevel(v as Level)} />
      <Select label="Para" value={to} options={[['*', 'Todas las cordadas'], ...cordadas.value.map((c): [string, string] => [c.id, `${c.code} · ${c.name}`]), ['', 'Solo el mando']]} onChange={setTo} />
      <label class="campo"><span>Mensaje</span><textarea rows={3} maxLength={500} value={text} onInput={(e) => setText(e.currentTarget.value)} /></label>
      <Toggle label="Adjuntar el centro del mapa" hint={fmtCoord(view.value.center)} value={here} onChange={setHere} />
      {err && <p class="error" role="alert">{err}</p>}
      <button type="button" class="principal" disabled={busy || !text.trim()} onClick={() => void go()}><Icon n="aviso" />{busy ? 'Enviando…' : 'Enviar aviso'}</button>
    </fieldset>
  );
}

function Receipts({ a }: { a: Alert }) {
  const [list, setList] = useState<Receipt[] | null>(null);
  useEffect(() => {
    let on = true;
    const load = () => receipts(a.id).then((l) => { if (on) setList(l); }).catch(() => {});
    void load();
    const t = setInterval(load, 5000);
    return () => { on = false; clearInterval(t); };
  }, [a.id]);
  if (!list) return null;
  const n = list.filter((r) => r.seen).length;
  return (
    <div class="acuses">
      <p><b>{list.length ? `Confirmaron ${n} de ${list.length}` : 'No hay nadie más en ese grupo'}</b></p>
      <ul>{list.map((r) => <li key={r.code} class={r.seen ? 'visto' : r.received ? 'recibido' : ''}><span>{r.code} {r.name}</span><small>{r.seen ? `Enterado ${when(r.seen)}` : r.received ? 'Le llegó, sin confirmar' : 'Aún no le llega'}</small></li>)}</ul>
    </div>
  );
}

export function Alerts() {
  const list = alerts.value;
  const [open, setOpen] = useState<string | null>(null);
  const [ask, setAsk] = useState(canAskSystem());
  const [, redraw] = useState(0);
  const shown = open ?? list[0]?.id;
  return (
    <Sheet title="Avisos" back={{ t: 'menu' }} tall>
      {!session.value ? <p class="nota">Los avisos necesitan un servidor del equipo. Entra en Más, Equipo.</p> : unsupported.value && <p class="error">El servidor es de una versión anterior y no tiene avisos. Hay que actualizarlo.</p>}
      {commands.value && <Compose />}
      {commands.value && <NewsList />}
      {commands.value && list.length > 0 && <h3>Avisos enviados</h3>}
      {session.value && nativo?.avisosActivos && <Toggle label="Recibir con la pantalla apagada" hint="Muestra una notificación fija mientras está activo" value={nativo.avisosActivos()} onChange={(v) => { nativo!.recibirAvisos!(v); setTimeout(() => redraw((n) => n + 1), 300); }} />}
      {session.value && ask && <button type="button" onClick={() => void Notification.requestPermission().then(() => setAsk(canAskSystem()))}>Permitir notificaciones del navegador</button>}
      {session.value && !nativo && <p class="nota">Aquí los avisos llegan mientras RAnav está abierto.</p>}
      {session.value && !list.length && <p class="nota">Todavía no hay avisos.</p>}
      <ul class="lista-avisos">{list.map((a) => (
        <li key={a.id} class={`${a.level}${a.cancelled ? ' anulado' : ''}`}>
          <button type="button" class="cabeza" aria-expanded={shown === a.id} onClick={() => setOpen(shown === a.id ? '' : a.id)}>
            <small>{levelName(a.level)}{a.cancelled ? ' · ANULADO' : ''} · {when(a.at)}</small><span class="texto">{a.text}</span><small>{a.by} · {ownerName(a.cordada)}{a.mine && a.seen ? ' · Confirmado' : ''}</small>
          </button>
          {shown === a.id && <div class="cuerpo-aviso">
            {a.pos && <button type="button" onClick={() => show(a)}>Ver en el mapa</button>}
            {commands.value && <Receipts a={a} />}
            {commands.value && !a.cancelled && <button type="button" onClick={() => void cancelAlert(a.id).then(() => toast('Aviso anulado')).catch((e) => toast(`No se anuló: ${msg(e)}`, 'error'))}>Anular aviso</button>}
          </div>}
        </li>))}
      </ul>
    </Sheet>
  );
}
