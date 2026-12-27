import { useEffect, useState } from 'preact/hooks';
import { leg, pattern as generate, pod } from '../core';
import { Icon } from '../icons';
import { assigns, cordadas, mine } from '../equipo';
import { fit, pickLine, view } from '../map';
import { freshFix } from '../sensors';
import { areaText, dist, ents, hours, msg, num, ofKind, panel, patternName, PATTERNS, preview, put, STATUS, toast, toTrue } from '../state';
import type { Pattern, PatternGeometry, Pos, Search, Status } from '../types';
import { OWNERS } from './detail';
import { Bearing, Choice, Facts, Field, Num, PosPicker, Select, Sheet, Text } from './bits';

const MEDIUMS = ['A pie', 'Binomio canino', 'Montado', 'Dron', 'Vehículo', 'Acuático', 'Aéreo'].map((m) => [m, m] as const);
const round = (n: number) => Math.round(n * 10) / 10;

function blank(type: Pattern['type'], old?: Pattern): Pattern {
  const center = (old && 'center' in old ? old.center : null) ?? freshFix() ?? { ...view.value.center };
  const c: Pos = { lat: center.lat, lon: center.lon };
  switch (type) {
    case 'rastrillo': return { type, polygon: [], bearing: 0, spacing_m: 10, searchers: 6 };
    case 'espiral': return { type, center: c, spacing_m: 15, radius_m: 150, start_bearing: toTrue(0, c), clockwise: true };
    case 'abanico': return { type, center: c, radius_m: 200, start_bearing: toTrue(0, c), angle: 90, clockwise: true, spacing_m: 20, style: 'arcos' };
    case 'cuadrado': return { type, center: c, spacing_m: 40, legs: 12, start_bearing: toTrue(0, c), clockwise: true };
    case 'corredor': return { type, path: [], spacing_m: 10, searchers: 5 };
  }
}

/** Rumbo del lado más largo: rastrillar a lo largo reduce los giros. */
function longestSide(r: Pos[]) {
  const sides = r.map((p, i) => leg(p, r[(i + 1) % r.length]));
  return sides.reduce((a, b) => (b.distance_m > a.distance_m ? b : a)).true_bearing % 180;
}

