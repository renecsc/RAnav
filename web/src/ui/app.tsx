import { signal } from '@preact/signals';
import type { ComponentType } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { area, leg, stats } from '../core';
import { closeMap, startWeather } from '../clima';
import { Icon } from '../icons';
import { addVertex, contourStep, createMap, draw, fit, follow, goTo, map, pickPoint, orient, refreshTiles, setOrient, view } from '../map';
import { compassPoor, compassState, fix, freshFix, gpsError, heading, livePoints, recording, startCompass, startGps, startRecording, stopRecording, trueHeading } from '../sensors';
import {
  aparte, areaText, badCharts, bearingText, cambiarVista, coordLabel, dismiss, dist, enGrupo, fmtCoord, fromTrue, hours, msg, num, operation, panel, probe, setting, settings, target, toast, toasts, weather, type Panel, soltarOculta } from '../state';
import { escritorio, onDesktopFiles, onDesktopSaved } from '../escritorio';
import { nativo } from '../nativo';
import { MyPlace, Places } from './ubicacion';
import { link, session, setOnReconnect, syncText } from '../sync';
import { Weather, WeatherBar } from './clima';
import { AlertDialog, Alerts, AlertsButton, NewsCard } from './avisos';
import { Detail, navigate } from './detail';
import { ChartForm, ExportImport, openFiles } from './io';
import { Receive } from './paquete';
import { AreaPicker, DownloadChip, Offline } from './zonas';
import { picking } from '../zonas';
import { Appearance } from './apariencia';
import { Logs } from './logs';
import { Layers, List, Menu, Ops, Settings } from './panels';
import { Act, Contacts, MyAttendance, MyDocs, MyHealth, MySheet, Org, Profile, Roll, Rolls } from './perfil';
import { Check, Gear, Item, Stock, Use } from './equipamiento';
import { BotonGrupo, Grupo, Mob, MobForm, Mobs, Phase } from './grupo';
import { CordadaForm, PersonForm, RolesForm, Team } from './equipo';
import { Ingreso } from './ingreso';
import { PhotoForm, quickMark, takePhoto } from './photo';
import { SearchForm } from './search';
import { invited, readInvitation } from '../equipo';
import { Compass, Coords, ScaleTool, Triangulate } from './tools';

let abrirGestion = false;
const COORD_CYCLE = ['utm', 'mgrs', 'dd', 'dm', 'dms'];
/** Pantalla completa: quedan el mapa, las lecturas y los botones del mapa. */
const clear = signal(false);
const guard = (f: () => unknown) => async () => { try { await f(); } catch (e) { toast(msg(e), 'error'); } };

/** Con pantalla de computador, quien tiene acceso usa Gestión completa en vez de la vista del grupo del teléfono. */
const ancha = matchMedia('(min-width: 900px) and (min-height: 500px)');
const grande = signal(ancha.matches);
// Una hoja de papel es angosta: al imprimir, Gestión no debe desaparecer.
ancha.addEventListener('change', () => { if (!matchMedia('print').matches) grande.value = ancha.matches; });
const usaOficina = () => import.meta.env.MODE !== 'pages' && !!session.value?.gestion && (!!escritorio || grande.value);

type Vista = ComponentType<{ p: Panel | null }>;
/** Se carga al abrirla por primera vez. Queda montada al volver al mapa: no se pierde lo que se estaba escribiendo. */
function Gestion({ p }: { p: Panel | null }) {
  const [V, setV] = useState<Vista | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { if (import.meta.env.MODE !== 'pages') import('./oficina').then((m) => setV(() => m.Oficina)).catch((e) => setErr(msg(e))); }, []);
  const ver = enGrupo.value;
  return <div class="vista-oficina" hidden={!ver}>{V ? <V p={ver ? p : null} /> : <p class="nota">{err ? `No se pudo abrir Gestión: ${err}. Cierra RAnav y vuelve a abrirla.` : 'Abriendo Gestión…'}</p>}</div>;
}

