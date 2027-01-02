import { useEffect, useState } from 'preact/hooks';
import { commands } from '../avisos';
import { Icon } from '../icons';
import { fit, pickLine, pointsOf, setOrient, startDraw } from '../map';
import {
  BAD_CHART, cambiarVista, ents, items, mapSources, msg, ofKind, operation, operations, opId, panel, patch, put, remove, setting, settings, toast, when, type Panel,
} from '../state';
import { checkUpdate, installUpdate, megas, update, updateError, updateProgress, updateStep } from '../actualizar';
import { canEdit, ownerTag, roster, writesAll } from '../equipo';
import { IOS, nativo } from '../nativo';
import { canShare, located, sharing } from '../ubicacion';
import { recording } from '../sensors';
import { SOLO } from '../site';
import { fontOf, themeOf } from '../temas';
import { session, syncText } from '../sync';
import type { Entity, Kind, Operation } from '../types';
import { Choice, Delete, Field, Row, Select, Sheet, Text, Toggle } from './bits';
import { KIND, subtitle } from './detail';
import { pickImport } from './io';

const open = (p: Panel) => () => { panel.value = p; };

export async function newRoute() {
  const points = await pickLine('Dibuja la ruta', 'linea');
  if (!points) return;
  const id = await put({ kind: 'route', name: `Ruta ${ofKind('route').length + 1}`, points, notes: '', created_at: Date.now() });
  panel.value = { t: 'detail', id };
  fit(points);
}
export async function newArea() {
  const ring = await pickLine('Dibuja el área de trabajo', 'poligono');
  if (!ring) return;
  const n = ofKind('area').length;
  const id = await put({ kind: 'area', name: `Sector ${String.fromCharCode(65 + (n % 26))}${n > 25 ? Math.floor(n / 26) : ''}`, ring, team: '', priority: 'media', status: 'planificada', notes: '', created_at: Date.now() });
  panel.value = { t: 'detail', id };
  fit(ring);
}
const needOp = (f: () => Promise<void>) => () => {
  if (!operation.value) { panel.value = { t: 'ops' }; toast('Primero crea o elige una operación', 'error'); return; }
  panel.value = null;
  void f().catch((e) => toast(msg(e), 'error'));
};

export const Menu = () => (
  <Sheet title={operation.value?.data.name ?? 'RAnav'}>
    <div class="rejilla">
      <Row icon="lista" title="Elementos" sub={`${items.value.length} en la operación`} onClick={open({ t: 'list' })} />
      <Row icon="ruta" title="Crear ruta" onClick={needOp(newRoute)} />
      <Row icon="area" title="Crear área" onClick={needOp(newArea)} />
      <Row icon="medir" title="Medir" onClick={() => { panel.value = null; startDraw({ mode: 'linea', title: 'Medir distancia', done: () => {} }); }} />
      <Row icon="parcial" title="Clima" sub="Pronóstico, horas de luz y mapa del tiempo" onClick={open({ t: 'weather' })} />
      <Row icon="brujula" title="Brújula" onClick={open({ t: 'compass' })} />
      <Row icon="coordenadas" title="Coordenadas" onClick={open({ t: 'coords' })} />
      <Row icon="triangular" title="Triangular" onClick={open({ t: 'triangulate' })} />
      <Row icon="escala" title="Escalas" onClick={open({ t: 'scale' })} />
      <Row icon="archivo" title="Exportar e importar" sub="Y juntar operaciones sin señal" onClick={open({ t: 'io' })} />
      <Row icon="descarga" title="Mapas sin señal" onClick={open({ t: 'offline' })} />
      <Row icon="carta" title="Calibrar carta" onClick={open({ t: 'chart' })} />
      <Row icon="operacion" title="Operaciones" onClick={open({ t: 'ops' })} />
      <Row icon="aviso" title="Avisos" sub={commands.value ? 'Enviar alertas e instrucciones' : 'Alertas e instrucciones del mando'} onClick={open({ t: 'alerts' })} />
      {canShare.value && <Row icon="ubicar" title="Mi ubicación" sub={sharing.value ? 'Compartida con el puesto' : 'Compartirla con el puesto'} onClick={open({ t: 'place' })} />}
      {commands.value && <Row icon="equipo" title="Rescatistas en terreno" sub={located.value.length === 1 ? '1 comparte su ubicación' : `${located.value.length} comparten su ubicación`} onClick={open({ t: 'places' })} />}
      <Row icon="persona" title="Grupo" sub="Perfil, citaciones y movilizaciones" onClick={cambiarVista} />
      <Row icon="equipo" title="Equipo" sub={session.value ? `${session.value.code} ${session.value.name}`.trim() : 'Trabajo entre cordadas'} onClick={open({ t: 'team' })} />
      <Row icon="lista" title="Registros" sub="Para revisar fallas" onClick={open({ t: 'logs' })} />
      {SOLO && !nativo && /Android/.test(navigator.userAgent) && <Row icon="descarga" title="App de Android" sub="Graba con la pantalla apagada" onClick={() => { location.href = './RAnav.apk'; }} />}
      <Row icon="ajustes" title="Ajustes" sub={syncText()} onClick={open({ t: 'settings' })} />
    </div>
  </Sheet>
);

