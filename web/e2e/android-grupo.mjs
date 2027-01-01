// La vista del grupo en la app de Android: movilización avisada con la pantalla apagada, respuesta sin señal que sobrevive a un cierre,
// botón Atrás del teléfono y grabación mientras se mira el grupo. Usa el servidor de verdad.
// Uso: node e2e/android-grupo.mjs app-debug.apk ranav-server   (emulador)
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { quienCerro, vigilar } from './android-cierre.mjs';
import { _android } from 'playwright-core';

const PKG = 'io.github.renecsc.ranav.prueba';
const ACTIVITY = `${PKG}/io.github.renecsc.ranav.MainActivity`;
const adb = (...a) => execFileSync('adb', a, { timeout: 60_000, encoding: 'utf8', maxBuffer: 1e8 }).trim();
const sh = (c) => adb('shell', c);
const BASE = 'http://127.0.0.1:8099', KEY = 'clave-de-prueba-123', NAME = 'Búsqueda inventada';
const data = mkdtempSync(join(tmpdir(), 'ranav-grupo-'));
const until = async (what, f, ms = 30_000) => {
  let last;
  for (const t = Date.now(); Date.now() - t < ms; await wait(300)) try { if (await f()) return; } catch (e) { last = e; }
  throw new Error(`no ocurrió en ${ms / 1000} s: ${what}${last ? ` (${last.message})` : ''}`);
};
const api = async (token, path, body) => {
  const r = await fetch(BASE + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) });
  assert.ok(r.ok, `${path}: ${r.status}`);
  return r.status === 204 ? null : r.json();
};
const shown = (t) => sh('dumpsys notification --noredact').split('NotificationRecord(').slice(1).some((x) => x.includes(`pkg=${PKG}`) && x.includes(t));
const front = () => sh("dumpsys window displays | grep -E 'mCurrentFocus|mFocusedApp'").includes(PKG);

