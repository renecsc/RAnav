// Operación completa sin red en Android: abre con RAnav un .ranav desde la app Archivos, junta sus datos,
// lo vuelve a guardar por el puente y lo comparte. El archivo pesa más que un trozo del puente.
// Uso: node e2e/android-operacion.mjs app-debug.apk
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { quienCerro, vigilar } from './android-cierre.mjs';
import { _android } from 'playwright-core';

const PKG = 'io.github.renecsc.ranav.prueba';
const adb = (...a) => execFileSync('adb', a, { timeout: 60_000, encoding: 'utf8', maxBuffer: 1e8 }).trim();
const sh = (c) => adb('shell', c);
const py = (code, ...a) => execFileSync('python3', ['-I', '-c', code, ...a], { encoding: 'utf8' }).trim();
const front = () => { try { return sh('dumpsys activity activities').split('\n').find((l) => /ResumedActivity/.test(l)) ?? ''; } catch (e) { return `sin respuesta: ${e.stderr || e.message}`; } };
const reach = async (re, what, ms = 40_000) => { for (const t = Date.now(); !re.test(front()); await wait(500)) assert.ok(Date.now() - t < ms, `${what}: ${front()}`); };
let screen = '';
/** Toca por texto o descripción en una pantalla de Android, fuera de la app. */
async function tap(re, ms = 40_000) {
  for (const t = Date.now(); Date.now() - t < ms; await wait(700)) {
    let xml;
    try { sh('uiautomator dump /sdcard/v.xml'); xml = sh('cat /sdcard/v.xml'); } catch { continue; }
    const nodes = xml.match(/<node [^>]*>/g) ?? [];
    const says = (n) => [/ text="([^"]*)"/, / content-desc="([^"]*)"/].map((r) => r.exec(n)?.[1] ?? '');
    screen = nodes.flatMap(says).filter(Boolean).join(' | ');
    const n = nodes.find((x) => says(x).some((s) => re.test(s)));
    if (!n) continue;
    const [x1, y1, x2, y2] = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(n).slice(1).map(Number);
    sh(`input tap ${(x1 + x2) >> 1} ${(y1 + y2) >> 1}`);
    return;
  }
  assert.fail(`no aparece ${re}; se ve: ${screen}`);
}

// Lo arma otro programa, no la app: un punto, una búsqueda y una foto de 5 MB.
const HASH = py(`
import sys, json, zipfile, random, hashlib
u = lambda n: f"00000000-0000-4000-8000-{n:012d}"
e = lambda n, d: {"id": u(n), "op_id": u(1), "updated_at": 1700000000000, "updated_by": "C1-R1 Rosa", "deleted": False, "rev": 0, "data": {**d, "created_at": 1700000000000}}
pos = {"lat": -36.03, "lon": -71.21}
fan = {"type": "abanico", "center": pos, "radius_m": 200, "start_bearing": 10, "angle": 120, "clockwise": True, "spacing_m": 20, "style": "arcos"}
m = {"formato": "ranav", "v": 1, "creado": 1700000000000, "de": "C1-R1 Rosa", "server_id": None, "op": u(1), "nombre": "Op Recibida", "cordadas": [], "enviadas": [], "previas": [], "entities": [
  e(1, {"kind": "operation", "name": "Op Recibida"}), e(2, {"kind": "waypoint", "name": "Refugio Rosa", "pos": pos}),
  e(3, {"kind": "search", "name": "Abanico Rosa", "pattern": fan, "progress": 60}), e(4, {"kind": "photo", "name": "Suela", "pos": pos, "source": "gps", "mime": "image/jpeg"})]}
foto = b"\\xff\\xd8\\xff\\xe0" + random.Random(7).randbytes(5_000_000)
with zipfile.ZipFile("/tmp/op recibida.ranav", "w") as z:
    z.writestr("paquete.json", json.dumps(m), zipfile.ZIP_DEFLATED)
    z.writestr("fotos/" + u(4), foto)
print(hashlib.sha256(foto).hexdigest())`);