export function App() {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    void createMap(box.current!).then(startWeather).catch((e) => toast(`No se pudo iniciar el mapa: ${msg(e)}`, 'error'));
    setOnReconnect(refreshTiles);
    if (!escritorio) startGps(); // el computador del puesto no tiene GPS
    // Con el permiso ya dado, la brújula parte sola. Si no, el sistema solo deja pedirlo desde un toque: sirve el primero.
    void startCompass();
    addEventListener('click', () => void startCompass(), { once: true });
    if (settings.value.local) soltarOculta();
    const gestion = location.hash === '#gestion' || location.pathname.endsWith('/gestion.html');
    if (gestion) { history.replaceState(null, '', './'); abrirGestion = true; }
    const invitation = () => {
      const inv = readInvitation(location.href);
      if (!inv) return false;
      // La clave no queda en la barra de direcciones ni en el historial.
      history.replaceState(null, '', location.pathname);
      invited.value = inv;
      panel.value = { t: 'login' };
      return true;
    };
    addEventListener('hashchange', invitation); // un enlace abierto con RAnav ya en esa pestaña
    if (!invitation() && !operation.value) panel.value = { t: 'ops' };
    // Al actualizar desde una versión sin cuenta: quien administra sigue adentro con la clave del servidor, y se le pide crearla.
    if (escritorio && session.value && !session.value.id) fetch('./api/salud').then((r) => r.json()).then((x: { cuenta?: boolean }) => { if (x.cuenta === false) panel.value = { t: 'login' }; }).catch(() => {});
    // Archivos abiertos con RAnav desde otra app.
    const received = guard(async () => {
      const list = JSON.parse(nativo?.recibidos?.() || '[]') as { nombre: string; ruta: string }[];
      const files = await Promise.all(list.map(async (x) => {
        const r = await fetch(x.ruta);
        if (!r.ok) throw new Error(`No se pudo abrir ${x.nombre}`);
        return new File([await r.blob()], x.nombre);
      }));
      if (files.length) await openFiles(files);
    });
    if (escritorio) {
      // Varios archivos abiertos a la vez se revisan juntos.
      let batch: File[] = [];
      onDesktopFiles((f) => { batch.push(f); setTimeout(() => { const l = batch; batch = []; if (l.length) void guard(() => openFiles(l))(); }, 150); });
      onDesktopSaved();
    }
    addEventListener('ranav-falla', (e) => toast((e as CustomEvent<{ texto: string }>).detail.texto, 'error'));
    addEventListener('ranav-archivo', received);
    void received();
    // Botón Atrás de Android: cierra lo abierto o deja la app en segundo plano.
    addEventListener('ranav-atras', () => {
      if (enGrupo.value) { const b = document.querySelector<HTMLElement>('.vista-grupo .hoja header [aria-label=Volver]'); if (b) b.click(); else cambiarVista(); return; }
      if (draw.value) return;
      if (picking.value) { picking.value = false; panel.value = { t: 'offline' }; return; }
      if (weather.value) closeMap(); else if (panel.value) panel.value = null; else if (probe.value) probe.value = null; else if (clear.value) clear.value = false; else nativo?.minimizar();
    });
  }, []);
  // El acceso directo «Gestión del grupo», de versiones anteriores, abre esa vista apenas se ingresa.
  const quien = session.value ? `${session.value.server ?? ''} ${session.value.code} ${session.value.id}` : '';
  const abierta = useRef('');
  // Ya abierta, achicar la ventana no la cierra con lo que se estaba escribiendo.
  const oficina = usaOficina() || (!!session.value?.gestion && abierta.current === quien);
  useEffect(() => { if (oficina && abrirGestion) { abrirGestion = false; if (!enGrupo.value) cambiarVista(); } }, [oficina]);
  const bad = badCharts.value.length;
  useEffect(() => { if (bad) toast(`${bad === 1 ? 'Una carta quedó mal ubicada' : `${bad} cartas quedaron mal ubicadas`} por un error de versiones anteriores. No las uses: revísalas en Capas.`, 'error'); }, [bad]);
  // Los patrones se dibujan sin la hoja encima.
  // El mapa y el grupo guardan cada uno lo suyo: cambiar de vista no cierra lo que se estaba escribiendo en la otra.
  const grupo = enGrupo.value;
  const mapa = grupo ? aparte.value : panel.value, otra = grupo ? panel.value : aparte.value;
  const p = draw.value ? null : mapa;
  if (!oficina) abierta.current = ''; else if (grupo) abierta.current = quien;
  // Un archivo de acceso se abre antes de ingresar: trae la cuenta adentro.
  const ingreso = mapa?.t === 'login' || otra?.t === 'login' || (!session.value && !settings.value.local && panel.value?.t !== 'receive');
  return (
    <div class={`app${p ? ' con-hoja' : ''}${clear.value && !p ? ' despejado' : ''}${recording.value ? ' con-cinta' : ''}${grupo ? ' en-grupo' : ''}${grupo && oficina ? ' en-oficina' : ''}${ingreso ? ' ingresando' : ''}`}>
      <div class="mapa" ref={box} />
      <TopBar />
      {!draw.value && !weather.value && !picking.value && <MapButtons />}
      {(draw.value || (weather.value && weather.value !== 'nubes')) && <Crosshair />}
      {picking.value && <AreaPicker />}
      {picking.value ? null : draw.value ? <DrawBar /> : weather.value ? <WeatherBar /> : <><Probe /><MainActions /></>}
      {!draw.value && !weather.value && !picking.value && <Tabs />}
      {/* La hoja sigue montada al dibujar: no se pierde lo escrito en el formulario. */}
      <div class="panel" hidden={!!draw.value || !mapa || grupo}>{mapa && <PanelView p={mapa} />}</div>
      {oficina ? abierta.current === quien && <Gestion key={quien} p={otra} /> : otra && <Grupo p={otra}><PanelView p={otra} /></Grupo>}
      {ingreso && <Ingreso />}
      <NewsCard />
      <Toasts />
      <AlertDialog />
    </div>
  );
}

