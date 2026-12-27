// Graba un recorrido en un Android de verdad (emulado o por cable) con la pantalla apagada,
// la interfaz fuera de vista, el teléfono en reposo profundo y tras un cierre forzado.
// Las posiciones se inyectan en el GPS del sistema, no en la app.
// Uso: adb con un emulador encendido; node e2e/android.mjs ruta/al/app-debug.apk
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { _android } from 'playwright-core';

const PKG = 'io.github.renecsc.ranav.prueba';
const START = [-36.02, -71.2];
const adb = (...a) => execFileSync('adb', a, { timeout: 60_000, encoding: 'utf8' }).trim();
const sh = (c) => adb('shell', c);
const sent = [];
const problems = [];

/** Última posición que entregó el GPS según Android, sin pasar por la app. */
const system = () => [...sh('dumpsys location').matchAll(/Location\[gps (-?[\d.]+),(-?[\d.]+)/g)].map((m) => [+m[1], +m[2]]);
const slow = [];
/** Camina n pasos de unos 22 m. Avanza cuando Android confirma que entregó la posición. */
async function walk(n) {
  for (let i = 0; i < n; i++) {
    const p = [START[0] + sent.length * 0.0002, START[1]];
    adb('emu', 'geo', 'fix', String(p[1]), String(p[0]), '1200');
    sent.push(p);
    const t = Date.now();
    await wait(1500);
    while (!system().some((q) => meters(p, q) < 1)) {
      assert.ok(Date.now() - t < 20_000, `Android no entregó la posición ${sent.length - 1}`);
      await wait(200);
    }
    if (Date.now() - t > 2500) slow.push([sent.length - 1, Date.now() - t]);
  }
}
const meters = (a, b) => Math.hypot((a[0] - b[0]) * 110_950, (a[1] - b[1]) * 111_320 * Math.cos((a[0] * Math.PI) / 180));
const awake = () => /mWakefulness=(\w+)/.exec(sh('dumpsys power'))?.[1];
const service = () => sh(`dumpsys activity services ${PKG}`).includes('isForeground=true');
const step = (t) => console.log(`✓ ${t}`);

const [device] = await _android.devices();
assert.ok(device, 'no hay un Android conectado');
console.log(`Android ${sh('getprop ro.build.version.release')} (API ${sh('getprop ro.build.version.sdk')}), WebView ${/\(com[^,)]*webview, ([\d.]+)/.exec(sh('dumpsys webviewupdate'))?.[1]}`);

async function open() {
  sh(`am start -W -n ${PKG}/io.github.renecsc.ranav.MainActivity`);
  const p = await (await device.webView({ pkg: PKG }, { timeout: 60_000 })).page();
  p.setDefaultTimeout(30_000);
  p.on('pageerror', (e) => problems.push(e.message));
  return p;
}
const btn = (p, n) => p.getByRole('button', { name: n, exact: true }).first();
const wake = async () => { sh('input keyevent KEYCODE_WAKEUP'); sh('wm dismiss-keyguard'); await wait(2500); };

let failed = false;
try {
  try { adb('uninstall', PKG); } catch { /* no estaba */ }
  adb('install', '-g', process.argv[2]); // -g concede ubicación y avisos
  // El emulador se satura al partir y su pantalla de inicio «no responde»: ese aviso tapa todo y no es de la app.
  sh('settings put global hide_error_dialogs 1');
  sh('am force-stop com.google.android.apps.nexuslauncher'); // cierra el aviso si ya había salido
  sh('settings put secure location_mode 3');
  adb('emu', 'geo', 'fix', String(START[1]), String(START[0]), '1200');

  let p = await open();
  await p.getByLabel('Nueva operación').fill('Op Android');
  await btn(p, 'Crear operación').click();
  await p.locator('.barra').getByText('Op Android').waitFor();
  await p.waitForFunction(() => /\d{6} E/.test(document.querySelector('.coordenada')?.textContent ?? ''), null, { timeout: 60_000 });
  step(`la interfaz abre y muestra el GPS del sistema: ${await p.locator('.coordenada').textContent()}`);

  await btn(p, 'Grabar').click();
  await p.getByText('puedes apagar la pantalla').waitFor();
  assert.ok(service(), 'servicio en primer plano');
  await walk(5);

  sh('input keyevent KEYCODE_SLEEP');
  await wait(1500);
  assert.notEqual(awake(), 'Awake');
  await walk(50); // 75 s: más que la pausa de 60 s que cortaría el tramo
  assert.notEqual(awake(), 'Awake', 'la pantalla siguió apagada');
  await wake();
  const shown = async () => (await p.locator('.grabando').textContent());
  await p.waitForFunction(() => /1,\d+ km/.test(document.querySelector('.grabando')?.textContent ?? ''), null, { timeout: 15_000 });
  step(`75 s con la pantalla apagada: ${await shown()}`);

  sh('input keyevent KEYCODE_HOME');
  sh('am start -a android.settings.SETTINGS');
  await walk(10);
  sh('dumpsys battery unplug');
  sh('input keyevent KEYCODE_SLEEP');
  await wait(1000);
  sh('dumpsys deviceidle force-idle');
  const idle = sh('dumpsys deviceidle get deep');
  await walk(15);
  console.log(`  reposo profundo al empezar: ${idle}, al terminar: ${sh('dumpsys deviceidle get deep')}`);
  sh('dumpsys deviceidle unforce');
  sh('dumpsys battery reset');
  await wake();
  step('siguió con otra app abierta y en reposo');

  const antes = sent.length;
  sh(`am force-stop ${PKG}`);
  assert.ok(!service(), 'cierre forzado');
  await wait(2000);
  p = await open();
  await p.getByText('puedes apagar la pantalla').waitFor();
  await wait(3000);
  assert.ok(service(), 'se retomó al abrir');
  await walk(5);
  await wait(2500);
  const raw = sh(`run-as ${PKG} sh -c 'cat files/recorrido-*.jsonl'`).split('\n').map((l) => JSON.parse(l));
  await btn(p, 'Detener').click();
  await p.getByRole('heading', { name: /^Recorrido/ }).waitFor();
  await wait(1000);
  assert.ok(!service(), 'el servicio terminó');

  const track = await p.evaluate(() => new Promise((ok, no) => {
    const r = indexedDB.open('ranav');
    r.onerror = () => no(r.error);
    r.onsuccess = () => {
      const q = r.result.transaction('entities').objectStore('entities').getAll();
      q.onsuccess = () => ok(q.result.find((e) => e.data.kind === 'track').data.segments);
    };
  }));
  const pts = track.flat().map((q) => [q.lat, q.lon]);
  const missing = sent.map((s, i) => [i, Math.min(...pts.map((q) => meters(s, q)))]).filter(([, d]) => d > 3);
  console.log(`  posiciones enviadas ${sent.length} (${antes} antes del cierre), puntos guardados ${pts.length}, tramos ${track.length}`);
  const gaps = raw.slice(1).map((r, i) => (r[0] - raw[i][0]) / 1000);
  console.log(`  lecturas crudas ${raw.length}, pausas de más de 1,5 s: ${JSON.stringify(gaps.filter((g) => g > 1.5))}, posiciones que Android tardó en entregar [número, ms]: ${JSON.stringify(slow)}`);
  assert.deepEqual(sent.map((s, i) => [i, s]).filter(([, s]) => !raw.some((r) => meters(s, [r[1], r[2]]) <= 3)), [], 'Android las entregó y el servicio no las guardó');
  assert.deepEqual(missing, [], 'posiciones que no quedaron en el recorrido [número, metros]');
  for (let i = 1; i < pts.length; i++) assert.ok(pts[i][0] >= pts[i - 1][0] - 1e-5, `retrocede en ${i}`);
  assert.ok(pts.every((q) => sent.some((s) => meters(s, q) <= 3)), 'hay puntos que el GPS nunca entregó');
  assert.equal(sh(`run-as ${PKG} ls files`).includes('recorrido-'), false, 'las lecturas crudas se borran tras guardar');
  step('todas las posiciones quedaron, en orden, sin puntos inventados');

  // Clima con los servicios verdaderos, desde la app instalada.
  await btn(p, 'Cerrar').click();
  await btn(p, 'Clima').click();
  await p.locator('.datos div', { hasText: 'Se pone el sol' }).getByText(/^\d\d:\d\d$/).waitFor();
  const got = await Promise.race([p.locator('.ahora').waitFor().then(() => 'ok'), p.getByText('límite gratuito').waitFor().then(() => 'cuota')]);
  if (got === 'ok') step(`pronóstico real: ${await p.locator('.ahora').textContent()}`);
  else console.log('  SIN COMPROBAR el pronóstico: la red del emulador agotó la cuota gratuita');
  await btn(p, 'Mapa del tiempo').click();
  await p.locator('.tiempo').getByRole('button', { name: 'Nubes' }).click();
  await p.waitForFunction(() => /^Satélite · .* · hace /.test(document.querySelector('.tiempo p b')?.textContent ?? ''));
  step(`nubes: ${await p.locator('.tiempo p b').textContent()}`);
  sh('input keyevent KEYCODE_BACK');
  await btn(p, 'Marcar').waitFor();
  step('Atrás cierra el mapa del tiempo');

  await btn(p, 'Más').click();
  await p.locator('.fila', { hasText: 'Exportar e importar' }).first().click();
  await btn(p, 'Descargar GPX').click();
  await wait(4000);
  assert.match(sh('dumpsys activity activities | grep -m1 -i ResumedActivity'), /documentsui/i, 'se ofrece dónde guardar el archivo');
  step('exportar abre el selector de archivos de Android');
  assert.deepEqual(problems, [], 'errores de la interfaz');
} catch (e) {
  failed = true;
  console.error('✗', e);
  // Quién cerró la app, según Android: sin esto una falla no se puede explicar.
  try { console.error(sh(`logcat -b events -d | grep -E 'am_kill|am_proc_died|am_crash|am_anr' | grep -E '${PKG}|gms' | tail -20 || true`)); } catch (e2) { console.error(`  eventos: ${e2.message}`); }
  console.error(problems);
  try { console.error(adb('logcat', '-d', '-t', '150', 'RAnav:V', 'AndroidRuntime:E', 'chromium:W', 'ActivityManager:W', '*:S')); } catch { /* sin registro */ }
}
await device.close();
console.log(failed ? 'Con fallas' : 'Todo correcto');
process.exit(failed ? 1 : 0);
