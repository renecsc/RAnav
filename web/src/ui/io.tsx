import { useEffect, useRef, useState } from 'preact/hooks';
import { calibrate, exportAs, importFile, parseCoord, type Calibration } from '../core';
import * as db from '../db';
import { CAN_SHARE, download, shareFile, toFile } from '../files';
import { log } from '../log';
import { Icon } from '../icons';
import { fit, mapBounds, pointsOf, view } from '../map';
import { fmtCoord, items, mapSources, msg, num, operation, opId, panel, put, setting, settings, toast } from '../state';
import { tileAt } from '../site';
import { fetchBlob, session, uploadMap } from '../sync';
import type { ControlPoint } from '../types';
import { Choice, Facts, Field, Select, Sheet, Text, Warn } from './bits';
import { KIND } from './detail';
import { shrink } from './photo';

const FORMATS = [
  ['gpx', 'GPX', 'Garmin y la mayoría de los GPS'], ['kmz', 'KMZ', 'Google Earth, con las fotos incluidas'], ['kml', 'KML', 'Google Earth, sin fotos'],
  ['geojson', 'GeoJSON', 'QGIS y otros SIG'], ['csv', 'CSV', 'Planilla de puntos con UTM y MGRS'],
] as const;
const MIME: Record<string, string> = {
  gpx: 'application/gpx+xml', kmz: 'application/vnd.google-earth.kmz', kml: 'application/vnd.google-earth.kml+xml', geojson: 'application/geo+json', csv: 'text/csv',
};

function pickFiles(accept: string, cb: (f: File[]) => void, multiple = false) {
  const i = document.createElement('input');
  i.type = 'file';
  i.accept = accept;
  i.multiple = multiple;
  i.onchange = () => cb([...(i.files ?? [])]);
  i.click();
}

export function ExportImport() {
  const kinds = [...new Set(items.value.map((e) => e.data.kind))].filter((k) => k !== 'overlay');
  const [off, setOff] = useState<string[]>([]);
  const [busy, setBusy] = useState('');
  const run = async (fmt: string, viaShare: boolean) => {
    setBusy(fmt);
    try {
      const list = items.value.filter((e) => !off.includes(e.data.kind));
      const photos: [string, Uint8Array][] = [];
      let missing = 0;
      if (fmt === 'kmz') for (const e of list) if (e.data.kind === 'photo' && e.data.pos) {
        const b = await fetchBlob(e.id);
        if (b) photos.push([e.id, new Uint8Array(await b.arrayBuffer())]); else missing++;
      }
      const bytes = exportAs(fmt, [operation.value!, ...list], photos);
      const slug = operation.value!.data.name.normalize('NFD').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'ranav';
      const file = toFile(bytes as BlobPart, fmt, slug, MIME[fmt]);
      log('info', 'archivos', `Exporta ${fmt}: ${list.length} elementos, ${Math.round(bytes.length / 1024)} KB${missing ? `, faltan ${missing} fotos` : ''}`);
      if (viaShare) await shareFile(file); else download(file);
      if (missing) toast(`${missing} foto(s) no están en este teléfono y no se incluyeron`, 'error');
    } catch (e) { toast(msg(e), 'error'); }
    setBusy('');
  };
  const load = (files: File[]) => void (async () => {
    for (const f of files) try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      log('info', 'archivos', `Abre un archivo .${/\.(\w{1,8})$/.exec(f.name)?.[1] ?? '(sin extensión)'} de ${bytes.length} bytes`);
      const list = importFile(f.name, bytes);
      for (const p of list) await put(p);
      log('info', 'archivos', `Importa ${f.name.split('.').pop()}: ${list.length} elementos`);
      fit(list.flatMap(pointsOf));
      toast(`${f.name}: ${list.length} elemento(s) importados`);
    } catch (e) { toast(`${f.name}: ${msg(e)}`, 'error'); }
  })();
  return (
    <Sheet title="Exportar e importar" back={{ t: 'menu' }}>
      {!operation.value ? <p class="nota">Primero crea o elige una operación.</p> : <>
        <h3>Exportar «{operation.value.data.name}»</h3>
        {items.value.length === 0 ? <p class="nota">La operación aún no tiene elementos.</p> : <>
          <fieldset class="opciones"><legend>Incluir</legend><div>
            {kinds.map((k) => <button type="button" key={k} aria-pressed={!off.includes(k)} onClick={() => setOff(off.includes(k) ? off.filter((x) => x !== k) : [...off, k])}>{KIND[k].plural}</button>)}
          </div></fieldset>
          <ul class="exportes">{FORMATS.map(([f, n, d]) => (
            <li key={f}><span><b>{n}</b><small>{d}</small></span>
              <button type="button" class="icono" disabled={!!busy} aria-label={`Descargar ${n}`} onClick={() => run(f, false)}><Icon n="descarga" /></button>
              {CAN_SHARE && <button type="button" class="icono" disabled={!!busy} aria-label={`Compartir ${n}`} onClick={() => run(f, true)}><Icon n="compartir" /></button>}
            </li>))}</ul>
        </>}
        <h3>Importar</h3>
        <p class="nota">Puntos, rutas, recorridos y áreas desde GPX, KML, KMZ, GeoJSON o CSV con latitud y longitud.</p>
        <button type="button" onClick={() => pickFiles('.gpx,.kml,.kmz,.geojson,.json,.csv', load, true)}><Icon n="archivo" />Elegir archivos</button>
      </>}
    </Sheet>
  );
}

