// Temporal: ¿esconder el mapa mientras se mira el grupo evita que Android se trabe al volver?
// Uso: node e2e/vueltas.mjs app-debug.apk actual|oculto   (emulador)
import { execFileSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { _android } from 'playwright-core';
import { hiloPrincipal } from './android-cierre.mjs';

const PKG = 'io.github.renecsc.ranav.prueba';
const adb = (...a) => execFileSync('adb', a, { timeout: 60_000, encoding: 'utf8', maxBuffer: 1e8 }).trim();
const sh = (c) => adb('shell', c);
const variante = process.argv[3];
adb('install', '-g', process.argv[2]);
sh('settings put global hide_error_dialogs 1');
sh('settings put secure location_mode 3');
adb('emu', 'geo', 'fix', '-71.2', '-36.02', '1200');
const cuenta = { bien: 0, trabada: 0, 'cerrada por Play Services': 0, otra: 0 };
const fin = Date.now() + 12 * 60_000;
for (let n = 1; Date.now() < fin; n++) {
  let device, r = 'otra', ms = 0, detalle = '';
  try {
    sh(`am force-stop ${PKG}`);
    sh('logcat -b all -c');
    sh(`am start -W -n ${PKG}/io.github.renecsc.ranav.MainActivity`);
    [device] = await _android.devices();
    const p = await (await device.webView({ pkg: PKG }, { timeout: 60_000 })).page();
    p.setDefaultTimeout(30_000);
    if (variante === 'oculto') await p.evaluate(() => { const s = new CSSStyleSheet(); s.replaceSync('.en-grupo > .mapa { visibility: hidden }'); document.adoptedStyleSheets.push(s); });
    await p.getByRole('button', { name: /^Grupo/ }).click();
    await p.locator('.vista-grupo').waitFor();
    for (let i = 0; i < 20; i++) { adb('emu', 'geo', 'fix', '-71.2', String(-36.02 - (n * 20 + i) * 0.0001), '1200'); await wait(1000); }
    const t = Date.now();
    sh('input keyevent 4');
    await p.locator('.vista-grupo').waitFor({ state: 'hidden' });
    // Otra tecla: Android solo nota que la app no responde cuando hay algo esperando respuesta.
    sh('input keyevent 24');
    await p.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
    ms = Date.now() - t;
    await wait(7000);
    await p.evaluate(() => 1);
    r = 'bien';
  } catch (e) { detalle = e.message.split('\n')[0]; }
  const ev = sh(`logcat -b events -d | grep -E 'am_(kill|anr|crash)' | grep ${PKG} || true`);
  if (/am_anr/.test(ev)) r = 'trabada';
  else if (/dying proc com.google.android.gms/.test(ev)) r = 'cerrada por Play Services';
  cuenta[r]++;
  const fences = sh("logcat -d | grep -ci 'stuck fence' || true");
  console.log(`${variante} ${n}: ${r} ${ms} ms, avisos gráficos ${fences} ${r === 'bien' ? '' : detalle}`);
  if (r === 'trabada') try { console.log(hiloPrincipal(PKG).split('\n').slice(0, 14).join('\n')); } catch { /* sin volcado */ }
  await device?.close().catch(() => {});
}
console.log(`RESULTADO ${variante} Android ${sh('getprop ro.build.version.release')}: ${JSON.stringify(cuenta)}`);
process.exit(0);
