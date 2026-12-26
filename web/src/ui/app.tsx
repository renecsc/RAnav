import { useEffect, useRef } from 'preact/hooks';
import { area, leg, stats } from '../core';
import { closeMap, startWeather } from '../clima';
import { Icon } from '../icons';
import { addVertex, contourStep, createMap, draw, fit, follow, goTo, map, pickPoint, refreshTiles, view } from '../map';
import { fix, freshFix, gpsError, livePoints, recording, startCompass, startGps, startRecording, stopRecording, trueHeading } from '../sensors';
import {
  areaText, bearingText, coordLabel, dismiss, dist, fmtCoord, hours, msg, num, operation, panel, probe, setting, settings, target, toast, toasts, weather,
} from '../state';
import { nativo } from '../nativo';
import { SOLO } from '../site';
import { link, session, setOnReconnect, syncText } from '../sync';
import { Weather, WeatherBar } from './clima';
import { Detail, navigate } from './detail';
import { ChartForm, ExportImport, Offline } from './io';
import { Logs } from './logs';
import { Layers, List, Login, Menu, Ops, Settings } from './panels';
import { PhotoForm, quickMark, takePhoto } from './photo';
import { SearchForm } from './search';
import { Compass, Coords, ScaleTool, Triangulate } from './tools';

const COORD_CYCLE = ['utm', 'mgrs', 'dd', 'dm', 'dms'];
const guard = (f: () => unknown) => async () => { try { await f(); } catch (e) { toast(msg(e), 'error'); } };

export function App() {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    void createMap(box.current!).then(startWeather).catch((e) => toast(`No se pudo iniciar el mapa: ${msg(e)}`, 'error'));
    setOnReconnect(refreshTiles);
    startGps();
    if (!SOLO && !session.value && !settings.value.local) panel.value = { t: 'login' };
    else if (!operation.value) panel.value = { t: 'ops' };
    // Botón Atrás de Android: cierra lo abierto o deja la app en segundo plano.
    addEventListener('ranav-atras', () => {
      if (draw.value) return;
      if (weather.value) closeMap(); else if (panel.value) panel.value = null; else if (probe.value) probe.value = null; else nativo?.minimizar();
    });
  }, []);
  // Los patrones se dibujan sin la hoja encima.
  const p = draw.value ? null : panel.value;
  return (
    <div class={`app${p ? ' con-hoja' : ''}`}>
      <div class="mapa" ref={box} />
      <TopBar />
      {!draw.value && !weather.value && <MapButtons />}
      {!weather.value && <ScaleBar />}
      {(draw.value || (weather.value && weather.value !== 'nubes')) && <Crosshair />}
      {draw.value ? <DrawBar /> : weather.value ? <WeatherBar /> : <><Probe /><Actions /></>}
      {/* La hoja sigue montada al dibujar: no se pierde lo escrito en el formulario. */}
      <div class="panel" hidden={!!draw.value || !panel.value}><PanelView /></div>
      <Toasts />
    </div>
  );
}

function PanelView() {
  const p = panel.value;
  if (!p) return null;
  switch (p.t) {
    case 'menu': return <Menu />;
    case 'ops': return <Ops />;
    case 'list': return <List />;
    case 'detail': return <Detail key={p.id} id={p.id} />;
    case 'search': return <SearchForm key={p.id ?? 'nueva'} id={p.id} initial={p.pattern} />;
    case 'compass': return <Compass />;
    case 'coords': return <Coords />;
    case 'scale': return <ScaleTool />;
    case 'triangulate': return <Triangulate />;
    case 'io': return <ExportImport />;
    case 'offline': return <Offline />;
    case 'chart': return <ChartForm />;
    case 'settings': return <Settings />;
    case 'layers': return <Layers />;
    case 'login': return <Login />;
    case 'logs': return <Logs />;
    case 'weather': return <Weather />;
    case 'photo': return <PhotoForm key={p.files[0].name + p.files[0].size} files={p.files} waypoint={p.waypoint} at={p.at} heading={p.heading} />;
  }
}

function TopBar() {
  const c = link.value;
  return (
    <header class="barra">
      <div class="operacion-actual">
        <button type="button" onClick={() => { panel.value = { t: 'ops' }; }}><Icon n="operacion" size={20} /><b>{operation.value?.data.name ?? 'Elegir operación'}</b></button>
        <button type="button" class={`enlace ${c}`} onClick={() => { panel.value = SOLO || session.value ? { t: 'settings' } : { t: 'login' }; }}><i />{syncText()}</button>
      </div>
      {target.value ? <NavReadout /> : <PositionReadout />}
      {recording.value && <p class="grabando"><i />Grabando · {dist(livePoints.value.length ? stats(livePoints.value).distance_m : 0)} · {nativo ? 'puedes apagar la pantalla' : 'mantén la pantalla encendida'}</p>}
    </header>
  );
}

