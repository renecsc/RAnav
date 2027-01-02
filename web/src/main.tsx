import '@fontsource/b612-mono/latin-400.css';
import '@fontsource/b612-mono/latin-700.css';
import './letras.css';
import './style.css';
import { render } from 'preact';
import { loadCore } from './core';
import { describe, log, logText, startLog } from './log';
import { resumeRecording } from './sensors';
import { loadLocal, msg, toast } from './state';
import { save } from './files';
import { startUpdates } from './actualizar';
import { startAlerts } from './avisos';
import { startGestion } from './gestion';
import { startSync } from './sync';
import { startPlaces } from './ubicacion';
import { App } from './ui/app';

async function start() {
  const root = document.getElementById('app')!;
  startLog();
  try {
    await Promise.all([loadCore(), loadLocal()]);
  } catch (e) {
    log('error', 'app', `No pudo iniciar: ${describe(e)}`);
    root.textContent = `RAnav no pudo iniciar: ${msg(e)} `;
    const b = document.createElement('button');
    b.textContent = 'Descargar registro';
    b.onclick = async () => save(await logText([]), 'txt', 'registro');
    root.append(b);
    return;
  }
  render(<App />, root);
  startGestion();
  startSync();
  startAlerts();
  startPlaces();
  startUpdates();
  void resumeRecording().catch((e) => toast(msg(e), 'error'));

  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    const reg = await navigator.serviceWorker.register('./sw.js').catch((e) => { log('error', 'app', `Modo sin señal no disponible: ${describe(e)}`); });
    if (!reg) return;
    const offer = (w: ServiceWorker | null) => {
      if (!w || !navigator.serviceWorker.controller) return;
      log('info', 'app', 'Hay una versión nueva');
      toast('Hay una versión nueva', 'info', { label: 'Actualizar', run: () => w.postMessage('actualizar') });
    };
    if (reg.waiting) offer(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => { if (w.state === 'installed') offer(w); });
    });
    // Solo se recarga si ya había una versión controlando: la primera vez no.
    const had = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (had) location.reload(); });
  }
}
void start();