function PanelView({ p }: { p: Panel }) {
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
    case 'receive': return <Receive key={p.files.map((f) => f.name + f.size).join()} files={p.files} />;
    case 'offline': return <Offline />;
    case 'chart': return <ChartForm />;
    case 'settings': return <Settings />;
    case 'look': return <Appearance />;
    case 'layers': return <Layers />;
    case 'login': return null; // ocupa toda la pantalla: ver Ingreso
    case 'team': return <Team />;
    case 'person': return <PersonForm key={p.id ?? 'nueva'} id={p.id} />;
    case 'cordada': return <CordadaForm key={p.id ?? 'nueva'} id={p.id} />;
    case 'roles': return <RolesForm />;
    case 'alerts': return <Alerts />;
    case 'place': return <MyPlace />;
    case 'places': return <Places id={p.id} />;
    case 'profile': return <Profile />;
    case 'sheet': return <MySheet />;
    case 'health': return <MyHealth />;
    case 'docs': return <MyDocs />;
    case 'attendance': return <MyAttendance />;
    case 'rolls': return <Rolls />;
    case 'roll': return <Roll key={p.id} id={p.id} />;
    case 'act': return <Act key={p.id ?? 'nueva'} id={p.id} />;
    case 'contacts': return <Contacts />;
    case 'org': return <Org />;
    case 'gear': return <Gear />;
    case 'stock': return <Stock />;
    case 'item': return <Item key={p.id} id={p.id} />;
    case 'use': return <Use ids={p.ids} />;
    case 'check': return <Check key={p.id} id={p.id} />;
    case 'mobs': return <Mobs />;
    case 'mob': return <Mob key={p.id} id={p.id} />;
    case 'mob_form': return <MobForm key={p.id ?? 'nueva'} id={p.id} />;
    case 'phase': return <Phase key={p.id} id={p.id} />;
    case 'logs': return <Logs />;
    case 'weather': return <Weather />;
    case 'photo': return <PhotoForm key={p.files[0].name + p.files[0].size} files={p.files} waypoint={p.waypoint} at={p.at} heading={p.heading} />;
  }
}

