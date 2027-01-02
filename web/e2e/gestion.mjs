// Gestión del grupo de punta a punta, con datos inventados: la ventana del computador y los teléfonos de planificación, una jefatura de cordada y dos rescatistas.
// Son cuatro escenarios independientes, cada uno con su servidor, que corren a la vez.
// Uso: npm run build && cargo build && node e2e/gestion.mjs [personas|material|movilizacion|parches]   (CHROMIUM, CAPTURAS y RANAV_BIN como en campo.mjs; RANAV_WEB para probar otra compilación)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, devices } from 'playwright-core';

const PLANILLA = new URL('../../crates/server/tests/inventario-inventado.xlsx', import.meta.url).pathname;
const root = new URL('../../', import.meta.url).pathname;
const KEY = 'clave-de-prueba-123';
const bin = process.env.RANAV_BIN ?? ['release', 'debug'].map((p) => `${root}target/${p}/ranav-server`).find(existsSync);
let browser;
/** Todo lo que un equipo tiene guardado. */
const store = (p) => p.evaluate(async () => { const db = await new Promise((ok) => { const r = indexedDB.open('ranav'); r.onsuccess = () => ok(r.result); }); const all = []; for (const s of db.objectStoreNames) all.push(await new Promise((ok) => { const q = db.transaction(s).objectStore(s).getAll(); q.onsuccess = () => ok(q.result); })); return JSON.stringify(all); });