export function SearchForm({ id, initial }: { id?: string; initial?: Pattern }) {
  const old = id ? (ents.value.get(id)?.data as Search | undefined) : undefined;
  const [p, setP] = useState<Pattern>(old?.pattern ?? initial ?? blank('rastrillo'));
  const [s, setS] = useState({
    name: old?.name ?? '', status: old?.status ?? ('planificada' as Status), progress: old?.progress ?? 0, team: old?.team ?? '',
    medium: old?.medium || 'A pie', target: old?.target ?? '', sweep: old?.sweep_width_m ?? null, speed: old?.speed_kmh ?? 1.5,
    notes: old?.notes ?? '', area_id: old?.area_id ?? null, started_at: old?.started_at ?? null, ended_at: old?.ended_at ?? null,
  });
  const [owner, setOwner] = useState((id && ents.value.get(id)?.cordada) || mine() || '');
  const set = (x: Partial<typeof s>) => setS((v) => ({ ...v, ...x }));
  const upd = (x: Partial<Pattern>) => setP((v) => ({ ...v, ...x }) as Pattern);

  const ready = p.type === 'rastrillo' ? p.polygon.length > 2 : p.type === 'corredor' ? p.path.length > 1 : true;
  let g: PatternGeometry | null = null;
  let err = '';
  if (ready) try { g = generate(p, s.progress); } catch (e) { err = msg(e); }

  useEffect(() => { preview.value = g ? { pattern: p, progress: s.progress } : null; }, [p, s.progress]);
  useEffect(() => () => { preview.value = null; }, []);
  // Encuadra al cambiar de lugar o tamaño, no en cada ajuste fino.
  const key = JSON.stringify('center' in p ? [p.type, p.center, 'radius_m' in p ? p.radius_m : p.legs * p.spacing_m, p.type === 'abanico' ? p.angle : 0] : p.type === 'rastrillo' ? p.polygon : p.path);
  useEffect(() => { if (g) fit(g.outline, true); }, [key]);

  const areas = ofKind('area');
  const lines = [...ofKind('route'), ...ofKind('track')];
  const at = 'center' in p ? p.center : (p.type === 'rastrillo' ? p.polygon[0] : p.path[0]) ?? null;

  const status = (v: Status) => set({
    status: v,
    ...(v === 'completada' ? { progress: 100, ended_at: s.ended_at ?? Date.now(), started_at: s.started_at ?? Date.now() } : {}),
    ...(v === 'en_curso' ? { started_at: s.started_at ?? Date.now(), ended_at: null } : {}),
  });

  const save = async () => {
    try {
      const n = ofKind('search').filter((e) => e.data.pattern.type === p.type).length + 1;
      const saved = await put({
        kind: 'search', name: s.name || `${patternName(p.type)} ${n}`, pattern: p, status: s.status, progress: s.progress, team: s.team, medium: s.medium,
        target: s.target, sweep_width_m: s.sweep, speed_kmh: s.speed, started_at: s.started_at, ended_at: s.ended_at,
        area_id: s.area_id, notes: s.notes, created_at: old?.created_at ?? Date.now(),
      }, id, undefined, assigns.value ? owner : undefined);
      panel.value = { t: 'detail', id: saved };
      toast('Búsqueda guardada');
    } catch (e) { toast(msg(e), 'error'); }
  };

  return (
    <Sheet title={id ? 'Editar búsqueda' : 'Nueva búsqueda'} back={id ? { t: 'detail', id } : undefined}>
      <div class="patrones" role="radiogroup" aria-label="Tipo de búsqueda">
        {PATTERNS.map(([t, n]) => (
          <button type="button" role="radio" key={t} aria-checked={p.type === t} onClick={() => { if (p.type !== t) setP(blank(t, p)); }}><PatternIcon t={t} />{n}</button>
        ))}
      </div>
      <p class="nota">{PATTERNS.find((x) => x[0] === p.type)![2]}.</p>

      {p.type === 'rastrillo' && <>
        <Shape label="Área a rastrillar" count={p.polygon.length}
          options={areas.map((a) => [a.id, a.data.name] as const)}
          onOption={(v) => { const a = areas.find((x) => x.id === v); if (a) { setP({ ...p, polygon: a.data.ring, bearing: round(longestSide(a.data.ring)) }); set({ area_id: v }); } }}
          onDraw={async () => { const r = await pickLine('Dibuja el área a rastrillar', 'poligono', p.polygon); if (r) { setP({ ...p, polygon: r, bearing: p.polygon.length ? p.bearing : round(longestSide(r)) }); set({ area_id: null }); } }} />
        <Bearing label="Rumbo de los carriles" value={p.bearing} at={at} onChange={(bearing) => upd({ bearing })} />
        <Num label="Separación entre rescatistas" unit="m" value={p.spacing_m} step={1} min={0.5} max={2000} onChange={(spacing_m) => upd({ spacing_m })} />
        <Num label="Rescatistas en línea" value={p.searchers} min={1} max={200} onChange={(v) => upd({ searchers: Math.round(v) })} />
      </>}
      {p.type === 'corredor' && <>
        <Shape label="Línea que sigue el corredor" count={p.path.length}
          options={lines.map((l) => [l.id, l.data.name] as const)}
          onOption={(v) => { const l = lines.find((x) => x.id === v); if (l) setP({ ...p, path: l.data.kind === 'route' ? l.data.points : l.data.segments.flat() }); }}
          onDraw={async () => { const r = await pickLine('Dibuja la senda o quebrada', 'linea', p.path); if (r) setP({ ...p, path: r }); }} />
        <Num label="Separación entre rescatistas" unit="m" value={p.spacing_m} step={1} min={0.5} max={2000} onChange={(spacing_m) => upd({ spacing_m })} />
        <Num label="Rescatistas en línea" value={p.searchers} min={1} max={200} onChange={(v) => upd({ searchers: Math.round(v) })} />
      </>}
      {'center' in p && <PosPicker label="Centro" value={p.center} onChange={(center) => upd({ center: { lat: center.lat, lon: center.lon } })} />}
      {p.type === 'espiral' && <>
        <Num label="Separación entre vueltas" unit="m" value={p.spacing_m} step={5} min={0.5} max={2000} onChange={(spacing_m) => upd({ spacing_m })} />
        <Num label="Radio a cubrir" unit="m" value={p.radius_m} step={25} min={1} max={50000} onChange={(radius_m) => upd({ radius_m })} />
      </>}
      {p.type === 'abanico' && <>
        <Num label="Ángulo a recorrer" unit="°" value={p.angle} step={10} min={1} max={360} onChange={(angle) => upd({ angle })} />
        <Num label="Radio" unit="m" value={p.radius_m} step={25} min={1} max={50000} onChange={(radius_m) => upd({ radius_m })} />
        <Num label={p.style === 'arcos' ? 'Separación entre rescatistas' : 'Separación en el borde'} unit="m" value={p.spacing_m} step={5} min={0.5} max={2000} onChange={(spacing_m) => upd({ spacing_m })} />
        <Choice label="Cómo se recorre" value={p.style} options={[['arcos', 'Línea que pivotea'], ['radiales', 'Ida y vuelta al centro']]} onChange={(style) => upd({ style })} />
      </>}
      {p.type === 'cuadrado' && <>
        <Num label="Separación entre tramos" unit="m" value={p.spacing_m} step={5} min={0.5} max={2000} onChange={(spacing_m) => upd({ spacing_m })} />
        <Num label="Cantidad de tramos" value={p.legs} min={1} max={400} onChange={(v) => upd({ legs: Math.round(v) })} />
      </>}
      {'start_bearing' in p && <>
        <Bearing label="Rumbo inicial" value={p.start_bearing} at={at} onChange={(start_bearing) => upd({ start_bearing })} />
        <Choice label="Sentido" value={p.clockwise ? 'h' : 'a'} options={[['h', 'Horario'], ['a', 'Antihorario']]} onChange={(v) => upd({ clockwise: v === 'h' })} />
      </>}

      {err && <p class="error" role="alert">{err}</p>}
      {g && <SearchFacts g={g} p={p} sweep={s.sweep} speed={s.speed} />}

      <h3>Ejecución</h3>
      <Choice label="Estado" value={s.status} options={STATUS as [Status, string][]} onChange={status} />
      <Field label={`Avance: ${Math.round(s.progress)}%${p.type === 'abanico' ? ` (${Math.round((p.angle * s.progress) / 100)}° de ${Math.round(p.angle)}°)` : ''}`}>
        <input type="range" min={0} max={100} step={5} value={s.progress} onInput={(e) => set({ progress: Number(e.currentTarget.value) })} />
      </Field>
      <Text label="Nombre" value={s.name} placeholder={patternName(p.type)} onChange={(name) => set({ name })} />
      {assigns.value ? <Select label="Cordada a cargo" value={owner} options={OWNERS()} onChange={setOwner} />
        : !cordadas.value.length && <Text label="Equipo o patrulla" value={s.team} onChange={(team) => set({ team })} />}
      <Select label="Medio" value={s.medium} options={MEDIUMS} onChange={(medium) => set({ medium })} />
      <Text label="Qué se busca" value={s.target} placeholder="Persona, mochila, huellas…" onChange={(target) => set({ target })} />
      <Num label="Velocidad de avance" unit="km/h" value={s.speed} step={0.5} min={0.1} max={60} onChange={(speed) => set({ speed })} />
      <Num label="Ancho efectivo de detección" unit="m" value={s.sweep} step={5} min={0} max={2000} onChange={(sweep) => set({ sweep: sweep || null })}
        hint="Franja en que un rescatista detecta lo buscado en este terreno. Con ella se estima la probabilidad de detección." />
      <Text label="Notas" area value={s.notes} onChange={(notes) => set({ notes })} />
      <div class="fija"><button type="button" class="principal" disabled={!g} onClick={save}>{ready ? 'Guardar búsqueda' : p.type === 'corredor' ? 'Falta elegir la línea' : 'Falta elegir el área'}</button></div>
    </Sheet>
  );
}

