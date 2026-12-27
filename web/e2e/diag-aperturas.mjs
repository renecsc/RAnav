// Diagnóstico temporal: cuántas aperturas aguanta el emulador según cómo dibuja.
import { execFileSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
const PKG = 'io.github.renecsc.ranav.prueba';
const adb = (...a) => execFileSync('adb', a, { timeout: 90_000, encoding: 'utf8', maxBuffer: 1e8 }).trim();
const sh = (c) => adb('shell', c);
let i = 0;
try {
  sh('settings put global hide_error_dialogs 1');
  for (i = 1; i <= 10; i++) {
    try { adb('uninstall', PKG); } catch { /* no estaba */ }
    adb('install', '-g', process.argv[2]);
    sh('logcat -c');
    const s = sh(`am start -W -n ${PKG}/io.github.renecsc.ranav.MainActivity`);
    await wait(12_000);
    const sk = sh("logcat -d | grep -oE 'Skipped [0-9]+ frames' | sort -t' ' -k2 -n | tail -1 || true");
    console.log(`== ${i} ${/TotalTime: \d+/.exec(s)?.[0]} | peor ${sk} | carga ${sh('cat /proc/loadavg')} | vive ${!!sh(`pidof ${PKG} || true`)} ${sh(`logcat -b events -d | grep am_anr | grep ${PKG} || true`)}`);
  }
  console.log('== RESULTADO aguantó las 10');
} catch (e) { console.log(`== RESULTADO murió en la apertura ${i}: ${e.message.split('\n')[0]}`); }
