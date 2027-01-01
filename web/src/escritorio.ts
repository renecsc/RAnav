/** Ventana de escritorio (Arch Linux o Windows). Su par es crates/escritorio/src/main.rs. */
import { toast } from './state';

const ipc = (globalThis as { ranavEscritorio?: 'linux' | 'windows'; ipc?: { postMessage(m: string): void } });
export const escritorio = ipc.ranavEscritorio && ipc.ipc ? (m: 'listo' | 'clave' | 'descargas' | `aviso:${string}`) => ipc.ipc!.postMessage(m) : null;

/** Avisa dónde quedó lo que se guarda: la ventana no muestra descargas como un navegador. */
export const onDesktopSaved = () => addEventListener('ranav-guardado', (e) => {
  const d = (e as CustomEvent<{ ruta?: string; ok?: boolean; error?: string }>).detail;
  if (d.ok && d.ruta) toast(`Guardado en Descargas: ${d.ruta.split(/[\\/]/).pop()}`, 'info', { label: 'Abrir carpeta', run: () => escritorio!('descargas') });
  else toast(d.error ?? 'No se pudo guardar el archivo', 'error');
});

const parts = new Map<string, Uint8Array<ArrayBuffer>[]>();
/** Recibe por trozos los archivos que se abren con doble clic. */
export function onDesktopFiles(open: (f: File) => void) {
  (globalThis as unknown as { ranavRecibe: (name: string, b64: string | null) => void }).ranavRecibe = (name, b64) => {
    const l = parts.get(name) ?? [];
    if (b64 !== null) { parts.set(name, [...l, Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))]); return; }
    parts.delete(name);
    open(new File(l, name));
  };
  escritorio?.('listo');
}

/** Clave de administración de este computador. El sistema pide antes permiso de administración. */
export const localKey = () => new Promise<string>((ok, no) => {
  addEventListener('ranav-clave', (e) => {
    const k = (e as CustomEvent<string | null>).detail;
    if (k) ok(k); else no(new Error(ipc.ranavEscritorio === 'windows' ? 'No se pudo leer la clave. Prueba otra vez y acepta el permiso que pide Windows' : 'No se pudo leer la clave. En una terminal: sudo ranav clave'));
  }, { once: true });
  escritorio!('clave');
});
