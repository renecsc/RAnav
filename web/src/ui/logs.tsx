import { useEffect, useState } from 'preact/hooks';
import * as db from '../db';
import { shareFile, download, toFile } from '../files';
import { Icon } from '../icons';
import { log, logText } from '../log';
import { compassState, fix, gpsError, recording } from '../sensors';
import { IOS, nativo } from '../nativo';
import { ents, msg, num, pending, settings, toast } from '../state';
import { pendingPhotos, serverLog, session, syncText } from '../sync';
import type { LogEntry } from '../types';
import { Choice, Sheet } from './bits';

const SHOWN = 200;
const time = (t: number) => new Date(t).toLocaleString('es-CL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

async function state(): Promise<[string, string][]> {
  const q = await navigator.storage?.estimate?.().catch(() => undefined);
  const count = [...ents.value.values()].reduce<Record<string, number>>((a, e) => ({ ...a, [e.data.kind]: (a[e.data.kind] ?? 0) + 1 }), {});
  return [
    ['Enlace', `${syncText()}${session.value ? '' : ', sin cuenta'}`],
    ['Por enviar', `${pending.value} fichas, ${pendingPhotos.value} fotos`],
    ['Fichas', Object.entries(count).map(([k, n]) => `${k} ${n}`).join(', ') || 'ninguna'],
    ['GPS', fix.value ? `± ${fix.value.acc} m hace ${Math.round((Date.now() - fix.value.t) / 1000)} s` : gpsError.value ?? 'sin lectura'],
    ['Brújula', compassState.value],
    ['Grabando', recording.value ? 'sí' : 'no'],
    ...(nativo ? [[IOS ? 'App iPhone' : 'App Android', `${nativo.version()}${IOS ? '' : `, batería ${nativo.sinRestriccion() ? 'sin restricción' : 'restringida'}`}`] as [string, string]] : []),
    ['Mapa', `${settings.value.base}, curvas ${settings.value.contours ? 'sí' : 'no'}`],
    ['Almacenamiento', q ? `${num((q.usage ?? 0) / 1e6)} MB de ${num((q.quota ?? 0) / 1e6)} MB, protegido: ${(await navigator.storage.persisted()) ? 'sí' : 'no'}` : 'desconocido'],
    ['Modo sin señal', navigator.serviceWorker?.controller ? 'activo' : 'inactivo'],
  ];
}

export function Logs() {
  const [list, setList] = useState<LogEntry[]>([]);
  const [only, setOnly] = useState<'todo' | 'fallas'>('todo');
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = () => void db.logAll().then((l) => setList(l.reverse()));
  useEffect(load, []);
  const shown = list.filter((e) => only === 'todo' || e.level !== 'info');
  const out = async (share: boolean) => {
    setBusy(true);
    try {
      const file = toFile(await logText(await state(), await serverLog()), 'txt', 'ranav-registro');
      if (share) await shareFile(file); else download(file);
    } catch (e) { toast(`No se pudo exportar el registro: ${msg(e)}`, 'error'); }
    setBusy(false);
  };
  return (
    <Sheet title="Registros" back={{ t: 'menu' }} tall>
      <p class="nota">Si algo falla, exporta este archivo y envíalo a quien da soporte. No incluye la clave, posiciones ni nombres de fichas.</p>
      <div class="botones">
        <button type="button" class="acento" disabled={busy} onClick={() => out(true)}><Icon n="compartir" />Compartir</button>
        <button type="button" disabled={busy} onClick={() => out(false)}><Icon n="descarga" />Descargar</button>
      </div>
      <Choice label="Mostrar" value={only} options={[['todo', `Todo (${list.length})`], ['fallas', `Avisos y fallas (${list.filter((e) => e.level !== 'info').length})`]]} onChange={setOnly} />
      <ol class="registro">
        {shown.slice(0, SHOWN).map((e, i) => <li key={`${e.t}-${i}`} class={e.level}><small>{time(e.t)} · {e.area}{e.level === 'info' ? '' : ` · ${e.level}`}</small><span>{e.text.split('\n')[0]}</span></li>)}
      </ol>
      {!shown.length && <p class="nota">{only === 'todo' ? 'Aún no hay eventos.' : 'Sin avisos ni fallas.'}</p>}
      {shown.length > SHOWN && <p class="nota">Se muestran los {SHOWN} más recientes. El archivo los incluye todos.</p>}
      {ask ? <div class="confirmar" role="alertdialog" aria-label="¿Borrar el registro?"><p>¿Borrar el registro de este teléfono? Las fichas no se tocan.</p>
        <div class="botones"><button type="button" class="peligro" onClick={async () => { await db.logClear(); log('info', 'app', 'Registro borrado por el usuario'); setAsk(false); setTimeout(load, 100); }}>Borrar registro</button><button type="button" onClick={() => setAsk(false)}>Conservar</button></div></div>
        : <button type="button" class="texto-peligro" onClick={() => setAsk(true)}><Icon n="borrar" />Borrar registro</button>}
    </Sheet>
  );
}
