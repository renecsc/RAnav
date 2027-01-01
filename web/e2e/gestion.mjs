// Gestión del grupo de punta a punta: la ventana del computador y los teléfonos de un líder, una jefatura y dos rescatistas.
// Usa su propio servidor, con datos inventados.
// Uso: npm run build && cargo build && node e2e/gestion.mjs   (CHROMIUM, CAPTURAS y RANAV_BIN como en campo.mjs)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, devices } from 'playwright-core';

const root = new URL('../../', import.meta.url).pathname;
const PORT = 8097;
const BASE = `http://localhost:${PORT}`;
const KEY = 'clave-de-prueba-123';
const data = mkdtempSync(join(tmpdir(), 'ranav-gestion-'));
const bin = process.env.RANAV_BIN ?? ['release', 'debug'].map((p) => `${root}target/${p}/ranav-server`).find(existsSync);
const problems = [];
const pages = [];
let browser;

async function open(name, options) {
  const ctx = await browser.newContext({ locale: 'es-CL', permissions: ['geolocation', 'clipboard-read', 'clipboard-write'], geolocation: { latitude: -36.02, longitude: -71.2 }, acceptDownloads: true, ...options });
  ctx.setDefaultTimeout(12_000);
  const p = await ctx.newPage();
  pages.push([name, p]);
  p.on('pageerror', (e) => problems.push(`${name}: ${e.message}`));
  p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) problems.push(`${name}: ${m.text()}`); });
  p.shot = async (n) => { if (process.env.CAPTURAS) { await p.waitForTimeout(250); await p.screenshot({ path: join(process.env.CAPTURAS, `${n}.png`) }); } };
  p.btn = (n) => p.getByRole('button', { name: n, exact: true }).first();
  p.row = (n) => p.locator('.fila', { hasText: n }).first();
  p.has = (t) => p.getByText(t).first().waitFor();
  // Por el rótulo del campo, tenga o no una indicación debajo.
  p.field = (n) => p.getByLabel(n, { exact: true }).or(p.locator('label').filter({ has: p.locator('span').getByText(n, { exact: true }) }).locator('input, select, textarea')).first();
  p.login = async (code, key) => { await p.getByLabel('Tu código o nombre').fill(code); await p.getByLabel('Tu clave').fill(key); await p.btn('Ingresar').click(); };
  return p;
}
const office = async (name) => { const p = await open(name, { viewport: { width: 1280, height: 800 }, deviceScaleFactor: process.env.CAPTURAS ? 2 : 1 }); await p.goto(`${BASE}/gestion.html`); return p; };
async function phone(name, w) {
  const p = await open(name, { ...devices['Pixel 7'], deviceScaleFactor: process.env.CAPTURAS ? 2 : 1 });
  await p.goto(w.link);
  await p.btn('Ingresar').click();
  await p.getByRole('heading', { name: 'Operaciones' }).waitFor();
  p.profile = async () => { await p.btn('Más').click(); await p.row('Mi perfil').click(); await p.getByRole('heading', { name: new RegExp(`^${name}`) }).waitFor(); };
  p.back = () => p.locator('.hoja').getByRole('button', { name: 'Volver', exact: true }).click();
  return p;
}
const ask = async (w, path, init = {}) => {
  const { token } = await (await fetch(`${BASE}/api/entrar`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: w.code, key: w.key, token: true }) })).json();
  return fetch(`${BASE}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.body && { 'content-type': 'application/json' }) } });
};
const step = (t) => console.log(`  · ${t}`);

async function run() {
  const pc = await office('Oficina');
  await pc.shot('80-ingreso');
  await pc.login('Oficina', KEY);
  await pc.getByRole('heading', { name: 'Personal' }).waitFor();

  // ---- Cordadas y personas
  await pc.getByRole('tab', { name: 'Cordadas' }).click();
  for (const n of ['Cordada Norte', 'Cordada Sur']) {
    await pc.btn('Agregar cordada').click();
    await pc.field('Nombre de la cordada').fill(n);
    await pc.btn('Guardar cordada').click();
    await pc.getByRole('cell', { name: n }).waitFor();
  }
  await pc.getByRole('tab', { name: 'Personas' }).click();
  const N = 'C1 · Cordada Norte', S = 'C2 · Cordada Sur';
  const add = async (name, role, cordada) => {
    await pc.btn('Agregar persona').click();
    await pc.field('Nombre').fill(name);
    await pc.field('Cargo principal').selectOption({ label: role });
    if (cordada) await pc.field('Cordada').selectOption({ label: cordada });
    await pc.btn('Crear acceso').click();
    await pc.btn('Copiar invitación').waitFor();
    const [code, key] = await pc.locator('.datos dd').allTextContents();
    await pc.btn('Completar su ficha').click();
    await pc.getByRole('heading', { name }).waitFor();
    const id = await pc.evaluate(async (c) => (await new Promise((ok) => { const r = indexedDB.open('ranav'); r.onsuccess = () => { const q = r.result.transaction('kv').objectStore('kv').get('equipo'); q.onsuccess = () => ok(q.result); }; })).people.find((p) => p.code === c).id, code);
    await pc.btn('Personal').click();
    return { id, code, key, link: `${BASE}/#codigo=${encodeURIComponent(code)}&clave=${key}` };
  };
  const roles = await (async () => { await pc.btn('Agregar persona').click(); const l = await pc.field('Cargo principal').locator('option').allTextContents(); await pc.btn('Personal').click(); return l; })();
  assert.equal(roles.length, 6, roles.join());
  const who = { laura: await add('Laura Soto', roles[0]), pablo: await add('Pablo Rivas', roles[1]), olga: await add('Olga Díaz', roles[2]), javier: await add('Javier Mora', roles[3], N), rosa: await add('Rosa Vidal', roles[5], N), raul: await add('Raúl Pino', roles[5], S) };
  assert.equal(new Set(Object.values(who).map((w) => w.code)).size, 6, 'códigos distintos');
  step('seis personas creadas desde el computador');

  // La clave de administración no es una persona: no puede abrir fichas médicas.
  await pc.getByRole('cell', { name: 'Raúl Pino' }).click();
  await pc.getByRole('tab', { name: 'Ficha médica' }).click();
  await pc.locator('.contenido .error').waitFor();
  await pc.btn('Cerrar sesión').click();
  // Quien entra después no cae en la ficha que quedó abierta.

  // ---- El líder completa la ficha médica, que nace vacía
  await pc.login(who.laura.code, who.laura.key);
  await pc.getByRole('heading', { name: 'Personal' }).waitFor();
  await pc.getByRole('cell', { name: 'Raúl Pino' }).click();
  await pc.getByRole('tab', { name: 'Ficha médica' }).click();
  await pc.has('Esta ficha está vacía.');
  assert.equal(await pc.field('Alergias').inputValue(), '');
  await pc.field('Grupo sanguíneo').selectOption('O-');
  await pc.field('Aptitud').selectOption({ label: 'Apto con restricciones' });
  await pc.field('Restricciones').fill('Sin carga sobre 15 kg');
  await pc.field('Alergias').fill('Alergia-inventada-penicilina');
  const soon = new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10);
  await pc.field('Vence').fill(soon);
  await pc.shot('81-ficha-medica');
  await pc.btn('Guardar ficha médica').click();
  await pc.has('Guardado');
  await pc.getByRole('tab', { name: 'Ficha personal' }).click();
  await pc.field('RUT').fill('12.345.678-0');
  await pc.btn('Guardar ficha').click();
  await pc.locator('.contenido .error').waitFor(); // dígito verificador equivocado
  await pc.field('RUT').fill('12.345.678-5');
  await pc.field('Teléfono').fill('+56 9 5555 0101');
  await pc.field('Nombre del contacto').fill('Marta Pino');
  await pc.field('Teléfono del contacto').fill('+56 9 5555 0102');
  await pc.btn('Guardar ficha').click();
  await pc.getByText(/Última modificación/).waitFor();
  // Un curso con su archivo, y uno por vencer
  await pc.getByRole('tab', { name: 'Cursos y documentos' }).click();
  await pc.btn('Agregar curso o documento').click();
  await pc.field('Nombre del documento').fill('Curso inventado de cuerdas');
  await pc.field('Vence').fill(soon);
  const pdf = Buffer.from('%PDF-1.4\n% archivo inventado para la prueba\n%%EOF\n');
  await pc.getByLabel('Archivo').setInputFiles({ name: 'curso.pdf', mimeType: 'application/pdf', buffer: pdf });
  await pc.btn('Guardar documento').click();
  await pc.btn('Abrir archivo').waitFor();
  await pc.shot('82-documentos');
  await pc.btn('Personal').click();
  const row = pc.getByRole('row', { name: /Raúl Pino/ });
  await row.getByText(/Apto con restricciones\. Vence en (19|20|21) días/).waitFor();
  await row.getByText(/Curso inventado de cuerdas: vence en/).waitFor();
  await row.getByText('+56 9 5555 0101').waitFor();
  await pc.shot('83-personal');
  step('fichas y documentos guardados por el mando');

  // ---- Cada teléfono ve lo suyo
  const [raul, rosa, javier] = [await phone('Raúl Pino', who.raul), await phone('Rosa Vidal', who.rosa), await phone('Javier Mora', who.javier)];
  await raul.profile();
  await raul.has('Apto con restricciones');
  await raul.shot('84-perfil');
  await raul.row('Ficha médica').click();
  await raul.has('Alergia-inventada-penicilina');
  await raul.has('Sin carga sobre 15 kg');
  assert.equal(await raul.locator('.hoja input, .hoja textarea, .hoja select').count(), 0, 'cada uno lee su ficha médica, no la cambia');
  await raul.shot('85-mi-ficha-medica');
  await raul.back();
  await raul.row('Ficha personal').click();
  assert.ok(await raul.field('Compañía').isDisabled(), 'la compañía la registra el mando');
  await raul.field('Dirección').fill('Calle Inventada 123');
  await raul.btn('Guardar ficha').click();
  await raul.has('Guardado');
  await raul.back();
  await raul.row('Cursos y documentos').click();
  const d = raul.waitForEvent('download');
  await raul.btn('Abrir archivo').click();
  assert.deepEqual(readFileSync(await (await d).path()), pdf, 'el archivo llega igual');
  await raul.back();
  for (const [w, path, code] of [[who.rosa, `personas/${who.raul.id}/salud`, 403], [who.javier, `personas/${who.raul.id}/salud`, 403], [who.javier, `personas/${who.raul.id}/ficha`, 403], [who.rosa, `personas/${who.raul.id}/documentos`, 403], [who.raul, `personas/${who.raul.id}/salud`, 200], [who.olga, `personas/${who.raul.id}/salud`, 200], [who.pablo, `personas/${who.raul.id}/salud`, 200]])
    assert.equal((await ask(w, `/api/gestion/${path}`)).status, code, `${w.code} ${path}`);
  assert.equal((await ask(who.raul, `/api/gestion/personas/${who.raul.id}/salud`, { method: 'POST', body: JSON.stringify({ grupo_sanguineo: 'A+', alergias: '', enfermedades: '', medicamentos: '', antecedentes: '', prevision: '', centro: '', aptitud: 'apto', restricciones: '', evaluacion: '', vence: '', observaciones: '' }) })).status, 403, 'nadie registra su propia ficha médica');
  // La jefatura ve los contactos de su cordada y de ninguna otra.
  await javier.profile();
  await javier.row('Contactos de mi cordada').click();
  await javier.has(/Rosa Vidal/);
  assert.equal(await javier.getByText(/Raúl Pino/).count(), 0);
  await javier.back();
  step('cada persona ve solo lo que su cargo permite');

  // ---- Citar, responder y pasar lista sin señal
  await pc.btn('Asistencia').click();
  await pc.btn('Citar').click();
  await pc.field('Actividad').fill('Entrenamiento de cuerdas');
  await pc.field('Lugar').fill('Cuartel');
  await pc.field('Equipamiento que hay que llevar').fill('Casco y arnés');
  await pc.shot('86-citar');
  await pc.btn('Crear citación').click();
  await pc.getByRole('heading', { name: 'Entrenamiento de cuerdas' }).waitFor();
  const cited = async (p) => { await p.locator('.citacion', { hasText: 'Entrenamiento de cuerdas' }).waitFor({ timeout: 45_000 }); };
  await rosa.profile();
  await Promise.all([rosa, raul, javier].map(cited));
  await rosa.shot('87-citacion');
  await rosa.context().setOffline(true);
  await rosa.btn('No podré ir').click();
  await rosa.field('Motivo').fill('Turno de noche');
  await rosa.btn('Avisar que no asisto').click();
  await rosa.has('1 cambio de asistencia por enviar.');
  await rosa.context().setOffline(false);
  await raul.btn('Asistiré').click();
  await pc.has('Avisó que no asiste: Turno de noche');
  await pc.has('Avisó que asiste');

  await javier.context().setOffline(true);
  await javier.row('Citaciones y listas').click();
  await javier.row('Entrenamiento de cuerdas').click();
  const people = javier.locator('.lista-asistencia > li');
  await people.first().waitFor();
  assert.deepEqual((await people.locator('p b').allTextContents()).map((t) => t.split(' · ')[1]).sort(), ['Javier Mora', 'Rosa Vidal'], 'la jefatura pasa lista solo de su cordada');
  assert.equal(await javier.btn('Cerrar lista').count(), 0, 'la lista de todo el grupo la cierra el mando');
  await javier.getByRole('group', { name: 'Asistencia de Javier Mora' }).getByRole('button', { name: 'Presente' }).click();
  await javier.getByRole('group', { name: 'Asistencia de Rosa Vidal' }).getByRole('button', { name: 'Justificado' }).click();
  await javier.shot('88-pasar-lista');
  // Cierra la app y vuelve a abrirla, todavía sin señal: la lista sigue ahí.
  await javier.waitForTimeout(600);
  await javier.reload();
  await javier.getByRole('button', { name: 'Más', exact: true }).waitFor();
  await javier.profile();
  await javier.has('2 cambios de asistencia por enviar.');
  await javier.context().setOffline(false);
  await javier.getByText(/cambios? de asistencia por enviar/).waitFor({ state: 'detached', timeout: 45_000 });
  await pc.locator('.totales', { hasText: '1 presente · 1 justificado' }).waitFor({ timeout: 20_000 });
  await pc.getByRole('group', { name: 'Asistencia de Raúl Pino' }).getByRole('button', { name: 'Presente' }).click();
  await pc.shot('89-lista');
  await pc.btn('Cerrar lista').click();
  await pc.has(/Quedan 3 sin marcar/);
  await pc.locator('.confirmar').getByRole('button', { name: 'Cerrar lista' }).click();
  await pc.getByText(/^Lista cerrada/).waitFor();
  await pc.locator('.totales', { hasText: '2 presentes · 1 justificado · 3 ausentes' }).waitFor({ timeout: 20_000 });
  step('lista pasada sin señal, sincronizada y cerrada');

  // ---- Otra persona crea un cargo y entrega permisos; el teléfono los recibe solo
  await pc.btn('Cargos').click();
  await pc.btn('Crear cargo').click();
  await pc.field('Nombre del cargo').fill('Encargo de bitácora');
  await pc.field('Ver: Asistencia').selectOption('todo');
  await pc.locator('.tarjeta').getByRole('button', { name: 'Crear cargo' }).click();
  await pc.field('Asignar a').selectOption({ label: `${who.rosa.code} · Rosa Vidal` });
  await pc.locator('.tarjeta').getByText(/Rosa Vidal/).first().waitFor();
  await pc.shot('90-cargos');
  await rosa.getByText(/Encargo de bitácora/).first().waitFor({ timeout: 45_000 });
  await rosa.row('Citaciones y listas').click();
  await rosa.row('Entrenamiento de cuerdas').click();
  assert.equal(await rosa.locator('.lista-asistencia > li').count(), 6, 've la lista completa');
  assert.equal(await rosa.locator('.marcas').count(), 0, 'pero no la cambia');
  await rosa.back(); await rosa.back();
  await pc.btn('Quitar').click();
  await pc.has('Sin asignar.');
  step('un cargo nuevo da y quita permisos');

  // ---- El libro cuadra con lo que se marcó
  await pc.btn('Asistencia').click();
  await pc.getByRole('tab', { name: 'Libro de asistencia' }).click();
  await pc.shot('91-libro');
  const w = pc.waitForEvent('download');
  await pc.btn('Descargar libro (CSV)').click();
  const csv = readFileSync(await (await w).path(), 'utf8');
  const rows = Object.fromEntries(csv.replace(/^\ufeff/, '').trim().split('\r\n').slice(1).map((l) => l.slice(1, -1).split('";"')).map((c) => [c[1], [c[4], c.at(-1)]]));
  assert.deepEqual(rows, { 'Javier Mora': ['100', 'P'], 'Laura Soto': ['0', 'A'], 'Olga Díaz': ['0', 'A'], 'Pablo Rivas': ['0', 'A'], 'Rosa Vidal': ['0', 'J'], 'Raúl Pino': ['100', 'P'] });
  await rosa.row('Mi asistencia').click();
  await rosa.has('Motivo: Turno de noche');
  await rosa.shot('92-mi-asistencia');
  step('el libro de asistencia coincide con las marcas');

  // ---- Lo privado: cifrado en el servidor, registrado al abrir y borrado del teléfono al salir
  await pc.btn('Personal').click();
  await pc.getByRole('cell', { name: 'Raúl Pino' }).click();
  await pc.getByRole('tab', { name: 'Historial', exact: true }).click();
  await pc.has('Cambió la ficha médica');
  await pc.has('Cambió la ficha personal');
  await pc.shot('93-historial');
  const files = (dir) => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));
  for (const f of files(data)) for (const secret of ['Alergia-inventada', 'Sin carga sobre', 'archivo inventado para la prueba']) assert.ok(!readFileSync(f).includes(secret), `${f} contiene «${secret}» sin cifrar`);
  const store = (p) => p.evaluate(async () => { const db = await new Promise((ok) => { const r = indexedDB.open('ranav'); r.onsuccess = () => ok(r.result); }); const all = []; for (const s of db.objectStoreNames) all.push(await new Promise((ok) => { const q = db.transaction(s).objectStore(s).getAll(); q.onsuccess = () => ok(q.result); })); return JSON.stringify(all); });
  assert.match(await store(raul), /Alergia-inventada/, 'su ficha queda en su teléfono');
  await raul.context().setOffline(true);
  await raul.reload();
  await raul.profile();
  await raul.row('Ficha médica').click();
  await raul.has('Alergia-inventada-penicilina');
  await raul.context().setOffline(false);
  for (const p of [rosa, javier]) assert.doesNotMatch(await store(p), /Alergia-inventada|5555 0101|Marta Pino/, 'la ficha de otra persona no queda en el teléfono');
  await raul.back(); await raul.back();
  await raul.row('Equipo').click();
  await raul.btn('Cerrar sesión').click();
  await raul.waitForTimeout(800);
  assert.doesNotMatch(await store(raul), /Alergia-inventada|5555 0101|Marta Pino/, 'al cerrar sesión su ficha no queda en el teléfono');
  assert.doesNotMatch(await store(pc), /Alergia-inventada|5555 0101|Marta Pino/, 'tampoco en el computador de la oficina');
  step('lo privado queda donde corresponde');
  assert.deepEqual(problems, [], 'errores en la consola');
}

const server = spawn(bin, [], { env: { ...process.env, RANAV_DATOS: data, RANAV_WEB: `${root}web/dist`, RANAV_CLAVE: KEY, RANAV_DIRECCION: `127.0.0.1:${PORT}`, RUST_LOG: 'warn' }, stdio: ['ignore', 'ignore', 'inherit'] });
let failed = 0;
try {
  for (let i = 0; !(await fetch(`${BASE}/api/salud`).then((r) => r.ok).catch(() => false)); i++) {
    if (i > 50) throw new Error('el servidor no respondió');
    await new Promise((r) => setTimeout(r, 200));
  }
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  const t = Date.now();
  await run();
  console.log(`✓ gestion (${((Date.now() - t) / 1000).toFixed(1)} s)`);
} catch (e) {
  failed++;
  console.error(`✗ gestion\n${e.stack}`, problems.slice(0, 5));
  for (const [n, p] of pages) await p.shot(`fallo-gestion-${n.split(' ')[0]}`).catch(() => {});
} finally {
  await browser?.close();
  server.kill();
  rmSync(data, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
