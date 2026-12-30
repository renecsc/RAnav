import { useEffect, useState } from 'preact/hooks';
import { calibrate, exportAs, importFile, parseCoord, type Calibration } from '../core';
import * as db from '../db';
import { CAN_SHARE, download, shareFile, slug, toFile } from '../files';
import { log } from '../log';
import { Icon } from '../icons';
import { fit, pointsOf } from '../map';
import { fmtCoord, items, msg, num, operation, opId, panel, put, setting, settings, toast } from '../state';
import { fetchBlob, uploadMap } from '../sync';
import type { ControlPoint } from '../types';
import { Choice, Facts, Field, Sheet, Text, Warn } from './bits';
import { KIND } from './detail';
import { ShareOperation } from './paquete';
import { shrink } from './photo';

const FORMATS = [
  ['gpx', 'GPX', 'Garmin y la mayoría de los GPS'], ['kmz', 'KMZ', 'Google Earth, con las fotos incluidas'], ['kml', 'KML', 'Google Earth, sin fotos'],
  ['geojson', 'GeoJSON', 'QGIS y otros SIG'], ['csv', 'CSV', 'Planilla de puntos con UTM y MGRS'],
] as const;
const MIME: Record<string, string> = {
  gpx: 'application/gpx+xml', kmz: 'application/vnd.google-earth.kmz', kml: 'application/vnd.google-earth.kml+xml', geojson: 'application/geo+json', csv: 'text/csv',
};

const IMPORTS = '.ranav,.gpx,.kml,.kmz,.geojson,.json,.csv';
/** Archivos elegidos o abiertos desde otra app. */
export async function openFiles(files: File[]) {
  const packages: File[] = [];
  const others: File[] = [];
  // Algunas apps de mensajes cambian el nombre: decide el contenido.
  for (const f of files) {
    const head = await f.slice(0, 64).text();
    (/\.ranav$/i.test(f.name) || (head.startsWith('PK') && head.includes('paquete.json')) ? packages : others).push(f);
  }
  if (others.length && !operation.value) toast('Primero crea o elige una operación', 'error');
  else for (const f of others) try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      log('info', 'archivos', `Abre un archivo .${/\.(\w{1,8})$/.exec(f.name)?.[1] ?? '(sin extensión)'} de ${bytes.length} bytes`);
      const list = importFile(f.name, bytes);
      for (const p of list) await put(p);
      log('info', 'archivos', `Importa ${f.name.split('.').pop()}: ${list.length} elementos`);
      fit(list.flatMap(pointsOf));
      toast(`${f.name}: ${list.length} elemento(s) importados`);
    } catch (e) { toast(`${f.name}: ${msg(e)}`, 'error'); }
  if (packages.length) panel.value = { t: 'receive', files: packages };
}
export const pickImport = () => pickFiles(IMPORTS, (f) => void openFiles(f), true);

export function pickFiles(accept: string, cb: (f: File[]) => void, multiple = false) {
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
      const file = toFile(bytes as BlobPart, fmt, slug(operation.value!.data.name) || 'ranav', MIME[fmt]);
      log('info', 'archivos', `Exporta ${fmt}: ${list.length} elementos, ${Math.round(bytes.length / 1024)} KB${missing ? `, faltan ${missing} fotos` : ''}`);
      if (viaShare) await shareFile(file); else await download(file);
      if (missing) toast(`${missing} foto(s) no están en este teléfono y no se incluyeron`, 'error');
    } catch (e) { toast(msg(e), 'error'); }
    setBusy('');
  };
  return (
    <Sheet title="Exportar e importar" back={{ t: 'menu' }}>
      {!operation.value ? <p class="nota">Primero crea o elige una operación, o abre el archivo que te enviaron.</p> : <>
        <ShareOperation />
        <h3>Exportar para otros programas</h3>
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
      </>}
      <h3>Importar</h3>
      <p class="nota">Operaciones completas de RAnav, y puntos, rutas, recorridos y áreas desde GPX, KML, KMZ, GeoJSON o CSV con latitud y longitud.</p>
      <button type="button" onClick={pickImport}><Icon n="archivo" />Elegir archivos</button>
    </Sheet>
  );
}

// ---------- Mapas sin señal ----------

export function UploadMap() {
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
