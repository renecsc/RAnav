/** Ventana de escritorio (Arch Linux). Su par es crates/escritorio/src/main.rs. */
const ipc = (globalThis as { ranavEscritorio?: boolean; ipc?: { postMessage(m: string): void } });
export const escritorio = ipc.ranavEscritorio && ipc.ipc ? (m: 'listo' | 'clave' | 'descargas') => ipc.ipc!.postMessage(m) : null;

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

/** Clave de administración de este computador. El sistema pide antes la contraseña de quien lo administra. */
export const localKey = () => new Promise<string>((ok, no) => {
  addEventListener('ranav-clave', (e) => {
    const k = (e as CustomEvent<string | null>).detail;
    if (k) ok(k); else no(new Error('No se pudo leer la clave. En una terminal: sudo ranav clave'));
  }, { once: true });
  escritorio!('clave');
});
