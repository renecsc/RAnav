// Actualiza la app desde un sitio simulado, con el instalador real de Android.
// Uso: node e2e/android-actualizacion.mjs actual.apk nueva.apk   (nueva: -Pcodigo=99 -Pnombre=9.9.9)
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
import { quienCerro, vigilar } from './android-cierre.mjs';
import { _android } from 'playwright-core';

const PKG = 'io.github.renecsc.ranav.prueba';
const adb = (...a) => execFileSync('adb', a, { timeout: 60_000, encoding: 'utf8' }).trim();
const sh = (c) => adb('shell', c);
const step = (t) => console.log(`✓ ${t}`);
const code = () => +(/versionCode=(\d+)/.exec(sh(`dumpsys package ${PKG}`))?.[1] ?? NaN); // mientras Android reemplaza la app, no figura
// Solo consulta: si el emulador corta la conexión («error: closed»), quien espera vuelve a preguntar.
const front = () => { try { return sh('dumpsys activity activities').split('\n').find((l) => /ResumedActivity/.test(l)) ?? ''; } catch (e) { return `sin respuesta: ${e.stderr || e.message}`; } };
const until = async (what, f, ms = 40_000) => {
  for (const t = Date.now(); ;) { const v = await f(); if (v) return v; assert.ok(Date.now() - t < ms, `no ocurrió: ${what}; al frente: ${front()}`); await wait(700); }
};
/** Toca un botón de una pantalla de Android, fuera de la app. */
let screen = ''; // lo último que se pudo leer de la pantalla, para explicar una falla
const tap = (re) => until(`botón ${re}`, () => {
  let xml;
  try { sh('uiautomator dump /sdcard/v.xml'); xml = sh('cat /sdcard/v.xml'); } catch (e) { screen = `no se pudo leer: ${e.stderr || e.message}`; return false; } // pantalla a medio dibujar: se mira de nuevo
  screen = [...xml.matchAll(/ text="([^"]+)".*? class="([^"]*)".*? enabled="(\w+)"/g)].map((m) => `${m[1]} (${m[2].split('.').pop()}, ${m[3]})`).join(' | ') || 'sin textos';
  const n = xml.match(/<node [^>]*>/g)?.find((x) => re.test(/ text="([^"]*)"/.exec(x)[1]) && x.includes('enabled="true"'));
  if (!n) return false;
  const [x1, y1, x2, y2] = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(n).slice(1).map(Number);
  sh(`input tap ${(x1 + x2) >> 1} ${(y1 + y2) >> 1}`);
  return true;
});

const good = readFileSync(process.argv[3]);
const bad = Buffer.from(good); bad[bad.length >> 1] ^= 1; // un solo bit distinto
const clock = () => new Date().toISOString().slice(11, 23);
// Lo que anotó la propia app en Más → Registros, para saber qué hizo y cuándo.
const journal = (q) => q.evaluate(() => new Promise((ok) => { const r = indexedDB.open('ranav'); r.onsuccess = () => { const g = r.result.transaction('log').objectStore('log').getAll(); g.onsuccess = () => { r.result.close(); ok(g.result.map((e) => `  ${new Date(e.t).toISOString().slice(11, 23)} app: ${JSON.stringify(e)}`).join('\n')); }; }; }));
let served = bad;
let failures = 1; // señal que aún no llega: la primera consulta muere sin respuesta
const asked = [];
let slow = 0; // señal lenta: cuánto demora la próxima revisión
const site = createServer((q, r) => {
  asked.push(q.url);
  console.log(`  ${clock()} el sitio recibe ${q.url}`);
  if (failures > 0) { failures--; q.socket.destroy(); return; }
  if (q.url === '/version.json') setTimeout((t) => r.end(t), slow, JSON.stringify({ codigo: 99, nombre: '9.9.9', novedades: 'Versión de prueba', bytes: good.length, sha256: createHash('sha256').update(good).digest('hex') }));
  else if (q.url.startsWith('/RAnav.apk')) r.end(served);
  else r.writeHead(404).end();
});
await new Promise((ok) => site.listen(8123, '127.0.0.1', ok));

