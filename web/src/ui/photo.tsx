import { useEffect, useMemo, useState } from 'preact/hooks';
import { photoMeta, type PhotoMeta } from '../core';
import * as db from '../db';
import { Icon } from '../icons';
import { goTo, pickPoint } from '../map';
import { freshFix, startCompass, trueHeading } from '../sensors';
import { fmtCoord, msg, ofKind, opId, panel, probe, put, toast, when } from '../state';
import { fetchBlob } from '../sync';
import type { Entity, Pos } from '../types';
import { Choice, Select, Sheet, Text } from './bits';

const MAX_SIDE = 2560;

/** Reduce la foto para que quepa en el teléfono y viaje por enlaces lentos. */
async function shrink(f: Blob, max = MAX_SIDE, q = 0.86): Promise<{ blob: Blob; width: number; height: number }> {
  const bmp = await createImageBitmap(f).catch(() => { throw new Error('No se puede leer esta imagen. Prueba con JPG o PNG.'); });
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, 'image/jpeg', q));
  if (!blob) throw new Error('No se pudo procesar la imagen');
  return { blob, width: c.width, height: c.height };
}
export { shrink };

/** Abre cámara o galería. La posición se toma en este instante, no al guardar. */
export function takePhoto(camera: boolean, waypoint?: string) {
  if (!opId.value) { panel.value = { t: 'ops' }; toast('Primero crea o elige una operación', 'error'); return; }
  void startCompass();
  const i = document.createElement('input');
  i.type = 'file';
  i.accept = 'image/*';
  if (camera) i.setAttribute('capture', 'environment');
  else i.multiple = true;
  i.id = 'selector-foto';
  i.hidden = true;
  document.getElementById('selector-foto')?.remove();
  document.body.append(i);
  i.onchange = () => {
    const files = [...(i.files ?? [])];
    i.remove();
    // Al volver de la cámara la última lectura puede tener un par de minutos.
    if (files.length) panel.value = { t: 'photo', files, waypoint, at: camera ? freshFix(120_000) : null, heading: camera ? trueHeading() : null };
  };
  i.click();
}

type Source = 'gps' | 'exif' | 'punto' | 'manual' | 'sin';