/** Un escenario con su propio servidor y sus propios equipos. */
async function scene(title, PORT, run) {
  const BASE = `http://localhost:${PORT}`;
  const data = mkdtempSync(join(tmpdir(), 'ranav-gestion-'));
  const problems = [];
  const pages = [];

  async function open(name, options) {
    const ctx = await browser.newContext({ locale: 'es-CL', permissions: ['geolocation', 'clipboard-read', 'clipboard-write'], geolocation: { latitude: -36.02, longitude: -71.2 }, acceptDownloads: true, ...options });
    ctx.setDefaultTimeout(12_000);
    const p = await ctx.newPage();
    pages.push([name, p]);
    p.on('pageerror', (e) => problems.push(`${name}: ${e.message}`));
    p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) problems.push(`${name}: ${m.text()}`); });
    p.shot = async (n) => { if (process.env.CAPTURAS) { await p.waitForTimeout(250); await p.screenshot({ path: join(process.env.CAPTURAS, `${n}.png`) }); } };
    p.btn = (n) => p.getByRole('button', { name: n, exact: true }).first();
    p.row = (n) => p.locator('.fila:visible', { hasText: n }).first();
    p.has = (t) => p.getByText(t).first().waitFor();
    // Por el rótulo del campo, tenga o no una indicación debajo.
    p.field = (n) => p.getByLabel(n, { exact: true }).or(p.locator('label').filter({ has: p.locator('span').getByText(n, { exact: true }) }).locator('input, select, textarea')).first();
    p.login = async (code, key) => { await p.getByLabel('Tu código o nombre').fill(code); await p.getByLabel('Tu clave').fill(key); await p.btn('Ingresar').click(); };
    return p;
  }
  const office = async (name) => { const p = await open(name, { viewport: { width: 1280, height: 800 } }); await p.goto(`${BASE}/gestion.html`); return p; };
  async function phone(name, w) {
    const p = await open(name, { ...devices['Pixel 7'], deviceScaleFactor: process.env.CAPTURAS ? 2 : 1 });
    await p.goto(w.link);
    await p.btn('Ingresar').click();
    await p.getByRole('heading', { name: 'Operaciones' }).waitFor();
    // El grupo tiene su vista aparte del mapa: se entra por el botón de la tarjeta y se cambia de sección abajo.
    p.group = async () => { if (!(await p.locator('.vista-grupo').isVisible())) await p.getByRole('button', { name: /^Grupo/ }).click(); await p.locator('.vista-grupo').waitFor(); };
    p.tab = async (n) => { await p.group(); await p.locator('.vista-grupo nav button', { hasText: n }).click(); };
    p.profile = async () => { await p.tab('Perfil'); await p.getByRole('heading', { name: new RegExp(`^${name}`) }).waitFor(); };
    p.back = () => p.locator('.hoja:visible').getByRole('button', { name: 'Volver', exact: true }).click();
    return p;
  }
  const ask = async (w, path, init = {}) => {
    const { token } = await (await fetch(`${BASE}/api/entrar`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: w.code, key: w.key, token: true }) })).json();
    return fetch(`${BASE}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.body && { 'content-type': 'application/json' }) } });
  };
  const t = Date.now();
  const step = (x) => console.log(`  · ${title}: ${x} (${((Date.now() - t) / 1000).toFixed(0)} s)`);


  const server = spawn(bin, [], { env: { ...process.env, RANAV_DATOS: data, RANAV_WEB: process.env.RANAV_WEB ?? `${root}web/dist`, RANAV_CLAVE: KEY, RANAV_DIRECCION: `127.0.0.1:${PORT}`, RUST_LOG: 'warn' }, stdio: ['ignore', 'ignore', 'inherit'] });
  let ok = true;
  try {
    for (let i = 0; !(await fetch(`${BASE}/api/salud`).then((r) => r.ok).catch(() => false)); i++) {
      if (i > 50) throw new Error('el servidor no respondió');
      await new Promise((r) => setTimeout(r, 200));
    }
    await run({ open, office, phone, ask, step, BASE, data });
    assert.deepEqual(problems, [], 'errores en la consola');
    console.log(`✓ ${title} (${((Date.now() - t) / 1000).toFixed(1)} s)`);
  } catch (e) {
    ok = false;
    console.error(`✗ ${title}\n${e.stack}`, problems.slice(0, 5));
    for (const [n, p] of pages) await p.shot(`fallo-${title}-${n.split(' ')[0]}`).catch(() => {});
  } finally {
    for (const [, p] of pages) await p.context().close().catch(() => {});
    server.kill();
    rmSync(data, { recursive: true, force: true });
  }
  return ok;
}

async function personas({ office, phone, ask, step, BASE, data }) {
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
  const [raul, rosa, javier, pablo] = [await phone('Raúl Pino', who.raul), await phone('Rosa Vidal', who.rosa), await phone('Javier Mora', who.javier), await phone('Pablo Rivas', who.pablo)];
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
  await raul.field('Profesión, oficio o carrera').fill('Electricista');
  await raul.field('Cargos ocupados en el cuerpo y sus períodos').fill('Ayudante, 2020-2021');
  await raul.shot('85-mi-ficha-personal');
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
  await Promise.all([rosa, raul, javier, pablo].map((p) => p.tab('Citaciones')));
  await Promise.all([rosa, raul, javier, pablo].map(cited));
  await rosa.shot('87-citacion');
  await rosa.context().setOffline(true);
  await rosa.btn('No podré ir').click();
  await rosa.field('Motivo').fill('Turno de noche');
  await rosa.btn('Avisar que no asisto').click();
  await rosa.tab('Perfil');
  await rosa.has('1 cambio por enviar.');
  await rosa.context().setOffline(false);
  await raul.btn('Asistiré').click();
  await pc.has('Avisó que no asiste: Turno de noche');
  await pc.has('Avisó que asiste');

  // La jefatura de cordada ve la citación, pero no cita ni pasa lista: eso lo lleva el mando.
  assert.equal(await javier.btn('Citar a una actividad').count(), 0);
  await javier.row('Entrenamiento de cuerdas').click();
  await javier.btn('Asistiré').waitFor();
  assert.equal(await javier.locator('.lista-asistencia, .marcas').count(), 0);
  await javier.back();
  // Planificación la pasa desde su teléfono, sin señal.
  await pablo.context().setOffline(true);
  await pablo.row('Entrenamiento de cuerdas').click();
  const people = pablo.locator('.lista-asistencia > li');
  await people.first().waitFor();
  assert.deepEqual((await people.locator('p b').allTextContents()).map((t) => t.split(' · ')[1]).sort(), ['Javier Mora', 'Laura Soto', 'Olga Díaz', 'Pablo Rivas', 'Raúl Pino', 'Rosa Vidal'], 'la lista trae a todo el grupo');
  await pablo.getByRole('group', { name: 'Asistencia de Javier Mora' }).getByRole('button', { name: 'Presente' }).click();
  await pablo.getByRole('group', { name: 'Asistencia de Rosa Vidal' }).getByRole('button', { name: 'Justificado' }).click();
  await pablo.shot('88-pasar-lista');
  // Cierra la app y vuelve a abrirla, todavía sin señal: la lista sigue ahí.
  await pablo.waitForTimeout(600);
  await pablo.reload();
  await pablo.getByRole('button', { name: 'Más', exact: true }).waitFor();
  await pablo.profile();
  await pablo.has('2 cambios por enviar.');
  await pablo.context().setOffline(false);
  await pablo.getByText(/cambios? por enviar/).waitFor({ state: 'detached', timeout: 45_000 });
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
  await rosa.tab('Citaciones');
  await rosa.row('Entrenamiento de cuerdas').click();
  assert.equal(await rosa.locator('.lista-asistencia > li').count(), 6, 've la lista completa');
  assert.equal(await rosa.locator('.marcas').count(), 0, 'pero no la cambia');
  await rosa.back();
  await rosa.tab('Perfil');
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
  assert.match(await store(raul), /Alergia-inventada/, 'su ficha queda en su teléfono');
  await raul.context().setOffline(true);
  await raul.reload();
  await raul.profile();
  await raul.row('Ficha médica').click();
  await raul.has('Alergia-inventada-penicilina');
  await raul.context().setOffline(false);
  for (const p of [rosa, javier]) assert.doesNotMatch(await store(p), /Alergia-inventada|5555 0101|Marta Pino/, 'la ficha de otra persona no queda en el teléfono');
  await raul.back();
  await raul.locator('.vista-grupo > header .enlace').click();
  await raul.btn('Cerrar sesión').click();
  await raul.waitForTimeout(800);
  assert.doesNotMatch(await store(raul), /Alergia-inventada|5555 0101|Marta Pino/, 'al cerrar sesión su ficha no queda en el teléfono');
  assert.doesNotMatch(await store(pc), /Alergia-inventada|5555 0101|Marta Pino/, 'tampoco en el computador de la oficina');
  step('lo privado queda donde corresponde');
}

async function material({ office, phone, ask, step, BASE }) {
  // Las personas se crean directo en el servidor: crearlas desde la ventana ya se prueba en el otro escenario.
  const admin = { code: 'Oficina', key: KEY };
  const post = async (path, body) => { const r = await ask(admin, path, { method: 'POST', body: JSON.stringify(body) }); assert.equal(r.status, 200, `${path}: ${await r.clone().text()}`); return r.json(); };
  const norte = (await post('/api/equipo/cordadas', { name: 'Cordada Norte', active: true })).id;
  const add = async (name, role, cordada = null) => { const r = await post('/api/equipo/personas', { name, role, cordada, active: true }); return { id: r.person.id, code: r.person.code, key: r.key, link: `${BASE}/#codigo=${encodeURIComponent(r.person.code)}&clave=${r.key}` }; };
  const who = { laura: await add('Laura Soto', 'lider'), pablo: await add('Pablo Rivas', 'planificacion'), olga: await add('Olga Díaz', 'operaciones'), javier: await add('Javier Mora', 'jefe', norte), rosa: await add('Rosa Vidal', 'rescatista', norte), raul: await add('Raúl Pino', 'rescatista', norte) };
  const [pc, raul, olga, pablo] = await Promise.all([office('Oficina'), phone('Raúl Pino', who.raul), phone('Olga Díaz', who.olga), phone('Pablo Rivas', who.pablo)]);
  await pc.login(who.laura.code, who.laura.key);
  await pc.getByRole('heading', { name: 'Personal' }).waitFor();
  for (const p of [raul, olga, pablo]) await p.profile();

  // ---- Inventario: la planilla del grupo se importa, y volver a importarla no cambia nada
  await pc.btn('Inventario').click();
  await pc.has('Todavía no hay artículos.');
  const load = async () => { await pc.btn('Inventario').click(); await pc.btn('Importar planilla').click(); await pc.locator('input[type=file]').setInputFiles(PLANILLA); await pc.getByText('8 artículos', { exact: true }).waitFor(); };
  const counts = async () => (await pc.locator('.cifras b').allTextContents()).map(Number);
  await load();
  assert.equal(await pc.locator('.avisos li').count(), 5, 'avisa de cada fila que no entiende');
  await pc.has(/Polea sin número/);
  assert.equal(await pc.field('Material de cuerdas (4)').inputValue(), 'cuerdas');
  assert.equal(await pc.field('Drones inventados (1)').inputValue(), 'nueva', 'una sección sin categoría se propone crear');
  assert.deepEqual(await counts(), [8, 0, 0]);
  await pc.shot('94-importar');
  await pc.btn('Importar 8 artículos').click();
  await pc.getByRole('cell', { name: 'Cuerda estática inventada 11 mm' }).waitFor();
  await pc.getByRole('cell', { name: 'Drones inventados' }).waitFor();
  await load();
  assert.deepEqual(await counts(), [0, 0, 8]);
  assert.ok(await pc.btn('No hay nada que importar').isDisabled());
  await pc.btn('Inventario').click();
  // Se corrige uno a mano: la planilla lo mostraría como cambio, con lo de antes y lo de ahora.
  await pc.getByRole('cell', { name: 'Brújula inventada' }).click();
  await pc.btn('Editar').click();
  await pc.field('Cantidad').fill('6');
  await pc.btn('Guardar artículo').click();
  await pc.btn('Editar').waitFor();
  await load();
  assert.deepEqual(await counts(), [0, 1, 7]);
  await pc.has('cantidad: 6 → 4');
  await pc.btn('Inventario').click();
  const inv = pc.waitForEvent('download');
  await pc.btn('Descargar (CSV)').click();
  const table = readFileSync(await (await inv).path(), 'utf8').replace(/^\ufeff/, '').trim().split('\r\n').map((l) => l.slice(1, -1).split('";"'));
  assert.equal(table.length, 9);
  assert.deepEqual(table.find((r) => r[1] === 'XX-MAT-02').slice(2, 10), ['Cuerda estática inventada 11 mm', 'Bolsa', '2', '4,5', '9', 'XX-BOL-01', 'Material de cuerdas', 'En servicio']);
  step('inventario importado de la planilla, sin duplicar');

  // ---- Operaciones anota en la bitácora sin señal; el incidente saca la cuerda de servicio
  await olga.row('Inventario y bitácoras').click();
  await olga.row('Cuerda estática').waitFor({ timeout: 45_000 });
  await olga.context().setOffline(true);
  await olga.field('Buscar').fill('cuerda estat');
  assert.equal(await olga.locator('.hoja .fila:visible').count(), 1, 'la búsqueda no distingue tildes');
  await olga.row('Cuerda estática').click();
  await olga.btn('Anotar uso').click();
  await olga.field('Tiempo de uso (horas)').fill('3.5');
  await olga.getByRole('switch', { name: /Hubo un incidente/ }).click();
  assert.ok(await olga.locator('.hoja:visible .principal').isDisabled(), 'un incidente se describe');
  await olga.field('Qué pasó y a cuál unidad').fill('Roce en un filo, unidad 2');
  await olga.shot('95-anotar-uso');
  await olga.locator('.hoja:visible .principal').click();
  await olga.has('En revisión: no usar');
  await olga.has('Guardada aquí: se enviará cuando haya señal.');
  await olga.has('1 vez, 3,5 h');
  await olga.back();
  await olga.field('Buscar').fill('');
  // Varios a la vez, al terminar el entrenamiento.
  await olga.btn('Anotar uso de varios').click();
  for (const n of ['Arnés inventado', 'Mosquetón inventado']) await olga.getByLabel(new RegExp(n)).check();
  await olga.btn('Anotar uso de 2').click();
  await olga.locator('.hoja:visible .principal').click();
  await olga.row('Arnés inventado').waitFor();
  await olga.waitForTimeout(600);
  await olga.reload();
  await olga.profile();
  await olga.has('3 cambios por enviar.');
  await olga.context().setOffline(false);
  await olga.getByText(/cambios? por enviar/).waitFor({ state: 'detached', timeout: 45_000 });
  const rope = pc.getByRole('row', { name: /XX-MAT-02/ });
  await rope.getByText('En revisión').waitFor({ timeout: 20_000 });
  await pc.shot('96-inventario');
  step('uso e incidente anotados sin señal, a la vista en el computador');

  // ---- Planificación revisa cada unidad; el líder da el visto bueno
  await pablo.row('Inventario y bitácoras').click();
  await pablo.field('Mostrar').selectOption({ label: 'Por atender' });
  await pablo.row('Cuerda estática').click();
  await pablo.btn('Registrar revisión').click();
  await pablo.getByRole('group', { name: 'Motivo de la revisión' }).getByRole('button', { name: 'Detalle' }).click();
  assert.equal(await pablo.locator('.unidades > li').count(), 2, 'una fila por unidad');
  await pablo.btn('Datos').click();
  await pablo.field('Marca').fill('Marca inventada');
  await pablo.field('N° de serie').fill('SN-001');
  await pablo.getByRole('group', { name: 'Unidad 2' }).getByRole('button', { name: 'Malo' }).click();
  assert.ok(await pablo.btn('Guardar revisión').isDisabled(), 'falta marcar la unidad 1');
  await pablo.getByRole('group', { name: 'Unidad 1' }).getByRole('button', { name: 'Bueno' }).click();
  await pablo.shot('97-revision');
  // Volver atrás y entrar de nuevo no pierde lo marcado.
  await pablo.back();
  await pablo.btn('Registrar revisión').click();
  assert.equal(await pablo.locator('.unidades [aria-pressed=true]').count(), 2);
  await pablo.getByRole('group', { name: 'El artículo queda' }).getByRole('button', { name: 'En servicio' }).click();
  await pablo.btn('Guardar revisión').click();
  await pablo.has('1 de 2 en mal estado; quedó en servicio');
  await rope.getByText('En servicio').waitFor({ timeout: 45_000 });
  await pc.getByRole('tab', { name: 'Bitácoras' }).click();
  await pc.field('Mostrar').selectOption('visto');
  await pc.btn('Dar visto bueno').click();
  await pc.has('No hay anotaciones que mostrar.');
  await pc.field('Mostrar').selectOption('todas');
  assert.equal(await pc.locator('.bitacora > li').count(), 4);
  await pc.has(/Visto bueno de .*Laura Soto/);
  await pc.shot('98-bitacoras');
  // Una anotación equivocada se anula con su motivo y el artículo lo refleja.
  await pc.getByRole('button', { name: /Arnés inventado/ }).click();
  await pc.has('1 vez, 2 h');
  await pc.btn('Anular').click();
  await pc.field('Por qué se anula').fill('Ese día no se usó');
  await pc.btn('Anular anotación').click();
  await pc.has(/Anulada por .*Laura Soto: Ese día no se usó/);
  await pc.getByText('Ninguno', { exact: true }).waitFor();
  step('revisión por unidad, visto bueno y anulación');

  // ---- Hoja de cargo: la entrega planificación o el líder, y la confirma quien recibe
  await pc.btn('Inventario').click();
  await pc.getByRole('tab', { name: 'Hojas de cargo' }).click();
  await pc.getByRole('row', { name: /Raúl Pino/ }).getByText('Sin hoja de cargo').waitFor();
  await pc.getByRole('cell', { name: 'Raúl Pino' }).click();
  await pc.btn('Crear hoja de cargo').click();
  assert.equal(await pc.locator('.especies input[type=checkbox]').count(), 19, 'trae las especies del formulario');
  for (const [n, talla, code] of [['Polera alta visibilidad', 'L', ''], ['Casco de altura', '', 'XX-CAS-07']]) {
    await pc.getByLabel(n, { exact: true }).check();
    if (talla) await pc.getByLabel(`Talla de ${n}`).fill(talla);
    if (code) await pc.getByLabel(`Código de ${n}`).fill(code);
  }
  await pc.shot('99-hoja-de-cargo');
  await pc.btn('Guardar hoja de cargo').click();
  await pc.has(/Falta que la persona confirme/);
  await raul.getByText('Falta que confirmes que lo recibiste').waitFor({ timeout: 45_000 });
  await raul.context().setOffline(true);
  await raul.row('Mi hoja de cargo').click();
  await raul.has('Casco de altura');
  await raul.has('XX-CAS-07');
  assert.equal(await raul.getByText('Bandana').count(), 0, 'muestra solo lo que tiene');
  await raul.shot('99-mi-material');
  await raul.btn('Confirmar que lo recibí').click();
  await raul.has(/Recibido conforme/);
  await raul.back();
  await raul.context().setOffline(false);
  await pc.has(/Recibido conforme/);
  await pc.btn('Entregar o recibir material').click();
  await pc.getByLabel('Casco de altura', { exact: true }).uncheck();
  await pc.btn('Guardar hoja de cargo').click();
  await pc.locator('details', { hasText: '2 especies' }).waitFor();
  for (const [w, code] of [[who.rosa, 403], [who.javier, 403], [who.raul, 200], [who.olga, 200]]) assert.equal((await ask(w, `/api/gestion/personas/${who.raul.id}/hojas`)).status, code, `${w.code} hojas`);
  // Fuera del mando nadie ve el inventario: no aparece, no se baja y el servidor no lo entrega.
  assert.equal(await raul.row('Inventario y bitácoras').count(), 0, 'un rescatista ve su material, no el inventario');
  assert.doesNotMatch(await store(raul), /XX-MAT|XX-NAV/, 'ni queda en su teléfono');
  assert.match(await store(pablo), /XX-MAT/);
  for (const [w, n] of [[who.rosa, 0], [who.javier, 0], [who.olga, 8]]) assert.equal((await (await ask(w, '/api/gestion/material')).json()).articulos.length, n, `${w.code} inventario`);
  step('hoja de cargo entregada, confirmada sin señal y devuelta en parte');
}

