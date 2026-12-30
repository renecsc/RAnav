/** Mapas sin señal: elegir una zona sobre el mapa, guardarla y administrarla. */
import { IOS } from '../nativo';
import { useEffect, useRef, useState } from 'preact/hooks';
import { leg } from '../core';
import { Icon } from '../icons';
import { corners, fit, map, view } from '../map';
import { dist, mapSources, msg, num, panel, settings, toast, when } from '../state';
import { writesAll } from '../equipo';
import { SOLO } from '../site';
import { session } from '../sync';
import type { Pos } from '../types';
import { BASE, dropZone, inZone, megabytes, missing, picking, progress, save, tilesOf, tooBig, zones, type Box, type Zone } from '../zonas';
import { UploadMap } from './io';
import { Delete, Facts, Sheet, Text, Toggle, Warn } from './bits';

async function run(z: Zone, renew = false) {
  try {
    const left = await save(z, renew);
    if (left === null) toast('Descarga detenida: lo que alcanzó a bajar queda guardado');
    else if (left) toast(`Faltaron ${left} partes: complétala con mejor señal`, 'error');
    else toast(`«${zones.value.find((x) => x.id === z.id)?.name ?? z.name}» quedó guardada en el teléfono`);
  } catch (e) { toast(msg(e), 'error'); }
}

const sizeOf = (b: Box) => {
  const [nw, ne, , sw] = corners(b);
  return `${dist(leg(nw, ne).distance_m)} × ${dist(leg(nw, sw).distance_m)}`;
};

export function startPicking() {
  panel.value = null;
  picking.value = true;
  map.jumpTo({ bearing: 0 });
}

/** Nombre del lugar rotulado más cerca del centro. */
function placeName(c: Pos): string {
  const p = map.project([c.lon, c.lat]);
  const near = map.queryRenderedFeatures(undefined, { layers: ['caserio', 'poblado', 'cumbre', 'laguna-nombre', 'quebrada-nombre'].filter((l) => map.getLayer(l)) })
    .filter((f) => f.properties.name && f.geometry.type === 'Point')
    .map((f) => [map.project((f.geometry as unknown as { coordinates: [number, number] }).coordinates).dist(p), f.properties.name as string] as const)
    .sort((a, b) => a[0] - b[0])[0];
  return near?.[1] ?? `Zona ${zones.value.length + 1}`;
}

