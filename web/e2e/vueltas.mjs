// Temporal: ¿la app se traba por el mapa, por la vista del grupo o también sin cambiar de vista?
// Uso: node e2e/vueltas.mjs app-debug.apk actual|quieto|sinmapa   (emulador)
import { execFileSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { _android } from 'playwright-core';

const PKG = 'io.github.renecsc.ranav.prueba';
const adb = (...a) => execFileSync('adb', a, { timeout: 60_000, encoding: 'utf8', maxBuffer: 1e8 }).trim();
const sh = (c) => adb('shell', c);
const variante = process.argv[3];
adb('root'); adb('wait-for-device');
adb('install', '-g', process.argv[2]);
sh('settings put global hide_error_dialogs 1');
sh('settings put secure location_mode 3');
adb('emu', 'geo', 'fix', '-71.2', '-36.02', '1200');
const cuenta = { bien: 0, trabada: 0, 'cerrada por Play Services': 0, otra: 0 };
const fin = Date.now() + 9 * 60_000;
let volcados = 0;
for (let n = 1; Date.now() < fin; n++) {
  let device, r = 'otra', ms = 0, detalle = '', pila = '';
  try {
    sh(`am force-stop ${PKG}`);
    sh('logcat -b all -c');
    sh(`am start -W -n ${PKG}/io.github.renecsc.ranav.MainActivity`);
    [device] = await _android.devices();
    const p = await (await device.webView({ pkg: PKG }, { timeout: 60_000 })).page();
    p.setDefaultTimeout(30_000);
    if (variante === 'sinmapa') { await wait(3000); await p.evaluate(() => { for (const c of document.querySelectorAll('.mapa canvas')) { c.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext(); } document.querySelector('.mapa').style.display = 'none'; }); }
    if (variante !== 'quieto') { await p.getByRole('button', { name: /^Grupo/ }).click(); await p.locator('.vista-grupo').waitFor(); }
    for (let i = 0; i < 20; i++) { adb('emu', 'geo', 'fix', '-71.2', String(-36.02 - (n * 20 + i) * 0.0001), '1200'); await wait(1000); }
    const t = Date.now();
    // Si en 4 s no dibuja, se anota dónde está cada hilo antes de que Android la cierre.
    let vivo = false;
    const volcado = wait(4000).then(() => { if (!vivo) try { pila = sh(`debuggerd -b $(pidof ${PKG})`); } catch (e) { pila = `sin volcado: ${e.message.slice(0, 200)}`; } });
    if (variante !== 'quieto') { sh('input keyevent 4'); await p.locator('.vista-grupo').waitFor({ state: 'hidden' }); }
    // Otra tecla: Android solo nota que la app no responde cuando hay algo esperando respuesta.
    sh('input keyevent 24');
    await p.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
    ms = Date.now() - t; vivo = true; await volcado;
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
  if (pila && volcados++ < 2) for (const h of pila.split(/\n\n/)) if (/RenderThread|GpuThread|Gpu|hwuiTask|"?io.github|Viz|CrRenderer|Compositor/.test(h)) console.log(h.split('\n').slice(0, 22).map((x) => `PILA ${x.slice(0, 170)}`).join('\n'));
  await device?.close().catch(() => {});
}
console.log(`RESULTADO ${variante} Android ${sh('getprop ro.build.version.release')}: ${JSON.stringify(cuenta)}`);
process.exit(0);
