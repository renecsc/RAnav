// ¿Sobrevive el emulador a la app? Abre, crea una operación y mueve la brújula un minuto. Mismo guion para cualquier versión.
import { execFileSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { _android } from 'playwright-core';
const PKG = 'io.github.renecsc.ranav.prueba';
const adb = (...a) => execFileSync('adb', a, { encoding: 'utf8', timeout: 60_000 }).trim();
const sh = (c) => adb('shell', c);
const t0 = Date.now();
let at = 'instalar';
try {
  adb('install', '-g', process.argv[2]);
  const [device] = await _android.devices();
  sh('settings put global hide_error_dialogs 1');
  sh('am force-stop com.google.android.apps.nexuslauncher');
  sh('settings put secure location_mode 3');
  adb('emu', 'geo', 'fix', '-71.2', '-36.02', '1200');
  at = 'abrir';
  sh(`am start -W -n ${PKG}/io.github.renecsc.ranav.MainActivity`);
  const p = await (await device.webView({ pkg: PKG }, { timeout: 60_000 })).page();
  p.setDefaultTimeout(40_000);
  at = 'escribir';
  await p.getByLabel('Nueva operación').fill('Op');
  await p.getByRole('button', { name: 'Crear operación', exact: true }).first().click();
  await p.locator('.barra').getByText('Op').first().waitFor();
  for (let i = 0; i < 12; i++) {
    at = `mover la brújula ${i + 1} de 12`;
    const a = i * 0.9;
    adb('emu', 'sensor', 'set', 'magnetic-field', `${(-20 * Math.sin(a)).toFixed(3)}:${(20 * Math.cos(a)).toFixed(3)}:13`);
    await wait(5000);
    await Promise.race([p.evaluate(() => 1), wait(40_000).then(() => { throw new Error('la app no responde'); })]);
  }
  console.log(`RESULTADO bien ${Math.round((Date.now() - t0) / 1000)} s`);
  process.exit(0);
} catch (e) {
  let alive = 'vivo';
  try { execFileSync('adb', ['shell', 'true'], { timeout: 40_000 }); } catch { alive = 'muerto o congelado'; }
  console.log(`RESULTADO mal al ${at}; emulador ${alive}; ${e.message.split('\n')[0]}`);
  process.exit(1);
}
