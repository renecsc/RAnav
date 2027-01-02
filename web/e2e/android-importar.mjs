// Importa archivos con el selector real de Android: uno guardado en el teléfono y otro de una
// fuente que no declara el tamaño, como hacen algunas apps y nubes (NubeDePrueba.kt).
// Uso: node e2e/android-importar.mjs app-debug.apk
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { quienCerro, vigilar } from './android-cierre.mjs';
import { _android } from 'playwright-core';

const PKG = 'io.github.renecsc.ranav.prueba';
const adb = (...a) => execFileSync('adb', a, { timeout: 60_000, encoding: 'utf8', maxBuffer: 1e8 }).trim();
const sh = (c) => adb('shell', c);
// Solo consulta: si el emulador corta la conexión («error: closed»), quien espera vuelve a preguntar.
const front = () => { try { return sh('dumpsys activity activities').split('\n').find((l) => /ResumedActivity/.test(l)) ?? ''; } catch (e) { return `sin respuesta: ${e.stderr || e.message}`; } };
let screen = '';
/** Toca por texto o descripción en una pantalla de Android, fuera de la app. */
async function tap(re, ms = 40_000) {
  for (const t = Date.now(); Date.now() - t < ms; await wait(700)) {
    let xml;
    try { sh('uiautomator dump /sdcard/v.xml'); xml = sh('cat /sdcard/v.xml'); } catch { continue; }
    const nodes = xml.match(/<node [^>]*>/g) ?? [];
    const says = (n) => [/ text="([^"]*)"/, / content-desc="([^"]*)"/].map((r) => r.exec(n)?.[1] ?? '');
    screen = nodes.flatMap(says).filter(Boolean).join(' | ');
    const n = nodes.find((x) => says(x).some((s) => re.test(s)));
    if (!n) continue;
    const [x1, y1, x2, y2] = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(n).slice(1).map(Number);
    sh(`input tap ${(x1 + x2) >> 1} ${(y1 + y2) >> 1}`);
    return;
  }
  assert.fail(`no aparece ${re}; se ve: ${screen}`);
}
const gpx = (name) => `<?xml version="1.0"?><gpx version="1.1" creator="x" xmlns="http://www.topografix.com/GPX/1/1"><wpt lat="-36.03" lon="-71.21"><name>${name}</name></wpt></gpx>`;

// Lo último que la app escribió en Más → Registros.
const journal = (q) => q.evaluate(() => new Promise((ok) => { const r = indexedDB.open('ranav'); r.onsuccess = () => { const g = r.result.transaction('log').objectStore('log').getAll(); g.onsuccess = () => { r.result.close(); ok(g.result.slice(-3).map((e) => e.text).join(' / ')); }; }; }));