vigilar(PKG);
const [device] = await _android.devices();
console.log(`Android ${sh('getprop ro.build.version.release')}`);
let failed = false;
try {
  try { adb('uninstall', PKG); } catch { /* no estaba */ }
  adb('install', '-g', process.argv[2]);
  for (let i = 0; i < 30; i++) { try { sh('touch /sdcard/Download/.lista && rm /sdcard/Download/.lista'); break; } catch { await wait(1000); } }
  adb('push', '/tmp/op recibida.ranav', '/sdcard/Download/op recibida.ranav');
  sh('settings put global hide_error_dialogs 1');
  sh('am force-stop com.google.android.apps.nexuslauncher');
  sh('settings put secure location_mode 3');
  adb('emu', 'geo', 'fix', '-71.2', '-36.02', '1200');

  // La app está cerrada: Archivos la abre con el .ranav.
  sh('am start -W -a android.intent.action.VIEW_DOWNLOADS');
  await reach(/documentsui/i, 'no abrió Archivos');
  await tap(/^op recibida\.ranav$/);
  await wait(3000);
  // Si hay otra app capaz, Android pregunta con cuál.
  if (!front().includes(PKG)) { await tap(/^(RAnav|Abrir en RAnav)/).catch(() => {}); await wait(1500); if (!front().includes(PKG)) await tap(/^(just once|solo una vez|una vez)$/i, 8000); }
  await reach(new RegExp(PKG.replaceAll('.', '\\.')), 'Archivos no abrió RAnav');
  const p = await (await device.webView({ pkg: PKG }, { timeout: 60_000 })).page();
  p.setDefaultTimeout(30_000);
  const btn = (n) => p.getByRole('button', { name: n, exact: true }).first();
  await p.getByRole('heading', { name: 'Juntar operación' }).waitFor();
  await p.getByText('De C1-R1 Rosa').waitFor();
  assert.deepEqual(await p.locator('.datos').first().locator('dd').allTextContents(), ['3', '0', '0', '1']);
  await btn('Juntar').click();
  await p.getByText('op recibida.ranav: 3 elementos nuevos, 1 foto.').waitFor();
  await btn('Ver la lista').click();
  await p.locator('.fila', { hasText: 'Abanico Rosa' }).getByText(/Abanico · Planificada · 60%/).waitFor();
  console.log('✓ un .ranav abierto desde Archivos llega completo a la app');

  await btn('Más').click();
  await p.locator('.fila', { hasText: 'Exportar e importar' }).click();
  await p.getByLabel('Tu nombre').fill('Ana');
  await p.getByLabel('Tu nombre').press('Tab');
  await btn('Guardar archivo').click();
  await reach(/documentsui/i, 'no pidió dónde guardar');
  await tap(/^(save|guardar)$/i);
  await reach(new RegExp(PKG.replaceAll('.', '\\.')), 'no volvió a la app');
  let saved;
  for (const t = Date.now(); !saved; await wait(500)) { assert.ok(Date.now() - t < 20_000, 'no quedó en Descargas'); saved = sh('ls /sdcard/Download').split('\n').find((f) => /^op-recibida-\d{4}/.test(f)); }
  await wait(1500);
  assert.match(saved, /^op-recibida-\d{4}-\d\d-\d\d\.ranav$/, 'el nombre conserva la extensión');
  adb('pull', `/sdcard/Download/${saved}`, '/tmp/vuelta.ranav');
  const back = JSON.parse(py(`
import json, zipfile, hashlib
z = zipfile.ZipFile("/tmp/vuelta.ranav"); assert z.testzip() is None
m = json.loads(z.read("paquete.json"))
print(json.dumps({"n": sorted((e["data"]["name"], e["updated_by"]) for e in m["entities"]), "s": [e["data"]["pattern"] for e in m["entities"] if e["data"]["kind"] == "search"], "h": [hashlib.sha256(z.read(n)).hexdigest() for n in z.namelist() if n.startswith("fotos/")], "de": m["de"]}))`));
  assert.deepEqual(back.n, [['Abanico Rosa', 'C1-R1 Rosa'], ['Op Recibida', 'C1-R1 Rosa'], ['Refugio Rosa', 'C1-R1 Rosa'], ['Suela', 'C1-R1 Rosa']]);
  assert.deepEqual([back.h, back.de, back.s[0].angle, back.s[0].radius_m], [[HASH], 'Ana', 120, 200]);
  console.log('✓ guarda la operación con sus autores y la foto de 5 MB intacta');

  await btn('Compartir operación').click();
  await reach(/ChooserActivity|ResolverActivity|intentresolver/i, 'no abrió el menú para compartir');
  console.log('✓ abre el menú de Android para compartir');
  sh('input keyevent BACK');
  await reach(new RegExp(PKG.replaceAll('.', '\\.')), 'no volvió a la app');

  // Con la app ya abierta, el mismo archivo no duplica nada.
  sh('am start -W -a android.intent.action.VIEW_DOWNLOADS');
  await reach(/documentsui/i, 'no abrió Archivos');
  await tap(new RegExp(`^${saved.replaceAll('.', '\\.')}$`));
  await wait(3000);
  if (!front().includes(PKG)) { await tap(/^(RAnav|Abrir en RAnav)/).catch(() => {}); await wait(1500); if (!front().includes(PKG)) await tap(/^(just once|solo una vez|una vez)$/i, 8000); }
  await p.getByRole('heading', { name: 'Juntar operación' }).waitFor();
  await p.locator('.datos').first().waitFor();
  assert.deepEqual(await p.locator('.datos').first().locator('dd').allTextContents(), ['0', '0', '4', '0']);
  console.log('✓ abierto de nuevo, con la app en uso, no duplica nada');
} catch (e) {
  failed = true;
  console.error('✗', e, `\n  pantalla: ${screen}\n  ${front()}`);
  quienCerro(PKG);
}
await device.close().catch(() => {});
console.log(failed ? 'Con fallas' : 'Todo correcto');
process.exit(failed ? 1 : 0);
