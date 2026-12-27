// Quién cerró la app y por qué, según Android. Sin esto, una falla no se puede explicar.
import { execFileSync } from 'node:child_process';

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
  // «ANR in» trae la carga del equipo: distingue una app trabada de un emulador saturado.
  tryTo(() => adb('shell', `logcat -d | grep -A14 'ANR in ${pkg}' | tail -30 || true`));
  tryTo(() => adb('shell', `logcat -d | grep -E 'Choreographer.*Skipped' | tail -8 || true`));
  tryTo(() => hiloPrincipal(pkg));
}