/** Los parches pedidos por el grupo: equipos que se citan juntos, organigrama, anexos, actas y hojas para imprimir. */
async function parches({ office, phone, ask, step, BASE }) {
  const admin = { code: 'Oficina', key: KEY };
  const post = async (path, body) => { const r = await ask(admin, path, { method: 'POST', body: JSON.stringify(body) }); assert.equal(r.status, 200, `${path}: ${await r.clone().text()}`); return r.json(); };
  const norte = (await post('/api/equipo/cordadas', { name: 'Cordada Norte', active: true })).id;
  const add = async (name, role, cordada = null) => { const r = await post('/api/equipo/personas', { name, role, cordada, active: true }); return { id: r.person.id, code: r.person.code, key: r.key, link: `${BASE}/#codigo=${encodeURIComponent(r.person.code)}&clave=${r.key}` }; };
  const who = { laura: await add('Laura Soto', 'lider'), olga: await add('Olga Díaz', 'operaciones'), raul: await add('Raúl Pino', 'rescatista', norte) };
  const [pc, olga, raul] = await Promise.all([office('Oficina'), phone('Olga Díaz', who.olga), phone('Raúl Pino', who.raul)]);
  await pc.login(who.laura.code, who.laura.key);
  // Lo que saldría en papel, leído del PDF que arma el navegador.
  await pc.evaluate(() => { window.impresas = 0; window.print = () => { window.impresas++; }; });
  const printed = async (name) => {
    const n = await pc.evaluate(() => window.impresas);
    await pc.getByRole('button', { name }).first().click();
    await pc.waitForFunction((x) => window.impresas > x, n);
    const pdf = await pc.pdf({ preferCSSPageSize: true, ...(process.env.CAPTURAS && { path: join(process.env.CAPTURAS, `${name.replace(/\W+/g, '-')}-${n}.pdf`) }) });
    assert.ok(pdf.length > 5000);
    await pc.emulateMedia({ media: 'print' });
    assert.ok(!(await pc.locator('.oficina > nav').isVisible()) && !(await pc.locator('.oficina > main').isVisible()), 'solo se imprime la hoja');
    const text = await pc.locator('.impresa').innerText();
    await pc.emulateMedia({ media: null });
    assert.ok(!(await pc.locator('.impresa').isVisible()), 'en pantalla no se ve');
    return text;
  };

  // ---- Documento sin vencimiento
  await pc.getByRole('button', { name: 'Raúl Pino', exact: true }).click();
  await pc.getByRole('tab', { name: 'Hoja de cargo' }).waitFor();
  await pc.getByRole('tab', { name: 'Ficha personal' }).click();
  await pc.field('RUT').fill('11.111.111-1');
  await pc.field('Cuerpo de Bomberos').fill('Pueblo Inventado');
  await pc.btn('Guardar ficha').click();
  await pc.has('Guardado');
  await pc.getByRole('tab', { name: 'Cursos y documentos' }).click();
  await pc.btn('Agregar curso o documento').click();
  await pc.field('Nombre del documento').fill('Curso de cuerdas');
  await pc.getByRole('switch', { name: 'Sin vencimiento' }).click();
  assert.equal(await pc.getByLabel('Vence', { exact: true }).count(), 0, 'ya no pide la fecha');
  await pc.btn('Guardar documento').click();
  await pc.locator('.documentos', { hasText: 'Sin vencimiento' }).waitFor();
  step('un curso sin vencimiento');

  // ---- Organigrama: con la lista, con los botones y arrastrando
  await pc.btn('Cargos').click();
  await pc.btn('Modificar organigrama').click();
  const order = () => pc.locator('.estructura li > b').allTextContents();
  const depends = (n) => pc.field(`${n} depende de`).locator('option:checked').innerText();
  const names = await order();
  assert.ok(names.length >= 10, names.join());
  const boss = names[0], [a, b] = names.filter((n) => /Logística|seguridad/i.test(n));
  await pc.field(`${a} depende de`).selectOption({ label: `Depende de ${b}` });
  assert.equal(await depends(a), `Depende de ${b}`);
  assert.ok(!(await pc.field(`${b} depende de`).locator('option').allTextContents()).includes(`Depende de ${a}`), 'no ofrece dar una vuelta');
  await pc.locator('.estructura li').filter({ has: pc.locator('b', { hasText: a }) }).dragTo(pc.locator('.estructura li').first(), { sourcePosition: { x: 30, y: 20 }, targetPosition: { x: 30, y: 20 } });
  assert.equal(await depends(a), `Depende de ${boss}`, 'arrastrado bajo el primero');
  await pc.getByRole('button', { name: `Subir ${a}` }).click();
  const wanted = await order();
  await pc.shot('120-organigrama');
  await pc.btn('Guardar organigrama').click();
  await pc.btn('Modificar organigrama').waitFor();
  assert.deepEqual(await pc.locator('.organigrama b').allTextContents(), wanted, 'queda como se dejó');
  await olga.profile();
  await olga.row('Organigrama').click();
  await olga.locator('.organigrama b').first().waitFor();
  await olga.waitForFunction((x) => [...document.querySelectorAll('.organigrama b')].map((e) => e.textContent).join() === x, wanted.join(), { timeout: 45_000 });
  await olga.back();
  step('organigrama cambiado, y el teléfono lo recibe');

  // ---- Citar a la gerencia y a la mesa técnica
  await pc.btn('Asistencia').click();
  await pc.btn('Citar').click();
  assert.deepEqual(await pc.field('Tipo de actividad').locator('option').allTextContents(), ['Academia', 'Reunión', 'Movilización', 'Servicio', 'Otro']);
  assert.deepEqual(await pc.field('A quién cita').locator('option').allTextContents(), ['Todo el grupo', 'Gerencia', 'Mesa técnica', 'C1 · Cordada Norte']);
  await pc.field('Actividad').fill('Reunión de gerencia');
  await pc.field('Tipo de actividad').selectOption('reunion');
  await pc.field('A quién cita').selectOption({ label: 'Mesa técnica' });
  await pc.has(/Todavía nadie forma la mesa técnica/);
  assert.ok(await pc.btn('Crear citación').isDisabled());
  await pc.field('A quién cita').selectOption({ label: 'Gerencia' });
  await pc.field('Información / motivo').fill('Revisar el presupuesto');
  await pc.shot('121-citar');
  await pc.btn('Crear citación').click();
  await pc.getByRole('heading', { name: 'Reunión de gerencia' }).waitFor();
  assert.deepEqual((await pc.locator('.lista-asistencia p b').allTextContents()).map((t) => t.split(' · ')[1]).sort(), ['Laura Soto', 'Olga Díaz']);
  await olga.tab('Citaciones');
  await olga.locator('.citacion', { hasText: 'Reunión de gerencia' }).waitFor({ timeout: 45_000 });
  await raul.tab('Citaciones');
  await raul.has('Aún no hay actividades.');
  const sheet = await printed('Imprimir lista');
  for (const t of ['Lista de asistencia', 'Reunión de gerencia', 'Revisar el presupuesto', 'Gerencia', 'Olga Díaz', 'Firma']) assert.ok(sheet.includes(t), `la lista impresa trae ${t}`);
  assert.ok(!sheet.includes('Raúl Pino'));
  await pc.getByRole('group', { name: 'Asistencia de Laura Soto' }).getByRole('button', { name: 'Presente' }).click();
  await pc.btn('Cerrar lista').click();
  await pc.locator('.confirmar').getByRole('button', { name: 'Cerrar lista' }).click();
  await pc.getByText(/^Lista cerrada/).waitFor();
  await pc.btn('Asistencia').click();
  await pc.getByRole('tab', { name: 'Libro de asistencia' }).click();
  assert.deepEqual((await pc.locator('.libro thead th').allTextContents()).slice(0, 4), ['Nombre', 'Asistencia %', 'Asistencia N°', 'Total listas N°']);
  const cells = async (n) => (await pc.locator('.libro tbody tr', { hasText: n }).locator('td').allTextContents()).slice(0, 3);
  assert.deepEqual([await cells('Laura Soto'), await cells('Olga Díaz'), await cells('Raúl Pino')], [['100%', '1', '1'], ['0%', '0', '1'], ['—', '0', '0']]);
  await pc.shot('122-libro');
  assert.match(await printed('Imprimir libro'), /Laura Soto[\s\S]*100%/);
  step('gerencia citada, lista y libro impresos');

  // ---- Anexos: los agrega el mando y los ve todo el grupo
  const NAME = 'Simulacro inventado';
  await pc.btn('Movilizaciones').click();
  await pc.btn('Nueva activación').click();
  await pc.field('Nombre del incidente').fill(NAME);
  await pc.field('Lugar del incidente').fill('Quebrada inventada');
  await pc.field('Coordenadas').fill('19H 301754 6011594');
  await pc.field('Aviso al grupo').selectOption({ label: 'No avisar' });
  await pc.btn('Crear activación').click();
  await pc.getByRole('heading', { name: NAME }).waitFor();
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
  await pc.locator('.anexos input[type=file]').setInputFiles({ name: 'Ficha de búsqueda.pdf', mimeType: 'application/pdf', buffer: pdf });
  await pc.locator('.anexos li', { hasText: 'Ficha de búsqueda.pdf' }).waitFor();
  await pc.locator('.anexos input[type=file]').setInputFiles({ name: 'virus.pdf', mimeType: 'application/pdf', buffer: Buffer.from('MZ no es un pdf') });
  await pc.locator('.anexos .error').waitFor();
  const acts = await (await ask(who.olga, '/api/gestion/movilizaciones')).json();
  const aid = acts[0].anexos[0].id;
  assert.equal((await ask(who.raul, `/api/gestion/anexos/${aid}`)).status, 200, 'el grupo lo abre desde el monitoreo');
  assert.equal((await fetch(`${BASE}/api/gestion/anexos/${aid}`)).status, 401, 'fuera del grupo no');
  await pc.btn('Cambiar fase').click();
  await pc.field('Mensaje').fill('Simulacro: respondan');
  await pc.btn('Pasar a Alerta').click();
  await raul.getByRole('alertdialog').getByText(/Trae un documento/).waitFor({ timeout: 45_000 });
  await raul.shot('123-alerta-con-documento');
  await raul.btn('Disponible').click();
  await raul.tab('Movilizaciones');
  await raul.row(NAME).click();
  const d = raul.waitForEvent('download');
  await raul.locator('.anexos').getByRole('button', { name: 'Abrir archivo' }).click();
  assert.deepEqual(readFileSync(await (await d).path()), pdf, 'el documento llega igual');
  assert.equal(await raul.locator('.anexos input[type=file]').count(), 0, 'solo el mando anexa');
  await raul.shot('124-respuesta');
  step('documento anexo en la alerta');

  // ---- Actas y formularios
  await pc.getByLabel('Raúl Pino va').check();
  await pc.getByRole('button', { name: 'En la nómina 1' }).waitFor();
  await pc.field('Crear acta o formulario').selectOption({ label: 'AC-3 · Lista de chequeo del personal concurrente' });
  assert.equal(await pc.field('Lugar de concurrencia').inputValue(), 'Quebrada inventada');
  assert.equal(await pc.field('Cuerpo de Bomberos de').inputValue(), 'Pueblo Inventado', 'sale de las fichas');
  await pc.locator('.fija tbody tr', { hasText: '11111111-1' }).waitFor();
  await pc.field('Teléfono fijo').fill('73 200 0000');
  await pc.shot('125-formulario');
  // Ir a otra sección no pierde lo escrito.
  await pc.btn('Personal').click();
  await pc.locator('.oficina > nav button', { hasText: 'Movilizaciones' }).click();
  await pc.btn(NAME).click();
  await pc.locator('.formularios tr', { hasText: 'Sin guardar' }).click();
  assert.equal(await pc.field('Teléfono fijo').inputValue(), '73 200 0000');
  await pc.btn('Guardar formulario').click();
  await pc.has('Formulario guardado');
  const ac3 = await printed('Imprimir o guardar PDF');
  for (const t of ['AC-3', 'Pueblo Inventado', '73 200 0000', 'Raúl Pino', '11111111-1', 'Laura Soto']) assert.ok(ac3.includes(t), `el formulario impreso trae ${t}`);
  // Otra persona lo cambia mientras: no se pisa.
  const forms = async (w) => (await ask(w, `/api/gestion/movilizaciones/${acts[0].id}/formularios`)).json();
  const [f] = await forms(who.olga);
  assert.ok(!JSON.stringify(f.datos).includes('11111111-1'), 'lo de las fichas no se copia al formulario');
  assert.equal((await ask(who.raul, `/api/gestion/movilizaciones/${acts[0].id}/formularios`)).status, 403);
  await ask(who.olga, `/api/gestion/movilizaciones/${acts[0].id}/formularios`, { method: 'POST', body: JSON.stringify({ ...f, datos: { ...f.datos, telefono_fijo: 'de Olga' } }) });
  await pc.field('Teléfono fijo').fill('de Laura');
  await pc.btn('Guardar formulario').click();
  await pc.has(/Otra persona guardó cambios/);
  assert.equal((await forms(who.olga))[0].datos.telefono_fijo, 'de Olga');
  await pc.btn('Descartar mis cambios').click();
  await pc.waitForFunction(() => [...document.querySelectorAll('.grupo-ficha input')].some((x) => x.value === 'de Olga'));
  // Los nueve abren e imprimen.
  for (const label of (await (async () => { await pc.btn(NAME).click(); return pc.field('Crear acta o formulario').locator('option').allTextContents(); })()).slice(1)) {
    await pc.field('Crear acta o formulario').selectOption({ label });
    await pc.getByRole('heading', { name: label }).waitFor();
    const t = await printed('Imprimir o guardar PDF');
    assert.ok(t.includes(NAME), label);
    await pc.btn(NAME).click();
  }
  await pc.shot('126-formularios');
  step('actas y formularios: se llenan, se guardan, no se pisan y se imprimen');
}

