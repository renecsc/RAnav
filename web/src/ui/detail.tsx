import { useEffect, useState } from 'preact/hooks';
import { area as areaOf, leg, stats } from '../core';
import { elevation } from '../elevation';
import { Icon } from '../icons';
import { fit, goTo, pickLine, pickPoint, pointsOf, searchGeometry } from '../map';
import { fix } from '../sensors';
import {
  assign, BAD_CHART, areaText, bearingText, CATEGORIES, categoryName, dist, ents, fmtCoord, hours, NORTH_NAME, num, ofKind, panel, patch, patternName, probe, remove, settings, STATUS,
  statusName, target, toast, when, type Of,
} from '../state';
import { assigns, canEdit, cordadas, ownerName, session } from '../equipo';
import { nativo } from '../nativo';
import type { Area, Entity, Kind, Payload, Photo, Pos, Route, Search, Status, Track, Waypoint } from '../types';
import { useContext } from 'preact/hooks';
import { Choice, CoordTable, Delete, Editing, Facts, ReadOnly, Row, Select, Sheet, Text } from './bits';
import { PhotoImg, takePhoto } from './photo';
import { Profile } from './profile';
import { SearchFacts } from './search';

export const KIND: Record<Kind, { name: string; plural: string; icon: string }> = {
  operation: { name: 'operación', plural: 'Operaciones', icon: 'operacion' },
  waypoint: { name: 'punto', plural: 'Puntos', icon: 'marcar' },
  photo: { name: 'foto', plural: 'Fotos', icon: 'foto' },
  search: { name: 'búsqueda', plural: 'Búsquedas', icon: 'busqueda' },
  area: { name: 'área', plural: 'Áreas', icon: 'area' },
  route: { name: 'ruta', plural: 'Rutas', icon: 'ruta' },
  track: { name: 'recorrido', plural: 'Recorridos', icon: 'recorrido' },
  overlay: { name: 'carta', plural: 'Cartas', icon: 'carta' },
};

export function subtitle(d: Payload): string {
  switch (d.kind) {
    case 'waypoint': return `${categoryName(d.category)} · ${fmtCoord(d.pos)}`;
    case 'photo': return d.pos ? fmtCoord(d.pos) : 'Sin ubicación';
    case 'route': return dist(stats([d.points]).distance_m);
    case 'track': return `${dist(stats(d.segments).distance_m)} · ${when(d.created_at)}`;
    case 'area': return `${areaText(areaOf(d.ring).m2)} · ${statusName(d.status)}${d.team ? ` · ${d.team}` : ''}`;
    case 'search': return `${patternName(d.pattern.type)} · ${statusName(d.status)} · ${Math.round(d.progress)}%`;
    case 'overlay': return !d.scale_ok ? BAD_CHART : `Carta calibrada · error ${num(d.rms_m, 1)} m`;
    default: return '';
  }
}

export function navigate(name: string, points: Pos[]) {
  target.value = { name, points, index: 0 };
  probe.value = null;
  panel.value = null;
  if (fix.value) fit([fix.value, points[0]], false);
}

export async function share(name: string, p: Pos) {
  const text = `${name}\n${fmtCoord(p)}\n${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}\nhttps://www.google.com/maps?q=${p.lat.toFixed(6)},${p.lon.toFixed(6)}`;
  try {
    if (nativo) nativo.compartirTexto(text);
    else if (navigator.share) await navigator.share({ text });
    else { await navigator.clipboard.writeText(text); toast('Ubicación copiada'); }
  } catch { /* cancelado por el usuario */ }
}

const FromMe = ({ p }: { p: Pos }) => {
  if (!fix.value) return null;
  const l = leg(fix.value, p);
  if (l.distance_m < 3) return <p class="desde">Estás en este punto</p>;
  return <p class="desde">A <b>{dist(l.distance_m)}</b> de ti, rumbo <b>{bearingText(l.true_bearing, fix.value)}</b> ({NORTH_NAME[settings.value.north]})</p>;
};

/** El mando siempre ve todo; aquí se elige qué cordada además lo ve y puede cambiarlo. */
export const OWNERS = (): (readonly [string, string])[] => [['', 'Solo el mando'], ['*', 'Todas las cordadas'], ...cordadas.value.map((c) => [c.id, `${c.code} · ${c.name}`] as const)];