/** Marco sobre el mapa: se mueve el mapa por debajo o se arrastran las esquinas. */
export function AreaPicker() {
  const box = useRef<HTMLDivElement>(null);
  const [f, setF] = useState<{ l: number; t: number; r: number; b: number } | null>(null);
  const [name, setName] = useState('');
  const extras = mapSources.value.filter((m) => m.bulk && !BASE.includes(m.id));
  const [extra, setExtra] = useState<string[]>(settings.value.sat && extras.some((m) => m.id === 'satelite') ? ['satelite'] : []);
  void view.value; // el tamaño cambia al mover el mapa
  useEffect(() => {
    const { width, height } = box.current!.getBoundingClientRect();
    const bar = document.querySelector('.elegir')!.getBoundingClientRect().height;
    setF({ l: 36, t: 175, r: width - 36, b: height - bar - 36 });
  }, []);
  const drag = (h: 'l' | 'r', v: 't' | 'b') => (e: PointerEvent) => {
    const el = e.currentTarget as HTMLElement;
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => setF((o) => {
      if (!o) return o;
      const q = { ...o, [h]: m.clientX, [v]: m.clientY };
      const w = box.current!.getBoundingClientRect();
      const MIN = 90;
      if (h === 'l') q.l = Math.max(12, Math.min(q.l, q.r - MIN)); else q.r = Math.min(w.width - 12, Math.max(q.r, q.l + MIN));
      if (v === 't') q.t = Math.max(12, Math.min(q.t, q.b - MIN)); else q.b = Math.min(w.height - 60, Math.max(q.b, q.t + MIN));
      return q;
    });
    const end = () => { el.removeEventListener('pointermove', move); };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end, { once: true });
    el.addEventListener('pointercancel', end, { once: true });
  };
  const b: Box | null = f && ((a, z) => [a.lng, z.lat, z.lng, a.lat] as Box)(map.unproject([f.l, f.t]), map.unproject([f.r, f.b]));
  const layers = [...BASE, ...extra];
  const tiles = b ? tilesOf(b, layers) : [];
  const big = tooBig(tiles);
  const go = () => {
    if (!b) return;
    const now = Date.now();
    const z: Zone = { id: crypto.randomUUID(), name: name.trim() || placeName({ lat: (b[1] + b[3]) / 2, lon: (b[0] + b[2]) / 2 }), box: b, layers, created: now, updated: now, bytes: 0 };
    picking.value = false;
    void run(z);
  };
  return (
    <div class="marco-capa" ref={box}>
      {f && <div class="marco" style={{ left: `${f.l}px`, top: `${f.t}px`, width: `${f.r - f.l}px`, height: `${f.b - f.t}px` }}>
        {([['l', 't', 'superior izquierda'], ['r', 't', 'superior derecha'], ['l', 'b', 'inferior izquierda'], ['r', 'b', 'inferior derecha']] as const).map(([h, v, n]) =>
          <i key={n} class={`${h} ${v}`} role="slider" aria-label={`Esquina ${n}`} aria-valuetext={b ? sizeOf(b) : ''} onPointerDown={drag(h, v)} />)}
      </div>}
      <div class="dibujar elegir">
        <p><b>Zona para usar sin señal</b><span aria-live="polite">{b && !big ? `${sizeOf(b)} · unos ${num(Math.max(1, megabytes(tiles)))} MB` : 'Muy grande: acerca el mapa o achica el marco'}</span></p>
        {extras.map((m) => <Toggle key={m.id} label={`Incluir ${m.id === 'satelite' ? 'imagen satelital' : m.name}`} value={extra.includes(m.id)} onChange={(v) => setExtra(v ? [...extra, m.id] : extra.filter((x) => x !== m.id))} />)}
        <Text label="Nombre" value={name} placeholder="El del lugar más cercano" onChange={setName} />
        <div class="botones">
          <button type="button" onClick={() => { picking.value = false; panel.value = { t: 'offline' }; }}>Cancelar</button>
          <button type="button" class="principal" disabled={!b || big} onClick={go}><Icon n="descarga" />Guardar zona</button>
        </div>
      </div>
    </div>
  );
}

const Bar = ({ p }: { p: NonNullable<typeof progress.value> }) => (
  <div class="progreso"><progress max={p.total} value={p.done} /><p>{Math.floor((p.done / p.total) * 100)}% · {num(p.bytes / 1e6)} MB{p.fail ? ` · ${p.fail} por reintentar` : ''}</p>
    <button type="button" onClick={() => p.abort.abort()}>Detener</button></div>
);

/** Aviso sobre el mapa mientras baja, para poder seguir usándolo. */
export function DownloadChip() {
  const p = progress.value;
  if (p) return <button type="button" class="aviso-mapa" onClick={() => { panel.value = { t: 'offline' }; }}><Icon n="descarga" size={18} />Guardando zona: {Math.floor((p.done / p.total) * 100)}%</button>;
  return <OutOfZone />;
}
/** Sin señal, avisa que lo que se ve no es el mapa completo. */
function OutOfZone() {
  const [on, setOn] = useState(navigator.onLine);
  useEffect(() => {
    const f = () => setOn(navigator.onLine);
    addEventListener('online', f);
    addEventListener('offline', f);
    return () => { removeEventListener('online', f); removeEventListener('offline', f); };
  }, []);
  if (on || view.value.zoom < 11.5) return null;
  if (settings.value.base !== 'relieve') return <p class="aviso-mapa">Sin señal: este mapa no se guarda, usa Topográfico RAnav</p>;
  return inZone(view.value.center) ? null : <p class="aviso-mapa">Sin señal: aquí no hay una zona guardada</p>;
}