/** Tarjeta superior: lo que se mira y se dicta por radio, sin tapar el mapa. */
function TopBar() {
  const c = link.value;
  const card = useRef<HTMLElement>(null);
  // Lo que va debajo parte donde termina la tarjeta: su alto cambia con la letra, el formato de coordenadas y la grabación.
  useEffect(() => {
    const o = new ResizeObserver(() => card.current!.closest<HTMLElement>('.app')!.style.setProperty('--tarjeta', `${Math.ceil(card.current!.offsetHeight) + 16}px`));
    o.observe(card.current!);
    return () => o.disconnect();
  }, []);
  return (
    <div class="superior">
      <header class="barra" ref={card}>
        <div class="lecturas">{!escritorio && <RecordButton />}{target.value ? <NavReadout /> : <PositionReadout />}</div>
        {recording.value && <p class="grabando"><i />Grabando · {dist(livePoints.value.length ? stats(livePoints.value).distance_m : 0)} · {nativo ? 'puedes apagar la pantalla' : 'mantén la pantalla encendida'}</p>}
        <div class="operacion-actual">
          <button type="button" onClick={() => { panel.value = { t: 'ops' }; }}><Icon n="operacion" size={18} /><b>{operation.value?.data.name ?? 'Elegir operación'}</b></button>
          {!draw.value && !picking.value && !weather.value && (!escritorio || usaOficina()) && <BotonGrupo oficina={usaOficina()} />}
          <AlertsButton />
          <button type="button" class={`enlace ${c}`} onClick={() => { panel.value = session.value ? { t: 'team' } : { t: 'login' }; }}><i />{syncText()}</button>
        </div>
      </header>
      {!weather.value && <div class="instrumentos"><ScaleBar /><Tape /></div>}
      {!weather.value && <div class="avisos-mapa"><DownloadChip />{compassPoor.value && <button type="button" class="aviso-mapa" onClick={() => { panel.value = { t: 'compass' }; }}>Brújula sin calibrar: dibuja un 8</button>}</div>}
    </div>
  );
}

/** Parte la coordenada donde se dicta: primero el este o la latitud, después el norte o la longitud. */
function halves(text: string): [string, string] {
  const at = settings.value.coord === 'mgrs' ? /^(\S+ \S+) (.+)$/ : settings.value.coord.startsWith('utm') ? /^(.*? E),? (.+)$/ : /^(.*?,|.*?[NS],?) (.+)$/;
  const m = at.exec(text);
  return m ? [m[1], m[2]] : [text, ''];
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
  const [a, b] = halves(fmtCoord(p));
  const label = coordLabel(settings.value.coord);
  return (
    <>
      <button type="button" class="lectura-pos" onClick={next} title="Cambiar formato de coordenadas">
        <span class={`coordenada${Math.max(a.length, b.length) > 13 ? ' larga' : ''}`}><span>{a}</span>{b && <> <span>{b}</span></>}</span>
        <span class="meta">
          {mira ? <b>Mira</b> : f ? <span class={old || (f.acc ?? 0) > 30 ? 'aviso' : ''}>{old ? 'Antigua · ' : ''}± {f.acc} m</span>
            : <span class="aviso">{escritorio ? 'Centro del mapa' : gpsError.value ?? 'Centro del mapa · buscando GPS…'}</span>}
          {(mira || f) && <span> · {label}</span>}
        </span>
      </button>
      <div class="dato"><small>Altitud m</small><b>{!mira && f?.ele !== undefined ? num(f.ele) : '—'}</b></div>
      <Heading />
    </>
  );
}