// ---------- Mapas sin señal ----------

function tilesIn([w, s, e, n]: number[], z: number) {
  const k = 2 ** z;
  const y = (lat: number) => { const v = Math.sin((lat * Math.PI) / 180); return (0.5 - Math.log((1 + v) / (1 - v)) / (4 * Math.PI)) * k; };
  const c = (v: number) => Math.min(k - 1, Math.max(0, Math.floor(v)));
  return { x0: c(((w + 180) / 360) * k), x1: c(((e + 180) / 360) * k), y0: c(y(n)), y1: c(y(s)) };
}
const AVG_KB: Record<string, number> = { dem: 90, raster: 35 };
const MAX_TILES = 20_000;

export function Offline() {
  const list = mapSources.value.filter((m) => m.bulk);
  const [id, setId] = useState(list[0]?.id ?? '');
  const src = list.find((m) => m.id === id) ?? list[0];
  const [z, setZ] = useState(15);
  const [prog, setProg] = useState<{ done: number; total: number; fail: number } | null>(null);
  const [usage, setUsage] = useState<{ used: number; quota: number; persisted: boolean } | null>(null);
  const abort = useRef<AbortController | null>(null);
  void view.value; // se recalcula al mover el mapa
  const refresh = async () => {
    const q = await navigator.storage?.estimate?.();
    if (q) setUsage({ used: q.usage ?? 0, quota: q.quota ?? 0, persisted: await navigator.storage.persisted() });
  };
  useEffect(() => { void refresh(); return () => abort.current?.abort(); }, []);
  const top = src ? Math.min(src.kind === 'dem' ? src.maxzoom : z, src.maxzoom) : 0;
  const b = mapBounds();
  // Un marco más amplio evita bordes vacíos: las curvas usan teselas vecinas.
  const pad = [(b[2] - b[0]) * 0.1, (b[3] - b[1]) * 0.1];
  const area = [b[0] - pad[0], b[1] - pad[1], b[2] + pad[0], b[3] + pad[1]];
  let total = 0;
  if (src) for (let k = Math.max(src.minzoom, 5); k <= top; k++) { const t = tilesIn(area, k); total += (t.x1 - t.x0 + 1) * (t.y1 - t.y0 + 1); }

  const start = async () => {
    if (!src) return;
    await navigator.storage?.persist?.();
    const cache = await caches.open('ranav-teselas');
    const jobs: string[] = [];
    for (let k = Math.max(src.minzoom, 5); k <= top; k++) {
      const t = tilesIn(area, k);
      for (let x = t.x0; x <= t.x1; x++) for (let y = t.y0; y <= t.y1; y++) jobs.push(tileAt(src.id, k, x, y));
    }
    const ac = (abort.current = new AbortController());
    let done = 0, fail = 0, next = 0;
    setProg({ done, total: jobs.length, fail });
    const worker = async () => {
      while (next < jobs.length && !ac.signal.aborted) {
        const u = jobs[next++];
        try {
          if (!(await cache.match(u))) {
            const r = await fetch(u, { signal: ac.signal });
            if (r.ok) await cache.put(u, r); else if (r.status !== 404) fail++;
          }
        } catch { if (!ac.signal.aborted) fail++; }
        if (++done % 10 === 0 || done === jobs.length) setProg({ done, total: jobs.length, fail });
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    await refresh();
    log(fail ? 'aviso' : 'info', 'mapa', `Descarga de zona ${src.id}: ${done} de ${jobs.length} teselas, ${fail} con error${ac.signal.aborted ? ', detenida' : ''}`);
    if (ac.signal.aborted) return;
    setProg(null);
    toast(fail ? `Faltaron ${fail} teselas: repite la descarga con mejor señal` : 'Zona guardada en el teléfono', fail ? 'error' : 'info');
  };
  return (
    <Sheet title="Mapas sin señal" back={{ t: 'menu' }}>
      <p class="nota">Encuadra la zona en el mapa y descárgala antes de salir. Lo que ya viste también queda guardado.</p>
      {!src ? <p class="nota">Ingresa al servidor del equipo para descargar mapas.</p> : <>
        <Select label="Mapa" value={src.id} options={list.map((m) => [m.id, m.kind === 'dem' ? 'Topográfico RAnav (relieve y curvas)' : m.name] as const)} onChange={setId} />
        {src.kind !== 'dem' && <Field label={`Detalle: nivel ${top}`}><input type="range" min={10} max={src.maxzoom} value={z} onInput={(e) => setZ(Number(e.currentTarget.value))} /></Field>}
        <Facts rows={[['Teselas en este encuadre', num(total)], ['Tamaño aproximado', `${num((total * AVG_KB[src.kind]) / 1000, 1)} MB`]]} />
        {total > MAX_TILES && <Warn list={['El encuadre es muy grande: acerca el mapa o baja el detalle']} />}
        {prog ? <div class="progreso"><progress max={prog.total} value={prog.done} /><p>{num(prog.done)} de {num(prog.total)}{prog.fail ? ` · ${prog.fail} con error` : ''}</p>
          <button type="button" onClick={() => { abort.current?.abort(); setProg(null); }}>Detener</button></div>
          : <button type="button" class="principal" disabled={total > MAX_TILES} onClick={() => void start()}>Descargar esta zona</button>}
      </>}
      <p class="nota">OpenTopoMap y OpenStreetMap no permiten descargas masivas: de ellos solo queda lo que navegues con señal.</p>
      {session.value && <>
        <h3>Agregar un mapa al servidor</h3>
        <p class="nota">Archivo MBTiles de imágenes, por ejemplo exportado desde QGIS. Quedará disponible para todo el equipo.</p>
        <UploadMap />
      </>}
      {usage && <Facts rows={[['Espacio usado', `${num(usage.used / 1e6)} MB de ${num(usage.quota / 1e9, 1)} GB`], ['Almacenamiento protegido', usage.persisted ? 'Sí' : 'No: instala la app en la pantalla de inicio']]} />}
    </Sheet>
  );
}

function UploadMap() {
  const [busy, setBusy] = useState(false);
  return <button type="button" disabled={busy} onClick={() => pickFiles('.mbtiles', (f) => void (async () => {
    if (!f[0]) return;
    setBusy(true);
    try { const m = await uploadMap(f[0]); setting({ base: m.id }); toast(`${m.name} agregado`); } catch (e) { toast(msg(e), 'error'); }
    setBusy(false);
  })())}><Icon n="carta" />{busy ? 'Subiendo…' : 'Elegir MBTiles'}</button>;
}

// ---------- Calibrar una carta escaneada ----------

/** Preact 11 ya no agrega la unidad a los números: sin ella el navegador descarta la medida. */
const px = (n: number) => `${n}px`;

export function ChartForm() {
  const [img, setImg] = useState<{ blob: Blob; url: string; width: number; height: number; name: string } | null>(null);
  const [zoom, setZoom] = useState(0.25);
  const [pts, setPts] = useState<(ControlPoint & { text: string })[]>([]);
  const [cur, setCur] = useState<{ x: number; y: number } | null>(null);
  const [text, setText] = useState('');
  const [datum, setDatum] = useState<'wgs84' | 'psad56' | 'sad69'>('psad56');
  useEffect(() => () => { if (img) URL.revokeObjectURL(img.url); }, [img]);
  let cal: Calibration | null = null;
  let err = '';
  if (img && pts.length >= 3) try { cal = calibrate(pts, img.width, img.height); } catch (e) { err = msg(e); }
  let parsed = null;
  let perr = '';
  if (text.trim()) try { parsed = parseCoord(text, datum); } catch (e) { perr = msg(e); }

  const open = (f: File[]) => void (async () => {
    if (!f[0]) return;
    try {
      const r = await shrink(f[0], 4096, 0.88);
      setImg({ ...r, url: URL.createObjectURL(r.blob), name: f[0].name.replace(/\.\w+$/, '') });
      setZoom(Math.max(0.1, Math.min(1, 700 / r.width)));
      setPts([]);
    } catch (e) { toast(msg(e), 'error'); }
  })();
  const save = async () => {
    if (!img || !cal) return;
    const id = crypto.randomUUID();
    try {
      await db.putBlob(id, img.blob, false);
      await put({
        kind: 'overlay', name: img.name, mime: 'image/jpeg', width: img.width, height: img.height, control: pts.map(({ text: _t, ...p }) => p),
        corners: cal.corners, rms_m: cal.rms_m, created_at: Date.now(), scale_ok: true,
      }, id);
      setting({ overlays: { ...settings.value.overlays, [id]: 0.85 } });
      panel.value = { t: 'layers' };
      fit(cal.corners);
      toast('Carta calibrada y agregada al mapa');
    } catch (e) { toast(msg(e), 'error'); }
  };
  return (
    <Sheet title="Calibrar una carta" back={{ t: 'menu' }} tall>
      {!opId.value ? <p class="nota">Primero crea o elige una operación.</p> : !img ? <>
        <p class="nota">Carga la imagen de una carta escaneada y señala al menos 4 cruces de cuadrícula con su coordenada. El escáner funciona mejor que una foto: la perspectiva deforma la hoja.</p>
        <button type="button" class="principal" onClick={() => pickFiles('image/*', open)}>Elegir imagen</button>
      </> : <>
        <div class="botones"><button type="button" onClick={() => setZoom(Math.max(0.05, zoom / 1.5))}><Icon n="menos" />Alejar</button><button type="button" onClick={() => setZoom(Math.min(3, zoom * 1.5))}><Icon n="mas" />Acercar</button></div>
        <div class="hoja-carta">
          <div style={{ width: px(img.width * zoom), height: px(img.height * zoom) }}
            onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setCur({ x: (e.clientX - r.left) / zoom, y: (e.clientY - r.top) / zoom }); }}>
            <img src={img.url} alt="Carta a calibrar" draggable={false} />
            {pts.map((p, i) => <i key={i} class="cruz" style={{ left: px(p.x * zoom), top: px(p.y * zoom) }}><b>{i + 1}</b></i>)}
            {cur && <i class="cruz actual" style={{ left: px(cur.x * zoom), top: px(cur.y * zoom) }} />}
          </div>
        </div>
        {!cur ? <p class="nota">Toca con precisión un cruce de la cuadrícula. Acerca la imagen para afinar.</p> : <>
          <Choice label="Datum impreso en la carta" value={datum} options={[['psad56', 'PSAD56'], ['sad69', 'SAD69'], ['wgs84', 'WGS84 / SIRGAS']]} onChange={setDatum} />
          <Field label={`Coordenada del punto ${pts.length + 1}`}><input value={text} placeholder="19H 265000 6030000" autocomplete="off" onInput={(e) => setText(e.currentTarget.value)} /></Field>
          {perr && <p class="error" role="alert">{perr}</p>}
          {parsed && <><p class="nota">{fmtCoord(parsed)} (en pantalla) · {parsed.detected}</p><Warn list={parsed.warnings} /></>}
          <button type="button" class="acento" disabled={!parsed} onClick={() => { setPts([...pts, { ...cur, lat: parsed!.lat, lon: parsed!.lon, text }]); setCur(null); setText(''); }}>Agregar punto de control</button>
        </>}
        {pts.length > 0 && <ol class="control">{pts.map((p, i) => <li key={i}><span class="mono">{p.text}</span><small>{cal ? `error ${num(cal.residuals_m[i], 1)} m` : ''}</small>
          <button type="button" class="icono" aria-label={`Quitar punto ${i + 1}`} onClick={() => setPts(pts.filter((_, k) => k !== i))}><Icon n="borrar" /></button></li>)}</ol>}
        {err && <p class="error" role="alert">{err}</p>}
        {cal && <><Facts rows={[['Error medio', `${num(cal.rms_m, 1)} m`], ['Resolución', `${num(cal.meters_per_px, 1)} m por píxel`]]} /><Warn list={cal.warnings} />
          <Text label="Nombre" value={img.name} onChange={(name) => setImg({ ...img, name })} /></>}
        <div class="fija"><button type="button" class="principal" disabled={!cal} onClick={save}>{cal ? 'Agregar al mapa' : `Faltan ${Math.max(0, 3 - pts.length)} puntos`}</button></div>
      </>}
    </Sheet>
  );
}
