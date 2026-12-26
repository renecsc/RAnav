/**
 * Dónde vive la app. Con servidor propio, los mapas y la sincronización pasan por él.
 * En un sitio estático (GitHub Pages) cada teléfono trabaja por su cuenta y pide los
 * mapas directo a sus fuentes; vite.config.ts entrega entonces ese listado.
 */
import type { MapSource } from './types';

declare const __CAPAS__: (MapSource & { url: string })[];
export const SITE_SOURCES = __CAPAS__;
export const SOLO = SITE_SOURCES.length > 0;

/** Plantilla {z}/{x}/{y} de una fuente. */
export const tileUrl = (id: string) =>
  SITE_SOURCES.find((s) => s.id === id)?.url ?? `${location.origin}/teselas/${id}/{z}/{x}/{y}`;
export const tileAt = (id: string, z: number, x: number, y: number) =>
  tileUrl(id).replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
