// La ventana de RAnav instalada en Windows (WebView2), manejada por su protocolo de depuración.
// Uso, tras instalar: node e2e/windows.mjs      CAPTURAS=carpeta guarda imágenes. Necesita playwright-core.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const DIR = join(process.env.ProgramFiles, 'RAnav');
const VENTANA = join(DIR, 'ranav-escritorio.exe'), RANAV = join(DIR, 'ranav.exe');
const DESCARGAS = join(homedir(), 'Downloads');
const { CAPTURAS } = process.env;
if (CAPTURAS) mkdirSync(CAPTURAS, { recursive: true });
const env = { ...process.env, RANAV_AUTOMATIZAR: '1' };
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
const until = async (what, f, ms = 30_000) => {
  let last;
  for (const end = Date.now() + ms; Date.now() < end; await pause(300)) try { const v = await f(); if (v) return v; } catch (e) { last = e; }
  throw new Error(`no ocurrió: ${what}${last ? ` (${last.message})` : ''}`);
};
const ends = (p, ms = 15_000) => Promise.race([new Promise((ok) => p.on('exit', (c, s) => ok(s ?? c))), pause(ms).then(() => 'sigue abierta')]);
const files = () => readdirSync(DESCARGAS).filter((f) => f.endsWith('.ranav')).sort();
const ventanas = () => execFileSync('tasklist', ['/fi', 'imagename eq ranav-escritorio.exe', '/fo', 'csv', '/nh'], { encoding: 'utf8' }).split('\n').filter((l) => l.includes('ranav-escritorio')).length;

// WebView2 elige un puerto libre y lo anota aquí.
const PUERTO = join(process.env.LOCALAPPDATA, 'RAnav', 'EBWebView', 'DevToolsActivePort');
let p, b;
async function attach() {
  // noDefaults: sin esto Playwright se lleva las descargas a su carpeta, y no se probaría dónde las deja RAnav.
  b = await until('la ventana responde', () => chromium.connectOverCDP(`http://127.0.0.1:${readFileSync(PUERTO, 'utf8').split('\n')[0].trim()}`, { noDefaults: true }), 60_000);
  p = await until('hay una página', () => b.contexts()[0]?.pages()[0]);
  p.setDefaultTimeout(30_000);
}
const btn = (n) => p.getByRole('button', { name: n, exact: true }).first();
const sees = (t) => p.getByText(t).first().waitFor();
const shot = async (n) => { if (CAPTURAS) await p.screenshot({ path: join(CAPTURAS, `${n}.png`) }); };
/** Doble clic: lo abre Windows según el tipo de archivo, no esta prueba. */
const doubleClick = (f) => spawn('cmd.exe', ['/c', 'start', '', f], { env, stdio: 'ignore' });
const close = async () => { execFileSync('taskkill', ['/im', 'ranav-escritorio.exe']); await until('se cierra', () => ventanas() === 0); await b.close().catch(() => {}); await pause(1500); rmSync(PUERTO, { force: true }); };

