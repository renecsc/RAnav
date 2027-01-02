// La ventana de escritorio de verdad (WebKitGTK), manejada por WebDriver. Necesita Xvfb (o una pantalla) y WebKitWebDriver.
// Uso: xvfb-run -s "-screen 0 1280x800x24" node e2e/escritorio.mjs
// VENTANA, RANAV_BIN y RANAV_WEB cambian qué se prueba; CAPTURAS=carpeta guarda imágenes.
// PKEXEC=real usa el pkexec del sistema y el servidor instalado en el puerto 8080; si no, un doble entrega la clave.
import { revisarTarjeta } from './tarjeta.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = new URL('../../', import.meta.url).pathname;
const { RANAV_BIN = `${root}target/release/ranav-server`, VENTANA = `${root}target/debug/ranav-escritorio`, RANAV_WEB = `${root}web/dist`, CAPTURAS } = process.env;
const real = process.env.PKEXEC === 'real';
const PORT = real ? 8080 : 8097;
const BASE = `http://127.0.0.1:${PORT}`;
const KEY = real ? '' : 'clave-de-prueba-123';
const CONTRASENA = 'Quillay-de-prueba-77';
const tmp = mkdtempSync(join(tmpdir(), 'ranav-esc-'));
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
const until = async (what, f, ms = 20_000) => {
  let last;
  for (const end = Date.now() + ms; Date.now() < end; await pause(200)) try { const v = await f(); if (v) return v; } catch (e) { last = e; }
  throw new Error(`no ocurrió: ${what}${last ? ` (${last.message})` : ''}`);
};
const kids = [];
const run = (bin, args, env) => { const p = spawn(bin, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'inherit', 'inherit'] }); kids.push(p); return p; };
const healthy = () => fetch(`${BASE}/api/salud`).then((r) => r.ok).catch(() => false);

mkdirSync(join(tmp, 'bin'));
if (!real) {
  // Comprueba también qué se le pide al sistema: nada más que `ranav clave`.
  writeFileSync(join(tmp, 'bin/pkexec'), `#!/bin/sh\necho "$*" >> ${tmp}/pkexec.txt\n[ "$*" = "/usr/bin/ranav clave" ] && printf 'Clave de administración:\\n${KEY}\\n'\n`);
  chmodSync(join(tmp, 'bin/pkexec'), 0o755);
}
// Anota lo que la ventana le manda al escritorio, un argumento por línea.
writeFileSync(join(tmp, 'bin/notify-send'), `#!/bin/sh\nprintf '%s\\n' "$@" >> ${tmp}/avisos.txt\n`);
chmodSync(join(tmp, 'bin/notify-send'), 0o755);
/** Cada persona tiene su carpeta: datos, Descargas y conector propios. */
const person = (name) => {
  const home = join(tmp, name);
  for (const d of ['Descargas', 'datos', 'run', 'config']) mkdirSync(join(home, d), { recursive: true });
  chmodSync(join(home, 'run'), 0o700);
  writeFileSync(join(home, 'config/user-dirs.dirs'), 'XDG_DOWNLOAD_DIR="$HOME/Descargas"\n');
  return { home, env: { HOME: home, XDG_DATA_HOME: join(home, 'datos'), XDG_RUNTIME_DIR: join(home, 'run'), XDG_CONFIG_HOME: join(home, 'config'), PATH: `${tmp}/bin:${process.env.PATH}`, RANAV_URL: BASE, RANAV_AUTOMATIZAR: '1', GDK_BACKEND: 'x11' } };
};
const server = (data) => run(RANAV_BIN, [], { RANAV_DATOS: join(tmp, data), RANAV_WEB, RANAV_CLAVE: KEY, RANAV_DIRECCION: `127.0.0.1:${PORT}`, RUST_LOG: 'warn' });

