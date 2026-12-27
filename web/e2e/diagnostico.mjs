// TEMPORAL: instala de cero y abre cada versión por turnos; anota si la app muere en 25 s y quién la cerró.
import { execFileSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
const adb = (...a) => execFileSync('adb', a, { timeout: 60_000, encoding: 'utf8', maxBuffer: 1e8 }).trim();
const sh = (c) => adb('shell', c);
const P = 'io.github.renecsc.ranav.prueba';
sh('settings put global hide_error_dialogs 1');
sh('settings put secure location_mode 3');
const end = Date.now() + 540_000;
for (let i = 0; Date.now() < end; i++) {
  const name = ['nueva', 'vieja'][(i + Number(process.env.TURNO)) % 2];
  try {
    try { adb('uninstall', P); } catch { /* no estaba */ }
    sh('logcat -b events -c');
    adb('install', '-g', `${name}.apk`);
    adb('emu', 'geo', 'fix', '-71.2', '-36.02', '1200');
    sh(`am start -W -n ${P}/io.github.renecsc.ranav.MainActivity`);
    const first = sh(`pidof ${P} || true`);
    let died = 0;
    for (let s = 1; s <= 25 && !died; s++) { await wait(1000); if (sh(`pidof ${P} || true`) !== first) died = s; }
    const why = died ? sh(`logcat -b events -d | grep -E 'am_kill|am_proc_died|am_crash|am_anr' | grep -E '${P}|gms' | tail -4 || true`) : '';
    console.log(`DIAG ${name} ${died ? `MURIO a los ${died} s :: ${why.replace(/\n/g, ' ;; ')}` : 'viva'}`);
  } catch (e) { console.log(`DIAG ${name} EMULADOR ${e.message.split('\n')[0]}`); break; }
}