let failed = false;
vigilar(PKG);
console.log(`Android ${sh('getprop ro.build.version.release')}`);
let server;
const start = async () => {
  server = spawn(process.argv[3], [], { env: { ...process.env, RANAV_DATOS: data, RANAV_WEB: data, RANAV_CLAVE: KEY, RANAV_DIRECCION: '127.0.0.1:8099', RUST_LOG: 'warn' }, stdio: ['ignore', 'ignore', 'inherit'] });
  await until('el servidor responde', () => fetch(`${BASE}/api/salud`).then((r) => r.ok));
};
const stop = () => new Promise((ok) => { server.once('exit', ok); server.kill('SIGKILL'); });
let device;
const problems = [];
const open = async () => {
  sh(`am start -W -n ${ACTIVITY}`);
  [device] = await _android.devices();
  const p = await (await device.webView({ pkg: PKG }, { timeout: 60_000 })).page();
  p.setDefaultTimeout(30_000);
  p.on('pageerror', (e) => problems.push(e.message));
  return p;
};
try {
  await start();
  const enter = async (name, key) => (await api('', '/api/entrar', { name, key, token: true })).token;
  const admin = await enter('Puesto', KEY);
  const norte = await api(admin, '/api/equipo/cordadas', { name: 'Norte' });
  const add = (name, role, cordada) => api(admin, '/api/equipo/personas', { name, role, cordada });
  const [laura, rosa] = [await add('Laura', 'lider', null), await add('Rosa', 'rescatista', norte.id)];
  const lider = await enter(laura.person.code, laura.key);
  const id = crypto.randomUUID();
  const activation = async () => (await api(lider, '/api/gestion/movilizaciones')).find((a) => a.id === id);
  const hers = async () => (await activation()).personas.find((x) => x.persona === rosa.person.id);
  const phase = (base, fase, mensaje, avisar) => api(lider, `/api/gestion/movilizaciones/${id}/fase`, { id: crypto.randomUUID(), base, fase, mensaje, avisar });

  try { adb('uninstall', PKG); } catch { /* no estaba */ }
  adb('install', '-g', process.argv[2]);
  adb('reverse', 'tcp:8099', 'tcp:8099');
  sh('settings put global hide_error_dialogs 1');
  sh('am force-stop com.google.android.apps.nexuslauncher');
  sh('settings put secure location_mode 3');
  adb('emu', 'geo', 'fix', '-71.2', '-36.02', '1200');
  let p = await open();
  const btn = (n) => p.getByRole('button', { name: n, exact: true }).first();
  const row = (n) => p.locator('.fila:visible', { hasText: n }).first();
  const tab = async (n) => { if (!(await p.locator('.vista-grupo').isVisible())) await p.getByRole('button', { name: /^Grupo/ }).click(); await p.locator('.vista-grupo nav button', { hasText: n }).click(); };
  await p.getByLabel('Nueva operación').waitFor();
  await p.locator('.hoja').getByRole('button', { name: 'Cerrar', exact: true }).click();
  await btn('Más').click();
  await row('Equipo').click();
  await btn('Ingresar al servidor del equipo').click();
  await p.getByLabel('Servidor o invitación').fill(`${BASE}/#codigo=${encodeURIComponent(rosa.person.code)}&clave=${rosa.key}`);
  await btn('Ingresar').click();
  await until('se conecta con el puesto', () => shown('Conectado con el puesto'));
  await tab('Perfil');
  await p.getByRole('heading', { name: 'Rosa', exact: true }).waitFor();
  await row('Ficha médica').waitFor();
  console.log('✓ perfil a la vista en la app');

  // Alerta con la pantalla apagada: suena por la misma vía que las demás.
  await api(lider, '/api/gestion/movilizaciones', { id, nombre: NAME, lugar: 'Cajón inventado', detalle: '', coordenadas: '-36.02, -71.2' });
  sh('input keyevent 223');
  await wait(3000);
  await phase('monitoreo', 'alerta', 'Presentarse a las 07:00', 'urgente');
  await until('la alerta aparece con la pantalla apagada', () => shown('Presentarse a las 07:00'), 60_000);
  sh('input keyevent 224; wm dismiss-keyguard');
  await p.getByRole('alertdialog').getByText(/Presentarse a las 07:00/).waitFor();
  await btn('Enterado, puedo ir').click();
  await until('el puesto recibe la respuesta', async () => (await hers())?.disponible === true);
  console.log('✓ avisada con la pantalla apagada y respondida desde el aviso');

  // Sin servidor cambia la respuesta, la app se cierra a la fuerza y la respuesta llega al volver la señal.
  await tab('Movilizaciones');
  await row(NAME).click();
  await p.getByText('Avisaste que puedes ir').waitFor();
  await stop(); // quitar el túnel de adb no basta: las conexiones abiertas siguen vivas
  await btn('No puedo ir').click();
  await p.getByText('Avisaste que no puedes ir').waitFor();
  await wait(1500);
  await device.close().catch(() => {});
  sh(`am force-stop ${PKG}`);
  await wait(1500);
  p = await open();
  await tab('Movilizaciones');
  await row('no puedes ir').waitFor();
  await start();
  await until('llega al volver la señal', async () => (await hers()).disponible === false, 75_000);
  console.log('✓ respondida sin señal, sobrevive a un cierre y se envía sola');

  // El botón Atrás del teléfono vuelve dentro del grupo, después al mapa, y no cierra la app.
  await row(NAME).click();
  await p.getByRole('heading', { name: NAME }).waitFor();
  sh('input keyevent 4');
  await p.getByRole('heading', { name: 'Movilizaciones', exact: true }).waitFor();
  sh('input keyevent 4');
  await p.locator('.vista-grupo').waitFor({ state: 'hidden' });
  assert.ok(front(), 'RAnav sigue a la vista');
  console.log('✓ el botón Atrás vuelve al mapa');

  // La operación creada por la fase se abre desde el grupo, y la grabación sigue en las dos vistas.
  await phase('alerta', 'movilizacion', '', null);
  await tab('Movilizaciones');
  await row(NAME).click();
  await btn('Abrir en el mapa').click({ timeout: 60_000 });
  await p.locator('.operacion-actual', { hasText: NAME }).waitFor();
  await p.getByText(/^± \d+ m/).waitFor({ timeout: 60_000 });
  await btn('Grabar').click();
  await btn('Detener').waitFor();
  await tab('Citaciones');
  const strip = p.locator('.vista-grupo .grabando');
  await strip.waitFor();
  // 0,0009° de latitud son 100 m: se avanza desde el grupo, sin volver al mapa.
  for (let i = 1; i <= 12; i++) { adb('emu', 'geo', 'fix', '-71.2', String(-36.02 - i * 0.0002), '1200'); await wait(1200); }
  const meters = async () => { const m = /([\d.,]+) (m|km)/.exec(await strip.textContent()); return m ? Number(m[1].replace('.', '').replace(',', '.')) * (m[2] === 'km' ? 1000 : 1) : 0; };
  await until('la distancia avanza en la vista del grupo', async () => (await meters()) > 200, 30_000);
  console.log(`✓ grabando desde el grupo: ${await strip.textContent()}`);
  assert.deepEqual(problems, []);
} catch (e) {
  failed = true;
  console.error('✗', e, problems);
  quienCerro(PKG);
  try { console.error(adb('logcat', '-d', '-s', 'RAnav:*').split('\n').slice(-30).join('\n')); } catch { /* emulador caído */ }
}
await device?.close().catch(() => {});
server?.kill();
console.log(failed ? 'Con fallas' : 'Todo correcto');
process.exit(failed ? 1 : 0);
