// Quién cerró la app y por qué, según Android. Sin esto, una falla no se puede explicar.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const adb = (...a) => execFileSync('adb', a, { timeout: 60_000, encoding: 'utf8', maxBuffer: 1e8 }).trim();
/** Lo que hacía el hilo principal en la última vez que la app no respondió. Requiere un emulador con adb root. */
export function hiloPrincipal(pkg) {
  adb('root');
  adb('wait-for-device');
  const f = adb('shell', `grep -l 'Cmd line: ${pkg}' $(ls -t /data/anr/* 2>/dev/null) /dev/null | head -1`);
  if (!f) return '  sin volcado del hilo principal';
  const t = adb('shell', `cat ${f}`);
  const i = t.indexOf('"main" prio', t.indexOf(`Cmd line: ${pkg}`));
  return `  hilo principal al no responder:\n${t.slice(i).split('\n\n')[0].split('\n').slice(0, 60).join('\n')}`;
}
export function quienCerro(pkg) {
  const tryTo = (f) => { try { console.error(f()); } catch (e) { console.error(`  sin dato: ${e.message.slice(0, 200)}`); } };
  tryTo(() => adb('shell', `logcat -b events -d | grep -E 'am_kill|am_proc_died|am_crash|am_anr' | grep -E '${pkg}|gms' | tail -20 || true`));
  tryTo(() => adb('shell', `logcat -b all -d | grep -E 'am_kill|Killing' | grep ${pkg} | tail -5 || true`));
  // Qué pantallas se abrieron y cerraron al final, y qué procesos murieron: explica quién sacó la app del frente.
  tryTo(() => adb('shell', `logcat -b events -d | grep -E 'wm_(finish_activity|destroy_activity|set_resumed_activity|task_removed|task_moved|move_task)|am_(proc_died|kill|crash|proc_start)' | grep -E '${pkg}|documentsui|launcher|packageinstaller' | cut -c1-260 | tail -40 || true`));
  // «ANR in» trae la carga del equipo: distingue una app trabada de un emulador saturado.
  tryTo(() => adb('shell', `logcat -d | grep -A14 'ANR in ${pkg}' | tail -30 || true`));
  tryTo(() => { writeFileSync('falla.png', execFileSync('adb', ['exec-out', 'screencap', '-p'], { timeout: 30_000, maxBuffer: 5e7 })); return '  captura en falla.png'; });
  tryTo(() => `  foco:\n${adb('shell', "dumpsys window displays | grep -E 'mCurrentFocus|mFocusedApp|mFocusedWindow' ; dumpsys input | grep -A3 -E 'FocusedApplications|FocusedWindows|FocusRequests'; logcat -b events -d | grep input_focus | tail -12")}`);
  tryTo(() => `  hilos de la app:\n${adb('shell', `top -H -b -n 1 -m 8 -p $(pidof ${pkg}) | tail -9`)}`);
  tryTo(() => `  uso de CPU:\n${adb('shell', 'cat /proc/loadavg; top -b -n 1 -m 12 | tail -13')}`);
  tryTo(() => adb('shell', `logcat -d | grep -E 'Choreographer.*Skipped' | tail -8 || true`));
  tryTo(() => hiloPrincipal(pkg));
}

/** Si la prueba se cuelga, falla antes de que la corten desde afuera y deja escrito en qué estaba la app. */
export function vigilar(pkg) {
  setTimeout(() => {
    const tryTo = (f) => { try { console.error(f()); } catch (e) { console.error(`  sin dato: ${e.message.slice(0, 200)}`); } };
    console.error('✗ la prueba lleva 8 minutos: se colgó después del último paso anotado');
    tryTo(() => { writeFileSync('falla.png', execFileSync('adb', ['exec-out', 'screencap', '-p'], { timeout: 30_000, maxBuffer: 5e7 })); return '  captura en falla.png'; });
    tryTo(() => adb('shell', "dumpsys window displays | grep -E 'mCurrentFocus|mFocusedApp'"));
    tryTo(() => `  procesos: ${adb('shell', `ps -A -o PID,S,%CPU,ARGS | grep -E '${pkg}|sandboxed' | grep -v grep || true`)}`);
    tryTo(() => adb('logcat', '-d', '-t', '60', 'RAnav:V', 'AndroidRuntime:E', 'chromium:V', 'cr_*:W', '*:S'));
    quienCerro(pkg);
    tryTo(() => `  ahora:\n${/"main" prio[\s\S]*?\n\n/.exec(adb('shell', `debuggerd -j $(pidof ${pkg})`))?.[0]}`);
    process.exit(1);
  }, 8 * 60_000).unref();
}