export function Detail({ id }: { id: string }) {
  const e = ents.value.get(id);
  if (!e || e.deleted) return <Sheet title="Elemento eliminado" back={{ t: 'list' }}><p class="nota">Alguien del equipo lo eliminó.</p></Sheet>;
  const k = KIND[e.data.kind];
  const pts = pointsOf(e.data);
  const mayEdit = canEdit(e);
  return (
    <Sheet title={e.data.name || k.name} back={{ t: 'list' }}><ReadOnly.Provider value={!mayEdit}>
      {e.error && <p class="error" role="alert">El servidor no lo aceptó: {e.error}</p>}
      <div class="botones">
        {pts.length > 0 && <button type="button" onClick={() => (pts.length === 1 ? goTo(pts[0]) : fit(pts))}><Icon n="centrar" />Ver</button>}
        {(e.data.kind === 'waypoint' || e.data.kind === 'photo') && pts[0] && <button type="button" class="acento" onClick={() => navigate(e.data.name, pts)}><Icon n="ir" />Ir</button>}
        {(e.data.kind === 'waypoint' || e.data.kind === 'photo') && pts[0] && <button type="button" onClick={() => share(e.data.name, pts[0])}><Icon n="compartir" />Enviar</button>}
        {e.data.kind === 'route' && <button type="button" class="acento" onClick={() => navigate(e.data.name, (e.data as Route).points)}><Icon n="ir" />Seguir</button>}
        {e.data.kind === 'search' && mayEdit && <button type="button" class="acento" onClick={() => { panel.value = { t: 'search', id }; }}><Icon n="editar" />Editar</button>}
      </div>
      {!mayEdit && <p class="nota">Solo lectura: es de {e.cordada === '*' ? 'todas las cordadas' : ownerName(e.cordada).toLowerCase()}.</p>}
      {e.data.kind === 'waypoint' && <WaypointView e={e as Entity<Waypoint>} />}
      {e.data.kind === 'photo' && <PhotoView e={e as Entity<Photo>} />}
      {e.data.kind === 'route' && <RouteView e={e as Entity<Route>} />}
      {e.data.kind === 'track' && <TrackView e={e as Entity<Track>} />}
      {e.data.kind === 'area' && <AreaView e={e as Entity<Area>} />}
      {e.data.kind === 'search' && <SearchView e={e as Entity<Search>} />}
      {assigns.value && <Select label="Quién lo ve" value={e.cordada ?? ''} options={OWNERS()} onChange={(v) => void assign(e, v)} />}
      {!assigns.value && session.value && mayEdit && <p class="nota">De {ownerName(e.cordada)}.</p>}
      <p class="nota">Editado {when(e.updated_at)}{e.updated_by ? ` por ${e.updated_by}` : ''}{e.dirty ? ' · por enviar' : ''}</p>
      <Editing><Delete what={k.name} onDelete={async () => { await remove(id); panel.value = { t: 'list' }; }} /></Editing>
    </ReadOnly.Provider></Sheet>
  );
}

function WaypointView({ e }: { e: Entity<Waypoint> }) {
  const d = e.data;
  const [ele, setEle] = useState<number | null>(null);
  useEffect(() => { void elevation(d.pos).then(setEle); }, [d.pos.lat, d.pos.lon]);
  const photos = ofKind('photo').filter((p) => p.data.waypoint_id === e.id);
  return <>
    <FromMe p={d.pos} />
    <Text label="Nombre" value={d.name} onChange={(name) => patch(e, { name })} />
    <Select label="Tipo" value={d.category} options={CATEGORIES} onChange={(category) => patch(e, { category })} />
    <Text label="Notas" area value={d.notes} onChange={(notes) => patch(e, { notes })} />
    <h3>Coordenadas</h3>
    <CoordTable pos={d.pos} />
    <Facts rows={[
      ['Altitud del terreno', ele === null ? 'Sin datos' : `${num(ele)} m`],
      ...(d.pos.acc ? [['Exactitud del GPS', `± ${d.pos.acc} m`] as [string, string]] : []),
      ['Marcado', when(d.created_at)],
    ]} />
    <Editing><button type="button" onClick={async () => { const p = await pickPoint(`Nueva posición de ${d.name}`); if (p) await patch(e, { pos: p }); }}><Icon n="editar" />Corregir posición</button></Editing>
    <h3>Fotos</h3>
    {photos.length > 0 && <div class="galeria">{photos.map((p) => <PhotoImg key={p.id} e={p} onClick={() => { panel.value = { t: 'detail', id: p.id }; }} />)}</div>}
    <Editing><div class="botones">
      <button type="button" onClick={() => takePhoto(true, e.id)}><Icon n="foto" />Tomar foto</button>
      <button type="button" onClick={() => takePhoto(false, e.id)}><Icon n="galeria" />De la galería</button>
    </div></Editing>
  </>;
}