async function open(who, args = [], port = 4497) {
  const DRIVER = `http://127.0.0.1:${port}`;
  const driver = run('WebKitWebDriver', [`--port=${port}`], who.env);
  await until('WebKitWebDriver responde', () => fetch(`${DRIVER}/status`).then((r) => r.ok));
  const call = async (method, path, body) => {
    const r = await fetch(DRIVER + path, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    const { value } = await r.json();
    if (!r.ok) throw new Error(`${value.error}: ${value.message}`);
    return value;
  };
  const { sessionId } = await call('POST', '/session', { capabilities: { alwaysMatch: { 'webkitgtk:browserOptions': { binary: VENTANA, args } } } });
  const s = `/session/${sessionId}`;
  const js = (script, ...a) => call('POST', `${s}/execute/sync`, { script, args: a });
  const find = (css, text) => js(`return [...document.querySelectorAll(arguments[0])].find((e) => e.offsetParent && !e.disabled && (arguments[1] === null || e.textContent.trim() === arguments[1] || e.getAttribute('aria-label') === arguments[1])) ?? null`, css, text ?? null);
  const click = async (css, text) => { const e = await until(`aparece ${text ?? css}`, () => find(css, text)); await call('POST', `${s}/element/${Object.values(e)[0]}/click`, {}); };
  const type = async (css, text) => { const e = await until(`aparece ${css}`, () => find(css)); await call('POST', `${s}/element/${Object.values(e)[0]}/value`, { text }); };
  return {
    js, click, type,
    size: (width, height) => call('POST', `${s}/window/rect`, { width, height }),
    sees: (t) => until(`se lee «${t}»`, () => js('return document.body.innerText.includes(arguments[0])', t)),
    shot: async (n) => { if (CAPTURAS) writeFileSync(join(CAPTURAS, `${n}.png`), Buffer.from(await call('GET', `${s}/screenshot`), 'base64')); },
    // Se espera a que termine: la ventana siguiente usa el mismo puerto, y no debe atenderla el que se está cerrando.
    close: async () => { await call('DELETE', s).catch(() => {}); const end = new Promise((ok) => driver.once('exit', ok)); if (driver.kill()) await end; await pause(500); },
  };
}
/** La primera vez en un computador se crea la cuenta de administración; después se entra con ella. */
const enter = async (w) => {
  await w.sees('Crear la cuenta de administrador');
  await w.type('.ingreso input[maxlength="60"]', 'Ana Soto');
  await w.js(`const l = document.querySelectorAll('.ingreso input[type=password]'); l[0].id = 'c1'; l[1].id = 'c2'`);
  await w.type('#c1', CONTRASENA);
  await w.type('#c2', CONTRASENA);
  await w.click('button', 'Crear cuenta e ingresar');
  await w.sees('Operaciones');
};
const saved = async () => {
  const post = async (p, b, t) => (await fetch(BASE + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(t && { authorization: `Bearer ${t}` }) }, body: JSON.stringify(b) })).json();
  const { token } = await post('/api/entrar', { name: 'admin', key: CONTRASENA, token: true });
  return (await post('/api/sync', { cursor: 0, changes: [] }, token)).changes;
};

