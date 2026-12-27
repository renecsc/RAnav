import type { ComponentChildren } from 'preact';
import { createContext } from 'preact';
import { useContext, useEffect, useId, useState } from 'preact/hooks';
import { formatAll, parseCoord, type Parsed } from '../core';
import { Icon } from '../icons';
import { pickPoint } from '../map';
import { freshFix, heading, startCompass } from '../sensors';
import { bearingText, dist, fmtCoord, fromTrue, msg, NORTH_NAME, ofKind, panel, settings, toast, toTrue, type Panel } from '../state';
import { SOLO } from '../site';
import { leg } from '../core';
import type { Pos } from '../types';

/** Dentro de una ficha de otra cordada los campos se ven, pero no se cambian. */
export const ReadOnly = createContext(false);
export const Editing = ({ children }: { children: ComponentChildren }) => (useContext(ReadOnly) ? null : <>{children}</>);

export function Sheet({ title, back, children, tall }: { title: string; back?: Panel; children: ComponentChildren; tall?: boolean }) {
  return (
    <section class={`hoja${tall ? ' alta' : ''}`} aria-label={title}>
      <header>
        {back && <button class="icono" aria-label="Volver" onClick={() => { panel.value = back; }}><Icon n="volver" /></button>}
        <h2>{title}</h2>
        <button class="icono" aria-label="Cerrar" onClick={() => { panel.value = null; }}><Icon n="cerrar" /></button>
      </header>
      <div class="cuerpo">{children}</div>
    </section>
  );
}

export const Field = ({ label, hint, children }: { label: string; hint?: string; children: ComponentChildren }) => (
  <label class="campo"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>
);

/** Guarda al salir del campo. Mientras se escribe manda el borrador: si no, una
 *  sincronización o lectura GPS redibujaría la pantalla y borraría lo tecleado. */
export function Text(p: { label: string; value: string; onChange: (v: string) => void; hint?: string; area?: boolean; placeholder?: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const common = {
    disabled: useContext(ReadOnly),
    value: draft ?? p.value,
    placeholder: p.placeholder,
    onInput: (e: { currentTarget: { value: string } }) => setDraft(e.currentTarget.value),
    onBlur: () => {
      if (draft !== null && draft !== p.value) p.onChange(p.area ? draft : draft.trim());
      setDraft(null);
    },
  };
  return <Field label={p.label} hint={p.hint}>{p.area ? <textarea rows={3} {...common} /> : <input maxLength={200} {...common} />}</Field>;
}

/** Número con pasos grandes: se usa con guantes. Acepta coma decimal. */
export function Num(p: { label: string; value: number | null; onChange: (v: number) => void; step?: number; min?: number; max?: number; unit?: string; hint?: string; wrap?: boolean }) {
  const step = p.step ?? 1;
  const show = (v: number | null) => (v === null ? '' : String(Math.round(v * 100) / 100).replace('.', ','));
  const [t, setT] = useState(show(p.value));
  useEffect(() => { if (Number(t.replace(',', '.')) !== p.value) setT(show(p.value)); }, [p.value]);
  const clamp = (v: number) => (p.wrap ? ((v % 360) + 360) % 360 : Math.min(p.max ?? Infinity, Math.max(p.min ?? 0, v)));
  const set = (v: number) => { const c = clamp(v); setT(show(c)); p.onChange(c); };
  const bump = (d: number) => set(Math.round(((p.value ?? 0) + d) / step) * step);
  const id = useId();
  // Sin <label> envolvente: tocar el texto activaría el botón «Menos».
  return (
    <div class="campo">
      <label for={id}>{p.unit ? `${p.label} (${p.unit})` : p.label}</label>
      <span class="num">
        <button type="button" aria-label={`Menos: ${p.label}`} onClick={() => bump(-step)}><Icon n="menos" /></button>
        <input id={id} inputMode="decimal" value={t} onInput={(e) => setT(e.currentTarget.value)}
          onChange={(e) => { const v = Number(e.currentTarget.value.replace(',', '.')); if (e.currentTarget.value.trim() && Number.isFinite(v)) set(v); else setT(show(p.value)); }} />
        <button type="button" aria-label={`Más: ${p.label}`} onClick={() => bump(step)}><Icon n="mas" /></button>
      </span>
      {p.hint && <small>{p.hint}</small>}
    </div>
  );
}

export const Choice = <T extends string>(p: { label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void }) => {
  const locked = useContext(ReadOnly);
  return <fieldset class="opciones">
    <legend>{p.label}</legend>
    <div>{p.options.map(([v, l]) => <button type="button" key={v} disabled={locked} aria-pressed={p.value === v} onClick={() => p.onChange(v)}>{l}</button>)}</div>
  </fieldset>;
};

export const Select = (p: { label: string; value: string; options: (readonly [string, string])[]; onChange: (v: string) => void }) => (
  <Field label={p.label}>
    <select value={p.value} disabled={useContext(ReadOnly)} onChange={(e) => p.onChange(e.currentTarget.value)}>{p.options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
  </Field>
);

export const Toggle = (p: { label: string; value: boolean; onChange: (v: boolean) => void; hint?: string }) => (
  <button type="button" class="interruptor" role="switch" aria-checked={p.value} onClick={() => p.onChange(!p.value)}>
    <span>{p.label}{p.hint && <small>{p.hint}</small>}</span><i />
  </button>
);

export const Row = (p: { icon: string; title: string; sub?: string; onClick: () => void; warn?: boolean }) => (
  <button type="button" class="fila" onClick={p.onClick}>
    <Icon n={p.icon} /><span><b>{p.title}</b>{p.sub && <small class={p.warn ? 'aviso' : ''}>{p.sub}</small>}</span>
  </button>
);

export const Facts = ({ rows }: { rows: [string, ComponentChildren][] }) => (
  <dl class="datos">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
);

export const Warn = ({ list }: { list: string[] }) => (list.length ? <ul class="avisos">{list.map((w) => <li key={w}>{w}</li>)}</ul> : null);

export async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copiado');
  } catch {
    toast(text);
  }
}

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

/** Botón de borrado con confirmación en el mismo lugar. */
export function Delete({ what, onDelete }: { what: string; onDelete: () => void }) {
  const [ask, setAsk] = useState(false);
  return ask
    ? <div class="confirmar" role="alertdialog" aria-label={`¿Eliminar ${what}?`}><p>¿Eliminar {what}{SOLO ? '' : ' para todo el equipo'}?</p>
        <div class="botones"><button type="button" class="peligro" onClick={onDelete}>Eliminar</button><button type="button" onClick={() => setAsk(false)}>Conservar</button></div></div>
    : <button type="button" class="texto-peligro" onClick={() => setAsk(true)}><Icon n="borrar" />Eliminar {what}</button>;
}