function Heading() {
  const at = fix.value ?? view.value.center;
  const h = trueHeading();
  return <button type="button" class="dato" title="Abrir brújula" onClick={() => { panel.value = { t: 'compass' }; }}><small>Rumbo</small><b>{h === null ? '—' : bearingText(h, at)}</b></button>;
}

/** Brújula de cinta: 90° de horizonte con el rumbo al centro. */
function Tape() {
  const h = trueHeading();
  if (h === null) return null;
  const at = fix.value ?? view.value.center;
  const v = fromTrue(h, at);
  const marks = Array.from({ length: 11 }, (_, i) => Math.round(v / 10) * 10 + (i - 5) * 10);
  const name = (d: number) => ({ 0: 'N', 90: 'E', 180: 'S', 270: 'O' })[d] ?? (settings.value.mils ? '' : String(d));
  return (
    <button type="button" class="cinta" aria-label="Brújula" onClick={() => { panel.value = { t: 'compass' }; }}>
      <svg viewBox="-66 0 132 41" width="132" height="41" aria-hidden="true">
        {marks.map((m) => {
          const d = ((m % 360) + 360) % 360;
          const x = (m - v) * 1.45;
          const big = d % 30 === 0;
          return <g key={m} transform={`translate(${x.toFixed(1)})`}><path d={big ? 'M0 0V7M0 34V41' : 'M0 0V4M0 37V41'} />{big && <text y="21" class={d % 90 ? '' : 'cardinal'}>{name(d)}</text>}</g>;
        })}
        <path class="indice" d="M0 0V10M0 31V41" />
      </svg>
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

const ORIENT = { rumbo: ['Rumbo', 'gira con mi rumbo'], libre: ['Libre', 'libre'], norte: ['N fijo', 'norte fijo arriba'] };
function MapButtons() {
  const b = view.value.bearing;
  const o = orient.value;
  const cycle = () => {
    if (follow.value) { follow.value = false; return; }
    if (!fix.value) { toast(gpsError.value ?? 'Buscando señal GPS…', 'error'); startGps(); return; }
    void startCompass();
    follow.value = true;
    map.easeTo({ center: [fix.value.lon, fix.value.lat], zoom: Math.max(map.getZoom(), 14) });
  };
  // Rumbo → Libre → Norte fijo → Rumbo.
  const turn = async () => {
    if (o === 'rumbo') { setOrient('libre'); toast('Mapa libre: muévelo y gíralo con los dedos'); return; }
    if (o === 'libre') { setOrient('norte'); toast('Norte fijo arriba'); return; }
    await startCompass();
    for (let i = 0; i < 15 && heading.value === null; i++) await new Promise((ok) => setTimeout(ok, 100));
    if (heading.value !== null) { setOrient('rumbo'); toast('El mapa gira con tu rumbo'); return; }
    setOrient('libre');
    toast(`${compassState.value === 'denegada' ? 'Sin permiso para usar la brújula' : 'Este equipo no entrega lectura de brújula'}: el mapa no puede seguir tu rumbo y queda libre`, 'error');
  };
  return (
    <div class="controles">
      <button type="button" aria-label={clear.value ? 'Salir de pantalla completa' : 'Pantalla completa'} aria-pressed={clear.value} onClick={() => { probe.value = null; clear.value = !clear.value; }}><Icon n={clear.value ? 'reducir' : 'ampliar'} /></button>
      <button type="button" class="orientar" data-modo={o} aria-label={`Orientación del mapa: ${ORIENT[o][1]}`} onClick={() => void turn()}>
        <svg width="24" height="24" viewBox="-13 -13 26 26" style={{ transform: `rotate(${-b}deg)` }} aria-hidden="true"><path d="M0-12L5 0H-5z" class="n" /><path d="M0 12L5 0H-5z" class="s" /></svg>
        <small aria-hidden="true">{ORIENT[o][0]}</small>
      </button>
      <button type="button" aria-label="Seguir mi posición" aria-pressed={follow.value} onClick={cycle}><Icon n="ubicar" /></button>
      <button type="button" aria-label="Capas del mapa" onClick={() => { panel.value = { t: 'layers' }; }}><Icon n="capas" /></button>
      <div class="acercar">
        <button type="button" aria-label="Alejar el mapa" onClick={() => map.zoomOut()}><Icon n="menos" /></button>
        <button type="button" aria-label="Acercar el mapa" onClick={() => map.zoomIn()}><Icon n="mas" /></button>
      </div>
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
    <button type="button" class="escala" onClick={() => { panel.value = { t: 'scale' }; }} title="Abrir calculadora de escalas">
      <span class="regla" style={{ width: `${len / mpp}px` }}><i /><i /><i /><i /></span>
      <span>{dist(len)} · ≈ 1:{num(Math.round(raw / mag) * mag)}</span>
      {settings.value.contours && !!contourStep.value && <span> Curvas cada {contourStep.value} m</span>}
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

const need = (f: () => unknown) => guard(() => { if (!operation.value) { panel.value = { t: 'ops' }; throw new Error('Primero crea o elige una operación'); } return f(); });

function RecordButton() {
  const rec = !!recording.value;
  const toggle = need(async () => {
    if (!rec) { await startRecording(); toast(nativo ? 'Grabando recorrido. Sigue aunque apagues la pantalla.' : 'Grabando recorrido. Mantén la app visible.'); return; }
    const pts = livePoints.value.flat();
    const id = await stopRecording();
    if (id) { panel.value = { t: 'detail', id }; fit(pts); } else toast('Recorrido sin movimiento: no se guardó');
  });
  return <button type="button" class={`grabar${rec ? ' activo' : ''}`} onClick={toggle}><i aria-hidden="true" />{rec ? 'Detener' : 'Grabar'}</button>;
}

/** Lo que se registra en el lugar, a un toque del pulgar. */
function MainActions() {
  const mark = need(async () => {
    const f = freshFix();
    if (f) { await quickMark(f); goTo(f); return; }
    panel.value = null;
    toast('Sin lectura GPS reciente: elige el lugar en el mapa', 'error');
    const p = await pickPoint('Marcar un punto');
    if (p) await quickMark(p);
  });
  return (
    <div class="registrar">
      <button type="button" aria-label="Foto" title="Foto" onClick={need(() => takePhoto(true))}><Icon n="foto" size={26} /></button>
      <button type="button" class="acento" aria-label="Marcar" title="Marcar" onClick={mark}><Icon n="marcar" size={28} /></button>
    </div>
  );
}

const TAB_OF: Partial<Record<NonNullable<typeof panel.value>['t'], string>> = { list: 'Elementos', detail: 'Elementos', photo: 'Elementos', search: 'Búsqueda', weather: 'Clima', layers: 'Mapa' };
function Tabs() {
  const p = panel.value;
  const now = p ? TAB_OF[p.t] ?? 'Más' : 'Mapa';
  const go = (t: 'list' | 'weather' | 'menu') => () => { probe.value = null; panel.value = t === 'menu' && p?.t === 'menu' ? null : { t }; };
  const tabs: [string, string, () => unknown][] = [
    ['Mapa', 'carta', () => { probe.value = null; panel.value = null; }],
    ['Elementos', 'lista', go('list')],
    ['Búsqueda', 'busqueda', need(() => { probe.value = null; panel.value = { t: 'search' }; })],
    ['Clima', 'parcial', go('weather')],
    ['Más', 'menu', go('menu')],
  ];
  return (
    <nav class="acciones" aria-label="Secciones">
      {tabs.map(([n, i, f]) => <button type="button" key={n} aria-current={now === n ? 'page' : undefined} onClick={f}><Icon n={i} />{n}</button>)}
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