function PositionReadout() {
  const f = fix.value;
  const mira = !!draw.value;
  const p = mira || !f ? view.value.center : f;
  const old = f && !mira && !freshFix(60_000);
  const next = () => {
    const i = COORD_CYCLE.indexOf(settings.value.coord);
    setting({ coord: COORD_CYCLE[(i + 1) % COORD_CYCLE.length] });
  };
  return (
    <button type="button" class="lectura-pos" onClick={next} aria-label="Cambiar formato de coordenadas">
      <span class="coordenada">{fmtCoord(p)}</span>
      <span class="meta">
        <span>{mira ? 'Mira' : f ? 'Tu posición' : 'Centro del mapa'} · {coordLabel(settings.value.coord)}</span>
        {!mira && (f ? <span class={old || (f.acc ?? 0) > 30 ? 'aviso' : ''}>{old ? 'Lectura antigua · ' : ''}± {f.acc} m{f.ele !== undefined ? ` · ${num(f.ele)} m s.n.m.` : ''}</span>
          : <span class="aviso">{gpsError.value ?? 'Buscando señal GPS…'}</span>)}
      </span>
    </button>
  );
}

function NavReadout() {
  const t = target.value!;
  const f = fix.value;
  const next = t.points[t.index];
  const stop = <button type="button" class="icono" aria-label="Terminar navegación" onClick={() => { target.value = null; }}><Icon n="cerrar" /></button>;
  if (!f) return <div class="navegar"><p>{gpsError.value ?? 'Buscando señal GPS…'}</p>{stop}</div>;
  const l = leg(f, next);
  const h = trueHeading();
  const total = l.distance_m + stats([t.points.slice(t.index)]).distance_m;
  return (
    <div class="navegar">
      <svg viewBox="-24 -24 48 48" class="flecha" style={{ transform: `rotate(${l.true_bearing - (h ?? view.value.bearing)}deg)` }} aria-hidden="true"><path d="M0-20L13 17 0 9-13 17z" /></svg>
      <div><p class="grande">{dist(l.distance_m)}<span>{bearingText(l.true_bearing, f)}</span></p>
        <p class="meta">{t.name}{t.points.length > 1 ? ` · punto ${t.index + 1} de ${t.points.length} · quedan ${dist(total)}` : ` · ${hours(total / 4000)} a 4 km/h`}</p></div>
      {stop}
    </div>
  );
}

function MapButtons() {
  const b = view.value.bearing;
  const cycle = () => {
    if (!fix.value) { toast(gpsError.value ?? 'Buscando señal GPS…', 'error'); startGps(); return; }
    void startCompass();
    follow.value = follow.value === 'no' ? 'norte' : follow.value === 'norte' ? 'rumbo' : 'norte';
    map.easeTo({ center: [fix.value.lon, fix.value.lat], zoom: Math.max(map.getZoom(), 14), ...(follow.value === 'norte' ? { bearing: 0 } : {}) }, { auto: true });
    toast(follow.value === 'rumbo' ? 'El mapa gira con tu rumbo' : 'Siguiendo tu posición, norte arriba');
  };
  return (
    <div class="controles">
      <button type="button" aria-label="Norte arriba" onClick={() => { if (follow.value === 'rumbo') follow.value = 'norte'; map.easeTo({ bearing: 0 }); }}>
        <svg width="28" height="28" viewBox="-14 -14 28 28" style={{ transform: `rotate(${-b}deg)` }} aria-hidden="true"><path d="M0-12L5 0H-5z" class="n" /><path d="M0 12L5 0H-5z" class="s" /></svg>
      </button>
      <button type="button" aria-label="Seguir mi posición" aria-pressed={follow.value !== 'no'} onClick={cycle}><Icon n={follow.value === 'rumbo' ? 'ir' : 'ubicar'} /></button>
      <button type="button" aria-label="Clima" onClick={() => { probe.value = null; panel.value = { t: 'weather' }; }}><Icon n="parcial" /></button>
      <button type="button" aria-label="Capas del mapa" onClick={() => { panel.value = { t: 'layers' }; }}><Icon n="capas" /></button>
    </div>
  );
}

/** Milímetros por píxel CSS: 160 ppp en teléfonos, 96 en computador. Es aproximado. */
const MM = matchMedia('(pointer: coarse)').matches ? 25.4 / 160 : 25.4 / 96;
function ScaleBar() {
  const mpp = view.value.mpp;
  const max = mpp * 110;
  const pow = 10 ** Math.floor(Math.log10(max));
  const len = [5, 2, 1].map((k) => k * pow).find((v) => v <= max)!;
  const raw = (mpp * 1000) / MM;
  const mag = 10 ** (Math.floor(Math.log10(raw)) - 1);
  return (
    <button type="button" class="escala" onClick={() => { panel.value = { t: 'scale' }; }} aria-label="Abrir calculadora de escalas">
      <span class="regla" style={{ width: len / mpp }}><i /><i /><i /><i /></span>
      <span>{dist(len)} · aprox. 1:{num(Math.round(raw / mag) * mag)}{settings.value.contours && contourStep.value ? ` · curvas cada ${contourStep.value} m` : ''}</span>
    </button>
  );
}

const Crosshair = () => <div class="mira" aria-hidden="true"><svg viewBox="-30 -30 60 60" width="60" height="60"><path d="M0-28V-7M0 28V7M-28 0H-7M28 0H7" /><circle r="2.500" /></svg></div>;

