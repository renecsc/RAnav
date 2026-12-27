import { setting, settings } from '../state';
import { fontOf, FONTS, themeOf, THEMES } from '../temas';
import { Sheet } from './bits';

/** Temas y fuentes: cambian la interfaz y el mapa a la vez. */
export function Appearance() {
  const s = settings.value;
  return (
    <Sheet title="Colores y letra" back={{ t: 'settings' }}>
      <div class="bases temas" role="radiogroup" aria-label="Colores">
        {THEMES.map((t) => (
          <button type="button" role="radio" key={t.id} aria-checked={themeOf(s.theme).id === t.id} onClick={() => setting({ theme: t.id })}>
            <svg width="64" height="44" viewBox="0 0 64 44" aria-hidden="true">
              <rect width="64" height="44" rx="8" fill={t.map.tinte[1][1]} />
              <path d="M0 14q16-12 32 0t32-2M0 26q16-12 32 0t32-2" fill="none" stroke={t.map.curva} stroke-width="1.3" />
              <path d="M0 38q20-10 34-2t30-8" fill="none" stroke={t.map.rio} stroke-width="2.500" />
              <path d="M12 40V8" stroke={t.ops.pendiente} stroke-width="3" /><path d="M24 40V8" stroke={t.ops.hecho} stroke-width="4" />
              <path d="M36 38L56 8" stroke={t.ops.recorrido} stroke-width="3.500" /><circle cx="52" cy="33" r="6" fill={t.ui.acento} stroke={t.ui.panel} stroke-width="2" />
            </svg>
            <span><b>{t.name}</b><small>{t.hint}</small></span>
          </button>
        ))}
      </div>
      <h3>Letra</h3>
      <div class="bases" role="radiogroup" aria-label="Letra">
        {FONTS.map((f) => (
          <button type="button" role="radio" key={f.id} aria-checked={fontOf(s.font) === f.id} style={{ fontFamily: `'${f.id}'` }} onClick={() => setting({ font: f.id })}>
            <b>{f.id}</b><span>Río Achibueno · 1.482 m · IlO0</span><small>{f.hint}</small>
          </button>
        ))}
      </div>
    </Sheet>
  );
}
