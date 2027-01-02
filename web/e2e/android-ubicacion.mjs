// La ubicación llega al puesto con la pantalla apagada, en reposo profundo, con la app quitada de recientes y tras un corte; y deja de llegar al apagarla.
// Usa el servidor de verdad. Uso: node e2e/android-ubicacion.mjs app-debug.apk ranav-server   (emulador)
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { quienCerro, vigilar } from './android-cierre.mjs';
import { _android } from 'playwright-core';

const PKG = 'io.github.renecsc.ranav.prueba';
const adb = (...a) => execFileSync('adb', a, { timeout: 60_000, encoding: 'utf8', maxBuffer: 1e8 }).trim();
const sh = (c) => adb('shell', c);
const BASE = 'http://127.0.0.1:8099', KEY = 'clave-de-prueba-123';
const data = mkdtempSync(join(tmpdir(), 'ranav-ubicacion-'));
let server, token;
const until = async (what, f, ms = 30_000) => {
  let last;
  const t = Date.now();
  for (; Date.now() - t < ms; await wait(500)) try { if (await f()) return Date.now() - t; } catch (e) { last = e; }
  throw new Error(`no ocurrió en ${ms / 1000} s: ${what}${last ? ` (${last.message})` : ''}`);
};
const start = async () => {
  server = spawn(process.argv[3], [], { env: { ...process.env, RANAV_DATOS: data, RANAV_WEB: data, RANAV_CLAVE: KEY, RANAV_DIRECCION: '127.0.0.1:8099', RUST_LOG: 'warn' }, stdio: ['ignore', 'ignore', 'inherit'] });
  await until('el servidor responde', () => fetch(`${BASE}/api/salud`).then((r) => r.ok));
};
const stop = () => new Promise((ok) => { server.once('exit', ok); server.kill('SIGKILL'); });
const api = async (path, body) => {
  const r = await fetch(BASE + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) });
  assert.ok(r.ok, `${path}: ${r.status}`);
  return r.status === 204 ? null : r.json();
};
const known = async () => (await api('/api/ubicaciones')).find((m) => m.name === 'Rosa').pos;
/** El emulador entrega la posición varias veces: un receptor recién despertado puede perder la primera. */
const at = async (lat, ms, what) => {
  let n = 0;
  return until(what, async () => { if (n++ % 4 === 0) adb('emu', 'geo', 'fix', '-71.2', String(lat), '1200'); const p = await known(); return p && Math.abs(p.lat - lat) < 1e-4; }, ms);
};
const service = () => sh(`dumpsys activity services ${PKG}`).includes('UbicacionService');
const open = async () => {
  sh(`am start -W -n ${PKG}/io.github.renecsc.ranav.MainActivity`);
  const [d] = await _android.devices();
  const p = await (await d.webView({ pkg: PKG }, { timeout: 60_000 })).page();
  p.setDefaultTimeout(30_000);
  return [d, p];
};
const row = async (p) => { await p.getByRole('button', { name: 'Más', exact: true }).click(); await p.getByText('Mi ubicación').click(); };

let failed = false;
vigilar(PKG);
try {
  await start();
  token = (await api('/api/entrar', { name: 'Puesto', key: KEY, token: true })).token;
  const c = await api('/api/equipo/cordadas', { name: 'Norte' });
  const { person, key } = await api('/api/equipo/personas', { name: 'Rosa', role: 'rescatista', cordada: c.id });
  try { adb('uninstall', PKG); } catch { /* no estaba */ }
  adb('install', '-g', process.argv[2]);
  adb('reverse', 'tcp:8099', 'tcp:8099');
  sh('settings put global hide_error_dialogs 1');
  sh('settings put secure location_mode 3');
  sh('am force-stop com.google.android.apps.nexuslauncher');
  adb('emu', 'geo', 'fix', '-71.2', '-36.00', '1200');
  let [device, p] = await open();
  await p.getByRole('heading', { name: 'Ingresar' }).waitFor();
  await p.getByLabel('Servidor o invitación').fill(`${BASE}/#codigo=${encodeURIComponent(person.code)}&clave=${key}`);
  await p.getByRole('button', { name: 'Ingresar', exact: true }).click();
  await p.getByRole('heading', { name: 'Operaciones' }).waitFor();
  assert.equal(service(), false, 'apagada de fábrica');
  await row(p);
  await p.getByRole('button', { name: '30 s', exact: true }).click();
  const toggle = p.getByRole('switch', { name: /Compartir con el Puesto de Comando/ });
  await toggle.click();
  await until('parte el servicio', service);
  await at(-36.01, 60_000, 'llega la primera posición');
  await p.getByText(/Llegando al puesto/).waitFor();
  assert.equal((await known()).cada, 30);
  assert.ok((await known()).bateria > 0, 'informa la batería');
  console.log('✓ con la app abierta');

  sh('input keyevent 3');
  await wait(1000);
  sh('input keyevent 223');
  sh('dumpsys battery unplug');
  sh('dumpsys deviceidle force-idle');
  assert.match(sh('dumpsys deviceidle get deep'), /IDLE/);
  await wait(35_000);
  const ms = await at(-36.02, 90_000, 'llega con la pantalla apagada y en reposo');
  console.log(`✓ con la pantalla apagada y en reposo: tardó ${Math.round(ms / 1000)} s, con envío cada 30 s`);

  await stop();
  await wait(20_000);
  await start();
  await at(-36.03, 75_000, 'llega después de un corte');
  console.log('✓ después de un corte');

  await device.close().catch(() => {});
  sh('dumpsys deviceidle unforce');
  sh('dumpsys battery reset');
  const task = /taskId=(\d+)/.exec(sh(`dumpsys activity recents | grep -A30 '${PKG}' | grep -m1 -o 'taskId=[0-9]*'`))?.[1];
  assert.ok(task, 'la tarea de RAnav está en recientes');
  sh(`am stack remove ${task}`);
  await wait(4000);
  await at(-36.04, 75_000, 'llega con la app quitada de recientes');
  console.log('✓ quitada de recientes');

  sh('input keyevent 224; wm dismiss-keyguard');
  [device, p] = await open();
  await row(p);
  const again = p.getByRole('switch', { name: /Compartir con el Puesto de Comando/ });
  assert.equal(await again.getAttribute('aria-checked'), 'true', 'al volver a abrir sigue encendida');
  await again.click();
  await until('el servicio se detiene', () => !service());
  await until('se borra del servidor', async () => (await known()) === null);
  adb('emu', 'geo', 'fix', '-71.2', '-36.09', '1200');
  await wait(35_000);
  assert.equal(await known(), null, 'apagada no envía nada más');
  console.log('✓ apagada, se borra y no vuelve a enviar');
  await device.close();
} catch (e) {
  failed = true;
  console.error('✗', e);
  quienCerro(PKG);
  try { console.error(await known(), adb('logcat', '-d', '-s', 'RAnav:*').split('\n').slice(-30).join('\n')); } catch { /* emulador o servidor caído */ }
}
server.kill();
console.log(failed ? 'Con fallas' : 'Todo correcto');
process.exit(failed ? 1 : 0);
