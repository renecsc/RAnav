/** Controles de formulario. No dependen del mapa ni de los sensores: también los usa la ventana de gestión. */
import type { ComponentChildren } from 'preact';
import { createContext } from 'preact';
import { useContext, useEffect, useId, useState } from 'preact/hooks';
import { Icon } from '../icons';
import { SOLO } from '../site';
import { panel, toast, type Panel } from '../state';

/** Dentro de una ficha de otra cordada los campos se ven, pero no se cambian. */
export const ReadOnly = createContext(false);
export const Editing = ({ children }: { children: ComponentChildren }) => (useContext(ReadOnly) ? null : <>{children}</>);

/** En la vista del grupo las hojas ocupan la pantalla: no se cierran, se cambia de sección o se vuelve al mapa. */
export const VistaGrupo = createContext(false);

export function Sheet({ title, back: to, children, tall }: { title: string; back?: Panel; children: ComponentChildren; tall?: boolean }) {
  const grupo = useContext(VistaGrupo);
  const back: Panel | undefined = grupo && to?.t === 'menu' ? { t: 'profile' } : to;
  return (
    <section class={`hoja${tall ? ' alta' : ''}`} aria-label={title}>
      <header>
        {back && <button class="icono" aria-label="Volver" onClick={() => { panel.value = back; }}><Icon n="volver" /></button>}
        <h2>{title}</h2>
        {!grupo && <button class="icono" aria-label="Cerrar" onClick={() => { panel.value = null; }}><Icon n="cerrar" /></button>}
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

/** Botón de borrado con confirmación en el mismo lugar. */
/** `solo`: no es algo que el equipo tenga en sus mapas. */
export function Delete({ what, onDelete, solo }: { what: string; onDelete: () => void; solo?: boolean }) {
  const [ask, setAsk] = useState(false);
  return ask
    ? <div class="confirmar" role="alertdialog" aria-label={`¿Eliminar ${what}?`}><p>¿Eliminar {what}{SOLO || solo ? '' : ' para todo el equipo'}?</p>
        <div class="botones"><button type="button" class="peligro" onClick={onDelete}>Eliminar</button><button type="button" onClick={() => setAsk(false)}>Conservar</button></div></div>
    : <button type="button" class="texto-peligro" onClick={() => setAsk(true)}><Icon n="borrar" />Eliminar {what}</button>;
}