export function SearchFacts({ g, p, sweep, speed }: { g: PatternGeometry; p: Pattern; sweep: number | null; speed: number | null }) {
  const rows: [string, string][] = [
    ['Superficie', areaText(g.area_m2)],
    ['Marcha del equipo', dist(g.team_length_m)],
    ['Tiempo estimado', hours(g.team_length_m / 1000 / (speed || 1.5))],
  ];
  if (p.type === 'rastrillo') rows.unshift(['Trazado', g.summary]);
  if (p.type === 'espiral' || p.type === 'cuadrado' || p.type === 'corredor') rows.unshift(['Trazado', g.summary]);
  if (sweep) rows.push(['Detección teórica', `${num(pod(sweep, p.spacing_m) * 100)}%`]);
  return <Facts rows={rows} />;
}

const Shape = (p: { label: string; count: number; options: (readonly [string, string])[]; onOption: (v: string) => void; onDraw: () => void }) => (
  <fieldset class="posicion">
    <legend>{p.label}</legend>
    <p class="mono">{p.count ? `${p.count} vértices` : 'Sin elegir'}</p>
    <div class="botones"><button type="button" onClick={p.onDraw}><Icon n="editar" />{p.count ? 'Ajustar en el mapa' : 'Dibujar en el mapa'}</button></div>
    {p.options.length > 0 && (
      <select aria-label={`${p.label}: usar uno guardado`} value="" onChange={(e) => { p.onOption(e.currentTarget.value); e.currentTarget.value = ''; }}>
        <option value="">Usar uno guardado…</option>{p.options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    )}
  </fieldset>
);

const D: Record<Pattern['type'], string> = {
  rastrillo: 'M6 26V6h5v20h5V6h5v20h5V6',
  espiral: 'M16 16c0-2 3-2 3 0 0 4-7 4-7-1 0-7 11-7 11 1 0 10-15 9-15-1C8 4 27 5 27 17c0 6-4 10-9 11',
  abanico: 'M16 27L4 12a18 18 0 0 1 24 0zM9.500 18.500a10 10 0 0 1 13 0M12.500 22.500a5 5 0 0 1 7 0',
  cuadrado: 'M16 17v-4h5v8H11V9h14v16H7V5h20',
  corredor: 'M4 22c7 0 7-12 14-12h10M4 27c10 0 10-12 17-12h7M4 17c4 0 5-12 11-12h13',
};
export const PatternIcon = ({ t, size = 32 }: { t: Pattern['type']; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={D[t]} /></svg>
);
