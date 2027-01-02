import { useEffect } from 'preact/hooks';
import { ownerTag } from '../equipo';
import { fit, goTo } from '../map';
import { IOS, nativo } from '../nativo';
import { panel, setting, settings, when } from '../state';
import { age, EVERY, late, located, now, share, shared, sharing, team, teamError, type Member } from '../ubicacion';
import { Choice, CoordTable, Row, Sheet, Toggle } from './bits';

/** En el teléfono de cada persona: compartir o no, y cada cuánto. */
export function MyPlace() {
  const s = settings.value, on = sharing.value, { at, error } = shared.value;
  const background = !!nativo?.compartirUbicacion;
  return (
    <Sheet title="Mi ubicación" back={{ t: 'menu' }}>
      <Toggle label="Compartir con el Puesto de Comando" hint="La ven el líder, planificación, operaciones y el administrador. Nadie más" value={on} onChange={(v) => void share(v)} />
      <Choice label="Enviarla cada" value={String(s.shareEvery)} options={EVERY.map(([v, t]) => [String(v), t] as const)} onChange={(v) => setting({ shareEvery: Number(v) })} />
      {on && <p class={error ? 'error' : 'nota'} role="status">{error || (at ? 'Llegando al puesto.' : 'Buscando señal GPS…')}{at > 0 && ` Último envío: ${when(at)}.`}</p>}
      <p class="nota">{background ? 'Sigue con la pantalla apagada y muestra una notificación fija. Mientras más seguido, más batería gasta.' : 'Aquí se envía solo mientras RAnav está abierto y con la pantalla encendida.'}</p>
      <p class="nota">El servidor guarda solo tu última posición, no el recorrido. Al apagarla se borra. Sin señal no se envía nada hasta que vuelve la conexión.</p>
      {background && !IOS && !nativo!.sinRestriccion() && <button type="button" onClick={() => nativo!.pedirSinRestriccion()}>Quitar la restricción de batería</button>}
    </Sheet>
  );
}

const summary = (m: Member) => {
  const p = m.pos!;
  return [late(m) ? `Sin señales ${age(now.value - p.at)}` : age(now.value - p.at), p.acc != null && `± ${Math.round(p.acc)} m`, p.bateria != null && `batería ${p.bateria}%`].filter(Boolean).join(' · ');
};

/** En el puesto: quién comparte, dónde está y desde cuándo no se sabe de alguien. */
export function Places({ id }: { id?: string }) {
  const all = located.value;
  const one = all.find((m) => m.id === id);
  useEffect(() => { now.value = Date.now(); }, [id]);
  if (one) return (
    <Sheet title={`${one.code} ${one.name}`} back={{ t: 'places' }}>
      <p class={late(one) ? 'error' : 'nota'}>{summary(one)}</p>
      <p class="nota">Medida {when(one.pos!.at)}{one.pos!.ele != null && ` · ${Math.round(one.pos!.ele)} m de altitud`}</p>
      <CoordTable pos={one.pos!} />
      <button type="button" class="principal" onClick={() => { panel.value = null; goTo(one.pos!, 15); }}>Ver en el mapa</button>
    </Sheet>
  );
  const rest = team.value.filter((m) => !m.pos);
  return (
    <Sheet title="Rescatistas en terreno" back={{ t: 'menu' }}>
      <Toggle label="Mostrar en el mapa" value={settings.value.team} onChange={(v) => setting({ team: v })} />
      {teamError.value && <p class="error" role="status">{teamError.value}</p>}
      {all.length > 1 && <button type="button" onClick={() => { panel.value = null; fit(all.map((m) => m.pos!), false); }}>Ver a todos en el mapa</button>}
      {!all.length && !teamError.value && <p class="nota">Nadie está compartiendo su ubicación. Cada persona la activa en su teléfono, en Más → Mi ubicación.</p>}
      {all.map((m) => <Row key={m.id} icon="persona" title={`${m.code} ${m.name}`} sub={`${m.cordada ? `${ownerTag(m.cordada)} · ` : ''}${summary(m)}`} warn={late(m)} onClick={() => { panel.value = { t: 'places', id: m.id }; }} />)}
      {all.length > 0 && rest.length > 0 && <><h3>No comparten</h3><p class="nota">{rest.map((m) => `${m.code} ${m.name}`).join(', ')}</p></>}
    </Sheet>
  );
}
