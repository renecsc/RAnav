/**
 * App de Android: la misma interfaz, con grabación y archivos a cargo del teléfono.
 * Su par en Kotlin es android/app/src/main/java/io/github/renecsc/ranav/Puente.kt.
 */
interface Puente {
  grabar(id: string): void;
  detener(): void;
  activo(): string;
  puntos(id: string, desde: number): string;
  olvidar(id: string): void;
  guardar(nombre: string, tipo: string, base64: string): void;
  compartir(nombre: string, tipo: string, base64: string): void;
  /** Acumula un archivo grande; `guardar` o `compartir` sin contenido lo entregan. */
  parte?(base64: string, primera: boolean): void;
  /** Archivos con que se abrió la app, una sola vez: [{ nombre, ruta }]. El evento `ranav-archivo` avisa que hay. */
  recibidos?(): string;
  compartirTexto(texto: string): void;
  pantalla(encendida: boolean): void;
  /** Falso si faltan sensores. Entrega `ranav-rumbo`: { rumbo, calidad }. Falta en versiones antiguas de la app. */
  brujula?(): boolean;
  minimizar(): void;
  sinRestriccion(): boolean;
  pedirSinRestriccion(): void;
  buscarActualizacion(): void;
  actualizar(): void;
  version(): string;
}
export const nativo = (globalThis as { RanavNativo?: Puente }).RanavNativo;

/** Empieza o retoma la grabación. Falla si no se concede la ubicación. */
export const grabarNativo = (id: string) => new Promise<void>((ok, no) => {
  const done = (e: Event) => {
    const d = (e as CustomEvent<{ id: string; error: string | null }>).detail;
    if (d.id !== id) return;
    removeEventListener('ranav-grabacion', done);
    if (d.error) no(new Error(d.error)); else ok();
  };
  addEventListener('ranav-grabacion', done);
  nativo!.grabar(id);
});

export async function base64(b: Blob): Promise<string> {
  const url = await new Promise<string>((ok, no) => {
    const r = new FileReader();
    r.onload = () => ok(r.result as string);
    r.onerror = () => no(r.error);
    r.readAsDataURL(b);
  });
  return url.slice(url.indexOf(',') + 1);
}
