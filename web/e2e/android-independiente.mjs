// Google Play Services se reinicia al actualizarse. Android cierra también a toda app que tenga
// una referencia estable a uno de sus proveedores: RAnav no debe tener ninguna, y debe sobrevivir.
// Uso: node e2e/android-independiente.mjs app-debug.apk   (emulador con adb root)
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { _android } from 'playwright-core';

const PKG = 'io.github.renecsc.ranav.prueba';
const adb = (...a) => execFileSync('adb', a, { timeout: 60_000, encoding: 'utf8', maxBuffer: 1e8 }).trim();
const sh = (c) => adb('shell', c);
const pid = (name) => sh(`pidof ${name} || true`);
/** Conexiones de RAnav con proveedores de otras apps: «sN/N» son las estables. */
function ties() {
  const out = [];
  let provider = '';
  for (const l of sh('dumpsys activity providers').split('\n')) {
    const p = /^\s*\* ContentProviderRecord\{\S+ \S+ ([^}\s]+)/.exec(l);
    if (p) provider = p[1];
    if (l.includes(`:${PKG}/`) && /\bs\d+\/\d+ u\d+\/\d+/.test(l) && !provider.startsWith(PKG) && !provider.startsWith('com.android.providers.settings/')) // esa vive en el sistema: toda app la usa
      out.push(`${provider} ${/\bs\d+\/\d+ u\d+\/\d+/.exec(l)[0]}`);
  }
  return out;
}
let failed = false;
const seen = [];
const look = (where) => { const t = ties(); console.log(`  ${where}: ${t.join(', ') || 'sin dependencias'}`); seen.push(...t.filter((x) => !/ s0\//.test(x)).map((x) => `${where}: ${x}`)); };
const [device] = await _android.devices();
try {
  try { adb('uninstall', PKG); } catch { /* no estaba */ }
  adb('install', '-g', process.argv[2]);
  // El emulador se satura al partir y su pantalla de inicio «no responde»: ese aviso tapa todo y no es de la app.
  sh('settings put global hide_error_dialogs 1');
  sh('am force-stop com.google.android.apps.nexuslauncher'); // cierra el aviso si ya había salido
  sh('settings put secure location_mode 3');
  adb('emu', 'geo', 'fix', '-71.2', '-36.02', '1200');
  sh(`am start -W -n ${PKG}/io.github.renecsc.ranav.MainActivity`);
  const p = await (await device.webView({ pkg: PKG }, { timeout: 60_000 })).page();
  p.setDefaultTimeout(30_000);
  const btn = (n) => p.getByRole('button', { name: n, exact: true }).first();
  await p.getByLabel('Nueva operación').waitFor();
  await wait(3000);
  // Al arrancar, WebView pide tipografías a Google Play por su cuenta y la app no puede evitarlo.
  // Si justo entonces se reinicia, Android cierra RAnav y hay que abrirla otra vez. Se informa, no se exige.
  console.log(`  a los 3 s (WebView arrancando): ${ties().join(', ') || 'sin dependencias'}`);
  await wait(20_000);
  look('a los 23 s');
  await p.getByLabel('Nueva operación').fill('Op Independiente');
  await btn('Crear operación').click();
  await p.locator('.barra').getByText('Op Independiente').waitFor();
  await wait(4000);
  look('mapa');
  await btn('Capas del mapa').click();
  await wait(1500);
  look('capas');
  await btn('Cerrar').click();
  await btn('Clima').click();
  await wait(5000);
  look('clima');
  await btn('Cerrar').click();
  await btn('Más').click();
  await wait(1000);
  look('menú');
  await p.locator('.fila', { hasText: 'Ajustes' }).click();
  await wait(1500);
  look('ajustes');
  await btn('Cerrar').click();
  await btn('Grabar').click();
  await p.getByText('puedes apagar la pantalla').waitFor();
  look('grabando');

  const mine = pid(PKG);
  assert.match(mine, /^\d+$/);
  adb('root');
  await wait(4000);
  const gms = pid('com.google.android.gms.persistent');
  assert.match(gms, /^\d+$/, 'el emulador trae Google Play Services');
  sh(`kill -9 ${gms}`);
  await wait(5000);
  assert.notEqual(pid('com.google.android.gms.persistent'), gms, 'Google Play Services se reinició');
  assert.equal(pid(PKG), mine, `Android cerró RAnav junto con Google Play Services. Dependencias: ${seen.join('; ')}`);
  console.log('✓ RAnav sigue grabando aunque Google Play Services se reinicie');
  assert.deepEqual(seen, [], 'sin referencias estables a otras apps');
  console.log('✓ pasado el arranque, ninguna pantalla depende de otra app');
} catch (e) {
  failed = true;
  console.error('✗', e);
  // Quién cerró la app, según Android: sin esto una falla no se puede explicar.
  try { console.error(sh(`logcat -b events -d | grep -E 'am_kill|am_proc_died|am_crash|am_anr' | grep -E '${PKG}|gms' | tail -20 || true`)); } catch (e2) { console.error(`  eventos: ${e2.message}`); }
  try { console.error(sh(`logcat -b all -d | grep -E "am_kill|Killing" | grep ${PKG} | tail -5`)); } catch { /* nada */ }
}
await device.close().catch(() => {});
console.log(failed ? 'Con fallas' : 'Todo correcto');
process.exit(failed ? 1 : 0);