function PhotoView({ e }: { e: Entity<Photo> }) {
  const d = e.data;
  const pts = ofKind('waypoint');
  const src = { gps: 'GPS al tomarla', exif: 'Datos de la imagen', punto: 'Punto asociado', manual: 'Marcada en el mapa' }[d.source];
  return <>
    <PhotoImg e={e} />
    {d.pos && <FromMe p={d.pos} />}
    <Text label="Título" value={d.name} onChange={(name) => patch(e, { name })} />
    <Text label="Descripción" area value={d.notes} onChange={(notes) => patch(e, { notes })} />
    <Select label="Punto asociado" value={d.waypoint_id ?? ''} options={[['', 'Ninguno'], ...pts.map((p) => [p.id, p.data.name] as const)]}
      onChange={(v) => { const w = pts.find((p) => p.id === v); void patch(e, w ? { waypoint_id: v, pos: d.pos ?? w.data.pos, source: d.pos ? d.source : 'punto' } : { waypoint_id: null }); }} />
    <Facts rows={[
      ['Tomada', when(d.created_at)],
      ...(d.pos ? [['Posición', fmtCoord(d.pos)], ['Origen', src ?? '']] as [string, string][] : []),
      ...(d.heading !== null && d.pos ? [['Hacia', bearingText(d.heading, d.pos)] as [string, string]] : []),
    ]} />
    <Editing><button type="button" onClick={async () => { const p = await pickPoint('¿Dónde se tomó la foto?'); if (p) await patch(e, { pos: p, source: 'manual' }); }}><Icon n="marcar" />{d.pos ? 'Corregir ubicación' : 'Ubicar en el mapa'}</button></Editing>
  </>;
}

const onProfile = (p: Pos | null) => { probe.value = p; };

function RouteView({ e }: { e: Entity<Route> }) {
  const d = e.data;
  return <>
    <Text label="Nombre" value={d.name} onChange={(name) => patch(e, { name })} />
    <Text label="Notas" area value={d.notes} onChange={(notes) => patch(e, { notes })} />
    <Profile points={d.points} onHover={onProfile} />
    <h3>Tramos</h3>
    <ol class="tramos">{d.points.slice(1).map((p, i) => { const l = leg(d.points[i], p); return <li key={i}><span>{dist(l.distance_m)}</span><b>{bearingText(l.true_bearing, d.points[i])}</b></li>; })}</ol>
    <Editing><div class="botones">
      <button type="button" onClick={async () => { const r = await pickLine(`Ajusta ${d.name}`, 'linea', d.points); if (r) await patch(e, { points: r }); }}><Icon n="editar" />Editar trazado</button>
      <button type="button" onClick={() => patch(e, { points: [...d.points].reverse() })}><Icon n="invertir" />Invertir</button>
    </div></Editing>
  </>;
}

function TrackView({ e }: { e: Entity<Track> }) {
  const d = e.data;
  const s = stats(d.segments);
  const longest = d.segments.reduce((a, b) => (b.length > a.length ? b : a), [] as Pos[]);
  const searches = ofKind('search');
  return <>
    <Text label="Nombre" value={d.name} onChange={(name) => patch(e, { name })} />
    <Select label="Corresponde a la búsqueda" value={d.search_id ?? ''} options={[['', 'Ninguna'], ...searches.map((x) => [x.id, x.data.name] as const)]} onChange={(v) => patch(e, { search_id: v || null })} />
    <Text label="Notas" area value={d.notes} onChange={(notes) => patch(e, { notes })} />
    <Facts rows={[
      ['Inicio', when(d.created_at)], ['Largo', dist(s.distance_m)],
      ...(s.duration_ms ? [['Duración', hours(s.duration_ms / 3.6e6)] as [string, string]] : []),
      ...(d.segments.length > 1 ? [['Tramos', `${d.segments.length} (hubo cortes de GPS)`] as [string, string]] : []),
    ]} />
    {longest.length > 1 && <Profile points={longest} onHover={onProfile} />}
  </>;
}