async function movilizacion({ office, phone, ask, step, BASE }) {
  const admin = { code: 'Oficina', key: KEY };
  const post = async (path, body) => { const r = await ask(admin, path, { method: 'POST', body: JSON.stringify(body) }); assert.equal(r.status, 200, `${path}: ${await r.clone().text()}`); return r.json(); };
  const norte = (await post('/api/equipo/cordadas', { name: 'Cordada Norte', active: true })).id, sur = (await post('/api/equipo/cordadas', { name: 'Cordada Sur', active: true })).id;
  const add = async (name, role, cordada = null) => { const r = await post('/api/equipo/personas', { name, role, cordada, active: true }); return { id: r.person.id, code: r.person.code, key: r.key, link: `${BASE}/#codigo=${encodeURIComponent(r.person.code)}&clave=${r.key}` }; };
  const who = { laura: await add('Laura Soto', 'lider'), olga: await add('Olga Díaz', 'operaciones'), raul: await add('Raúl Pino', 'rescatista', norte), rosa: await add('Rosa Vidal', 'rescatista', sur) };
  const olga = await phone('Olga Díaz', who.olga);
  await olga.field('Nueva operación').fill('Entrenamiento inventado');
  await olga.btn('Crear operación').click();
  await olga.locator('.operacion-actual', { hasText: 'Al día' }).waitFor();
  const [pc, raul, rosa] = await Promise.all([office('Oficina'), phone('Raúl Pino', who.raul), phone('Rosa Vidal', who.rosa)]);
  await pc.login(who.laura.code, who.laura.key);
  const NAME = 'Búsqueda inventada en el cajón';

  // ---- El mapa y el grupo son dos vistas: ninguna pierde lo que tenía a medias
  await rosa.btn('Más').click();
  await rosa.row('Coordenadas').click();
  const typing = rosa.locator('.panel .hoja input').first();
  await typing.fill('19H 3017');
  await rosa.group();
  assert.ok(!(await rosa.locator('.acciones', { hasText: 'Más' }).isVisible()), 'la barra del mapa no aparece en la vista del grupo');
  await rosa.row('Ficha personal').click();
  await rosa.field('Teléfono').fill('+56 9 5555 0199');
  await rosa.shot('100-vista-grupo');
  await rosa.tab('Mapa');
  assert.ok(!(await rosa.locator('.vista-grupo').isVisible()));
  assert.ok(await typing.isVisible());
  assert.equal(await typing.inputValue(), '19H 3017', 'el mapa quedó como estaba');
  await rosa.getByRole('button', { name: /^Grupo/ }).click();
  assert.equal(await rosa.field('Teléfono').inputValue(), '+56 9 5555 0199', 'el grupo también');
  // El botón Atrás de Android vuelve dentro del grupo y después al mapa.
  const atras = () => rosa.evaluate(() => window.dispatchEvent(new Event('ranav-atras')));
  await atras();
  await rosa.getByRole('heading', { name: 'Rosa Vidal' }).waitFor();
  await atras();
  await rosa.locator('.vista-grupo').waitFor({ state: 'hidden' });
  // La grabación sigue mientras se mira el grupo.
  await raul.row('Entrenamiento inventado').click({ timeout: 45_000 });
  await raul.btn('Grabar').click();
  await raul.btn('Detener').waitFor();
  await raul.group();
  await raul.locator('.vista-grupo .grabando').waitFor();
  for (const lat of [-36.021, -36.022, -36.023]) { await raul.context().setGeolocation({ latitude: lat, longitude: -71.2, accuracy: 5 }); await raul.waitForTimeout(1100); }
  await raul.locator('.vista-grupo .grabando', { hasText: /[23]\d\d m/ }).waitFor();
  step('mapa y grupo por separado, sin perder lo que estaba abierto ni la grabación');

  // ---- El monitoreo le suena a todo el grupo, que solo da el enterado
  await pc.btn('Movilizaciones').click();
  await pc.has('Todavía no hay activaciones.');
  await pc.btn('Nueva activación').click();
  await pc.field('Nombre del incidente').fill(NAME);
  await pc.field('Lugar del incidente').fill('Cajón inventado');
  await pc.field('Coordenadas').fill('en el estero');
  await pc.btn('Crear activación').click();
  await pc.has(/No se entienden las coordenadas/);
  await pc.field('Coordenadas').fill('19H 301754 6011594');
  await pc.field('Antecedentes').fill('Dos personas sin contacto desde ayer');
  await pc.btn('Crear activación').click();
  await pc.getByRole('heading', { name: NAME }).waitFor();
  assert.equal(await pc.locator('.fases [aria-current=step] b').innerText(), 'Monitoreo');
  await olga.getByRole('alertdialog').getByText(/fase de monitoreo/).waitFor({ timeout: 45_000 });
  await olga.shot('101-aviso-monitoreo');
  await olga.btn('Enterado').click();
  for (const p of [raul, rosa]) {
    await p.getByRole('alertdialog').getByText(/fase de monitoreo/).waitFor({ timeout: 45_000 });
    assert.equal(await p.btn('Disponible').count(), 0, 'en monitoreo no se pregunta disponibilidad');
    await p.btn('Enterado').click();
  }
  await pc.getByRole('button', { name: 'Enterados 3' }).waitFor({ timeout: 45_000 });
  assert.deepEqual(await pc.field('Respuesta de Olga Díaz').locator('option').allTextContents(), ['Enterado', 'Sin respuesta'], 'fuera de la alerta no se pregunta disponibilidad');
  await olga.tab('Movilizaciones');
  await olga.row(NAME).waitFor({ timeout: 45_000 });
  await raul.tab('Movilizaciones');
  await raul.row(NAME).click();
  await raul.has('Diste el enterado');
  assert.equal(await raul.btn('No disponible').count(), 0);
  await raul.shot('101-monitoreo-rescatista');
  await raul.back();
  assert.equal(await raul.btn('Nueva activación').count(), 0);
  step('el monitoreo llega a todo el grupo, que da el enterado');

  // ---- Alerta: el aviso suena en todos y se responde ahí mismo
  await raul.tab('Mapa');
  await pc.btn('Cambiar fase').click();
  assert.equal(await pc.field('Fase').inputValue(), 'alerta');
  await pc.field('Mensaje').fill('Presentarse a las 07:00 en el cuartel');
  await pc.shot('101-cambiar-fase');
  await pc.btn('Pasar a Alerta').click();
  await raul.getByRole('alertdialog').waitFor({ timeout: 45_000 });
  await raul.has(/Presentarse a las 07:00/);
  await raul.btn('Disponible').waitFor({ timeout: 20_000 });
  await raul.shot('102-alerta');
  await raul.btn('Disponible').click();
  await raul.getByRole('alertdialog').waitFor({ state: 'detached' });
  await pc.getByRole('button', { name: 'Disponibles 1' }).waitFor({ timeout: 45_000 });
  assert.equal(await pc.field('Respuesta de Raúl Pino').inputValue(), 'disponible');
  // Rosa da el enterado, y después responde sin señal.
  await rosa.getByRole('alertdialog').getByRole('button', { name: 'Enterado', exact: true }).click({ timeout: 45_000 });
  await pc.getByRole('button', { name: 'Enterados 1' }).waitFor({ timeout: 45_000 });
  assert.equal(await pc.field('Respuesta de Rosa Vidal').inputValue(), 'enterado');
  await rosa.context().setOffline(true);
  await rosa.tab('Movilizaciones');
  await rosa.row('enterado').click();
  await rosa.has('Respondiste: enterado');
  await rosa.shot('103-puedes-ir');
  await rosa.btn('No disponible').click();
  await rosa.btn('Agregar comentario').click();
  await rosa.field('Comentario para el mando').fill('De turno hasta el lunes');
  await rosa.btn('Enviar comentario').click();
  await rosa.waitForTimeout(600);
  await rosa.reload();
  await rosa.tab('Movilizaciones');
  await rosa.row('no disponible').waitFor();
  await rosa.context().setOffline(false);
  await pc.getByRole('button', { name: 'No disponibles 1' }).waitFor({ timeout: 45_000 });
  await pc.has(/De turno hasta el lunes/);
  // Quien avisa por teléfono lo anota el mando.
  await pc.field('Respuesta de Olga Díaz').selectOption('disponible');
  await pc.getByRole('button', { name: 'Disponibles 2' }).waitFor();
  step('alerta respondida desde el aviso, sin señal y por teléfono');

  // ---- Nómina y movilización: la operación queda en el mapa
  for (const n of ['Raúl Pino', 'Rosa Vidal']) await pc.getByLabel(`${n} va`).check();
  await pc.has('Está en la nómina, pero avisó que no está disponible');
  await pc.shot('104-nomina');
  await pc.getByLabel('Rosa Vidal va').uncheck();
  await pc.getByRole('button', { name: 'En la nómina 1' }).waitFor();
  // El mando ya anotó la respuesta de Olga: su aviso solo pide confirmarlo.
  await olga.btn('Enterado').click({ timeout: 45_000 });
  // La oficina escribe un cambio mientras Olga confirma otro: se entera y no pierde lo escrito.
  await pc.btn('Cambiar fase').click();
  await pc.field('Mensaje').fill('Borrador de la oficina');
  await olga.row(NAME).click();
  await olga.btn('Cambiar fase').click();
  await olga.has(/Se creará la operación en el mapa/);
  await olga.field('Mensaje').fill('Salida a las 08:00');
  await olga.shot('105-cambiar-fase-telefono');
  await olga.btn('Pasar a Movilización').click();
  await olga.btn('Abrir en el mapa').waitFor();
  await olga.shot('106-activacion-mando');
  await pc.has(/Olga Díaz la pasó a Movilización/);
  assert.equal(await pc.field('Mensaje').inputValue(), 'Borrador de la oficina');
  assert.equal(await pc.field('Fase').inputValue(), 'operaciones');
  // El computador ahora también recibe las alertas: confirmar no toca el borrador.
  await pc.locator('.alerta').getByRole('button', { name: 'Enterado', exact: true }).click({ timeout: 45_000 });
  await pc.locator('.alerta-fondo').waitFor({ state: 'hidden' });
  assert.equal(await pc.field('Mensaje').inputValue(), 'Borrador de la oficina');
  await pc.btn('Cancelar').click();
  await raul.btn('Enterado').click({ timeout: 45_000 });
  // En movilización la lista es de enterados: Olga, que la cambió, y Raúl.
  await pc.locator('li', { hasText: 'Raúl Pino' }).locator('select.visto').waitFor({ timeout: 45_000 });
  assert.deepEqual(await pc.field('Respuesta de Raúl Pino').locator('option').allTextContents(), ['Enterado', 'Sin respuesta']);
  await pc.has(/no disponible en la alerta/);
  await raul.tab('Movilizaciones');
  await raul.row('estás en la nómina').click();
  await raul.has('Estás en la nómina.');
  await raul.shot('107-activacion');
  assert.equal(await raul.btn('Cambiar fase').count(), 0);
  assert.equal(await raul.getByText('De turno hasta el lunes').count(), 0, 'las respuestas de otros son del mando');
  await raul.btn('Abrir en el mapa').click();
  await raul.locator('.vista-grupo').waitFor({ state: 'hidden' });
  await raul.locator('.operacion-actual', { hasText: NAME }).waitFor();
  await raul.waitForTimeout(900);
  await raul.shot('108-en-el-mapa');
  await raul.btn('Detener').waitFor();
  step('nómina armada y operación abierta en el mapa');

  // ---- Hasta el cierre
  for (const [n, level] of [['Operaciones', ''], ['Desmovilización', ''], ['Post misión', ''], ['Cerrada', '']]) {
    await pc.btn('Cambiar fase').click({ timeout: 45_000 });
    await pc.field('Fase').selectOption({ label: n });
    await pc.field('Aviso').selectOption(level);
    await pc.btn(n === 'Cerrada' ? 'Cerrar activación' : `Pasar a ${n}`).click();
    await pc.locator('.fases [aria-current=step]', { hasText: n }).waitFor();
  }
  await pc.shot('109-cerrada');
  await raul.tab('Movilizaciones');
  await raul.getByRole('heading', { name: 'Anteriores' }).waitFor({ timeout: 45_000 });
  await raul.shot('110-movilizaciones');
  await raul.row(NAME).click();
  await raul.has('La activación terminó.');
  assert.equal(await raul.btn('No disponible').count(), 0);
  step('recorre las fases hasta el cierre');
}