const ORDER: Kind[] = ['search', 'area', 'waypoint', 'photo', 'route', 'track', 'overlay'];

export function List() {
  const [k, setK] = useState<Kind | ''>('');
  const [c, setC] = useState('todas');
  // Quien ve varias cordadas puede quedarse con una.
  const owners = session.value && roster.value?.cordadas.length ? ['', '*', ...roster.value.cordadas.map((x) => x.id)].filter((o) => items.value.some((e) => (e.cordada ?? '') === o)) : [];
  const list = items.value.filter((e) => c === 'todas' || (e.cordada ?? '') === c);
  const groups = ORDER.map((x) => [x, list.filter((e) => e.data.kind === x)] as const).filter(([x, l]) => l.length && (!k || x === k));
  const present = ORDER.filter((x) => items.value.some((e) => e.data.kind === x));
  return (
    <Sheet title="Elementos" back={{ t: 'menu' }}>
      {!items.value.length && <p class="nota">Aún no hay nada registrado. Marca un punto, toma una foto o planifica una búsqueda desde el mapa.</p>}
      {present.length > 1 && <Choice label="Mostrar" value={k} options={[['', 'Todo'], ...present.map((x) => [x, KIND[x].plural] as const)]} onChange={setK} />}
      {owners.length > 1 && <Choice label="Cordada" value={c} options={[['todas', 'Cualquiera'], ...owners.map((o) => [o, ownerTag(o)] as const)]} onChange={setC} />}
      {groups.map(([x, l]) => (
        <section key={x}><h3>{KIND[x].plural} <span class="cuenta">{l.length}</span></h3>
          {l.map((e) => <Row key={e.id} icon={e.data.kind === 'waypoint' ? e.data.category : KIND[x].icon} title={e.data.name} sub={e.error ? `Rechazado: ${e.error}` : `${owners.length ? `${ownerTag(e.cordada)} · ` : ''}${subtitle(e.data)}`} warn={!!e.error} onClick={open({ t: 'detail', id: e.id })} />)}
        </section>
      ))}
    </Sheet>
  );
}