export function Offline() {
  const [lost, setLost] = useState<Record<string, number>>({});
  const [usage, setUsage] = useState<{ used: number; quota: number; persisted: boolean } | null>(null);
  const [edit, setEdit] = useState<string | null>(null);
  const p = progress.value;
  useEffect(() => {
    if (p) return;
    void missing().then(setLost);
    void navigator.storage?.estimate?.().then(async (q) => setUsage({ used: q.usage ?? 0, quota: q.quota ?? 0, persisted: await navigator.storage.persisted() }));
  }, [!p, zones.value]);
  const ready = BASE.every((id) => mapSources.value.some((m) => m.id === id));
  return (
    <Sheet title="Mapas sin señal" back={{ t: 'menu' }}>
      <p class="nota">Elige una zona y guárdala antes de salir. Incluye curvas de nivel, agua, senderos y nombres en todos los acercamientos.</p>
      {ready ? <button type="button" class="principal" disabled={!!p} onClick={startPicking}><Icon n="area" />Elegir zona en el mapa</button>
        : <p class="nota">Ingresa al servidor del equipo para descargar mapas.</p>}
      {zones.value.length > 0 && <h3>Zonas guardadas</h3>}
      {zones.value.map((z) => {
        const n = lost[z.id];
        return <div class="operacion zona" key={z.id}>
          <button type="button" class="fila" onClick={() => { panel.value = null; fit(corners(z.box), false); }}>
            <Icon n={n ? 'descarga' : 'listo'} /><span><b>{z.name}</b><small class={n ? 'aviso' : ''}>{p?.zone === z.id ? 'Descargando' : n ? `Incompleta: faltan ${num(n)} partes` : `${num(z.bytes / 1e6)} MB · ${sizeOf(z.box)}`}</small></span>
          </button>
          <button type="button" class="icono" aria-label={`Editar ${z.name}`} onClick={() => setEdit(edit === z.id ? null : z.id)}><Icon n="editar" /></button>
          {p?.zone === z.id && <Bar p={p} />}
          {!p && !!n && <button type="button" class="acento" onClick={() => void run(z)}>Completar</button>}
          {edit === z.id && <div class="editar">
            <p class="nota">Bajada el {when(z.updated)}{z.layers.includes('satelite') ? ', con imagen satelital' : ''}.</p>
            <Text label="Nombre" value={z.name} onChange={(name) => { if (name) zones.value = zones.value.map((x) => (x.id === z.id ? { ...x, name } : x)); }} />
            {z.layers.length === BASE.length && mapSources.value.some((m) => m.id === 'satelite') && !p &&
              <button type="button" onClick={() => { const q = { ...z, layers: [...z.layers, 'satelite'] }; zones.value = zones.value.map((x) => (x.id === z.id ? q : x)); void run(q); }}>Agregar imagen satelital</button>}
            {!p && <button type="button" onClick={() => void run(z, true)}>Actualizar caminos y nombres</button>}
            <Delete what="zona" onDelete={() => void dropZone(z.id)} />
          </div>}
        </div>;
      })}
      <p class="nota">Mantén la app abierta mientras descarga. OpenTopoMap y OpenStreetMap como imagen no permiten guardar zonas: sin señal usa Topográfico RAnav.</p>
      {session.value && writesAll.value && !SOLO && <>
        <h3>Agregar un mapa al servidor</h3>
        <p class="nota">Archivo MBTiles de imágenes, por ejemplo exportado desde QGIS. Quedará disponible para todo el equipo.</p>
        <UploadMap />
      </>}
      {usage && <Facts rows={[['Espacio usado', `${num(usage.used / 1e6)} MB de ${num(usage.quota / 1e9, 1)} GB`], ['Almacenamiento protegido', usage.persisted ? 'Sí' : IOS ? 'iOS no lo asegura' : 'No: instala la app en la pantalla de inicio']]} />}
      {usage && !usage.persisted && <Warn list={['El sistema podría borrar los mapas si al teléfono se le acaba el espacio']} />}
    </Sheet>
  );
}
