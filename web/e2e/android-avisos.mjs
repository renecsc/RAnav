// Los avisos del puesto llegan con la pantalla apagada, en reposo profundo y con la app quitada de recientes.
// Usa el servidor de verdad. Uso: node e2e/android-avisos.mjs app-debug.apk ranav-server   (emulador)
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
const data = mkdtempSync(join(tmpdir(), 'ranav-avisos-'));
let server;
const until = async (what, f, ms = 20_000) => {
  let last;
  const t = Date.now();
  for (; Date.now() - t < ms; await wait(250)) try { if (await f()) return Date.now() - t; } catch (e) { last = e; }
  throw new Error(`no ocurrió en ${ms / 1000} s: ${what}${last ? ` (${last.message})` : ''}`);
};
const start = async () => {
  server = spawn(process.argv[3], [], { env: { ...process.env, RANAV_DATOS: data, RANAV_WEB: data, RANAV_CLAVE: KEY, RANAV_DIRECCION: '127.0.0.1:8099', RUST_LOG: 'warn' }, stdio: ['ignore', 'ignore', 'inherit'] });
  await until('el servidor responde', () => fetch(`${BASE}/api/salud`).then((r) => r.ok));
};
const stop = () => new Promise((ok) => { server.once('exit', ok); server.kill('SIGKILL'); });
let token;
const api = async (path, body) => {
  const r = await fetch(BASE + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) });
  assert.ok(r.ok, `${path}: ${r.status}`);
  return r.status === 204 ? null : r.json();
};
const send = async (level, text, cordada = '*') => { const id = crypto.randomUUID(); await api('/api/avisos', { id, level, text, cordada }); return id; };
const receipt = async (id) => (await api(`/api/avisos/${id}/acuses`))[0];
/** Lo que Android tiene en la barra de notificaciones, sin contar el historial. */
const shown = () => {
  const l = sh('dumpsys notification --noredact').split('NotificationRecord(').slice(1).filter((x) => x.includes(`pkg=${PKG}`));
  return l.map((x) => ({ text: /android\.text=(?:String|SpannableString) \((.*)\)/.exec(x)?.[1] ?? '', channel: /channel=(\S+)/.exec(x)?.[1], flags: /flags=(\S+)/.exec(x)?.[1] ?? '' }));
};
const has = (t) => shown().find((n) => n.text.includes(t));
const service = () => sh(`dumpsys activity services ${PKG}`).includes('AvisosService');