try {
  mkdirSync(DESCARGAS, { recursive: true });
  rmSync(PUERTO, { force: true });
  for (const f of files()) rmSync(join(DESCARGAS, f));
  execFileSync(RANAV, ['detener']);
  spawn(VENTANA, [], { env, stdio: 'ignore' });
  await attach();
  await sees('El servidor de RAnav está apagado');
  await shot('80-apagado');
  await btn('Encender el servidor').click();
  // Instalación nueva: la cuenta de administración se crea aquí, con la clave que trae el sistema.
  await p.getByRole('heading', { name: 'Crear la cuenta de administrador' }).waitFor();
  await p.getByLabel('Tu nombre').fill('Ana Soto');
  for (const i of [0, 1]) await p.locator('.ingreso input[type=password]').nth(i).fill('Quillay-de-prueba-77');
  await btn('Crear cuenta e ingresar').click();
  await sees('Operaciones');
  console.log('✓ enciende el servicio desde la ventana y crea la cuenta de administración');

  await p.getByLabel('Nueva operación').fill('Op Windows');
  await btn('Crear operación').click();
  await p.locator('.barra').getByText('Op Windows').waitFor();
  await until('el mapa se dibuja', () => p.evaluate(() => {
    const c = document.querySelector('.maplibregl-canvas'), d = document.createElement('canvas');
    d.width = d.height = 64;
    return new Promise((ok) => requestAnimationFrame(() => { const x = d.getContext('2d'); x.drawImage(c, 0, 0, 64, 64); ok(new Set(new Uint32Array(x.getImageData(0, 0, 64, 64).data.buffer)).size); }));
  }).then(async (n) => n > 1 || (await p.screenshot()).length > 200_000));
  await pause(5000);
  await shot('81-operacion');
  await btn('Búsqueda').click();
  await p.getByRole('radio', { name: /^Abanico/ }).click();
  await btn('Guardar búsqueda').click();
  await sees('Abanico 1');
  await p.locator('.hoja').getByRole('button', { name: 'Cerrar' }).click();
  await btn('Más').click();
  await p.locator('.fila', { hasText: 'Exportar e importar' }).click();
  for (let i = 1; i <= 2; i++) { await btn('Guardar archivo').click(); await until(`descarga ${i}`, () => files().length === i); }
  await sees(/Guardado en Descargas: op-windows-[\d-]+\.ranav/);
  assert.match(files().join(' '), /^op-windows-\d{4}-\d\d-\d\d \(\d\)\.ranav op-windows-\d{4}-\d\d-\d\d\.ranav$/, `guarda sin pisar el anterior: ${files()}`);
  await shot('82-guardado');
  console.log('✓ guarda la operación en Descargas, sin pisar la anterior');

  const file = join(DESCARGAS, files()[0]);
  doubleClick(file);
  await sees('Juntar operación');
  await sees('Ya los tenías');
  await until('queda una sola ventana', () => ventanas() === 1);
  await shot('83-doble-clic');
  console.log('✓ una sola ventana: el archivo abierto con doble clic llega a la que ya estaba');
  const out = [];
  for (let i = 0; i < 30; i++) out.push(await ends(spawn(VENTANA, [], { env, stdio: 'ignore' })));
  assert.deepEqual(out.filter((e) => e !== 0), [], 'alguna segunda ventana no terminó bien');
  console.log('✓ 30 aperturas repetidas, y todas terminan bien');
  await close();

  doubleClick(file);
  await attach();
  await sees('Juntar operación');
  await p.locator('.hoja').getByRole('button', { name: 'Cerrar' }).click();
  await p.locator('.barra').getByText('Op Windows').waitFor();
  console.log('✓ con RAnav cerrado, el doble clic lo abre con el archivo y la sesión sigue iniciada');
  await close();

  // Mapa y Gestión son la misma ventana. El acceso directo anterior la abre en esa vista, con la sesión guardada.
  const libros = () => readdirSync(DESCARGAS).filter((f) => f.startsWith('libro-de-asistencia') && f.endsWith('.csv'));
  for (const f of libros()) rmSync(join(DESCARGAS, f));
  spawn(VENTANA, ['--gestion'], { env, stdio: 'ignore' });
  await attach();
  await p.getByRole('heading', { name: 'Personal' }).waitFor();
  await p.getByRole('tab', { name: 'Cordadas' }).click();
  await btn('Agregar cordada').click();
  await p.locator('.tarjeta input').first().fill('Cordada Ventana');
  await btn('Guardar cordada').click();
  await p.getByRole('cell', { name: 'Cordada Ventana' }).waitFor();
  await btn('Asistencia').click();
  await btn('Citar').click();
  await p.locator('.angosto input').first().fill('Reunión de prueba');
  await btn('Crear citación').click();
  await btn('Cerrar lista').click();
  await p.locator('.confirmar').getByRole('button', { name: 'Cerrar lista' }).click();
  await sees(/^Lista cerrada/);
  await btn('Asistencia').click();
  await p.getByRole('tab', { name: 'Libro de asistencia' }).click();
  await btn('Descargar libro (CSV)').click();
  await until('guarda el libro de asistencia', () => libros().length === 1);
  assert.match(readFileSync(join(DESCARGAS, libros()[0]), 'utf8'), /^\ufeff"Código";.*Reunión de prueba"/);
  await shot('84-gestion');
  assert.equal(await ends(spawn(VENTANA, ['--gestion'], { env, stdio: 'ignore' })), 0, 'la segunda ventana debía cerrarse sola');
  await btn('Mapa').click();
  await p.locator('.barra').getByText('Op Windows').waitFor();
  await p.getByRole('button', { name: /^Gestión/ }).click();
  await p.getByRole('tab', { name: 'Libro de asistencia' }).waitFor();
  console.log('✓ Mapa y Gestión en una sola ventana, sin perder lo abierto, y guarda el libro de asistencia');
  await close();
} catch (e) {
  console.error(`✗ ${e.stack}`);
  await p?.screenshot({ type: 'jpeg', quality: 40 }).then((j) => console.error(`JPEG ${j.toString('base64')}`)).catch(() => {});
  const falla = join(process.env.LOCALAPPDATA, 'RAnav', 'falla.txt');
  console.error('  ventanas:', ventanas(), 'WebView2:', execFileSync('tasklist', ['/fi', 'imagename eq msedgewebview2.exe', '/nh'], { encoding: 'utf8' }).split('\n').filter((l) => l.includes('msedge')).length, existsSync(falla) ? readFileSync(falla, 'utf8') : '');
  console.error('  pantalla:', await p?.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(-700)).catch(() => 'sin respuesta'), '\n  archivos:', files());
  // Qué se ve en el escritorio y con qué argumentos corre WebView2.
  const ps = (c) => { try { return execFileSync('powershell', ['-NoProfile', '-Command', c], { encoding: 'utf8', maxBuffer: 1 << 26 }); } catch (e2) { return e2.message; } };
  console.error(ps("Get-CimInstance Win32_Process -Filter \"Name='msedgewebview2.exe' OR Name='ranav-escritorio.exe'\" | ForEach-Object { 'PROCESO ' + $_.ProcessId + ' ' + $_.CommandLine }; Get-ChildItem \"$env:LOCALAPPDATA\\RAnav\", \"$env:LOCALAPPDATA\\RAnav\\EBWebView\" | ForEach-Object { 'PROCESO ' + $_.FullName }; netsh int ipv4 show excludedportrange tcp"));
  console.error('ESCRITORIO', ps("Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $r=[Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object Drawing.Bitmap $r.Width,$r.Height; [Drawing.Graphics]::FromImage($i).CopyFromScreen(0,0,0,0,$i.Size); $m=New-Object IO.MemoryStream; $i.Save($m,[Drawing.Imaging.ImageFormat]::Jpeg); [Convert]::ToBase64String($m.ToArray())"));
  try { execFileSync('taskkill', ['/f', '/im', 'ranav-escritorio.exe']); } catch { /* ya estaba cerrada */ }
  process.exitCode = 1;
}
process.exit();
