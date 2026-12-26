import '@fontsource/b612/latin-400.css';
import '@fontsource/b612/latin-700.css';
import '@fontsource/b612-mono/latin-400.css';
import '@fontsource/b612-mono/latin-700.css';
import './style.css';
import { render } from 'preact';
import { loadCore } from './core';
import { resumeRecording } from './sensors';
import { loadLocal, msg, toast } from './state';
import { startSync } from './sync';
import { App } from './ui/app';

async function start() {
  const root = document.getElementById('app')!;
  try {
    await Promise.all([loadCore(), loadLocal()]);
  } catch (e) {
    root.textContent = `RAnav no pudo iniciar: ${msg(e)}`;
    return;
  }
  render(<App />, root);
  startSync();
  void resumeRecording().catch((e) => toast(msg(e), 'error'));

  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    const reg = await navigator.serviceWorker.register('/sw.js');
    const offer = (w: ServiceWorker | null) => {
      if (!w || !navigator.serviceWorker.controller) return;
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
