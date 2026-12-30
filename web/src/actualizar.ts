/** Actualización de la app de Android desde el sitio. La web se actualiza sola con su service worker. */
import { signal } from '@preact/signals';
import { log } from './log';
import { nativo } from './nativo';
import { num, panel, toast } from './state';

interface Version { codigo: number; nombre: string; novedades: string; bytes: number }
type Detail =
  | { fase: 'disponible'; version: Version } | { fase: 'al_dia' } | { fase: 'bajando'; avance: number }
  | { fase: 'permiso' } | { fase: 'instalando' } | { fase: 'error'; error: string };

/** Versión nueva publicada, si la hay. */
export const update = signal<Version | null>(null);
export const updateStep = signal<Detail['fase'] | 'buscando' | null>(null);
export const updateProgress = signal(0);
export const updateError = signal('');
export const megas = (b: number) => `${num(b / 1e6, 1)} MB`;

const EVERY_MS = 6 * 3_600_000;
let last = 0;
/** Tras una revisión fallida no se esperan 6 horas: la señal puede estar por llegar. */
const RETRY_MS = [10_000, 60_000, 600_000];
let tries = 0;
let retry = 0;
function again() {
  last = 0;
  clearTimeout(retry);
  retry = window.setTimeout(() => checkUpdate(true), RETRY_MS[Math.min(tries++, RETRY_MS.length - 1)]);
}
let quiet = true;

/** `silent`: revisión automática; sin señal no debe molestar. */
export function checkUpdate(silent = false) {
  if (!nativo?.buscarActualizacion || updateStep.value === 'buscando' || updateStep.value === 'bajando') return;
  if (silent && Date.now() - last < EVERY_MS) return;
  if (silent && updateStep.value === 'error' && updateError.value) return; // no borra un error que la persona aún no lee
  if (silent && !navigator.onLine) return again();
  last = Date.now();
  quiet = silent;
  updateStep.value = 'buscando';
  nativo.buscarActualizacion();
}
export function installUpdate() {
  if (!nativo || updateStep.value === 'bajando') return;
  quiet = false;
  clearTimeout(retry); // un reintento automático pendiente borraría lo que diga esta descarga
  updateError.value = '';
  updateProgress.value = 0;
  updateStep.value = 'bajando'; // responde al toque aunque haya una revisión en curso
  nativo.actualizar?.();
}

export function startUpdates() {
  if (!nativo?.buscarActualizacion) return;
  addEventListener('ranav-actualizacion', (e) => {
    const d = (e as CustomEvent<Detail>).detail;
    if (d.fase !== 'bajando' && d.fase !== updateStep.value) log(d.fase === 'error' && !quiet ? 'error' : 'info', 'versión', d.fase === 'error' ? d.error : d.fase);
    updateStep.value = d.fase;
    if (d.fase === 'bajando') updateProgress.value = d.avance;
    if (d.fase === 'al_dia') update.value = null;
    if (d.fase === 'error') updateError.value = quiet ? '' : d.error;
    if (d.fase === 'error' && quiet) again();
    else if (d.fase === 'disponible' || d.fase === 'al_dia') { tries = 0; clearTimeout(retry); }
    if (d.fase === 'disponible') {
      update.value = d.version;
      if (quiet) toast(`Hay una versión nueva: ${d.version.nombre}`, 'info', { label: 'Ver', run: () => { panel.value = { t: 'settings' }; } });
    }
  });
  checkUpdate(true);
  addEventListener('online', () => checkUpdate(true));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkUpdate(true); });
}
