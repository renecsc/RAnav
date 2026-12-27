// Diagnóstico temporal: abre la app recién instalada varias veces y mide cuánto se bloquea su hilo principal.
import { execFileSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { hiloPrincipal } from './android-cierre.mjs';
const PKG = 'io.github.renecsc.ranav.prueba';
const adb = (...a) => execFileSync('adb', a, { timeout: 90_000, encoding: 'utf8', maxBuffer: 1e8 }).trim();
const sh = (c) => adb('shell', c);
adb('root'); adb('wait-for-device');
sh('settings put global hide_error_dialogs 1');
for (let i = 1; i <= 8; i++) {
  try { adb('uninstall', PKG); } catch { /* no estaba */ }
  adb('install', '-g', process.argv[2]);
  sh('logcat -c');
  const load = sh('cat /proc/loadavg');
  const muestreo = i % 2 === 0;
  const start = sh(`am start -W -n ${PKG}/io.github.renecsc.ranav.MainActivity${muestreo ? ` & for t in 1 2 3 4 5; do sleep 1; p=$(pidof ${PKG}) && debuggerd -j $p 2>/dev/null | grep -A22 '"main" prio' | grep ' at ' | head -14; echo "--- $t"; done; wait` : ''}`);
  await wait(12_000);
  const skipped = sh(`logcat -d --pid=$(pidof ${PKG} || echo 1) | grep -oE 'Skipped [0-9]+ frames' || true`).split('\n').join(', ');
  const anr = sh(`logcat -b events -d | grep am_anr | grep ${PKG} || true`);
  console.log(`== ${i} carga ${load} | ${/TotalTime: \d+/.exec(start)?.[0]} | ${skipped || 'sin saltos'} | vive ${!!sh(`pidof ${PKG} || true`)} ${anr}`);
  if (muestreo) console.log(start.split('\n').filter((l) => /^\s+at |^---/.test(l)).join('\n'));
  if (anr) { console.log(sh(`logcat -d | grep -A14 'ANR in ${PKG}' || true`)); console.log(hiloPrincipal(PKG)); }
}