vigilar(PKG);
const [device] = await _android.devices();
console.log(`Android ${sh('getprop ro.build.version.release')}`);
const btn = (p, n) => p.getByRole('button', { name: n, exact: true }).first();
/** Se conecta a la app que está corriendo: Playwright sigue ofreciendo un rato la ventana de un proceso ya cerrado. */
const attach = async () => {
  const w = await until('ventana de la app', () => {
    let pid = 0;
    try { pid = +sh(`pidof ${PKG}`); } catch { /* aún no parte */ }
    return pid && device.webViews().find((v) => v.pkg() === PKG && v.pid() === pid);
  }, 60_000);
  // Playwright no limita esta espera: si la app se cierra mientras se conecta, quedaría esperando para siempre.
  const q = await Promise.race([w.page(), wait(30_000).then(() => { throw new Error('la ventana de la app no respondió al conectarse'); })]);
  q.setDefaultTimeout(30_000);
  return q;
};
let failed = false;
let p;
try {
  try { adb('uninstall', PKG); } catch { /* no estaba */ }
  adb('install', '-g', process.argv[2]);
  const before = code();
  assert.ok(before < 99);
  // El emulador se satura al partir y su pantalla de inicio «no responde»: ese aviso tapa todo y no es de la app.
  sh('settings put global hide_error_dialogs 1');
  sh('am force-stop com.google.android.apps.nexuslauncher'); // cierra el aviso si ya había salido
  sh('settings put secure location_mode 3');
  adb('emu', 'geo', 'fix', '-71.2', '-36.02', '1200');
  sh(`am start -W -n ${PKG}/io.github.renecsc.ranav.MainActivity`);
  p = await attach();
  // La app reintenta a los 10 s y luego a los 60 s. Con el teléfono recién encendido, la primera consulta
  // puede fallar antes de llegar al sitio; entonces la que se corta aquí es la segunda y avisa la tercera.
  try { await p.getByText('Hay una versión nueva: 9.9.9').waitFor({ timeout: 100_000 }); } finally { console.log(await journal(p)); }
  assert.ok(failures === 0 && asked.length === 2, `la primera consulta se corta y la app insiste sola: ${asked}`);
  step('avisa sola al abrir, aunque la primera consulta se corte');
  await p.getByRole('button', { name: 'Entrar como invitado' }).click();
  await p.getByLabel('Nueva operación').fill('Op Conservada');
  await btn(p, 'Crear operación').click();
  await p.locator('.barra').getByText('Op Conservada').waitFor();

  await btn(p, 'Grabar').click();
  await p.locator('.grabando').waitFor();
  await btn(p, 'Más').click();
  await p.locator('.fila', { hasText: 'Ajustes' }).click();
  assert.ok(await btn(p, 'Actualizar a la 9.9.9').isDisabled());
  await p.evaluate(() => { addEventListener('ranav-actualizacion', (e) => { window.__fase = e.detail; }); RanavNativo.actualizar(); }); // saltándose el botón
  await p.waitForFunction(() => window.__fase?.error === 'Detén la grabación antes de actualizar');
  assert.ok(!asked.some((u) => u.includes('.apk')));
  step('no actualiza durante una grabación');
  await btn(p, 'Cerrar').click();
  await btn(p, 'Detener').click();
  await p.locator('.grabando').waitFor({ state: 'detached' });

  await btn(p, 'Más').click();
  await p.locator('.fila', { hasText: 'Ajustes' }).click();
  // El toque llega mientras una revisión con señal lenta sigue esperando respuesta: no se puede perder.
  slow = 4000;
  const checks = asked.length;
  await p.evaluate(() => RanavNativo.buscarActualizacion());
  await until('revisión en curso', () => asked.length > checks);
  assert.ok(!asked.some((u) => u.includes('.apk')));
  await btn(p, 'Actualizar a la 9.9.9').click();
  slow = 0;
  await p.getByText('El archivo llegó dañado o cambió').waitFor();
  assert.equal(sh(`run-as ${PKG} ls cache/salida`).includes('.apk'), false);
  assert.equal(code(), before);
  step('rechaza un archivo con un solo bit cambiado y lo borra');

  served = good;
  await btn(p, 'Actualizar a la 9.9.9').click();
  await until('pantalla de permiso', () => /settings/i.test(front()));
  sh(`appops set ${PKG} REQUEST_INSTALL_PACKAGES allow`);
  // Android pierde la pulsación si Ajustes aún no termina de abrir.
  // No se repite hasta darle tiempo a cerrar: un segundo «Atrás» caería sobre el instalador que la app abre al volver.
  let pressed = 0;
  await until('salir de Ajustes', () => {
    const now = front();
    if (/ResumedActivity/.test(now) && !/settings/i.test(now)) return true;
    if (Date.now() - pressed > 8000) { sh('input keyevent KEYCODE_BACK'); pressed = Date.now(); }
    return false;
  });
  step('pide a Android el permiso para instalar');
  await until('instalador', () => /packageinstaller/i.test(front()));
  await tap(/^(update|install|actualizar|instalar)$/i);
  await until('versión instalada', () => code() === 99, 90_000);
  step(`Android instaló la versión nueva: ${before} → ${code()}`);

  // Como lo haría una persona: si el instalador sigue ahí porque no tomó el toque, se toca otra vez.
  await until('que el instalador abra la app', async () => {
    await tap(/^(open|abrir)$/i);
    await wait(5000);
    if (!/InstallSuccess/.test(front())) return true;
    console.log('  el instalador de Android no tomó el toque en «Abrir»');
    return false;
  });
  const check = async () => {
    p = await attach();
    await p.locator('.barra').getByText('Op Conservada').waitFor();
    await btn(p, 'Más').click();
    await p.locator('.fila', { hasText: 'Ajustes' }).click();
    await p.getByText('Tienes la 9.9.9').waitFor();
    await p.getByText('Es la última').waitFor();
  };
  try { await check(); } catch (e) {
    // Único cierre ajeno que se acepta, y solo si Android lo confirma: ver android-independiente.mjs.
    // Manda el registro del sistema, no el texto del error: según el instante, la ventana se cierra, no responde o ya no está.
    const why = sh(`logcat -b events -d | grep am_kill | grep ${PKG} | tail -1 || true`);
    const running = sh(`pidof ${PKG} || true`);
    if (running || !/dying proc com\.google\.android\.gms/.test(why)) throw e;
    console.log(`  Android cerró la app al reiniciarse Google Play Services; se vuelve a abrir. ${why}`);
    sh(`am start -W -n ${PKG}/io.github.renecsc.ranav.MainActivity`);
    await check();
  }
  step('abre con los datos intactos y sabe que está al día');
} catch (e) {
  failed = true;
  console.error('✗', e, asked);
  try { console.error(await Promise.race([journal(p), wait(8000).then(() => '  registro de la app: no responde')])); } catch (e) { console.error(`  registro de la app: ${e.message}`); }
  console.error(`  pantalla: ${screen}`);
  try { console.error(`  foco: ${sh("dumpsys window | grep -E 'mCurrentFocus|mFocusedApp|Application Not Responding'")}`); } catch { /* nada */ }
  try { sh('uiautomator dump /sdcard/f.xml'); console.error(`  textos: ${[...sh('cat /sdcard/f.xml').matchAll(/ text="([^"]+)"/g)].map((m) => m[1]).join(' | ')}`); } catch (e) { console.error(`  textos: no se pudo leer: ${e.stderr || e.message}`); }
  try { writeFileSync('falla.png', execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 5e7 })); } catch { /* sin captura */ }
  try { console.error(adb('logcat', '-d', '-t', '120', 'RAnav:V', 'AndroidRuntime:E', 'PackageInstaller:V', '*:S')); } catch { /* sin registro */ }
  try { console.error(sh(`logcat -b events -d | grep -E 'am_kill|am_proc_died|am_crash|am_anr|wm_finish_activity' | tail -40`)); } catch (e) { console.error(`  eventos: ${e.message}`); } // aparte: «-b all» a veces se corta
  try { console.error(sh(`logcat -b all -d | grep -iE 'am_kill|am_proc_died|am_crash|am_proc_start|am_low_memory|Killing|lowmemorykiller|Fatal signal|RenderProcess|has died|wm_relaunch|configuration_changed|wm_destroy_activity' | grep -v lowmemorykiller | grep -iE '${PKG}|webview|fatal|configuration_changed' | tail -40`)); } catch { /* nada */ }
  quienCerro(PKG);
}
await device.close();
site.closeAllConnections();
site.close();
console.log(failed ? 'Con fallas' : 'Todo correcto');
process.exit(failed ? 1 : 0);