export function Ops() {
  const [name, setName] = useState('');
  const [edit, setEdit] = useState<string | null>(null);
  const create = async () => {
    const id = await put({ kind: 'operation', name: name.trim(), notes: '', closed: false, created_at: Date.now() });
    opId.value = id;
    panel.value = null;
    toast(`Operación «${name.trim()}» creada`);
  };
  const choose = (id: string) => {
    opId.value = id;
    panel.value = null;
    fit([...ents.value.values()].filter((e) => !e.deleted && e.op_id === id).flatMap((e) => pointsOf(e.data)), false);
  };
  return (
    <Sheet title="Operaciones">
      {writesAll.value ? <form class="crear" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void create(); }}>
        <label class="campo"><span>Nueva operación</span><input value={name} maxLength={120} placeholder="Búsqueda cajón del Achibueno" onInput={(e) => setName(e.currentTarget.value)} /></label>
        <button class="principal" disabled={!name.trim()}>Crear operación</button>
      </form> : !operations.value.length && <p class="nota">El mando aún no crea la operación. Aparecerá aquí cuando sincronices.</p>}
      <button type="button" onClick={pickImport}><Icon n="archivo" />Abrir archivo de operación</button>
      {operations.value.length > 0 && <h3>Existentes</h3>}
      {operations.value.map((o) => {
        const d = o.data as Operation;
        return (
          <div class="operacion" key={o.id}>
            <Row icon={o.id === opId.value ? 'listo' : 'operacion'} title={d.name} sub={`${when(d.created_at)}${d.closed ? ' · cerrada' : ''}`} onClick={() => choose(o.id)} />
            {canEdit(o) && <button type="button" class="icono" aria-label={`Editar ${d.name}`} onClick={() => setEdit(edit === o.id ? null : o.id)}><Icon n="editar" /></button>}
            {edit === o.id && <div class="editar">
              <Text label="Nombre" value={d.name} onChange={(v) => { if (v) void patch(o as Entity<Operation>, { name: v }); }} />
              <Text label="Antecedentes" area value={d.notes} placeholder="Persona buscada, último avistamiento, frecuencias…" onChange={(notes) => patch(o as Entity<Operation>, { notes })} />
              <Toggle label="Operación cerrada" value={d.closed} onChange={(closed) => patch(o as Entity<Operation>, { closed })} />
              <Delete what="operación" onDelete={async () => { await remove(o.id); if (opId.value === o.id) opId.value = null; }} />
            </div>}
          </div>
        );
      })}
    </Sheet>
  );
}

export function Layers() {
  const s = settings.value;
  const rasters = mapSources.value.filter((m) => m.kind === 'raster' && m.id !== 'satelite');
  const own = s.base === 'relieve';
  const charts = ofKind('overlay');
  return (
    <Sheet title="Capas">
      <div class="bases" role="radiogroup" aria-label="Mapa base">
        {[['relieve', 'Topográfico RAnav', 'Curvas de nivel, relieve y leyendas de OpenStreetMap. Funciona sin señal'], ...rasters.map((m) => [m.id, m.name, m.note ? m.note : m.bulk ? 'Mapa del equipo' : 'Solo con señal'])].map(([id, n, d]) => (
          <button type="button" role="radio" key={id} aria-checked={s.base === id} onClick={() => setting({ base: id, contours: id === 'relieve' })}><b>{n}</b><small>{d}</small></button>
        ))}
      </div>
      {mapSources.value.some((m) => m.id === 'satelite') && <Toggle label="Satélite de fondo" hint="Detrás de las curvas y las leyendas. Sentinel-2 de 2025, 10 m por píxel" value={own && s.sat} onChange={(sat) => setting({ sat, base: 'relieve', contours: own ? s.contours : true })} />}
      {own && s.sat && <Field label={`Intensidad del satélite: ${Math.round(s.satOpacity * 100)}%`}><input type="range" min={0.2} max={1} step={0.05} value={s.satOpacity} onInput={(e) => setting({ satOpacity: Number(e.currentTarget.value) })} /></Field>}
      {own && <Toggle label="Leyendas y caminos" hint="Nombres, senderos, ríos y cumbres" value={s.labels} onChange={(labels) => setting({ labels })} />}
      <Toggle label="Curvas de nivel" hint="Más juntas al acercarte. Calculadas con un punto de altura cada 30 m" value={s.contours} onChange={(contours) => setting({ contours })} />
      <Toggle label="Cuadrícula UTM" value={s.grid} onChange={(grid) => setting({ grid })} />
      {s.grid && <Choice label="Datum de la cuadrícula" value={s.gridDatum} options={[['wgs84', 'WGS84'], ['psad56', 'PSAD56'], ['sad69', 'SAD69']]} onChange={(gridDatum) => setting({ gridDatum })} />}
      {charts.length > 0 && <h3>Cartas calibradas</h3>}
      {charts.map((c) => {
        const v = s.overlays[c.id] ?? 0.85;
        return <label class="campo" key={c.id}><span>{c.data.name}: {v === 0 ? 'oculta' : `${Math.round(v * 100)}%`}</span>
          {!c.data.scale_ok && <small class="error">{BAD_CHART}</small>}
          <input type="range" min={0} max={1} step={0.05} value={v} onInput={(e) => setting({ overlays: { ...settings.value.overlays, [c.id]: Number(e.currentTarget.value) } })} /></label>;
      })}
      <button type="button" onClick={open({ t: 'chart' })}><Icon n="carta" />Agregar carta escaneada</button>
    </Sheet>
  );
}