let w;
try {
  const ana = person('ana');
  let api = !real && await healthy();
  assert.ok(!api, 'el puerto de la prueba está ocupado');
  w = await open(ana);
  if (!real) {
    await w.sees('El servidor de RAnav está apagado');
    await w.shot('70-apagado');
    await w.click('button', 'Encender el servidor');
    await w.sees('sudo ranav iniciar'); // el doble de pkexec no enciende nada: queda dicho cómo hacerlo
    server('uno');
  } else {
    await w.click('button', 'Encender el servidor');
  }
  await enter(w);
  console.log('✓ enciende o espera al servidor, y entra con la clave de este computador');

  await w.type('input[placeholder^="Búsqueda"]', 'Op Escritorio');
  await w.click('button', 'Crear operación');
  await w.sees('Op Escritorio');
  // El mapa se dibuja con WebGL en este motor: se miran los píxeles, no que exista el lienzo.
  const colors = () => w.js(`const c = document.querySelector('.maplibregl-canvas'); const d = document.createElement('canvas'); d.width = d.height = 64; const x = d.getContext('2d');
    x.drawImage(c, 0, 0, 64, 64); return new Set(new Uint32Array(x.getImageData(0, 0, 64, 64).data.buffer)).size`);
  console.log('  WebGL:', await w.js(`const g = document.createElement('canvas').getContext('webgl2'); return g ? g.getParameter(g.VERSION) : null`), 'colores leídos:', await colors());
  await pause(6000);
  await w.shot('71-escritorio');
  // En la ventana de verdad y con varios tamaños: nada tapa el nombre de la operación ni la coordenada.
  const card = async (where) => assert.deepEqual(await w.js(`return (${revisarTarjeta})()`), [], `tarjeta ${where}`);
  for (const [width, height] of [[1000, 700], [700, 600], [420, 560], [1280, 800]]) {
    await w.size(width, height);
    await until(`la ventana mide ${width}`, async () => await w.js('return innerWidth') === width);
    await pause(400);
    await card(`${width}×${height}`);
  }
  console.log('✓ la tarjeta se lee completa en cuatro tamaños de ventana');
  await w.click('button', 'Búsqueda');
  await w.click('[role=radio]', 'AbanicoUn sector barrido desde un punto').catch(() => w.click('[role=radio]', 'Abanico'));
  await w.click('button', 'Guardar búsqueda');
  await w.sees('Abanico 1');
  await w.click('.hoja button', 'Cerrar');
  await w.click('button', 'Más');
  await w.js(`[...document.querySelectorAll('.fila')].find((e) => e.textContent.includes('Exportar e importar')).click()`);
  for (let i = 0; i < 2; i++) { await w.click('button', 'Guardar archivo'); await w.sees('Guardado en Descargas'); await card('con un mensaje'); await pause(1500); }
  const files = readdirSync(join(ana.home, 'Descargas')).sort();
  assert.equal(files.length, 2, `guarda sin pisar el anterior: ${files}`);
  assert.match(files[1], /^op-escritorio-\d{4}-\d\d-\d\d( \(2\))?\.ranav$/);
  await w.shot('72-guardado');
  console.log('✓ guarda la operación en Descargas, sin pisar la anterior');

  // Doble clic en un archivo con la ventana ya abierta: no abre otra, se lo pasa a la primera.
  const file = join(ana.home, 'Descargas', files[0]);
  const again = (args) => Promise.race([new Promise((ok) => run(VENTANA, args, ana.env).on('exit', (code, signal) => ok(signal ?? code))), pause(8000).then(() => 'sigue abierta')]);
  assert.equal(await again([file]), 0, 'la segunda ventana debía cerrarse sola');
  await w.sees('Juntar operación');
  await w.sees('Ya los tenías');
  console.log('✓ una sola ventana: el archivo abierto con doble clic llega a la que ya estaba');
  // Alguien del equipo registra algo con la ventana sin foco: sale en el escritorio, y lo escrito por esa persona va como texto.
  if (!real) {
    await w.click('.hoja button', 'Cerrar');
    await w.js('document.hasFocus = () => false');
    const post = async (p, b, t) => { const r = await fetch(BASE + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(t && { authorization: `Bearer ${t}` }) }, body: JSON.stringify(b) }); return r.json(); };
    const { token } = await post('/api/entrar', { name: 'admin', key: CONTRASENA, token: true });
    // Desde otra cuenta: una persona con un nombre que parece una opción de la orden.
    const otra = await post('/api/equipo/personas', { name: '--Otra oficina', role: 'operaciones', cordada: null, active: true }, token);
    const { token: suyo, name: firma } = await post('/api/entrar', { name: otra.person.code, key: otra.key, token: true });
    const op = (await saved()).find((e) => e.data.kind === 'operation').id;
    const now = Date.now();
    const r = await post('/api/sync', { cursor: 0, changes: [{ id: crypto.randomUUID(), op_id: op, updated_at: now, updated_by: '--Otra oficina', deleted: false, data: { kind: 'waypoint', name: '<b>Huella</b> & bastón', pos: { lat: -36, lon: -71.2 }, category: 'indicio', notes: '', created_at: now } }] }, suyo);
    assert.deepEqual(r.rejected, []);
    await until('avisa en el escritorio', () => readFileSync(join(tmp, 'avisos.txt'), 'utf8').includes('Huella'), 10_000);
    assert.deepEqual(readFileSync(join(tmp, 'avisos.txt'), 'utf8').trim().split('\n'), ['--app-name=RAnav', '--icon=ranav', '--urgency=normal', '--', `${otra.person.code} --Otra oficina registró`, '&lt;b&gt;Huella&lt;/b&gt; &amp; bastón']);
    await w.sees('Huella');
    assert.equal(await w.js('return new AudioContext().state !== undefined'), true, 'puede sonar');
    await w.shot('74-novedad-escritorio');
    console.log('✓ lo que registra el equipo se avisa en el escritorio');
  }
  // Una vez, al salir tan pronto, la segunda se cayó: se repite muchas veces.
  const ends = [];
  for (let i = 0; i < 30; i++) ends.push(await again([]));
  assert.deepEqual(ends.filter((e) => e !== 0), [], 'alguna segunda ventana no terminó bien');
  console.log('✓ 30 aperturas repetidas, y todas terminan bien');

  // Mapa y Gestión son la misma ventana: se pasa de una a otra sin volver a ingresar.
  const g = w;
  try {
    await g.click('button', 'Gestión');
    await g.sees('Gestión del grupo');
    await g.click('[role=tab]', 'Cordadas');
    await g.click('button', 'Agregar cordada');
    await g.type('.tarjeta input', 'Cordada Ventana');
    await g.click('button', 'Guardar cordada');
    await g.sees('En servicio');
    await g.click('[role=tab]', 'Personas');
    await g.click('button', 'Agregar persona');
    await g.type('.angosto input', 'Rosa Vidal');
    await g.click('button', 'Crear acceso');
    await g.click('button', 'Completar su ficha');
    await g.sees('Ficha médica');
    await g.click('nav button', 'Asistencia');
    await g.click('button', 'Citar');
    await g.type('.angosto input', 'Reunión de prueba');
    await g.click('button', 'Crear citación');
    await g.sees(real ? '1 sin marcar' : '2 sin marcar'); // Rosa y, si está, la otra oficina
    await pause(1500);
    await g.shot('75-gestion-ventana');
    await g.click('button', 'Cerrar lista');
    await g.click('.confirmar button', 'Cerrar lista');
    await g.sees('Lista cerrada');
    await g.click('nav button', 'Asistencia');
    await g.click('[role=tab]', 'Libro de asistencia');
    await g.click('button', 'Descargar libro (CSV)');
    await g.sees('Guardado en Descargas');
    // El archivo aparece antes de terminar de escribirse.
    const csv = await until('guarda el libro', () => { const f = readdirSync(join(ana.home, 'Descargas')).find((x) => x.endsWith('.csv')); return f && readFileSync(join(ana.home, 'Descargas', f), 'utf8'); });
    assert.match(csv, /"Rosa Vidal";"Rescatista";"Cordada Ventana";"0";"0";"1";"0";"1";"0";"A"/);
    assert.equal(await again(['--gestion']), 0, 'el acceso directo anterior debía terminar: la ventana ya está abierta');
    await g.click('.oficina nav button', 'Mapa');
    await until('el mapa vuelve a verse', () => w.js(`return document.querySelector('.vista-oficina').hidden && !!document.querySelector('.operacion-actual').offsetParent`));
    await card('al volver de Gestión');
    await g.click('button', 'Gestión');
    await g.sees('Libro de asistencia');
    console.log('✓ Mapa y Gestión en una sola ventana, sin perder lo abierto, y guarda el libro de asistencia');
  } catch (e) {
    await g.shot('fallo-gestion').catch(() => {});
    console.error('  gestión:', await g.js(`return document.body.innerText.replace(/\\s+/g, ' ').slice(-500)`).catch(() => 'sin respuesta'));
    throw e;
  }
  await w.close();
  // Cerrada la ventana, el acceso directo de la versión anterior abre Gestión con la sesión guardada.
  w = await open(ana, ['--gestion']);
  await w.sees('Gestión del grupo');
  assert.equal(await w.js(`return !document.querySelector('.ingreso') && !document.querySelector('.vista-oficina').hidden`), true);
  console.log('✓ el acceso directo anterior abre Gestión, con la sesión guardada');
  await w.close();

  // Otro computador, vacío: el doble clic abre la app con el archivo y todo llega a su servidor.
  if (!real) {
    kids.find((k) => k.spawnfile === RANAV_BIN).kill();
    await until('se apaga el servidor', async () => !(await healthy()));
    server('dos');
    await until('parte el servidor', healthy);
    w = await open(person('beto'), [file]);
    await w.sees('Juntar operación');
    await w.click('.hoja button', 'Cerrar');
    await enter(w);
    await w.click('.hoja button', 'Cerrar');
    run(VENTANA, [file], person('beto').env);
    await w.sees('Juntar operación');
    await pause(500);
    await w.click('button', 'Juntar');
    await w.sees('Operación junta');
    await w.click('button', 'Ver en el mapa');
    await w.sees('Al día');
    await w.shot('73-junta');
    const got = (await saved()).map((e) => [e.data.kind, e.data.name, e.data.pattern?.type ?? '', e.updated_by].join(' · ')).sort();
    assert.deepEqual(got, ['operation · Op Escritorio ·  · Admin Ana Soto', 'search · Abanico 1 · abanico · Admin Ana Soto']);
    assert.deepEqual([...new Set(readFileSync(join(tmp, 'pkexec.txt'), 'utf8').trim().split('\n'))].sort(), ['/usr/bin/ranav clave', '/usr/bin/ranav iniciar']);
    console.log('✓ en un computador vacío junta la operación completa y la deja en su servidor');
    await w.close();
  }
} catch (e) {
  console.error(`✗ ${e.stack}`);
  await w?.shot('fallo-escritorio').catch(() => {});
  console.error('  pantalla:', await w?.js(`return document.body.innerText.replace(/\\s+/g, ' ').slice(-700)`).catch(() => 'sin respuesta'));
  process.exitCode = 1;
} finally {
  for (const k of kids) k.kill();
  await pause(500);
  rmSync(tmp, { recursive: true, force: true });
}
process.exit();