vigilar(PKG);
const [device] = await _android.devices();
console.log(`Android ${sh('getprop ro.build.version.release')}`);
let failed = false;
try {
  try { adb('uninstall', PKG); } catch { /* no estaba */ }
  adb('install', '-g', process.argv[2]);
  writeFileSync('/tmp/local.gpx', gpx('Refugio Local'));
  // Recién encendido, Android puede no haber montado aún la memoria compartida.
  for (let i = 0; i < 30; i++) { try { sh('touch /sdcard/Download/.lista && rm /sdcard/Download/.lista'); break; } catch { await wait(1000); } }
  adb('push', '/tmp/local.gpx', '/sdcard/Download/local.gpx');
  // Con el formato y el nombre que da Gaia GPS: tildes, espacios y dos tramos.
  const row = (s, k) => `"P","2026-03-18T19:2${s}:0${k}Z","-36.0${s}${k}","-71.2","768.5","0","0","0",,,"${s}"`;
  writeFileSync('/tmp/gaia.csv', ['"TYPE","TIME","LAT","LON","ALT","BEARING","ACCURACY","SPEED","NAME","DESCRIPTION","SEGMENT"', '"TRACK",,,,,,,,"miércoles Tarde Búsqueda y rescate","",', row(0, 1), row(0, 2), row(1, 1), row(1, 2), ''].join('\n'));
  adb('push', '/tmp/gaia.csv', '/sdcard/Download/miércoles Tarde Búsqueda y rescate.csv');
  // El emulador se satura al partir y su pantalla de inicio «no responde»: ese aviso tapa todo y no es de la app.
  sh('settings put global hide_error_dialogs 1');
  sh('am force-stop com.google.android.apps.nexuslauncher'); // cierra el aviso si ya había salido
  sh('settings put secure location_mode 3');
  adb('emu', 'geo', 'fix', '-71.2', '-36.02', '1200');
  sh(`am start -W -n ${PKG}/io.github.renecsc.ranav.MainActivity`);
  const p = await (await device.webView({ pkg: PKG }, { timeout: 60_000 })).page();
  p.setDefaultTimeout(30_000);
  console.log('  conectada a la ventana de la app');
  const btn = (n) => p.getByRole('button', { name: n, exact: true }).first();
  await p.getByRole('button', { name: 'Entrar como invitado' }).click();
  await p.getByLabel('Nueva operación').fill('Op Importar');
  await btn('Crear operación').click();
  await p.locator('.barra').getByText('Op Importar').waitFor();
  await btn('Más').click();
  await p.locator('.fila', { hasText: 'Exportar e importar' }).click();
  console.log('  operación creada');
  const choose = async (root, file) => {
    await btn('Elegir archivos').click();
    for (const t = Date.now(); !/documentsui/i.test(front()); await wait(500)) assert.ok(Date.now() - t < 30_000, `no abrió el selector: ${front()}`);
    await wait(1500);
    // El selector recuerda la última carpeta y su menú lateral tarda en abrir: si el archivo no aparece, se entra otra vez.
    for (let n = 1; ; n++) try {
      await tap(/^(show roots|mostrar raíces)$/i, 10_000);
      await wait(1500);
      await tap(root, 10_000);
      await wait(1500);
      return await tap(file, 10_000);
    } catch (e) { if (n === 4) throw e; }
  };
  const said = async (re, what) => {
    const t = p.getByText(re);
    try { await t.waitFor(); } catch (e) { throw new Error(`${what}: la app anotó ${await journal(p)}`, { cause: e }); }
    console.log(`✓ ${what}`);
  };
  const problems = [];
  const each = async (what, f) => { try { await f(); } catch (e) { problems.push(what); console.error(`✗ ${what}`, e.message); } };
  await each('archivo del teléfono', async () => { await choose(/^downloads$/i, /^local\.gpx$/); await said(/local\.gpx: 1 elemento/, 'importa un archivo guardado en el teléfono'); });
  // Desde el principio del nombre: el botón «Preview the file …» de Android lo contiene y no elige el archivo.
  await each('CSV de Gaia con tildes', async () => { await choose(/^downloads$/i, /^mi.+ Tarde B.+ rescate\.csv$/); await said(/^miércoles Tarde Búsqueda y rescate\.csv: 1 elemento/, 'importa un CSV de Gaia GPS con tildes y espacios en el nombre'); });
  await each('archivo sin tamaño', async () => { await choose(/^nube de prueba$/i, /^sin-tamano\.gpx$/); await said(/sin-tamano\.gpx: 1 elemento/, 'importa un archivo que no declara su tamaño'); });
  await each('archivo vacío', async () => { await choose(/^nube de prueba$/i, /^vacio\.gpx$/); await said(/vacio\.gpx: .*vacío/, 'de un archivo vacío dice que está vacío'); });
  assert.deepEqual(problems, []);
} catch (e) {
  failed = true;
  console.error('✗', e, `\n  pantalla: ${screen}\n  ${front()}`);
  // Quién cerró la app, según Android: sin esto una falla no se puede explicar.
  quienCerro(PKG);
}
await device.close().catch(() => {});
console.log(failed ? 'Con fallas' : 'Todo correcto');
process.exit(failed ? 1 : 0);