const COORDS = [['utm', 'UTM WGS84'], ['mgrs', 'MGRS'], ['dd', 'Grados decimales'], ['dm', 'Grados y minutos'], ['dms', 'Grados, minutos y segundos'], ['utm_psad56', 'UTM PSAD56 (cartas antiguas)'], ['utm_sad69', 'UTM SAD69 (cartas antiguas)']] as const;

/** Algunas marcas cierran las apps en segundo plano si tienen la batería restringida. */
function Background() {
  const [free, setFree] = useState(nativo!.sinRestriccion());
  useEffect(() => {
    const f = () => setFree(nativo!.sinRestriccion());
    addEventListener('focus', f);
    document.addEventListener('visibilitychange', f);
    return () => { removeEventListener('focus', f); document.removeEventListener('visibilitychange', f); };
  }, []);
  return <>
    <h3>Grabar con la pantalla apagada</h3>
    <p class="nota">{free ? 'Listo: el teléfono no restringe la batería de RAnav.' : 'El teléfono puede cerrar RAnav para ahorrar batería y cortar el recorrido.'}</p>
    {!free && <button type="button" class="acento" onClick={() => nativo!.pedirSinRestriccion()}>Quitar la restricción de batería</button>}
  </>;
}

function AppVersion() {
  const v = update.value;
  const step = updateStep.value;
  return <>
    <h3>Versión de la app</h3>
    <p class="nota">Tienes la {(JSON.parse(nativo!.version()) as { app: string }).app}.{step === 'al_dia' ? ' Es la última.' : ''}</p>
    {v && <p><b>Versión {v.nombre}</b> · {megas(v.bytes)}<br />{v.novedades}</p>}
    {step === 'bajando' ? <div class="progreso"><progress max={100} value={updateProgress.value} /><p>Descargando: {updateProgress.value}%</p></div>
      : v ? <>
        {recording.value && <p class="nota">Detén la grabación antes de actualizar: instalar cierra la app.</p>}
        <button type="button" class="acento" disabled={!!recording.value} onClick={installUpdate}>Actualizar a la {v.nombre}</button>
        <p class="nota">Tus operaciones, fotos y mapas se conservan.</p>
      </> : !IOS && <button type="button" disabled={step === 'buscando'} onClick={() => checkUpdate()}>{step === 'buscando' ? 'Buscando…' : 'Buscar actualizaciones'}</button>}
    {updateError.value && step === 'error' && <p class="error" role="alert">{updateError.value}</p>}
  </>;
}

export const Settings = () => {
  const s = settings.value;
  return (
    <Sheet title="Ajustes" back={{ t: 'menu' }}>
      <Row icon="sol" title="Colores y letra" sub={`${themeOf(s.theme).name} · ${fontOf(s.font)}`} onClick={open({ t: 'look' })} />
      <Select label="Formato de coordenadas" value={s.coord} options={[...COORDS]} onChange={(coord) => setting({ coord })} />
      <Choice label="Orientación del mapa" value={s.orient} options={[['rumbo', 'Gira con mi rumbo'], ['libre', 'Libre'], ['norte', 'Norte fijo arriba']]} onChange={setOrient} />
      <Choice label="Rumbos con norte" value={s.north} options={[['magnetico', 'Magnético'], ['verdadero', 'Verdadero'], ['cuadricula', 'Cuadrícula']]} onChange={(north) => setting({ north })} />
      {!session.value && <Text label="Tu nombre o patrulla" value={s.name} onChange={(name) => setting({ name })} hint="Identifica tus recorridos y registros" />}
      {nativo && <><AppVersion />{!IOS && <Background />}</>}
      <Row icon="equipo" title="Equipo y servidor" sub={syncText()} onClick={open({ t: 'team' })} />
    </Sheet>
  );
};
