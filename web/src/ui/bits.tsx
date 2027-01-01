import { useState } from 'preact/hooks';
import { formatAll, parseCoord, type Parsed } from '../core';
import { Icon } from '../icons';
import { pickPoint } from '../map';
import { freshFix, heading, startCompass } from '../sensors';
import { bearingText, dist, fmtCoord, fromTrue, msg, NORTH_NAME, ofKind, settings, toast, toTrue } from '../state';
import { leg } from '../core';
import type { Pos } from '../types';
import { Choice, copy, Field, Num, Warn } from './forms';

export * from './forms';

export const CoordTable = ({ pos }: { pos: Pos }) => (
  <ul class="formatos">
    {formatAll(pos).map((f) => (
      <li key={f.id}><button type="button" onClick={() => copy(f.text)} aria-label={`Copiar ${f.label}`}><small>{f.label}</small><b>{f.text}</b></button></li>
    ))}
  </ul>
);

const DATUMS = [['wgs84', 'WGS84'], ['psad56', 'PSAD56'], ['sad69', 'SAD69']] as const;

/** Caja que entiende cualquier formato y muestra qué entendió antes de aceptar. */
export function CoordInput({ onPick, label = 'Coordenada', button = 'Usar' }: { onPick: (p: Pos) => void; label?: string; button?: string }) {
  const [t, setT] = useState('');
  const [datum, setDatum] = useState<string>('wgs84');
  let r: Parsed | null = null;
  let err = '';
  if (t.trim()) try { r = parseCoord(t, datum); } catch (e) { err = msg(e); }
  const f = freshFix();
  return (
    <div class="coord">
      <Field label={label}>
        <input value={t} onInput={(e) => setT(e.currentTarget.value)} placeholder="19H 265768 6029949" autocapitalize="characters" autocomplete="off" spellcheck={false} />
      </Field>
      <Choice label="Datum de la carta" value={datum as 'wgs84'} options={DATUMS} onChange={setDatum} />
      {err && <p class="error" role="alert">{err}</p>}
      {r && <div class="leida">
        <b>{fmtCoord(r)}</b><small>Leída como {r.detected}{f ? ` · a ${dist(leg(f, r).distance_m)} de ti` : ''}</small>
        <Warn list={r.warnings} />
      </div>}
      <button type="button" class="principal" disabled={!r} onClick={() => { if (r) { onPick({ lat: r.lat, lon: r.lon }); setT(''); } }}>{button}</button>
    </div>
  );
}

/** Elegir un punto: GPS, mapa, punto guardado o coordenada escrita. */
export function PosPicker({ label, value, onChange }: { label: string; value: Pos | null; onChange: (p: Pos) => void }) {
  const [typing, setTyping] = useState(false);
  const pts = ofKind('waypoint');
  return (
    <fieldset class="posicion">
      <legend>{label}</legend>
      <p class="mono">{value ? fmtCoord(value) : 'Sin elegir'}</p>
      <div class="botones">
        <button type="button" onClick={() => { const f = freshFix(); if (f) onChange(f); else toast('Aún no hay una lectura GPS reciente', 'error'); }}><Icon n="ubicar" />Mi GPS</button>
        <button type="button" onClick={async () => { const p = await pickPoint(label); if (p) onChange(p); }}><Icon n="centrar" />En el mapa</button>
        <button type="button" aria-expanded={typing} onClick={() => setTyping(!typing)}><Icon n="coordenadas" />Escribir</button>
      </div>
      {pts.length > 0 && (
        <select aria-label="Usar un punto guardado" value="" onChange={(e) => { const p = pts.find((x) => x.id === e.currentTarget.value); if (p) onChange(p.data.pos); e.currentTarget.value = ''; }}>
          <option value="">Usar un punto guardado…</option>
          {pts.map((p) => <option key={p.id} value={p.id}>{p.data.name}</option>)}
        </select>
      )}
      {typing && <CoordInput onPick={(p) => { onChange(p); setTyping(false); }} />}
    </fieldset>
  );
}

/** Rumbo en el norte que usa el equipo; hacia fuera siempre es verdadero. */
export function Bearing({ label, value, at, onChange }: { label: string; value: number; at: Pos | null; onChange: (v: number) => void }) {
  const p = at ?? { lat: -35.9, lon: -71.3 };
  const north = settings.value.north;
  return (
    <div class="rumbo">
      <Num label={`${label}, norte ${NORTH_NAME[north]}`} unit="°" wrap step={5} value={Math.round(fromTrue(value, p) * 10) / 10} onChange={(v) => onChange(toTrue(v, p))} />
      <button type="button" onClick={async () => {
        await startCompass();
        setTimeout(() => {
          if (heading.value === null) toast('Este equipo no entrega lectura de brújula', 'error');
          else { onChange(toTrue(heading.value, p, 'magnetico')); toast(`Rumbo tomado: ${bearingText(toTrue(heading.value, p, 'magnetico'), p)}`); }
        }, 400);
      }}><Icon n="brujula" />Tomar con la brújula</button>
    </div>
  );
}