function DrawBar() {
  const d = draw.value!;
  const n = d.points.length;
  const c = view.value.center;
  const closed = d.mode === 'poligono' && n > 2;
  const info = d.mode === 'punto' ? 'Mueve el mapa bajo la mira o toca el lugar'
    : n === 0 ? 'Toca el mapa o agrega con la mira'
    : closed ? `${areaText(area(d.points).m2)} · perímetro ${dist(area(d.points).perimeter)}`
    : `${dist(stats([d.points]).distance_m)}${n ? ` · a la mira ${dist(leg(d.points[n - 1], c).distance_m)}, ${bearingText(leg(d.points[n - 1], c).true_bearing, d.points[n - 1])}` : ''}`;
  const gps = () => { const f = freshFix(); if (f) addVertex(f); else toast('Aún no hay una lectura GPS reciente', 'error'); };
  return (
    <div class="dibujar">
      <p><b>{d.title}</b><span aria-live="polite">{info}</span></p>
      <div class="botones">
        <button type="button" class="acento" onClick={() => addVertex(c)}><Icon n="mas" />{d.mode === 'punto' ? 'Usar la mira' : 'Agregar'}</button>
        <button type="button" onClick={gps}><Icon n="ubicar" />Mi GPS</button>
        {d.mode !== 'punto' && <button type="button" aria-label="Deshacer último punto" disabled={!n} onClick={() => { draw.value = { ...d, points: d.points.slice(0, -1) }; }}><Icon n="deshacer" /></button>}
      </div>
      <div class="botones">
        <button type="button" onClick={() => { draw.value = null; d.cancel?.(); }}>Cancelar</button>
        {d.mode !== 'punto' && <button type="button" class="principal" disabled={n < d.min} onClick={() => { draw.value = null; d.done(d.points); }}><Icon n="listo" />Listo</button>}
      </div>
    </div>
  );
}

/** Ficha del punto tocado en el mapa. */
function Probe() {
  const p = probe.value;
  if (!p || panel.value) return null;
  const f = fix.value;
  const l = f && leg(f, p);
  return (
    <div class="consulta">
      <p><b class="mono">{fmtCoord(p)}</b><span>{l ? `A ${dist(l.distance_m)}, ${bearingText(l.true_bearing, f)}` : 'Punto tocado en el mapa'}</span></p>
      <button type="button" class="acento" onClick={guard(() => quickMark(p))}><Icon n="marcar" />Marcar</button>
      <button type="button" onClick={() => navigate('Punto del mapa', [p])}><Icon n="ir" />Ir</button>
      <button type="button" class="icono" aria-label="Cerrar" onClick={() => { probe.value = null; }}><Icon n="cerrar" /></button>
    </div>
  );
}

function Actions() {
  const rec = !!recording.value;
  const need = (f: () => unknown) => guard(() => { if (!operation.value) { panel.value = { t: 'ops' }; throw new Error('Primero crea o elige una operación'); } return f(); });
  const mark = need(async () => {
    const f = freshFix();
    if (f) { await quickMark(f); goTo(f); return; }
    panel.value = null;
    toast('Sin lectura GPS reciente: elige el lugar en el mapa', 'error');
    const p = await pickPoint('Marcar un punto');
    if (p) await quickMark(p);
  });
  const toggle = need(async () => {
    if (!rec) { await startRecording(); toast(nativo ? 'Grabando recorrido. Sigue aunque apagues la pantalla.' : 'Grabando recorrido. Mantén la app visible.'); return; }
    const pts = livePoints.value.flat();
    const id = await stopRecording();
    if (id) { panel.value = { t: 'detail', id }; fit(pts); } else toast('Recorrido sin movimiento: no se guardó');
  });
  return (
    <nav class="acciones" aria-label="Acciones">
      <button type="button" onClick={mark}><Icon n="marcar" />Marcar</button>
      <button type="button" onClick={need(() => takePhoto(true))}><Icon n="foto" />Foto</button>
      <button type="button" onClick={need(() => { probe.value = null; panel.value = { t: 'search' }; })}><Icon n="busqueda" />Búsqueda</button>
      <button type="button" class={rec ? 'activo' : ''} onClick={toggle}><Icon n={rec ? 'detener' : 'grabar'} />{rec ? 'Detener' : 'Grabar'}</button>
      <button type="button" onClick={() => { probe.value = null; panel.value = panel.value?.t === 'menu' ? null : { t: 'menu' }; }}><Icon n="menu" />Más</button>
    </nav>
  );
}

const Toasts = () => (
  <div class="tostadas" role="status">
    {toasts.value.map((t) => (
      <div key={t.id} class={t.kind}><span>{t.text}</span>
        {t.action && <button type="button" onClick={() => { t.action!.run(); dismiss(t.id); }}>{t.action.label}</button>}
        <button type="button" aria-label="Cerrar aviso" onClick={() => dismiss(t.id)}><Icon n="cerrar" size={18} /></button></div>
    ))}
  </div>
);
