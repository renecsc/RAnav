/**
 * Apps de Android y iPhone: la misma interfaz, con grabación y archivos a cargo del teléfono.
 * Sus pares son android/app/src/main/java/io/github/renecsc/ranav/Puente.kt e ios/RAnav/Interfaz.swift.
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
  /** Solo Android: en iPhone actualiza la App Store o quien instaló la app. */
  buscarActualizacion?(): void;
  actualizar?(): void;
  /** Avisos del mando con la app cerrada o la pantalla apagada. Solo Android. */
  avisosActivos?(): boolean;
  recibirAvisos?(activos: boolean): void;
  /** Con qué sesión escucha. Vacío al salir. */
  sesionAvisos?(servidor: string, clave: string): void;
  avisoVisto?(id: string): void;
  /** Envía la ubicación con la sesión de los avisos, cada tantos segundos; 0 la apaga. Responde `ranav-ubicacion`: { error }. Solo Android. */
  compartirUbicacion?(cada: number): void;
  /** { cada, ultima, error }: 0 si está apagada, y cuándo llegó la última al servidor. */
  estadoUbicacion?(): string;
  version(): string;
}
export const nativo = (globalThis as { RanavNativo?: Puente }).RanavNativo;
export const IOS = !!nativo && 'ios' in JSON.parse(nativo.version());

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