const PRIORITY = [['alta', 'Alta'], ['media', 'Media'], ['baja', 'Baja']] as const;

function AreaView({ e }: { e: Entity<Area> }) {
  const d = e.data;
  const a = areaOf(d.ring);
  const inside = ofKind('search').filter((s) => s.data.area_id === e.id);
  return <>
    <Text label="Nombre" value={d.name} onChange={(name) => patch(e, { name })} />
    {!cordadas.value.length && <Text label="Equipo asignado" value={d.team} onChange={(team) => patch(e, { team })} />}
    <Choice label="Prioridad" value={d.priority as 'alta'} options={PRIORITY} onChange={(priority) => patch(e, { priority })} />
    <Choice label="Estado" value={d.status} options={STATUS as [Status, string][]} onChange={(status) => patch(e, { status })} />
    <Text label="Notas" area value={d.notes} onChange={(notes) => patch(e, { notes })} />
    <Facts rows={[['Superficie', areaText(a.m2)], ['Perímetro', dist(a.perimeter)]]} />
    <h3>Búsquedas en esta área</h3>
    {inside.map((s: Of<'search'>) => <Row key={s.id} icon="busqueda" title={s.data.name} sub={subtitle(s.data)} onClick={() => { panel.value = { t: 'detail', id: s.id }; }} />)}
    <div class="botones">
      <button type="button" onClick={() => { panel.value = { t: 'search', pattern: { type: 'rastrillo', polygon: d.ring, bearing: 0, spacing_m: 10, searchers: 6 } }; }}><Icon n="busqueda" />Planificar rastrillo</button>
      <Editing><button type="button" onClick={async () => { const r = await pickLine(`Ajusta ${d.name}`, 'poligono', d.ring); if (r) await patch(e, { ring: r }); }}><Icon n="editar" />Editar límites</button></Editing>
    </div>
  </>;
}

function SearchView({ e }: { e: Entity<Search> }) {
  const d = e.data;
  const g = searchGeometry(d);
  const tracks = ofKind('track').filter((t) => t.data.search_id === e.id);
  const upd = (progress: number) => patch(e, {
    progress,
    ...(progress > 0 && d.status === 'planificada' ? { status: 'en_curso' as Status, started_at: d.started_at ?? Date.now() } : {}),
    ...(progress === 100 ? { status: 'completada' as Status, ended_at: d.ended_at ?? Date.now() } : {}),
  });
  return <>
    <p class="estado"><b>{patternName(d.pattern.type)}</b> · {statusName(d.status)}{d.team ? ` · ${d.team}` : ''}</p>
    <label class="campo"><span>Avance: {Math.round(d.progress)}%{d.pattern.type === 'abanico' ? ` · ${Math.round((d.pattern.angle * d.progress) / 100)}° de ${Math.round(d.pattern.angle)}°` : ''}</span>
      <input type="range" min={0} max={100} step={5} disabled={useContext(ReadOnly)} value={d.progress} onChange={(x) => upd(Number(x.currentTarget.value))} /></label>
    {g && <SearchFacts g={g} p={d.pattern} sweep={d.sweep_width_m} speed={d.speed_kmh} />}
    <Facts rows={[
      ['Medio', d.medium || '—'], ['Se busca', d.target || '—'], ['Separación', `${num(d.pattern.spacing_m)} m`],
      ...(d.started_at ? [['Inicio', when(d.started_at)] as [string, string]] : []), ...(d.ended_at ? [['Término', when(d.ended_at)] as [string, string]] : []),
    ]} />
    {d.notes && <p>{d.notes}</p>}
    <h3>Recorridos GPS asociados</h3>
    {tracks.length ? tracks.map((t) => <Row key={t.id} icon="recorrido" title={t.data.name} sub={subtitle(t.data)} onClick={() => { panel.value = { t: 'detail', id: t.id }; }} />)
      : <p class="nota">Graba el recorrido y asócialo a esta búsqueda para comparar lo planificado con lo caminado.</p>}
  </>;
}
