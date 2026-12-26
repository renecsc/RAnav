// Abre la app seis veces desde cero. En las pares nadie se conecta a su ventana: separa la app de la herramienta de prueba.
import { execFileSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { _android } from 'playwright-core';
const PKG = 'io.github.renecsc.ranav.prueba';
const adb = (...a) => execFileSync('adb', a, { encoding: 'utf8', timeout: 45_000, maxBuffer: 1e8 }).trim();
const sh = (c) => adb('shell', c);
const limit = (p, ms, what) => Promise.race([p, wait(ms).then(() => { throw new Error(`sin respuesta: ${what}`); })]);
adb('install', '-g', process.argv[2]);
const [device] = await _android.devices();
for (const c of ['settings put global hide_error_dialogs 1', 'am force-stop com.google.android.apps.nexuslauncher', 'settings put secure location_mode 3']) sh(c);
adb('emu', 'geo', 'fix', '-71.2', '-36.02', '1200');
let seen = 0;
for (let i = 1; i <= 8; i++) {
  const joined = i % 2 === 1;
  const label = `APERTURA ${i} ${joined ? 'conectado' : 'suelto'}`;
  try {
    sh(`pm clear ${PKG}`);
    for (const x of ['ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION']) sh(`pm grant ${PKG} android.permission.${x}`);
    sh(`am start -W -n ${PKG}/io.github.renecsc.ranav.MainActivity`);
    if (joined) {
      let w;
      for (let k = 0; k < 40 && !w; k++) { const pid = +sh(`pidof ${PKG} || true`); w = pid && device.webViews().find((v) => v.pkg() === PKG && v.pid() === pid); await wait(500); }
      const p = await limit(w.page(), 25_000, 'conectar');
      p.setDefaultTimeout(25_000);
      await p.getByLabel('Nueva operación').fill('Op');
      await p.getByRole('button', { name: 'Crear operación', exact: true }).first().click();
      await p.locator('.barra').getByText('Op').first().waitFor();
      await wait(6000);
    } else await wait(15_000);
    const anr = sh(`logcat -b events -d | grep am_anr | grep ${PKG} | wc -l`);
    console.log(`${label}: ${+anr > seen ? 'ANR' : sh(`pidof ${PKG} || true`) ? 'bien' : 'cerrada'}`);
    if (!sh(`pidof ${PKG} || true`)) console.log(`${label}: ${sh(`logcat -b events -d | grep am_kill | grep ${PKG} | tail -1 || true`)}`);
    if (+anr > seen) { seen = +anr; console.log(sh('dumpsys dropbox --print data_app_anr | tail -n 1200').split('\n').slice(0, 330).map((l) => `TRAZA ${l}`).join('\n')); }
  } catch (e) {
    let alive = 'vivo';
    try { execFileSync('adb', ['shell', 'true'], { timeout: 30_000 }); } catch { alive = 'MUERTO'; }
    console.log(`${label}: falla; emulador ${alive}; ${e.message.split('\n')[0]}`);
    if (alive === 'MUERTO') process.exit(1);
    try { const a = +sh(`logcat -b events -d | grep am_anr | grep ${PKG} | wc -l`); if (a > seen) { seen = a; console.log(`${label}: ANR`); console.log(sh('dumpsys dropbox --print data_app_anr | tail -n 1200').split('\n').slice(0, 330).map((l) => `TRAZA ${l}`).join('\n')); } } catch { /* nada */ }
  }
}
process.exit(0);