let failed = false;
vigilar(PKG);
const [device] = await _android.devices();
const view = async () => { const p = await (await device.webView({ pkg: PKG }, { timeout: 60_000 })).page(); p.setDefaultTimeout(30_000); return p; };
try {
  await start();
  token = (await api('/api/entrar', { name: 'Puesto', key: KEY, token: true })).token;
  const c = await api('/api/equipo/cordadas', { name: 'Norte' });
  const { person, key } = await api('/api/equipo/personas', { name: 'Rosa', role: 'rescatista', cordada: c.id });
  try { adb('uninstall', PKG); } catch { /* no estaba */ }
  adb('install', '-g', process.argv[2]);
  adb('reverse', 'tcp:8099', 'tcp:8099');
  sh('settings put global hide_error_dialogs 1');
  sh('am force-stop com.google.android.apps.nexuslauncher');
  sh(`am start -W -n ${PKG}/io.github.renecsc.ranav.MainActivity`);
  let p = await view();
  await p.getByRole('heading', { name: 'Ingresar' }).waitFor();
  assert.equal(service(), false, 'sin sesión no hay servicio');
  await p.getByLabel('Servidor o invitación').fill(`${BASE}/#codigo=${encodeURIComponent(person.code)}&clave=${key}`);
  await p.getByRole('button', { name: 'Ingresar', exact: true }).click();
  await until('parte el servicio de avisos', service);
  await until('se conecta', () => has('Conectado con el puesto'));

  // Con la app a la vista la muestra la app, no una notificación.
  const one = await send('instruccion', 'Con la app abierta');
  await p.getByRole('alertdialog').getByText('Con la app abierta').waitFor();
  await wait(2000);
  assert.equal(has('Con la app abierta'), undefined);
  await p.getByRole('button', { name: 'Enterado', exact: true }).click();
  await until('el puesto ve la confirmación', async () => (await receipt(one)).seen);
  console.log('✓ con la app abierta');

  // Llegó con la app a la vista y nadie la confirmó: al apagar la pantalla queda en la barra, con su sonido.
  const wake = () => sh('input keyevent 224; wm dismiss-keyguard');
  const enough = () => p.getByRole('button', { name: 'Enterado', exact: true }).click();
  const before = await send('urgente', 'Justo antes de apagar');
  await p.getByRole('alertdialog').getByText('Justo antes de apagar').waitFor();
  sh('input keyevent 223');
  await until('la que no se confirmó sigue avisando con la pantalla apagada', () => has('Justo antes de apagar'));
  assert.equal(has('Justo antes de apagar').channel, 'urgentes');
  assert.equal((await receipt(before)).seen, null);
  wake();
  await enough();
  await until('al confirmarla se retira', () => !has('Justo antes de apagar'));
  // Y en el mismo instante en que se apaga.
  for (const t of ['Al apagar, uno', 'Al apagar, dos', 'Al apagar, tres']) {
    sh('input keyevent 223');
    await send('urgente', t);
    await until(`aparece «${t}»`, () => has(t));
    wake();
    await enough();
    await until(`se retira «${t}»`, () => !has(t));
  }
  // Una confirmada antes de apagar no vuelve a sonar.
  await send('urgente', 'Ya confirmada');
  await p.getByRole('alertdialog').getByText('Ya confirmada').waitFor();
  await enough();
  sh('input keyevent 223');
  await wait(5000);
  assert.equal(has('Ya confirmada'), undefined);
  wake();
  console.log('✓ al apagarse la pantalla');

  // Pantalla apagada y reposo profundo.
  sh('input keyevent 3');
  await wait(1000);
  sh('input keyevent 223');
  sh('dumpsys battery unplug');
  sh('dumpsys deviceidle force-idle');
  assert.match(sh('dumpsys deviceidle get deep'), /IDLE/);
  await wait(15_000);
  const two = await send('urgente', 'Repliegue inmediato');
  const ms = await until('la alerta aparece con la pantalla apagada', () => has('Repliegue inmediato'));
  console.log(`  en reposo tardó ${ms} ms`);
  assert.equal(has('Repliegue inmediato').channel, 'urgentes');
  // Android 14 muestra las opciones como número (4 es «insistente») y Android 16 por su nombre.
  const { flags } = has('Repliegue inmediato');
  assert.ok(flags.startsWith('0x') ? Number(flags) & 4 : flags.split('|').includes('INSISTENT'), `suena hasta que la atiendan: ${flags}`);
  await until('el puesto ve que llegó', async () => (await receipt(two)).received);
  assert.equal((await receipt(two)).seen, null);
  console.log('✓ con la pantalla apagada y en reposo');

  // Se corta la conexión y vuelve: lo enviado mientras tanto llega después.
  await stop();
  await wait(12_000);
  await start();
  const three = await send('instruccion', 'Enviada tras el corte');
  await until('llega al volver la conexión', () => has('Enviada tras el corte'), 75_000);
  console.log('✓ después de un corte');

  // Anulada: desaparece de la barra.
  await api(`/api/avisos/${three}/anular`, {});
  await until('la anulada se retira', () => !has('Enviada tras el corte'));

  // Quitada de recientes: el servicio sigue.
  await device.close().catch(() => {});
  sh('dumpsys deviceidle unforce');
  sh('dumpsys battery reset');
  const task = /taskId=(\d+)/.exec(sh(`dumpsys activity recents | grep -A30 '${PKG}' | grep -m1 -o 'taskId=[0-9]*'`))?.[1];
  assert.ok(task, 'la tarea de RAnav está en recientes');
  sh(`am stack remove ${task}`);
  await wait(4000);
  const four = await send('informacion', 'Con la app quitada');
  await until('llega con la app quitada de recientes', () => has('Con la app quitada'), 75_000);
  await until('y el puesto lo sabe', async () => (await receipt(four)).received);
  console.log('✓ quitada de recientes');
} catch (e) {
  failed = true;
  console.error('✗', e);
  quienCerro(PKG);
  try { console.error(shown(), adb('logcat', '-d', '-s', 'RAnav:*').split('\n').slice(-30).join('\n')); } catch { /* emulador caído */ }
}
if (!failed) try {
  // Al abrirla, pide confirmar lo pendiente y limpia la barra.
  sh('input keyevent 224; wm dismiss-keyguard');
  sh(`am start -W -n ${PKG}/io.github.renecsc.ranav.MainActivity`);
  const [d2] = await _android.devices();
  const p = await (await d2.webView({ pkg: PKG }, { timeout: 60_000 })).page();
  p.setDefaultTimeout(30_000);
  const dialog = p.getByRole('alertdialog');
  await dialog.getByText('Repliegue inmediato').waitFor(); // primero lo urgente
  for (const t of ['Repliegue inmediato', 'Con la app quitada']) { await dialog.getByText(t).waitFor(); await p.getByRole('button', { name: 'Enterado', exact: true }).click(); }
  await until('la barra queda limpia', () => !has('Repliegue inmediato') && !has('Con la app quitada'));
  // Se puede apagar desde la app.
  await p.getByRole('button', { name: /^Avisos/ }).click();
  await p.getByRole('switch', { name: /Recibir con la pantalla apagada/ }).click();
  await until('el servicio se detiene', () => !service());
  console.log('✓ al abrir se confirma, y se puede apagar');
  await d2.close();
} catch (e) { failed = true; console.error('✗', e); quienCerro(PKG); }
server.kill();
console.log(failed ? 'Con fallas' : 'Todo correcto');
process.exit(failed ? 1 : 0);
