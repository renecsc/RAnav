/** Entrega de archivos al usuario: descargar o compartir con otra app. */
import { base64, nativo } from './nativo';

export const CAN_SHARE = !!nativo || 'canShare' in navigator;
/** Nombre con la fecha local. */
export function saveName(name: string, ext: string) {
  const d = new Date();
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return `${name}-${day}.${ext}`;
}
export const slug = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').toLowerCase();
export const toFile = (content: BlobPart, ext: string, name: string, type = 'text/plain;charset=utf-8') => new File([content], saveName(name, ext), { type });

/** Entrega el archivo por trozos: uno grande no cabe de una vez en el puente. */
async function hand(file: File, how: 'guardar' | 'compartir') {
  const step = 3 << 20;
  if (nativo!.parte && file.size > step) {
    for (let i = 0; i < file.size; i += step) nativo!.parte(await base64(file.slice(i, i + step)), i === 0);
    nativo![how](file.name, file.type, '');
  } else nativo![how](file.name, file.type, await base64(file));
}
export async function download(file: File) {
  if (nativo) return hand(file, 'guardar');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
export const save = (content: BlobPart, ext: string, name: string, type?: string) => download(toFile(content, ext, name, type));
/** Comparte si el equipo puede; si no, descarga. */
export async function shareFile(file: File) {
  if (nativo) await hand(file, 'compartir');
  else if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file] }).catch(() => {});
  else download(file);
}
