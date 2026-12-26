/** Entrega de archivos al usuario: descargar o compartir con otra app. */
import { base64, nativo } from './nativo';

export const CAN_SHARE = !!nativo || 'canShare' in navigator;
export function toFile(content: BlobPart, ext: string, name: string, type = 'text/plain;charset=utf-8') {
  const d = new Date();
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return new File([content], `${name}-${day}.${ext}`, { type });
}
export function download(file: File) {
  if (nativo) { void base64(file).then((b) => nativo!.guardar(file.name, file.type, b)); return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
export const save = (content: BlobPart, ext: string, name: string, type?: string) => download(toFile(content, ext, name, type));
/** Comparte si el equipo puede; si no, descarga. */
export async function shareFile(file: File) {
  if (nativo) nativo.compartir(file.name, file.type, await base64(file));
  else if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file] }).catch(() => {});
  else download(file);
}
