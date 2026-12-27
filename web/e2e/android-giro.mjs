// El mapa gira con los sensores del teléfono: se cambia el campo magnético del emulador, no la app.
// Uso: node e2e/android-giro.mjs app.apk
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { _android } from 'playwright-core';

const PKG = 'io.github.renecsc.ranav.prueba';
const adb = (...a) => execFileSync('adb', a, { timeout: 60_000, encoding: 'utf8', maxBuffer: 1e8 }).trim();
const sh = (c) => adb('shell', c);
const DECLINATION = 2.15; // WMM2025 en este lugar, calculada con pygeomag
const gap = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

const [device] = await _android.devices();
console.log(`Android ${sh('getprop ro.build.version.release')}`);
let failed = false;
let p;
try {
  try { adb('uninstall', PKG); } catch { /* no estaba */ }
  adb('install', '-g', process.argv[2]);
  // El emulador se satura al partir y su pantalla de inicio «no responde»: ese aviso tapa todo y no es de la app.
  sh('settings put global hide_error_dialogs 1');
  sh('am force-stop com.google.android.apps.nexuslauncher'); // cierra el aviso si ya había salido
  sh('settings put secure location_mode 3');
  adb('emu', 'geo', 'fix', '-71.2', '-36.02', '1200');
  /** Teléfono acostado con el borde superior hacia un rumbo magnético: 20 µT horizontales y 13 hacia arriba, como en Chile. */
  const face = (deg) => {
    const a = (deg * Math.PI) / 180;
    adb('emu', 'sensor', 'set', 'acceleration', '0:0:9.81');
    adb('emu', 'sensor', 'set', 'gyroscope', '0:0:0');
    adb('emu', 'sensor', 'set', 'magnetic-field', `${(-20 * Math.sin(a)).toFixed(3)}:${(20 * Math.cos(a)).toFixed(3)}:13`);
  };
  face(40);
  sh(`am start -W -n ${PKG}/io.github.renecsc.ranav.MainActivity`);
  p = await (await device.webView({ pkg: PKG }, { timeout: 60_000 })).page();
  p.setDefaultTimeout(30_000);
  const problems = [];
  p.on('pageerror', (e) => problems.push(e.message));
  const btn = (n) => p.getByRole('button', { name: n, exact: true }).first();
  await p.getByLabel('Nueva operación').fill('Op Giro');
  await btn('Crear operación').click();
  await p.locator('.barra').getByText('Op Giro').waitFor();
  await p.getByText(/^± \d+ m/).waitFor({ timeout: 60_000 });
  const turned = () => p.locator('.orientar svg').evaluate((e) => (720 - Number(/rotate\((-?[\d.e-]+)deg/.exec(e.style.transform)[1])) % 360);
  const shown = () => btn('Abrir brújula').textContent();
  // Android mezcla los sensores y se acerca de a poco al campo nuevo.
  const reaches = async (goal) => {
    let b, ok = 0;
    for (const t = Date.now(); Date.now() - t < 60_000; await wait(300)) { b = await turned(); ok = gap(b, goal) < 3 ? ok + 1 : 0; if (ok === 5) return b; }
    assert.fail(`el mapa quedó en ${b}° y debía quedar en ${goal}°; la app muestra «${await shown()}»; ${adb('emu', 'sensor', 'get', 'magnetic-field')}`);
  };
  for (const h of [40, 130, 260, 355]) {
    face(h);
    const b = await reaches(h + DECLINATION);
    assert.ok(gap(parseInt((await shown()).replace('Rumbo', '')), h) < 3, await shown());
    console.log(`✓ teléfono hacia ${h}° magnético: el mapa giró a ${b.toFixed(1)}° y la app muestra «${await shown()}»`);
  }
  await p.locator('.orientar').click();
  await p.getByText('Mapa libre').waitFor();
  const free = await turned();
  face(90);
  await wait(6000);
  assert.ok(gap(await turned(), free) < 0.1);
  console.log(`✓ libre, el mapa no gira solo; la app muestra «${await shown()}»`);
  await p.locator('.orientar').click();
  await p.getByText('Norte fijo arriba', { exact: true }).waitFor();
  face(200);
  await wait(6000);
  assert.equal(await turned(), 0);
  console.log(`✓ con el norte fijo el mapa no gira; la app muestra «${await shown()}»`);
  assert.deepEqual(problems, []);
} catch (e) {
  failed = true;
  console.error('✗', e);
  // Quién cerró la app, según Android: sin esto una falla no se puede explicar.
  try { console.error(sh(`logcat -b events -d | grep -E 'am_kill|am_proc_died|am_crash|am_anr' | grep -E '${PKG}|gms' | tail -20 || true`)); } catch (e2) { console.error(`  eventos: ${e2.message}`); }
  try { console.error(await p.evaluate(() => new Promise((ok) => { const r = indexedDB.open('ranav'); r.onsuccess = () => { const g = r.result.transaction('log').objectStore('log').getAll(); g.onsuccess = () => { r.result.close(); ok(g.result.slice(-6).map((x) => x.text).join(' / ')); }; }; }))); } catch { /* sin registro */ }
}
await device.close().catch(() => {});
console.log(failed ? 'Con fallas' : 'Todo correcto');
process.exit(failed ? 1 : 0);
