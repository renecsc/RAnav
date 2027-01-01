import '@fontsource/b612-mono/latin-400.css';
import '@fontsource/b612-mono/latin-700.css';
import './letras.css';
import './style.css';
import './oficina.css';
import { render } from 'preact';
import * as db from './db';
import { session, type Me } from './equipo';
import { escritorio, onDesktopSaved } from './escritorio';
import { enviar, falla, refrescar, startGestion } from './gestion';
import { log, startLog } from './log';
import { msg, toast } from './state';
import { HttpError, link, req, update } from './sync';
import { Oficina } from './ui/oficina';

let running = false;
/** Pregunta si hay algo nuevo; aquí no se baja nada del mapa. */
async function pulso() {
  if (!session.value || running) return;
  running = true;
  try {
    await enviar();
    const r = (await (await req('/api/gestion')).json()) as { rev: number; team_rev: number; me: Me };
    await update(r.me, r.team_rev);
    await refrescar(r.rev);
    link.value = 'al_dia';
    falla.value = '';
  } catch (e) {
    if (e instanceof HttpError && e.status === 401) {
      session.value = null;
      toast('La sesión terminó. Ingresa de nuevo.', 'error');
    } else if (e instanceof HttpError) { link.value = 'error'; falla.value = msg(e); } else link.value = 'sin_senal';
  } finally { running = false; }
}

startLog();
if (escritorio) onDesktopSaved();
await db.restore();
startGestion(() => void pulso());
render(<Oficina />, document.getElementById('app')!);
log('info', 'app', 'Ventana de gestión');
session.subscribe((m) => { if (m) void pulso(); });
setInterval(() => void pulso(), 10_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) void pulso(); });
addEventListener('online', () => void pulso());