/** El ingreso: cuenta de administración, invitado, y a dónde llega cada quien. */
async function ingreso({ open, ask, step, BASE }) {
  const CLAVE = 'Quillay-de-prueba-77', OTRA = 'Peumo-de-prueba-88';
  const pantalla = { viewport: { width: 1280, height: 800 } };
  const pedidos = [];
  /** La app del computador: el sistema entrega la clave del servidor cuando se le pide. */
  const ventana = async (name) => {
    const p = await open(name, pantalla);
    p.setDefaultTimeout(40_000); // tres mapas a la vez, dibujados sin tarjeta gráfica
    await p.exposeFunction('pideClave', () => { pedidos.push(name); });
    await p.addInitScript((k) => { window.ranavEscritorio = 'linux'; window.ipc = { postMessage(m) { if (m === 'clave') { window.pideClave(); setTimeout(() => dispatchEvent(new CustomEvent('ranav-clave', { detail: k })), 50); } } }; }, KEY);
    return p;
  };
  const claves = (p) => p.locator('.ingreso input[type=password]');
  const pc = await ventana('Computador');
  await pc.goto(BASE);
  await pc.getByRole('heading', { name: 'Crear la cuenta de administrador' }).waitFor();
  assert.equal(await pc.locator('.vista-oficina').count(), 0);
  await pc.field('Tu nombre').fill('Ana Soto');
  await claves(pc).nth(0).fill(CLAVE); await claves(pc).nth(1).fill(`${CLAVE}x`);
  await pc.btn('Crear cuenta e ingresar').click();
  await pc.has('Las dos contraseñas no son iguales');
  assert.deepEqual(pedidos, [], 'no molesta al sistema por algo mal escrito');
  await claves(pc).nth(1).fill(CLAVE);
  await pc.shot('130-crear-cuenta');
  await pc.btn('Crear cuenta e ingresar').click();
  await pc.getByRole('heading', { name: 'Operaciones' }).waitFor({ timeout: 40_000 });
  const entrar = async (name, key) => (await fetch(`${BASE}/api/entrar`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, key, token: true }) })).status;
  assert.equal(await entrar('Cualquiera', KEY), 401, 'la clave del servidor ya no abre sesiones');
  await pc.getByLabel('Nueva operación').fill('Op Reservada');
  await pc.btn('Crear operación').click();
  await pc.locator('.operacion-actual', { hasText: 'Op Reservada' }).waitFor();
  step('cuenta de administración creada en el computador');

  // ---- Las personas del grupo
  const admin = { code: 'admin', key: CLAVE };
  const post = async (path, body) => { const r = await ask(admin, path, { method: 'POST', body: JSON.stringify(body) }); assert.equal(r.status, 200, `${path}: ${await r.clone().text()}`); return r.json(); };
  const org = await (await ask(admin, '/api/gestion/cargos')).json();
  const cargoSalud = org.cargos.find((c) => /salud/i.test(c.nombre));
  const norte = (await post('/api/equipo/cordadas', { name: 'Cordada Norte', active: true })).id;
  const add = async (name, role) => { const r = await post('/api/equipo/personas', { name, role, cordada: role === 'rescatista' ? norte : null, active: true }); return { id: r.person.id, code: r.person.code, key: r.key, link: `${BASE}/#codigo=${encodeURIComponent(r.person.code)}&clave=${r.key}` }; };
  const laura = await add('Laura Soto', 'lider'), sara = await add('Sara Luna', 'rescatista'), raul = await add('Raúl Pino', 'rescatista');
  assert.ok((await ask(admin, `/api/gestion/personas/${sara.id}/cargos`, { method: 'POST', body: JSON.stringify([{ cargo: cargoSalud.id, suplente: false }]) })).ok);

  // ---- Administración: las dos vistas, y también las fichas médicas
  await pc.getByRole('button', { name: /^Gestión/ }).click();
  await pc.getByRole('heading', { name: /^Personal/ }).waitFor();
  await pc.getByRole('cell', { name: 'Raúl Pino' }).click();
  await pc.getByRole('tab', { name: 'Ficha médica' }).click();
  await pc.field('Alergias').fill('Alergia-del-admin');
  await pc.btn('Guardar ficha médica').click();
  await pc.has(/Última modificación: .*Admin Ana Soto/);
  await pc.btn('Personal').click();
  await pc.btn('Agregar persona').click();
  await pc.field('Nombre').fill('Borrador a medias');
  await pc.btn('Mapa').click();
  await pc.locator('.operacion-actual', { hasText: 'Op Reservada' }).waitFor();
  assert.equal(await pc.locator('.vista-oficina').isVisible(), false);
  await pc.shot('131-mapa');
  await pc.getByRole('button', { name: /^Gestión/ }).click();
  assert.equal(await pc.field('Nombre').inputValue(), 'Borrador a medias', 'cambiar de vista no borra lo escrito');
  await pc.shot('132-gestion');
  step('mapa y gestión en la misma ventana, sin perder lo escrito');

  // ---- Líder, salud y rescatista en la ventana del computador
  const otra = await ventana('Otra ventana');
  const entra = async (w) => { await otra.goto(w.link); await otra.btn('Ingresar').click(); await otra.locator('.ingreso').waitFor({ state: 'hidden' }); };
  const sale = async () => { await otra.locator('.vista-oficina').getByRole('button', { name: 'Cerrar sesión' }).click(); await otra.getByRole('heading', { name: 'Administrador' }).waitFor(); };
  await otra.goto(BASE);
  // El computador parte por administración, y desde ahí se llega al ingreso con código.
  await otra.getByRole('heading', { name: 'Administrador' }).waitFor();
  assert.equal(await otra.getByLabel('Tu código o nombre').count(), 0);
  await otra.shot('136-ingreso-computador');
  await otra.btn('Ingresar con mi código').click();
  await otra.getByRole('heading', { name: 'Ingresar' }).waitFor();
  await entra(laura);
  await otra.getByRole('button', { name: /^Gestión/ }).click();
  for (const n of ['Personal', 'Cargos', 'Asistencia', 'Movilizaciones', 'Inventario']) await otra.locator('.oficina > nav').getByRole('button', { name: n }).waitFor();
  await sale();
  await entra(sara);
  if (!(await otra.locator('.vista-oficina').isVisible())) await otra.getByRole('button', { name: /^Gestión/ }).click();
  await otra.getByRole('heading', { name: /^Fichas médicas/ }).waitFor();
  assert.deepEqual((await otra.locator('.oficina > nav > button').allTextContents()).map((x) => x.trim()), ['Mapa', 'Fichas médicas']);
  await otra.getByRole('cell', { name: 'Raúl Pino' }).click();
  assert.equal(await otra.getByRole('tab').count(), 1);
  assert.equal(await otra.field('Alergias').inputValue(), 'Alergia-del-admin');
  await otra.shot('133-salud');
  for (const [path, want] of [[`/api/gestion/personas/${raul.id}/salud`, 200], [`/api/gestion/personas/${raul.id}/ficha`, 403], [`/api/gestion/personas/${raul.id}/documentos`, 403], ['/api/gestion/auditoria', 403]]) {
    const st = (await ask(sara, path)).status;
    assert.ok(want === 200 ? st === 200 : st >= 400, `salud en ${path}: ${st}`);
  }
  await sale();
  await entra(raul);
  await otra.goto(`${BASE}/#gestion`); await otra.reload();
  await otra.locator('.superior').waitFor();
  await otra.waitForTimeout(1500);
  assert.equal(await otra.getByRole('button', { name: /^(Gestión|Grupo)/ }).count(), 0, 'sin acceso no hay botón');
  assert.equal(await otra.locator('.vista-oficina').count(), 0, 'ni conociendo la dirección');
  assert.ok((await ask(raul, `/api/gestion/personas/${laura.id}/ficha`)).status >= 400);
  step('el mando entra a Gestión, salud solo a las fichas médicas y el resto al mapa');

  // ---- Invitado en un teléfono que ya tenía datos del grupo
  const tel = await open('Teléfono', { ...devices['Pixel 7'], deviceScaleFactor: process.env.CAPTURAS ? 2 : 1 });
  await tel.goto(laura.link);
  await tel.shot('134-ingreso-telefono');
  await tel.btn('Ingresar').click();
  await tel.getByText('Op Reservada').first().waitFor();
  await tel.locator('.cinta, .cuerpo, .hoja:visible').getByText('Op Reservada').first().click();
  await tel.locator('.operacion-actual', { hasText: 'Op Reservada' }).waitFor();
  await tel.locator('.enlace', { hasText: 'Al día' }).first().waitFor();
  await tel.locator('.operacion-actual ~ * .enlace, .barra .enlace').first().click();
  await tel.btn('Cerrar sesión').click();
  await tel.getByRole('heading', { name: 'Ingresar' }).waitFor();
  assert.doesNotMatch(await tel.locator('body').innerText(), /Op Reservada/, 'sin ingresar no se ve la operación del grupo');
  await tel.btn('Entrar como invitado').click();
  await tel.getByRole('heading', { name: 'Operaciones' }).waitFor();
  assert.equal(await tel.getByText('Op Reservada').count(), 0, 'como invitado tampoco');
  await tel.locator('.hoja:visible').getByRole('button', { name: 'Cerrar', exact: true }).click();
  await tel.btn('Marcar').click();
  await tel.has('Primero crea o elige una operación'); // no en la del grupo, que no está viendo
  await tel.getByLabel('Nueva operación').fill('Op Invitado');
  await tel.btn('Crear operación').click();
  await tel.locator('.operacion-actual', { hasText: 'Op Invitado' }).waitFor();
  await tel.locator('.barra').getByText('Invitado').first().waitFor();
  await tel.shot('135-invitado');
  await tel.btn('Más').click();
  await tel.row('Exportar e importar').click();
  const [d] = await Promise.all([tel.waitForEvent('download'), tel.getByRole('button', { name: /^(Guardar archivo|Compartir operación)$/ }).first().click()]);
  const archivo = await d.path();
  assert.match(d.suggestedFilename(), /^op-invitado.*\.ranav$/);
  await tel.context().setOffline(true); await tel.reload();
  await tel.locator('.operacion-actual', { hasText: 'Op Invitado' }).waitFor();
  assert.equal(await tel.locator('.ingreso').count(), 0, 'el invitado vuelve a abrir sin señal');
  await tel.context().setOffline(false);
  // El archivo del invitado se junta en el computador.
  await pc.btn('Mapa').click();
  await pc.btn('Más').click();
  await pc.row('Exportar e importar').click();
  const elige = pc.waitForEvent('filechooser');
  await pc.btn('Elegir archivos').click();
  await (await elige).setFiles({ name: d.suggestedFilename(), mimeType: 'application/vnd.ranav+zip', buffer: readFileSync(archivo) });
  await pc.has('Juntar operación');
  await pc.btn('Juntar').click();
  await pc.has('Operación junta');
  await pc.btn('Ver en el mapa').click();
  await pc.locator('.operacion-actual', { hasText: 'Op Invitado' }).waitFor();
  // Al ingresar vuelve lo del grupo y lo hecho como invitado se envía.
  await tel.locator('.barra .enlace').first().click();
  await tel.login(laura.code, laura.key);
  await tel.locator('.enlace', { hasText: 'Al día' }).first().waitFor();
  await tel.btn('Más').click();
  await tel.locator('.fila', { hasText: /^Operaciones/ }).first().click();
  await tel.getByText('Op Reservada').first().waitFor();
  step('invitado: no ve al grupo, exporta, trabaja sin señal y al ingresar se junta todo');

  // ---- Quien recibe un archivo sin haber ingresado lo junta y lo ve, como invitado
  const ajeno = await open('Ajeno', { ...devices['Pixel 7'], deviceScaleFactor: 1 });
  await ajeno.goto(BASE);
  const abre = ajeno.waitForEvent('filechooser');
  await ajeno.btn('Abrir archivo de acceso').click();
  await (await abre).setFiles({ name: d.suggestedFilename(), mimeType: 'application/vnd.ranav+zip', buffer: readFileSync(archivo) });
  await ajeno.btn('Juntar').click();
  await ajeno.btn('Ver en el mapa').click();
  await ajeno.locator('.operacion-actual', { hasText: 'Op Invitado' }).waitFor();
  assert.equal(await ajeno.locator('.ingreso').count(), 0);
  await ajeno.context().close();

  // ---- Contraseña olvidada: solo desde el computador del servidor
  const antes = pedidos.length;
  const nueva = await ventana('Tercera');
  await nueva.goto(BASE);
  await nueva.getByRole('heading', { name: 'Administrador' }).waitFor();
  await claves(nueva).first().fill('no-es-la-contraseña');
  await nueva.btn('Ingresar').click();
  await nueva.locator('.ingreso .error').waitFor();
  await nueva.btn('Olvidé la contraseña').click();
  await nueva.field('Tu nombre').fill('Ana Soto');
  await claves(nueva).nth(0).fill(OTRA); await claves(nueva).nth(1).fill(OTRA);
  await nueva.btn('Cambiar e ingresar').click();
  await nueva.locator('.ingreso').waitFor({ state: 'hidden' });
  assert.equal(pedidos.length, antes + 1, 'pide permiso al sistema una vez');
  await pc.getByRole('heading', { name: 'Administrador' }).waitFor({ timeout: 45_000 });
  await claves(pc).first().fill(OTRA);
  await pc.btn('Ingresar').click();
  await pc.locator('.ingreso').waitFor({ state: 'hidden' });
  await pc.locator('.operacion-actual', { hasText: 'Op Invitado' }).waitFor(); // sigue donde estaba
  // En el teléfono y la web parte el ingreso normal; el de administración está abajo.
  const web = await open('Web', { ...devices['Pixel 7'], deviceScaleFactor: process.env.CAPTURAS ? 2 : 1 });
  await web.goto(BASE);
  await web.getByRole('heading', { name: 'Ingresar' }).waitFor();
  await web.btn('Acceso de administrador').click();
  await web.getByRole('heading', { name: 'Administrador' }).waitFor();
  await web.shot('137-admin-telefono');
  await claves(web).first().fill(OTRA);
  await web.btn('Ingresar').click();
  await web.getByText('Op Reservada').first().waitFor();
  await web.locator('.ingreso').waitFor({ state: 'hidden' });
  step('contraseña cambiada desde el computador; las otras sesiones se cierran y los datos siguen');
}

const scenes = { ingreso: [8092, ingreso], personas: [8095, personas], material: [8096, material], movilizacion: [8094, movilizacion], parches: [8093, parches] };
const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(scenes);
browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
const ok = await Promise.all(wanted.map((n) => scene(n, ...scenes[n])));
await browser.close();
process.exit(ok.every(Boolean) ? 0 : 1);