export function PhotoForm({ files, waypoint, at, heading }: { files: File[]; waypoint?: string; at: Pos | null; heading: number | null }) {
  const [metas, setMetas] = useState<PhotoMeta[] | null>(null);
  const points = ofKind('waypoint');
  const [wid, setWid] = useState(waypoint ?? points[0]?.id ?? '');
  const [manual, setManual] = useState<Pos | null>(null);
  const [src, setSrc] = useState<Source>(waypoint ? 'punto' : at ? 'gps' : 'sin');
  const [name, setName] = useState('');
  const [notes, setNotes] = useState('');
  const [mark, setMark] = useState(false);
  const [busy, setBusy] = useState(false);
  const urls = useMemo(() => files.map((f) => URL.createObjectURL(f)), [files]);
  useEffect(() => () => urls.forEach((u) => URL.revokeObjectURL(u)), [urls]);
  useEffect(() => {
    void Promise.all(files.map(async (f) => photoMeta(new Uint8Array(await f.arrayBuffer())))).then((m) => {
      setMetas(m);
      if (!waypoint && !at && m.some((x) => x.lat !== null)) setSrc('exif');
    });
  }, [files]);
  const geo = metas?.filter((m) => m.lat !== null).length ?? 0;

  const options: (readonly [Source, string])[] = [
    ...(at ? [['gps', 'Donde la tomé'] as const] : []),
    ...(geo ? [['exif', geo === files.length ? 'La de la foto' : `La de la foto (${geo} de ${files.length})`] as const] : []),
    ...(points.length ? [['punto', 'Un punto guardado'] as const] : []),
    ['manual', 'Marcar en el mapa'], ['sin', 'Sin ubicación'],
  ];
  const choose = async (v: Source) => {
    setSrc(v);
    if (v === 'manual') {
      const p = await pickPoint('Marca dónde se tomó la foto');
      if (p) setManual(p); else if (!manual) setSrc(at ? 'gps' : 'sin');
    }
  };
  const posOf = (i: number): Pos | null => {
    const m = metas?.[i];
    if (src === 'gps') return at;
    if (src === 'exif') return m?.lat != null ? { lat: m.lat, lon: m.lon!, ...(m.ele != null ? { ele: m.ele } : {}) } : null;
    if (src === 'punto') return points.find((p) => p.id === wid)?.data.pos ?? null;
    return src === 'manual' ? manual : null;
  };

  const save = async () => {
    setBusy(true);
    try {
      let last: string | null = null;
      for (const [i, f] of files.entries()) {
        const { blob } = await shrink(f);
        const pos = posOf(i);
        const m = metas?.[i];
        const taken = m?.taken_local ? new Date(m.taken_local).getTime() : f.lastModified;
        const created_at = Number.isFinite(taken) ? taken : Date.now();
        const label = name ? (files.length > 1 ? `${name} ${i + 1}` : name) : `Foto ${when(created_at)}`;
        const id = crypto.randomUUID();
        // Primero la imagen: si falla el espacio, no queda una ficha vacía.
        await db.putBlob(id, blob, false);
        let waypoint_id = src === 'punto' ? wid : null;
        if (mark && pos && src !== 'punto') waypoint_id = await put({ kind: 'waypoint', name: label, pos, category: 'indicio', notes, created_at });
        await put({ kind: 'photo', name: label, pos, heading: src === 'gps' ? heading : (m?.heading ?? null), waypoint_id, source: src, mime: 'image/jpeg', notes, created_at }, id);
        last = id;
      }
      toast(files.length > 1 ? `${files.length} fotos guardadas` : 'Foto guardada');
      panel.value = last ? { t: 'detail', id: last } : null;
      const p = posOf(files.length - 1);
      if (p) goTo(p);
    } catch (e) {
      toast(`No se guardó la foto: ${msg(e)}`, 'error');
      setBusy(false);
    }
  };
  const shown = posOf(0);
  return (
    <Sheet title={files.length > 1 ? `${files.length} fotos` : 'Nueva foto'} tall>
      <div class="miniaturas">{urls.map((u) => <img key={u} src={u} alt="Vista previa" />)}</div>
      <Choice label="Ubicación" value={src} options={options} onChange={(v) => void choose(v)} />
      {src === 'punto' && <Select label="Punto" value={wid} options={points.map((p) => [p.id, p.data.name] as const)} onChange={setWid} />}
      <p class="mono">{shown ? fmtCoord(shown) : 'Sin ubicación: podrás asociarla después'}{src === 'gps' && at?.acc ? ` ± ${at.acc} m` : ''}</p>
      <Text label="Título" value={name} placeholder="Huella de bota, mochila…" onChange={setName} />
      <Text label="Descripción" area value={notes} onChange={setNotes} />
      {shown && src !== 'punto' && (
        <button type="button" class="interruptor" role="switch" aria-checked={mark} onClick={() => setMark(!mark)}>
          <span>Crear también un punto «Indicio»<small>Aparecerá en el mapa con la foto asociada</small></span><i />
        </button>
      )}
      <div class="fija"><button type="button" class="principal" disabled={busy || !metas} onClick={save}>{busy ? 'Guardando…' : 'Guardar'}</button></div>
    </Sheet>
  );
}

export function PhotoImg({ e, onClick }: { e: Entity; onClick?: () => void }) {
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let u = '';
    let live = true;
    void fetchBlob(e.id).then((b) => { if (live) setUrl(b ? (u = URL.createObjectURL(b)) : null); });
    return () => { live = false; if (u) URL.revokeObjectURL(u); };
  }, [e.id]);
  const alt = e.data.kind === 'photo' ? e.data.name : '';
  if (!url) return <div class="foto-vacia"><Icon n="foto" />{url === null ? 'La imagen aún no llega a este teléfono' : 'Cargando…'}</div>;
  const img = <img src={url} alt={alt} />;
  return onClick ? <button type="button" class="foto" onClick={onClick}>{img}</button> : <a class="foto" href={url} target="_blank" rel="noreferrer">{img}</a>;
}

export const quickMark = async (pos: Pos, name = '') => {
  const n = ofKind('waypoint').length + 1;
  const id = await put({ kind: 'waypoint', name: name || `Punto ${n}`, pos, category: 'otro', notes: '', created_at: Date.now() });
  probe.value = null;
  panel.value = { t: 'detail', id };
};
