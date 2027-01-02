// Jornada de terreno en teléfonos emulados, con y sin señal. Los escenarios son
// independientes y corren a la vez.
// Uso: npm run build && cargo build && npm run test:e2e [-- nombre-de-escenario]
// CHROMIUM=/ruta/al/navegador si no se usa el de Playwright. CAPTURAS=carpeta guarda imágenes.
// El escenario «sitio» prueba docs/ (npm run build:pages) y pide mapas reales por internet; usa HTTPS_PROXY si existe.
// VIDEO=carpeta graba cada teléfono. EVIDENCIA=carpeta guarda lo que exporta la app para revisarlo con tools/verificar.py.
import { revisarTarjeta } from './tarjeta.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, devices } from 'playwright-core';

const root = new URL('../../', import.meta.url).pathname;
const PORT = 8099;
const BASE = `http://localhost:${PORT}`;
const KEY = 'clave-de-prueba-123';
const HOME = { latitude: -36.02, longitude: -71.2, accuracy: 6 };
const data = mkdtempSync(join(tmpdir(), 'ranav-e2e-'));
const bin = process.env.RANAV_BIN ?? ['release', 'debug'].map((p) => `${root}target/${p}/ranav-server`).find(existsSync);
let browser;
let picture;

const profile = (name, options) => ({ ...devices['Pixel 7'], deviceScaleFactor: process.env.CAPTURAS ? 2 : 1, locale: 'es-CL', geolocation: HOME, permissions: ['geolocation', 'clipboard-read', 'clipboard-write', 'accelerometer', 'gyroscope', 'magnetometer'], acceptDownloads: true, recordVideo: process.env.VIDEO && { dir: join(process.env.VIDEO, name), size: { width: 412, height: 838 } }, ...options });

async function phone(name, log, options = {}, local = false) {
  const p = await page(await browser.newContext(profile(name, options)), name, log);
  await p.goto(BASE);
  if (local) await p.btn('Entrar como invitado').click();
  else await p.enter();
  await p.getByRole('heading', { name: 'Operaciones' }).waitFor();
  return p;
}
async function page(ctx, name, log) {
  ctx.setDefaultTimeout(12_000);
  await ctx.addInitScript(() => { window.__gps = []; navigator.geolocation?.watchPosition((x) => window.__gps.push([x.coords.latitude, x.coords.longitude])); });
  const p = await ctx.newPage();
  log.pages.push(p);
  p.on('pageerror', (e) => { if (e.message !== log.expected) log.problems.push(e.message); });
  p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) log.problems.push(m.text()); });
  p.shot = async (n) => { if (process.env.CAPTURAS) await p.screenshot({ path: join(process.env.CAPTURAS, `${n}.png`) }); };
  p.btn = (n) => p.getByRole('button', { name: n, exact: true }).first();
  p.box = (n) => p.getByRole('textbox', { name: n });
  p.type_ = async (n, v) => { await p.box(n).fill(v); await p.box(n).press('Tab'); };
  p.more = async (item) => { await p.btn('Más').click(); await p.locator('.fila', { hasText: item }).first().click(); };
  p.shut = () => p.locator('.hoja').getByRole('button', { name: 'Cerrar', exact: true }).click();
  p.idle = () => p.waitForFunction(() => document.querySelector('.enlace.al_dia')?.textContent === 'Al día', null, { timeout: 20_000 });
  p.taps = async (pts) => { for (const [x, y] of pts) { await p.touchscreen.tap(x, y); await p.waitForTimeout(350); } };
  p.fact = (n) => p.locator('.datos div', { hasText: n }).first().locator('dd').textContent();
  p.file = async (button, path) => { const w = p.waitForEvent('filechooser'); await p.btn(button).click(); await (await w).setFiles(path); };
  // Desde la hoja «Mapas sin señal»: elige la zona sobre el mapa y espera a que quede completa.
  p.saveZone = async (name, satellite = false) => {
    await p.btn('Elegir zona en el mapa').click();
    await p.type_('Nombre', name);
    const sat = p.getByRole('switch', { name: 'Incluir imagen satelital' });
    if ((await sat.getAttribute('aria-checked') === 'true') !== satellite) await sat.click();
    await p.btn('Guardar zona').click();
    await p.getByText(`«${name}» quedó guardada en el teléfono`).waitFor({ timeout: 60_000 });
  };
  // Descarga la operación en todos los formatos. Devuelve el contenido de cada archivo.
  p.exports = async (folder, expected) => {
    const out = {};
    for (const f of ['GPX', 'KMZ', 'GeoJSON', 'CSV', 'KML']) {
      const w = p.waitForEvent('download');
      await p.btn(`Descargar ${f}`).click();
      const file = await w;
      out[f] = { name: file.suggestedFilename(), bytes: readFileSync(await file.path()) };
      if (!process.env.EVIDENCIA) continue;
      const dir = join(process.env.EVIDENCIA, folder);
      mkdirSync(dir, { recursive: true });
      copyFileSync(await file.path(), join(dir, `datos.${f.toLowerCase()}`));
      writeFileSync(join(dir, 'esperado.json'), JSON.stringify(expected));
    }
    return out;
  };
  // Un segundo receptor, ajeno a la app, anota lo que el navegador entrega de verdad.
  // Una posición no cuenta como simulada hasta que ese receptor la confirma.
  p.walk = async (latitude, longitude, ms = 1000) => {
    const n = await p.evaluate(() => window.__gps.length);
    await ctx.setGeolocation({ ...HOME, latitude, longitude });
    await p.waitForFunction((k) => window.__gps.length > k, n);
    await p.waitForTimeout(ms); // un GPS real entrega una lectura por segundo
  };
  p.enter = async () => {
    await p.getByLabel('Tu código o nombre').fill(name);
    await p.getByLabel('Tu clave').fill(KEY);
    await p.btn('Ingresar').click();
  };
  return p;
}
async function operate(p, op) {
  await p.getByLabel('Nueva operación').fill(op);
  await p.btn('Crear operación').click();
  await p.locator('.barra').getByText(op).waitFor();
  await p.getByText('± 6 m').waitFor();
  await p.btn('Seguir mi posición').click();
  await p.waitForTimeout(1500);
}

// Se comporta como GitHub Pages: sirve docs/ bajo /RAnav/ y nada más.
async function pages() {
  const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', png: 'image/png', wasm: 'application/wasm', woff2: 'font/woff2', webmanifest: 'application/manifest+json', apk: 'application/vnd.android.package-archive' };
  const missing = [];
  const site = createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    const file = path.startsWith('/RAnav/') && join(root, 'docs', path.slice(7) || 'index.html');
    if (!file || !existsSync(file)) { missing.push(path); res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': types[file.split('.').pop()] ?? 'application/octet-stream', 'cache-control': 'max-age=600' }).end(readFileSync(file));
  });
  await new Promise((ok) => site.listen(0, '127.0.0.1', ok));
  return { url: `http://localhost:${site.address().port}/RAnav/`, missing, close: () => { site.closeAllConnections(); site.close(); } };
}

// Tiempo inventado para probar la interfaz con valores conocidos; clima-real.mjs prueba el servicio verdadero.
// Las horas se cuentan desde la hora en punto en curso. Viento del suroeste en todas partes; lluvia al este de 71,25° O, y al sur de 36,05° S la mitad.
// Cada modelo da otra cantidad: la del medio, que debe mostrar la app, es 6,4.
const MODEL_MM = { ecmwf_ifs: 6.4, gfs_global: 4, icon_global: 8, gem_global: 0, ukmo_global_deterministic_10km: 7 };
const HOUR = 3600_000;
function fakeWeather(url, start) {
  const q = new URL(url).searchParams;
  const names = q.get('hourly').split(',');
  const models = q.get('models')?.split(',');
  const lats = q.get('latitude').split(','), lons = q.get('longitude').split(',').map(Number);
  const total = Number(q.get('forecast_hours')) + Number(q.get('past_hours'));
  const calm = { temperature_2m: 8.2, apparent_temperature: 3.4, relative_humidity_2m: 71, precipitation_probability: 5, snowfall: 0, weather_code: 3, cloud_cover: 90, visibility: 24000, wind_direction_10m: 225, wind_gusts_10m: 45, freezing_level_height: 3200, pressure_msl: 1012, is_day: 1, precipitation: 0, wind_speed_10m: 30 };
  const special = { '-2': { pressure_msl: 1016 }, 3: { weather_code: 95, precipitation: 6.4, wind_gusts_10m: 62 }, 5: { snowfall: 1.2, freezing_level_height: 1100, visibility: 400, temperature_2m: -1 } };
  const all = lats.map((_, k) => {
    const hourly = { time: [] };
    for (const n of models ? [] : names) hourly[n] = [];
    for (let i = 0; i < total; i++) {
      const h = i - Number(q.get('past_hours'));
      hourly.time.push((start + h * HOUR) / 1000);
      const v = lats.length === 1 ? { ...calm, ...special[h] } : { ...calm, precipitation: lons[k] < -71.25 ? 0 : Number(lats[k]) < -36.05 ? 3.2 : 6.4 };
      for (const n of names) if (!models) hourly[n].push(v[n]);
      for (const m of models ?? []) (hourly[`precipitation_${m}`] ??= []).push((v.precipitation / 6.4) * MODEL_MM[m]);
    }
    return { latitude: Number(lats[k]), longitude: lons[k], elevation: Number(q.get('elevation')), hourly };
  });
  return all.length === 1 ? all[0] : all;
}

const scenarios = {
  async clima(log) {
    const ctx = await browser.newContext(profile('Rosa', { reducedMotion: 'no-preference' }));
    // Anota cada trazo de las partículas: la dirección dibujada se compara con la pedida.
    await ctx.addInitScript(() => {
      window.__trazos = [];
      const { moveTo, lineTo } = CanvasRenderingContext2D.prototype;
      let from;
      CanvasRenderingContext2D.prototype.moveTo = function (x, y) { from = [x, y]; moveTo.call(this, x, y); };
      CanvasRenderingContext2D.prototype.lineTo = function (x, y) { if (this.canvas.className === 'aire' && window.__trazos.length < 5000) window.__trazos.push([x - from[0], y - from[1]]); lineTo.call(this, x, y); };
    });
    const start = Math.floor(Date.now() / HOUR) * HOUR;
    const asked = [];
    let quota = false;
    let online = true;
    await ctx.route('https://api.open-meteo.com/**', (r) => {
      if (!online) return r.abort('internetdisconnected');
      asked.push(r.request().url());
      return quota ? r.fulfill({ status: 429, json: { error: true, reason: 'Daily API request limit exceeded.' }, headers: { 'access-control-allow-origin': '*' } })
        : r.fulfill({ json: fakeWeather(r.request().url(), start), headers: { 'access-control-allow-origin': '*' } });
    });
    const p = await page(ctx, 'Rosa', log);
    await p.goto(BASE);
    await p.enter();
    await operate(p, 'Op Clima');
    await p.waitForTimeout(1500);
    await p.btn('Clima').click();
    await p.locator('.ahora').waitFor();
    const at = (h) => new Date(start + h * HOUR);
    const hhmm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const since = (h) => `Desde ${at(h).toDateString() === new Date().toDateString() ? 'las' : 'mañana a las'} ${hhmm(at(h))}`;
    assert.equal(await p.locator('.ahora').textContent(), '8°Nublado · sensación 3°30km/h del SO · ráfagas 45');
    assert.deepEqual(await p.locator('.avisos li').allTextContents(), [
      `${since(3)}: tormenta eléctrica. Evita filos, cumbres y árboles aislados`,
      `${since(3)}: ráfagas de hasta 62 km/h a las ${hhmm(at(3))}`,
      `${since(5)}: nieve, hasta 1,2 cm por hora a las ${hhmm(at(5))}`,
      `${since(3)}: lluvia de hasta 6,4 mm por hora a las ${hhmm(at(3))}`,
      `${since(5)}: visibilidad reducida a 400 m a las ${hhmm(at(5))}`,
      `${since(5)}: bajo 0 °C a tu altura. Isoterma en 1.100 m a las ${hhmm(at(5))}`,
    ]);
    assert.equal(await p.fact('Presión a nivel del mar'), '1.012 hPa · baja 4,0 en 3 h');
    assert.match(await p.fact('Isoterma 0 °C'), /^3\.200 m \(sobre este lugar\)$/);
    assert.match(await p.fact('Se pone el sol'), /^\d\d:\d\d$/);
    // Sale la posición redondeada, nunca la exacta.
    assert.equal(asked.length, 2); // el lugar y la comparación de modelos
    for (const a of asked) assert.deepEqual([new URL(a).searchParams.get('latitude'), new URL(a).searchParams.get('longitude')], ['-36.02', '-71.20']);
    const ele = Number(asked.map((a) => new URL(a).searchParams.get('elevation')).find(Boolean));
    assert.ok(ele > 1100, `altura del relieve: ${ele}`);
    // Una sola hora con lluvia: cada modelo suma lo suyo y se destaca el del medio.
    assert.equal(await p.locator('.total').textContent(), '6,4 mm entre 0,0 y 8,0 según el modelo');
    assert.deepEqual([await p.fact('ECMWF (Europa)'), await p.fact('GEM (Canadá)'), await p.fact('ICON (Alemania)')], ['6,4 mm', '0,0 mm', '8,0 mm']);
    await p.shot('27-clima');
    await p.locator('.dias').scrollIntoViewIfNeeded();
    await p.getByRole('tab').nth(1).click();
    assert.equal(await p.locator('.horas tbody tr').count(), 24);
    await p.getByRole('tab').first().click();
    await p.locator('.horas').scrollIntoViewIfNeeded();
    await p.shot('28-clima-horas');

    // Mapa: colores donde hay lluvia y partículas hacia donde sopla.
    await p.locator('.hoja .cuerpo').evaluate((e) => { e.scrollTop = 0; });
    await p.btn('Mapa del tiempo').click();
    await p.locator('.leyenda').waitFor();
    await p.waitForTimeout(1500);
    // La mira está entre dos filas de la cuadrícula: se interpola a mano desde los puntos pedidos.
    const points = (url) => { const q = new URL(url).searchParams; const lon = q.get('longitude').split(','); return q.get('latitude').split(',').map((a, i) => `${a},${lon[i]}`); };
    const rows = [...new Set(points(asked[2]).map((c) => Number(c.split(',')[0])))].sort((a, b) => a - b);
    const north = rows.find((c) => c > HOME.latitude), south = rows.findLast((c) => c <= HOME.latitude);
    assert.ok(Math.abs(north + 36) < 1e-6 && Math.abs(south + 36.1) < 1e-6, `puntos cada 0,1°: ${south} ${north}`);
    const part = 0.5 + (0.5 * (HOME.latitude - south)) / (north - south);
    const es = (v) => (v < 10 ? v.toFixed(1).replace('.', ',') : v.toFixed(0));
    const rain = `Bajo la mira: ${es(6.4 * part)} mm/h (0,0 a ${es(8 * part)}) · 4 de 5 modelos`;
    await p.locator('.tiempo').getByText(rain, { exact: true }).waitFor();
    assert.equal(await p.locator('.dia24').textContent(), `Próximas 24 h: ${es(24 * 6.4 * part)} mm (0,0 a ${es(24 * 8 * part)})`);
    // El panel no tapa la mira, que está en el centro del mapa.
    const [bar, mapBox] = [await p.locator('.tiempo').boundingBox(), await p.locator('.maplibregl-canvas').boundingBox()];
    assert.ok(bar.y > mapBox.y + mapBox.height / 2 + 30, `panel desde ${bar.y}`);
    // El gráfico elige la hora.
    const box = await p.locator('.lluvias svg').boundingBox();
    await p.mouse.click(box.x + (box.width * 27.5) / 51, box.y + 20);
    assert.equal(await p.getByLabel('Hora', { exact: true }).inputValue(), '27');
    await p.mouse.click(box.x + (box.width * 3.5) / 51, box.y + 20);
    const pixels = async () => {
      const png = (await p.screenshot({ scale: 'css' })).toString('base64');
      return p.evaluate(async (b64) => {
        const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
        const c = new OffscreenCanvas(img.width, img.height).getContext('2d');
        c.drawImage(img, 0, 0);
        return [0.2, 0.8].map((x) => [...c.getImageData(Math.round(img.width * x), Math.round(img.height * 0.34), 1, 1).data.slice(0, 3)]);
      }, png);
    };
    const [west, east] = await pixels();
    // 6,4 mm/h es naranjo (#ff9a2e): al este domina el rojo sobre el azul; al oeste no hay color encima.
    assert.ok(east[0] - east[2] > 90, `este ${east}`);
    assert.ok(west[0] - west[2] < 60, `oeste ${west}`);
    await p.shot('29-mapa-lluvia');
    await p.locator('.tiempo').getByRole('button', { name: 'Viento' }).click();
    await p.locator('.tiempo').getByText('Bajo la mira: 30 km/h del SO, ráfagas 45').waitFor();
    await p.waitForFunction(() => window.__trazos.length > 2000);
    const [dx, dy] = await p.evaluate(() => window.__trazos.reduce(([a, b], [x, y]) => [a + x / window.__trazos.length, b + y / window.__trazos.length], [0, 0]));
    assert.ok(dx > 0 && dy < 0 && Math.abs(dx + dy) < 0.05 * dx, `las partículas van hacia el noreste: ${dx}, ${dy}`);
    await p.waitForTimeout(1200);
    await p.shot('30-mapa-viento');
    const grids = asked.slice(2);
    assert.equal(grids.length, 2); // una por capa
    for (const g of grids) assert.ok(points(g).length <= 300, String(points(g).length));
    const label = () => p.locator('.tiempo p b').first().textContent();
    const first = await label();
    await p.btn('Reproducir').click();
    await p.waitForFunction((t) => document.querySelector('.tiempo p b').textContent !== t, first);
    await p.btn('Pausar').click();
    assert.equal(asked.length, 4, 'reproducir no vuelve a consultar');
    // Al correr el mapa pide solo los puntos que faltan.
    await p.mouse.move(300, 300);
    await p.mouse.down();
    await p.mouse.move(180, 300, { steps: 6 });
    await p.waitForTimeout(250);
    await p.mouse.up();
    await p.waitForTimeout(2500);
    // Si el arrastre se detiene a medio camino puede consultar dos veces, pero nunca el mismo punto.
    const more = asked.slice(4).flatMap(points);
    const repeated = more.filter((c, i) => points(asked[3]).includes(c) || more.indexOf(c) !== i);
    assert.ok(more.length > 0 && more.length < points(asked[3]).length / 2 && repeated.length === 0, `${asked.length - 4} consultas, ${more.length} puntos nuevos, ${repeated.length} repetidos`);

    // Nubes: el índice de la NASA anuncia imágenes que aún no entrega. Se muestra la última que sí llega.
    const newest = Math.floor(Date.now() / 600_000) * 600_000;
    const cors = { 'access-control-allow-origin': '*' };
    const second = (t) => new Date(t).toISOString().replace('.000', '');
    const drawn = new Set();
    await ctx.route('https://gibs.earthdata.nasa.gov/**', (r) => {
      const url = r.request().url();
      if (url.endsWith('.xml')) return r.fulfill({ body: `<Domains><Domain>${second(newest - 12 * HOUR)}/${second(newest)}/PT10M</Domain></Domains>`, contentType: 'text/xml', headers: cors });
      const t = Date.parse(url.split('/').at(-5));
      if (t > newest - 20 * 60_000) return r.fulfill({ status: 404, headers: cors });
      drawn.add(t);
      return r.fulfill({ path: picture, headers: cors });
    });
    await p.locator('.tiempo').getByRole('button', { name: 'Nubes' }).click();
    const d = new Date(newest - 20 * 60_000);
    await p.locator('.tiempo p b', { hasText: hhmm(d) }).waitFor();
    await p.waitForTimeout(1000);
    assert.deepEqual([...drawn].map(second), [second(newest - 20 * 60_000)], 'solo baja la última imagen disponible');
    await p.btn('Cerrar mapa del tiempo').click();
    await p.btn('Marcar').waitFor();

    // Cuota agotada: lo dice y conserva lo guardado.
    quota = true;
    await p.btn('Clima').click();
    await p.btn('Actualizar pronóstico').click();
    await p.getByText(/límite gratuito.*Se muestra el pronóstico guardado/).waitFor();
    assert.match(await p.locator('.ahora').textContent(), /^8°Nublado/);

    // Sin señal, tras cerrar la app y ocho horas después: avisa la antigüedad.
    await p.evaluate(() => navigator.serviceWorker.ready.then(() => {}));
    await ctx.setOffline(true);
    online = false; // las respuestas simuladas no pasan por la red: se cortan aparte
    await p.clock.install({ time: start + 8 * HOUR + 60_000 });
    await p.reload();
    await p.btn('Clima').click();
    await p.locator('.ahora').waitFor();
    await p.getByText(/^Pronóstico de hace [78] h.*actualízalo cuando tengas señal$/).waitFor();
    await p.btn('Mapa del tiempo').click();
    await p.locator('.tiempo').getByText('Sin conexión con el servicio del clima. Se muestra lo último guardado.').waitFor();
    await p.locator('.tiempo').getByText(rain).waitFor();
    await p.shot('31-mapa-sin-senal');
  },
  async sitio(log) {
    // GitHub Pages: sin servidor propio, en una subcarpeta y con mapas pedidos directo a sus fuentes.
    const site = await pages();
    const proxy = process.env.HTTPS_PROXY && { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' };
    const outside = await chromium.launch({ executablePath: process.env.CHROMIUM, proxy });
    try {
      const p = await page(await outside.newContext(profile('Karen')), 'Karen', log);
      const cached = (host) => p.evaluate(async (h) => (await (await caches.open('ranav-teselas')).keys()).filter((r) => r.url.includes(h)).length, host);
      await p.goto(site.url);
      await p.getByRole('heading', { name: 'Ingresar' }).waitFor();
      await p.btn('Entrar como invitado').click(); // sin clave ni servidor
      await p.getByRole('heading', { name: 'Operaciones' }).waitFor();
      await p.evaluate(() => navigator.serviceWorker.ready.then(() => {}));
      await operate(p, 'Op Sitio');
      await p.btn('Marcar').click();
      await p.type_('Nombre', 'Refugio');
      await p.getByText(/^\d[\d.]* m$/).first().waitFor();
      const altitud = await p.getByText(/^\d[\d.]* m$/).first().textContent();
      await p.file('Tomar foto', picture);
      await p.btn('Guardar').click();
      await p.locator('.foto img').waitFor();
      await p.shut();
      // Sin ingresar a un servidor trabaja sola; conectada a uno se prueba en «cordadas».
      await p.more('Equipo');
      await p.getByText('Lo que registras está solo en este teléfono').waitFor();
      await p.shut();
      await p.locator('.barra').getByText('Invitado').waitFor();
      await p.more('Mapas sin señal');
      await p.saveZone('Zona Sitio');
      assert.ok(await cached('elevation-tiles-prod') > 20, 'relieve guardado');
      assert.ok(await cached('tiles.openfreemap.org') > 10, 'leyendas guardadas');
      await p.btn('Capas del mapa').click();
      await p.getByRole('radio', { name: /OpenTopoMap/ }).click();
      for (let i = 0; !(await cached('tile.opentopomap.org')); i++) { assert.ok(i < 40, 'OpenTopoMap no llegó'); await p.waitForTimeout(500); }
      await p.shut();
      await p.waitForTimeout(2500);
      await p.shot('24-sitio');

      // Nubes: imágenes reales y recientes de la NASA.
      const clouds = [];
      p.on('response', (r) => { if (r.url().includes('GOES-East') && r.url().endsWith('.png')) clouds.push([r.status(), Date.parse(r.url().split('/').at(-5))]); });
      await p.btn('Clima').click();
      await p.btn('Mapa del tiempo').click();
      await p.locator('.tiempo').getByRole('button', { name: 'Nubes' }).click();
      await p.locator('.tiempo').getByText('Imagen real del satélite GOES').waitFor();
      await p.waitForFunction(() => /^Satélite · .* · hace /.test(document.querySelector('.tiempo p b')?.textContent ?? ''), null, { timeout: 20_000 });
      await p.waitForTimeout(5000);
      const latest = clouds.filter(([s]) => s === 200).map(([, t]) => t);
      assert.ok(latest.length > 0 && Date.now() - Math.max(...latest) < 3 * HOUR, JSON.stringify(clouds));
      assert.equal(new Set(latest).size, 1, 'sin reproducir solo baja la última imagen');
      await p.shot('32-mapa-nubes');
      await p.btn('Reproducir').click();
      await p.waitForTimeout(6000);
      assert.ok(new Set(clouds.filter(([s]) => s === 200).map(([, t]) => t)).size >= 5, JSON.stringify(clouds));
      await p.btn('Pausar').click();
      await p.btn('Cerrar mapa del tiempo').click();

      // Satélite: se elige, cita la fuente y se descarga para usarlo sin señal.
      await p.btn('Capas del mapa').click();
      await p.getByRole('switch', { name: /Satélite de fondo/ }).click();
      assert.equal(await p.getByRole('radio', { name: /Topográfico RAnav/ }).getAttribute('aria-checked'), 'true', 'el satélite va bajo el topográfico');
      await p.shut();
      await p.locator('.maplibregl-ctrl-attrib').getByText('Contains modified Copernicus Sentinel data 2025').waitFor({ state: 'attached' });
      await p.btn('Búsqueda').click();
      await p.getByRole('radio', { name: 'Espiral' }).click();
      await p.waitForTimeout(1500);
      await p.btn('Guardar búsqueda').click();
      await p.getByRole('heading', { name: /^Espiral/ }).waitFor();
      await p.shut();
      await p.more('Mapas sin señal');
      await p.saveZone('Zona Satélite', true);
      const sat = await p.evaluate(async () => {
        const c = await caches.open('ranav-teselas');
        const keys = (await c.keys()).filter((r) => r.url.includes('tiles.maps.eox.at'));
        const sizes = await Promise.all(keys.map(async (k) => (await createImageBitmap(await (await c.match(k)).blob())).width));
        return { n: keys.length, sizes: [...new Set(sizes)], top: Math.max(...keys.map((k) => +k.url.split('/').at(-3))) };
      });
      assert.ok(sat.n > 10 && sat.top === 14 && sat.sizes.join() === '256', JSON.stringify(sat));
      await p.waitForTimeout(2500);
      await p.shot('26-satelite');

      // El instalador llega intacto aunque el service worker ya controle la página.
      await p.reload();
      await p.waitForFunction(() => !!navigator.serviceWorker.controller);
      await p.btn('Más').click();
      const apk = p.waitForEvent('download');
      await p.locator('.fila', { hasText: 'App de Android' }).click();
      assert.ok(readFileSync(await (await apk).path()).equals(readFileSync(join(root, 'android/publicado/RAnav.apk'))), 'el APK descargado es el firmado');
      await p.shut();

      await p.context().setOffline(true);
      await p.reload();
      await p.locator('.barra').getByText('Op Sitio').waitFor();
      await p.getByText('± 6 m').waitFor();
      await p.waitForTimeout(2500);
      await p.shot('25-sitio-sin-senal'); // satélite sin conexión
      await p.walk(HOME.latitude, HOME.longitude); // la app rechaza lecturas de más de 30 s
      await p.btn('Marcar').click();
      await p.type_('Nombre', 'Refugio sin señal');
      await p.getByText(altitud, { exact: true }).first().waitFor(); // la misma altitud, desde la copia guardada
      await p.shut();
      await p.more('Exportar e importar');
      const files = await p.exports('sitio', {});
      for (const f of ['GPX', 'KML', 'GeoJSON', 'CSV']) assert.ok(files[f].bytes.includes('Refugio sin señal'), f);
      assert.ok(files.KMZ.bytes.includes('fotos/'));
      assert.deepEqual(site.missing, [], 'pidió algo que el sitio no tiene');
    } finally {
      await outside.close();
      site.close();
    }
  },

  // El mapa sin conexión debe ser el mismo que con conexión, a cualquier escala: se comparan las imágenes de dos teléfonos.
  async mapas(log) {
    const site = await pages();
    const proxy = process.env.HTTPS_PROXY && { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' };
    const outside = await chromium.launch({ executablePath: process.env.CHROMIUM, proxy });
    try {
      const enter = async (name) => {
        const p = await page(await outside.newContext(profile(name)), name, log);
        await p.addInitScript(() => { const v = sessionStorage.getItem('ver'); if (v) localStorage.setItem('vista', v); });
        await p.goto(site.url);
        await p.btn('Entrar como invitado').click();
        await p.evaluate(() => sessionStorage.setItem('ver', JSON.stringify({ c: [-71.2, -36.02], z: 11.3, b: 0 })));
        await p.reload();
        await p.getByLabel('Nueva operación').fill('Op Mapas');
        await p.btn('Crear operación').click();
        await p.btn('Orientación del mapa: libre').or(p.btn('Orientación del mapa: gira con mi rumbo')).first().waitFor();
        await p.evaluate(() => navigator.serviceWorker.ready.then(() => {}));
        return p;
      };
      const frame = { x: 0, y: 250, width: 330, height: 330 };
      const steps = [];
      const look = async (p, c, z) => {
        await p.evaluate((v) => sessionStorage.setItem('ver', v), JSON.stringify({ c, z, b: 0 }));
        await p.reload();
        await p.locator('.barra').getByText('Op Mapas').waitFor();
        await p.getByText('± 6 m').waitFor();
        // Quieto: dos imágenes seguidas iguales.
        let a = '', b = 'x';
        for (let i = 0; i < 20 && a !== b; i++) { a = b; await p.waitForTimeout(700); b = (await p.screenshot({ clip: frame })).toString('base64'); }
        return b;
      };
      const differ = (p, a, b) => p.evaluate(async (l) => {
        const [x, y] = await Promise.all(l.map(async (s) => {
          const i = await createImageBitmap(await (await fetch(`data:image/png;base64,${s}`)).blob());
          const g = new OffscreenCanvas(i.width, i.height).getContext('2d');
          g.drawImage(i, 0, 0);
          return g.getImageData(0, 0, i.width, i.height).data;
        }));
        let n = 0;
        for (let i = 0; i < x.length; i += 4) if (Math.abs(x[i] - y[i]) + Math.abs(x[i + 1] - y[i + 1]) + Math.abs(x[i + 2] - y[i + 2]) > 40) n++;
        return n / (x.length / 4);
      }, [a, b]);
      const views = [[[-71.2, -36.02], 11.3], [[-71.2, -36.02], 12.6], [[-71.22, -36.03], 14.4], [[-71.17, -35.99], 15.4], [[-71.236, -36.035], 16.6], [[-71.23, -36.0], 17.8]];

      const online = async () => { const p = await enter('Nora'); const out = []; for (const [c, z] of views) out.push(await look(p, c, z)); return [p, out]; };
      const offline = async () => {
        const p = await enter('Omar');
        let now = 0, top = 0;
        const osm = (r) => /openfreemap\.org\/planet\/.+pbf/.test(r.url());
        p.on('request', (r) => { if (osm(r)) top = Math.max(top, ++now); });
        for (const e of ['requestfinished', 'requestfailed']) p.on(e, (r) => { if (osm(r)) now--; });
        await p.waitForTimeout(2500); // lo que pide el propio mapa no cuenta en el límite de la descarga
        top = now;
        await p.more('Mapas sin señal');
        await p.btn('Elegir zona en el mapa').click();
        const size = () => p.locator('.elegir p span').textContent();
        const before = await size();
        // Achicar el marco desde una esquina cambia la zona.
        const h = await p.locator('.marco i.r.t').boundingBox();
        await p.mouse.move(h.x + 26, h.y + 26);
        await p.mouse.down();
        await p.mouse.move(h.x + 6, h.y + 46, { steps: 4 });
        await p.mouse.up();
        assert.notEqual(await size(), before);
        await p.shot('40-elegir-zona');
        await p.type_('Nombre', 'Achibueno');
        await p.btn('Guardar zona').click();
        await p.getByText('«Achibueno» quedó guardada en el teléfono').waitFor({ timeout: 60_000 });
        assert.ok(top <= 4, `pidió ${top} leyendas a la vez y el servicio permite 4`);
        await p.context().setOffline(true);
        const out = [];
        for (const [i, [c, z]] of views.entries()) {
          out.push(await look(p, c, z));
          steps.push(await p.locator('.escala').textContent());
          await p.shot(`41-sin-senal-${i}`);
          assert.equal(await p.getByText('aquí no hay una zona guardada').count(), 0);
        }
        return [p, out];
      };
      const [[, a], [p, b]] = await Promise.all([online(), offline()]);
      for (const [i, [, z]] of views.entries()) {
        const d = await differ(p, a[i], b[i]);
        assert.ok(d < 0.01, `a zoom ${z} el mapa sin conexión difiere en ${(d * 100).toFixed(1)}% del que se ve en línea`);
      }
      assert.ok(await differ(p, b[2], b[3]) > 0.05, 'la comparación distingue mapas distintos');
      assert.deepEqual(steps.map((t) => /Curvas cada (\d+) m/.exec(t)[1]), ['100', '50', '20', '20', '10', '10'], 'las curvas se detallan al acercarse');
      // Fuera de la zona lo dice.
      await look(p, [-70.6, -36.4], 13);
      await p.getByText('Sin señal: aquí no hay una zona guardada').waitFor();

      // El sistema borra parte de lo guardado: la app lo nota y lo repone.
      await p.evaluate(async () => { const c = await caches.open('ranav-teselas'); const k = await c.keys(); await Promise.all(k.filter((r) => /openfreemap.*\/14\//.test(r.url)).slice(0, 5).map((r) => c.delete(r))); });
      await p.more('Mapas sin señal');
      await p.getByText('Incompleta: faltan 5 partes').waitFor();
      await p.context().setOffline(false);
      await p.btn('Completar').click();
      await p.getByText('«Achibueno» quedó guardada en el teléfono').waitFor({ timeout: 30_000 });
      await p.getByText('Incompleta').waitFor({ state: 'detached' });
      await p.shot('42-zonas');
      const count = () => p.evaluate(async () => (await (await caches.open('ranav-teselas')).keys()).length);
      const full = await count();
      await p.btn('Editar Achibueno').click();
      await p.btn('Eliminar zona').click();
      await p.btn('Eliminar').click();
      await p.getByText('Zonas guardadas').waitFor({ state: 'detached' });
      await p.waitForTimeout(500);
      assert.ok(await count() < full / 3, 'borrar la zona libera el espacio');
    } finally {
      await outside.close();
      site.close();
    }
  },

  async apariencia(log) {
    // Lectura al sol y daltonismo: se calculan sobre los colores de cada tema.
    const lum = (h) => { const [r, g, b] = [1, 3, 5].map((i) => { const v = parseInt(h.slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return [r, g, b]; };
    const Y = (h) => { const [r, g, b] = lum(h); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const contrast = (a, b) => { const [x, y] = [Y(a), Y(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    // Machado, Oliveira y Fernandes (2009), severidad completa. Distancia en OKLab.
    const SEE = { normal: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], protanopia: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]], deuteranopia: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]], tritanopia: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.3039]] };
    const lab = (h, m) => {
      const c = lum(h), [r, g, b] = m.map((w) => Math.max(0, w[0] * c[0] + w[1] * c[1] + w[2] * c[2]));
      const [l, n, s] = [0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b, 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b, 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b].map(Math.cbrt);
      return [0.2104542553 * l + 0.793617785 * n - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * n + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * n - 0.808675766 * s];
    };
    const far = (a, b, m) => 100 * Math.hypot(...lab(a, m).map((v, i) => v - lab(b, m)[i]));
    const { THEMES, FONTS } = await import('../src/temas.ts');
    for (const t of THEMES) {
      const u = t.ui;
      const need = [[u.tinta, u.panel, 7], [u.tinta, u.suave, 4.5], [u.tinta2, u.panel, 4.5], [u.acento, u.panel, t.id === 'rojo' ? 4 : 4.5], [u['sobre-acento'], u.acento, 4], [u.error, u.panel, 4.5], [u.bien, u.panel, 4.5], [t.map.rotulo, t.map.halo, 7], [t.map.cota, t.map.halo, 4.5], [t.map.aguaRotulo, t.map.halo, 4.5]];
      for (const [a, b, min] of need) assert.ok(contrast(a, b) >= min, `${t.name}: ${a} sobre ${b} tiene contraste ${contrast(a, b).toFixed(2)}, mínimo ${min}`);
      if (!t.id.startsWith('daltonico')) continue;
      const ops = [t.ops.pendiente, t.ops.hecho, t.ops.ruta, t.ops.recorrido];
      for (const [who, m] of Object.entries(SEE)) for (const [i, a] of ops.entries()) for (const b of ops.slice(0, i)) assert.ok(far(a, b, m) >= 12, `${t.name}: ${a} y ${b} se confunden con visión ${who} (${far(a, b, m).toFixed(1)})`);
    }

    const p = await phone('Pía', log);
    await operate(p, 'Op Colores');
    const shot = async () => { await p.waitForTimeout(1500); return (await p.screenshot({ clip: { x: 0, y: 250, width: 330, height: 330 } })).toString('base64'); };
    const seen = new Set([await shot()]);
    for (const t of THEMES.slice(1)) {
      await p.more('Ajustes');
      await p.locator('.fila', { hasText: 'Colores y letra' }).click();
      await p.getByRole('radio', { name: new RegExp(`^${t.name} ?${t.hint.slice(0, 6)}`) }).click();
      await p.shut();
      assert.equal(await p.locator('.barra').evaluate((e) => getComputedStyle(e).backgroundColor), `rgb(${[1, 3, 5].map((i) => parseInt(t.ui.panel.slice(i, i + 2), 16)).join(', ')})`, t.name);
      // Los créditos del mapa son una obligación de licencia: se leen en cualquier tema.
      const [ink, link, paper] = await p.locator('.maplibregl-ctrl-attrib').evaluate((e) => [getComputedStyle(e).color, getComputedStyle(e.querySelector('a')).color, getComputedStyle(e).backgroundColor].map((c) => `#${c.match(/\d+/g).slice(0, 3).map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`));
      for (const c of [ink, link]) assert.ok(contrast(c, paper) >= 4.5, `${t.name}: créditos ${c} sobre ${paper}`);
      seen.add(await shot());
      await p.shot(`43-tema-${t.id}`);
    }
    assert.equal(seen.size, THEMES.length, 'cada tema cambia también el mapa');
    // El último es el rojo: en la pantalla no queda verde ni azul que encandile.
    const [r, g, b] = await p.evaluate(async (s) => {
      const i = await createImageBitmap(await (await fetch(`data:image/png;base64,${s}`)).blob());
      const c = new OffscreenCanvas(i.width, i.height).getContext('2d');
      c.drawImage(i, 0, 0);
      const d = c.getImageData(0, 0, i.width, i.height).data, top = [0, 0, 0];
      for (let k = 0; k < d.length; k++) if (k % 4 < 3) top[k % 4] = Math.max(top[k % 4], d[k]);
      return top;
    }, (await p.screenshot()).toString('base64'));
    assert.ok(r > 150 && g < 70 && b < 50, `máximos de rojo, verde y azul: ${[r, g, b]}`);
    for (const f of FONTS) {
      await p.more('Ajustes');
      await p.locator('.fila', { hasText: 'Colores y letra' }).click();
      await p.getByRole('radio', { name: new RegExp(`^${f.id}`) }).click();
      await p.shut();
      await p.waitForFunction((n) => document.fonts.check(`16px "${n}"`) && document.fonts.check(`16px "${n} Bold"`) && getComputedStyle(document.body).fontFamily.startsWith(`"${n}"`) | getComputedStyle(document.body).fontFamily.startsWith(n), f.id);
    }
    await p.reload();
    await p.locator('.barra').getByText('Op Colores').waitFor();
    assert.equal(await p.evaluate(() => document.documentElement.dataset.theme), THEMES.at(-1).id, 'el tema se conserva');
    assert.match(await p.evaluate(() => getComputedStyle(document.body).fontFamily), new RegExp(FONTS.at(-1).id));

    // El satélite va por debajo: las curvas y las leyendas se siguen viendo y se pueden quitar.
    await p.more('Ajustes');
    await p.locator('.fila', { hasText: 'Colores y letra' }).click();
    await p.getByRole('radio', { name: /^Día/ }).click();
    await p.shut();
    const plain = await shot();
    const flip = async (name) => { await p.btn('Capas del mapa').click(); await p.getByRole('switch', { name }).click(); await p.shut(); await p.waitForTimeout(2500); return shot(); };
    const sat = await flip(/Satélite de fondo/);
    await p.shot('44-satelite-de-fondo');
    const noLabels = await flip(/Leyendas y caminos/);
    const bare = await flip(/Curvas de nivel/);
    assert.equal(new Set([plain, sat, noLabels, bare]).size, 4, 'satélite, leyendas y curvas son capas separadas');
  },

  async registro(log) {
    const ana = await phone('Ana', log);
    await operate(ana, 'Op Registro');
    assert.equal(await ana.locator('.coordenada').textContent(), '19H 301754 E 6011594 N');
    await ana.waitForTimeout(2500);
    await ana.shot('01-mapa');
    // La atribución debe quedar a la vista, no detrás de la barra.
    assert.ok(await ana.locator('.maplibregl-ctrl-attrib').evaluate((e) => { const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.right - 8, r.top + r.height / 2)); }), 'atribución visible');
    await ana.btn('Marcar').click();
    await ana.type_('Nombre', 'Mochila roja');
    await ana.getByLabel('Tipo').selectOption('indicio');
    await ana.getByText(/^\d[\d.]* m$/).first().waitFor(); // altitud desde el DEM
    await ana.shot('02-punto');
    await ana.file('Tomar foto', picture);
    await ana.type_('Título', 'Huella de bota');
    await ana.btn('Guardar').click();
    await ana.getByRole('heading', { name: 'Huella de bota' }).waitFor();
    await ana.locator('.foto img').waitFor();
    assert.equal(await ana.getByLabel('Punto asociado').locator('option:checked').textContent(), 'Mochila roja');
    await ana.shot('03-foto');
    await ana.idle();

    // Otro teléfono recibe todo, incluida la imagen, y navega al punto.
    const beto = await phone('Beto', log);
    await beto.locator('.fila', { hasText: 'Op Registro' }).click();
    await beto.more('Elementos');
    await beto.locator('.fila', { hasText: 'Huella de bota' }).click();
    await beto.locator('.foto img').waitFor();
    await beto.btn('Volver').click();
    await beto.locator('.fila', { hasText: 'Mochila roja' }).click();
    await beto.context().setGeolocation({ ...HOME, latitude: HOME.latitude + 0.01 });
    await beto.btn('Ir').click();
    await beto.locator('.navegar .grande').getByText('1,11 km').waitFor();
    await beto.waitForTimeout(1500);
    await beto.shot('16-navegar');
    await beto.context().setGeolocation(HOME);
    await beto.getByText('Llegaste a Mochila roja').waitFor();
  },

  async busquedas(log) {
    const p = await phone('Carla', log);
    await operate(p, 'Op Búsquedas');
    await p.more('Crear área');
    await p.taps([[90, 300], [300, 280], [330, 500], [120, 540]]);
    await p.shot('04-area');
    await p.btn('Listo').click();
    await p.getByRole('heading', { name: 'Sector A' }).waitFor();
    await p.btn('Planificar rastrillo').click();
    await p.type_(/^Separación entre rescatistas/, '20');
    await p.getByText(/carriles cada 20 m/).waitFor();
    await p.waitForTimeout(1200);
    await p.shot('05-rastrillo');
    await p.btn('En curso').click();
    await p.locator('.hoja input[type=range]').fill('40');
    await p.btn('Guardar búsqueda').click();
    await p.getByText('Avance: 40%').waitFor();
    await p.waitForTimeout(600);
    await p.shot('06-rastrillo-avance');
    await p.shut();

    await p.btn('Búsqueda').click();
    await p.getByRole('radio', { name: 'Abanico' }).click();
    await p.type_(/^Ángulo a recorrer/, '120');
    await p.locator('.hoja input[type=range]').fill('60');
    await p.getByText('(72° de 120°)').waitFor();
    await p.waitForTimeout(1200);
    await p.shot('07-abanico');
    await p.btn('Guardar búsqueda').click();
    await p.getByText('72° de 120°').waitFor();
    await p.shut();

    await p.btn('Búsqueda').click();
    await p.getByRole('radio', { name: 'Espiral' }).click();
    await p.getByText(/vueltas cada 15 m/).waitFor();
    await p.waitForTimeout(1200);
    await p.shot('08-espiral');
    await p.btn('Guardar búsqueda').click();
    await p.getByRole('heading', { name: 'Espiral 1' }).waitFor();
    await p.shut();
    await p.more('Exportar e importar');
    // Lo que se escribió en pantalla: con esto se contrasta el archivo.
    await p.exports('busquedas', { centro: [HOME.latitude, HOME.longitude], rastrillo: { separacion: 20, avance: 40 }, abanico: { angulo: 120, avance: 60 }, espiral: { separacion: 15 } });
  },

  async sin_senal(log) {
    const p = await phone('Diego', log);
    await operate(p, 'Op Sin Señal');
    await p.btn('Marcar').click();
    await p.type_('Nombre', 'Campamento');
    await p.file('Tomar foto', picture);
    await p.btn('Guardar').click();
    await p.locator('.foto img').waitFor();
    await p.shut();
    await p.more('Crear ruta');
    await p.taps([[100, 560], [200, 460], [180, 360], [310, 260]]);
    await p.btn('Listo').click();
    await p.locator('.perfil .linea').waitFor();
    await p.locator('.perfil svg').scrollIntoViewIfNeeded();
    await p.shot('09-ruta');
    await p.shut();
    await p.more('Mapas sin señal');
    await p.saveZone('Zona de Diego');
    await p.shot('10-descarga');
    await p.idle();
    await p.evaluate(() => navigator.serviceWorker.ready.then(() => {}));

    await p.context().setOffline(true);
    await p.reload();
    await p.locator('.barra').getByText('Op Sin Señal').waitFor();
    await p.getByText('Sin señal').first().waitFor();
    await p.waitForTimeout(3000);
    await p.shot('11-sin-senal');
    await p.btn('Grabar').click();
    await p.btn('Detener').waitFor();
    for (let i = 0; i <= 8; i++) await p.walk(HOME.latitude + i * 0.0002, HOME.longitude + i * 0.0001);
    await p.shot('12-grabando');
    // Grabar dura horas: con el mapa quieto nada debe obligar a redibujar la pantalla.
    assert.deepEqual(await p.evaluate(() => document.getAnimations().filter((x) => x.effect.getTiming().iterations === Infinity).map((x) => x.animationName)), [], 'animaciones sin fin al grabar');
    await p.reload(); // un cierre inesperado no debe perder el recorrido
    await p.getByText('Se retomó la grabación del recorrido').waitFor();
    await p.waitForTimeout(800);
    await p.btn('Detener').click();
    const largo = parseInt(await p.fact('Largo'));
    assert.ok(largo > 120 && largo < 260, `largo del recorrido: ${largo}`);
    await p.shut();

    await p.more('Exportar e importar');
    const files = await p.exports('sin-senal', { punto: ['Campamento', HOME.latitude, HOME.longitude], posiciones: Array.from({ length: 9 }, (_, i) => [HOME.latitude + i * 0.0002, HOME.longitude + i * 0.0001]), largo_mostrado: largo });
    for (const [f, { name, bytes }] of Object.entries(files)) {
      assert.ok(name.startsWith('op-sin-se'), name);
      if (f === 'KMZ') assert.ok(bytes.includes('fotos/'), 'el KMZ lleva las fotos'); else assert.ok(bytes.includes('Campamento'), `${f} lleva el punto`);
    }
    await p.shot('13-exportar');
    await p.shut();
    assert.match(await p.locator('.enlace').textContent(), /por enviar/);
    await p.context().setOffline(false);
    await p.idle();
  },

  async herramientas(log) {
    const p = await phone('Elena', log);
    await operate(p, 'Op Herramientas');
    await p.more('Coordenadas');
    await p.getByRole('textbox', { name: 'Coordenada', exact: true }).fill('19H 300000 6010000');
    await p.btn('PSAD56').click();
    await p.getByText(/Leída como .*PSAD56/).waitFor();
    assert.equal(await p.locator('.leida b').textContent(), '19H 299815 E 6009623 N');
    await p.btn('Ver en el mapa').click();
    await p.locator('.formatos').waitFor();
    await p.shot('14-coordenadas');
    await p.shut();
    await p.more('Brújula');
    // La página enciende el sensor al abrir; la lectura simulada se repite como en un equipo real.
    await p.evaluate(() => { setInterval(() => dispatchEvent(new DeviceOrientationEvent('deviceorientationabsolute', { absolute: true, alpha: 300, beta: 0, gamma: 0 })), 100); });
    await p.locator('.rumbo-grande').getByText('060° M').waitFor();
    await p.shot('15-brujula');
    await p.shut();
    await (await p.context().newCDPSession(p)).send('Emulation.setGeolocationOverride', { ...HOME, altitude: 1187.4 });
    await p.locator('.dato').getByText('1.187', { exact: true }).waitFor();
    assert.equal(await p.getByTitle('Abrir brújula').textContent(), 'Rumbo060° M');
    // Las medidas que siguen comparan coordenadas este: con el norte fijo. De rumbo se pasa por libre.
    for (const t of ['Mapa libre: muévelo y gíralo con los dedos', 'Norte fijo arriba']) { await p.locator('.orientar').click(); await p.getByText(t, { exact: true }).waitFor(); }
    await p.waitForFunction(() => document.querySelector('.orientar svg').style.transform === 'rotate(0deg)'); // el giro terminó
    // Cinta: lo que quede bajo el índice es el rumbo; la E está a la derecha, a la misma escala que los números.
    const marks = await p.locator('.cinta').evaluate((el) => {
      const c = el.getBoundingClientRect();
      return [...el.querySelectorAll('text')].map((t) => { const b = t.getBoundingClientRect(); return [t.textContent, b.x + b.width / 2 - c.x - c.width / 2]; });
    });
    const at = Object.fromEntries(marks);
    assert.ok(Math.abs(at['60']) < 1.5, JSON.stringify(marks));
    assert.ok(at.E > 35 && Math.abs(at.E + at['30']) < 2, JSON.stringify(marks));
    // Escala: la regla mide en pantalla lo que dice, comparada con la distancia entre dos coordenadas del propio mapa.
    const ruler = async () => {
      const text = await p.locator('.escala').textContent();
      const [, n, u] = /^([\d.,]+) (k?m)/.exec(text);
      const width = (await p.locator('.regla').boundingBox()).width;
      return { width, perPx: (Number(n.replace('.', '').replace(',', '.')) * (u === 'km' ? 1000 : 1)) / width };
    };
    const { width, perPx } = await ruler();
    assert.ok(width > 40, `regla de ${width} px`);
    await p.touchscreen.tap(130, 420);
    const east = async () => Number(/ (\d{6}) E/.exec(await p.locator('.consulta b').textContent())[1]);
    const e1 = await east();
    await p.touchscreen.tap(280, 420);
    await p.waitForFunction((v) => !document.querySelector('.consulta b')?.textContent.includes(` ${v} E`), String(e1));
    const measured = ((await east()) - e1) / 150;
    assert.ok(Math.abs(measured / perPx - 1) < 0.02, `regla ${perPx} m/px, mapa ${measured} m/px`);
    await p.locator('.consulta').getByRole('button', { name: 'Cerrar' }).click();
    await p.btn('Acercar el mapa').click();
    await p.waitForTimeout(800);
    assert.ok(Math.abs((await ruler()).perPx / perPx - 0.5) < 0.02, 'acercar un nivel duplica la escala');
    await p.btn('Alejar el mapa').click();
    await p.waitForTimeout(800);
    await p.shot('33-pantalla');
    // Nada tapa a nada y todo se puede tocar con guantes, también en un teléfono angosto.
    const size = p.viewportSize();
    for (const width of [size.width, 393, 360]) for (const coord of ['utm', 'mgrs', 'dd', 'dm', 'dms']) {
      await p.setViewportSize({ width, height: 740 });
      const bad = await p.evaluate(() => {
        const out = [];
        const all = [...document.querySelectorAll('.superior button, .controles button, .registrar button, .acciones button')].map((b) => [b.getAttribute('aria-label') ?? b.textContent, b.getBoundingClientRect(), b]);
        for (const [n, r, b] of all) {
          if (r.height < 40 || r.width < 44) out.push(`${n}: ${r.width}×${r.height}`);
          if (r.left < 0 || r.right > innerWidth) out.push(`${n} se sale`);
          if (b.scrollWidth > b.clientWidth + 1 && !b.querySelector('svg')) out.push(`${n} se corta`);
          for (const [m, q, c] of all) if (b !== c && r.left < q.right - 0.5 && q.left < r.right - 0.5 && r.top < q.bottom - 0.5 && q.top < r.bottom - 0.5) out.push(`${n} tapa ${m}`);
        }
        return out;
      });
      assert.deepEqual(bad, [], `${width} px, ${coord}`);
      // Un lector de pantalla dice la lectura, no solo qué hace el botón; y los rótulos no se parten en dos líneas.
      const said = await p.getByRole('button', { name: (await p.locator('.coordenada').textContent()).trim() }).count();
      assert.equal(said, 1, 'el lector de pantalla no lee la coordenada');
      const lines = await p.locator('.dato small').evaluateAll((l) => l.map((e) => { const r = document.createRange(); r.selectNodeContents(e); return new Set([...r.getClientRects()].map((q) => Math.round(q.top))).size; }));
      assert.deepEqual(lines, [1, 1], `rótulos partidos a ${width} px`);
      if (width === 360) await p.shot(`34-angosto-${coord}`);
      await p.getByTitle('Cambiar formato de coordenadas').click();
    }
    await p.setViewportSize(size);
    await p.btn('Pantalla completa').click();
    await p.btn('Marcar').waitFor({ state: 'hidden' });
    assert.equal(await p.locator('.acciones').isVisible(), false);
    await p.shot('35-pantalla-completa');
    await p.btn('Salir de pantalla completa').click();
    await p.more('Triangular');
    for (const [i, c] of ['19H 300000 6010000', '19H 301000 6010000'].entries()) {
      const f = p.locator('.posicion').nth(i);
      await f.getByRole('button', { name: 'Escribir' }).click();
      await f.getByRole('textbox', { name: 'Coordenada' }).fill(c);
      await f.getByRole('button', { name: 'Usar', exact: true }).click();
    }
    await p.getByText('casi paralelas').waitFor();
    await p.box(/^Rumbo tomado/).nth(1).fill('315');
    await p.box(/^Rumbo tomado/).nth(1).press('Tab');
    await p.getByText('Ángulo de corte 45°').waitFor();
    await p.shot('19-triangular');
  },

  // El rumbo se comprueba contra el terreno: la dirección entre dos coordenadas leídas en la pantalla.
  async giro(log) {
    const p = await phone('Iris', log);
    await operate(p, 'Op Giro');
    const face = (magnetic) => p.evaluate((m) => {
      window.__alpha = (360 - m) % 360;
      window.__sensor ??= setInterval(() => dispatchEvent(new DeviceOrientationEvent('deviceorientationabsolute', { absolute: true, alpha: window.__alpha, beta: 0, gamma: 0 })), 16);
    }, magnetic);
    // Giro del mapa según su propia aguja, de 0 a 360.
    const turned = () => p.locator('.orientar svg').evaluate((e) => (720 - Number(/rotate\((-?[\d.e-]+)deg/.exec(e.style.transform)[1])) % 360);
    const gap = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
    // Llega al rumbo pedido antes de 4 s y ahí se queda.
    const reaches = async (goal) => {
      let b;
      for (let t = 0, ok = 0; t < 4000; t += 100) { b = await turned(); ok = gap(b, goal) < 1.2 ? ok + 1 : 0; if (ok === 5) return; await p.waitForTimeout(100); }
      assert.fail(`el mapa quedó en ${b}° y debía quedar en ${goal}°`);
    };
    // Azimut de cuadrícula entre un punto de abajo y uno de arriba de la pantalla.
    const upward = async () => {
      const read = async (y) => {
        const old = await p.locator('.consulta b').textContent({ timeout: 300 }).catch(() => '');
        await p.touchscreen.tap(200, y);
        await p.waitForFunction((o) => { const t = document.querySelector('.consulta b')?.textContent; return t && t !== o; }, old);
        return /(\d{6}) E (\d{7}) N/.exec(await p.locator('.consulta b').textContent()).slice(1).map(Number);
      };
      const [e1, n1] = await read(480), [e2, n2] = await read(300);
      await p.locator('.consulta').getByRole('button', { name: 'Cerrar' }).click();
      return (Math.atan2(e2 - e1, n2 - n1) * 180 / Math.PI + 360) % 360;
    };
    // Del norte magnético al de cuadrícula en este lugar: declinación WMM2025 (2,15°, calculada con pygeomag) menos convergencia de meridianos.
    const D = 2.15, C = Math.atan(Math.tan((HOME.longitude + 69) * Math.PI / 180) * Math.sin(HOME.latitude * Math.PI / 180)) * 180 / Math.PI;

    assert.equal(await turned(), 0);
    for (const h of [60, 170, 300]) {
      await face(h);
      await reaches(h + D);
      const up = await upward();
      assert.ok(gap(up, h + D - C) < 1.5, `mirando a ${h}° M, arriba de la pantalla queda ${up}° de cuadrícula; se esperaba ${h + D - C}°`);
    }
    // Siguiendo la posición, el mapa pivotea sobre uno.
    const mine = await p.locator('.yo').boundingBox(), whole = await p.locator('.mapa').boundingBox();
    const off = Math.hypot(mine.x + mine.width / 2 - whole.x - whole.width / 2, mine.y + mine.height / 2 - whole.y - whole.height / 2);
    assert.ok(off < 3, `mi posición quedó a ${off} px del centro`);
    await p.shot('36-gira');
    // De 350° a 10° se pasa por el norte, no por el sur.
    await face(350);
    await reaches(350 + D);
    await face(10);
    const path = [];
    for (let i = 0; i < 25; i++) { path.push(await turned()); await p.waitForTimeout(40); }
    assert.ok(path.every((b) => gap(b, 0) < 25), path.join(' '));
    // Arrastrar suelta la posición, no el giro; con el dedo puesto el mapa no gira.
    const cdp = await p.context().newCDPSession(p);
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    await reaches(10 + D);
    await touch('touchStart', 200, 500);
    for (let y = 490; y > 380; y -= 10) await touch('touchMove', 200, y);
    const held = await turned();
    await face(90);
    await p.waitForTimeout(700);
    assert.ok(gap(await turned(), held) < 0.01, 'gira con el dedo puesto');
    await touch('touchEnd');
    await reaches(90 + D);
    assert.equal(await p.btn('Seguir mi posición').getAttribute('aria-pressed'), 'false');
    // El doble toque sigue acercando aunque el mapa esté girando.
    const scale = () => p.locator('.escala').textContent();
    const s0 = await scale();
    await face(140);
    await p.evaluate(() => { window.__tap = []; addEventListener('touchend', (e) => __tap.push(e.timeStamp), true); });
    // Con el equipo cargado los dos toques pueden llegar con más de 500 ms de diferencia, y eso no es un doble toque: se repite el gesto.
    let between = Infinity;
    for (let i = 0; between >= 450; i++) {
      assert.ok(i < 8, `no se logró un doble toque: ${Math.round(between)} ms`);
      if (i) await p.waitForTimeout(700);
      await p.touchscreen.tap(200, 420); await p.waitForTimeout(80); await p.touchscreen.tap(200, 420);
      between = await p.evaluate(() => __tap.at(-1) - __tap.at(-2));
    }
    await p.waitForFunction((s) => document.querySelector('.escala').textContent !== s, s0).catch((e) => { throw new Error(`el doble toque no acercó, con ${Math.round(between)} ms entre toques`, { cause: e }); });
    // Al dibujar el mapa se queda quieto; al terminar vuelve a girar.
    await reaches(140 + D);
    await p.more('Medir');
    await p.touchscreen.tap(200, 300);
    const sight = () => p.locator('.dibujar').textContent(); // rumbo del punto a la mira: cambia si el mapa gira
    await p.locator('.dibujar').getByText(/a la mira .*\d{3}°/).waitFor();
    const still = await sight();
    await face(230);
    await p.waitForTimeout(700);
    assert.equal(await sight(), still);
    await p.btn('Cancelar').click();
    await reaches(230 + D);
    // El sistema avisa una sola vez y calla, como cuando el teléfono se detiene: igual se llega al rumbo final.
    if (await p.locator('.hoja').isVisible()) await p.shut();
    await p.evaluate(() => { clearInterval(window.__sensor); window.__sensor = undefined; dispatchEvent(new DeviceOrientationEvent('deviceorientationabsolute', { absolute: true, alpha: 60, beta: 0, gamma: 0 })); });
    await reaches(300 + D);
    assert.equal(await p.getByTitle('Abrir brújula').textContent(), 'Rumbo300° M');
    // Libre: no se mueve con el teléfono; gira y se arrastra con los dedos, y así queda al volver a abrir.
    const lock = p.locator('.orientar');
    const two = (type, a) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [1, -1].map((s, id) => ({ id, x: 200 + s * 70 * Math.cos(a), y: 420 + s * 70 * Math.sin(a) })) });
    const twist = async () => { await two('touchStart', 0); for (let a = 0.1; a < 1.2; a += 0.1) await two('touchMove', a); await two('touchEnd'); await p.waitForTimeout(900); };
    await p.btn('Seguir mi posición').click();
    await p.waitForTimeout(600);
    await lock.click();
    await p.getByText('Mapa libre: muévelo y gíralo con los dedos').waitFor();
    assert.equal(await p.btn('Seguir mi posición').getAttribute('aria-pressed'), 'false');
    const free = await turned();
    assert.ok(gap(free, 300 + D) < 1.2, `al soltarlo queda como estaba, no en ${free}`);
    await face(45);
    await p.waitForTimeout(700);
    assert.ok(gap(await turned(), free) < 0.01, 'libre, pero gira con el teléfono');
    await twist();
    const twisted = await turned();
    assert.ok(gap(twisted, free) > 30, `los dedos lo giraron de ${free} a ${twisted}`);
    const place = () => p.evaluate(() => JSON.parse(localStorage.getItem('vista')).c);
    const c0 = await place();
    await touch('touchStart', 200, 500);
    for (let y = 490; y > 380; y -= 10) await touch('touchMove', 200, y);
    await touch('touchEnd');
    await p.waitForTimeout(1200);
    const c1 = await place();
    assert.ok(Math.hypot(c1[0] - c0[0], c1[1] - c0[1]) > 0.0005, 'se arrastra');
    await p.walk(HOME.latitude + 0.0003, HOME.longitude);
    assert.deepEqual(await place(), c1, 'una posición nueva no lo mueve');
    await p.shot('38-libre');
    await p.reload();
    await p.locator('.barra').getByText('Op Giro').waitFor();
    await face(200);
    await p.locator('.dato').getByText('200° M').waitFor();
    await p.waitForTimeout(700);
    assert.ok(gap(await turned(), twisted) < 0.1, `se abrió en ${await turned()} y estaba en ${twisted}`);
    // Norte fijo: no se mueve con el teléfono ni con los dedos, y se recuerda al volver a abrir.
    await lock.click();
    await p.getByText('Norte fijo arriba', { exact: true }).waitFor();
    await reaches(0);
    await face(45);
    await p.waitForTimeout(700);
    assert.equal(await turned(), 0);
    assert.ok(gap(await upward(), 360 - C) < 0.7, 'el norte verdadero queda arriba');
    await twist();
    assert.equal(await turned(), 0);
    await p.shot('37-norte-fijo');
    await p.reload();
    await p.locator('.barra').getByText('Op Giro').waitFor();
    await face(120);
    await p.locator('.dato').getByText('120° M').waitFor();
    await p.waitForTimeout(700);
    assert.equal(await turned(), 0);
    await lock.click();
    await p.getByText('El mapa gira con tu rumbo').waitFor();
    await reaches(120 + D);
    // Sin brújula queda libre, se puede fijar el norte y, si se pide el rumbo, lo dice.
    const q = await phone('Omar', log);
    await operate(q, 'Op Sin Brújula');
    assert.equal(await q.locator('.orientar').textContent(), 'Libre');
    await q.locator('.orientar').click();
    await q.getByText('Norte fijo arriba', { exact: true }).waitFor();
    await q.locator('.orientar').click();
    await q.getByText(/no entrega lectura de brújula: el mapa no puede seguir tu rumbo/).waitFor();
    assert.equal(await q.locator('.orientar').textContent(), 'Libre');
  },

  async cartas(log) {
    const p = await phone('Fabián', log);
    await operate(p, 'Op Cartas');
    const gpx = join(data, 'x.gpx');
    writeFileSync(gpx, '<?xml version="1.0"?><gpx version="1.1" creator="t" xmlns="http://www.topografix.com/GPX/1/1"><wpt lat="-36.02" lon="-71.2"><name>Refugio</name></wpt><rte><name>Huella</name><rtept lat="-36.02" lon="-71.2"/><rtept lat="-36.03" lon="-71.21"/></rte></gpx>');
    await p.more('Exportar e importar');
    await p.file('Elegir archivos', gpx);
    await p.getByText('2 elemento(s) importados').waitFor();
    await p.shut();
    await p.more('Calibrar carta');
    await p.file('Elegir imagen', picture);
    for (const [x, y] of [[20, 20], [300, 30], [280, 200], [30, 190]]) {
      await p.locator('.hoja-carta > div').click({ position: { x, y } });
      await p.btn('WGS84 / SIRGAS').click();
      await p.getByLabel(/Coordenada del punto/).fill(`19H ${300000 + x * 10} ${6012000 - y * 10}`);
      await p.btn('Agregar punto de control').click();
    }
    // Las marcas quedan donde se tocó y siguen a la imagen al acercarla; un quinto punto, ya acercado, calza con los demás.
    const box = async (s) => { const b = await p.locator(s).boundingBox(); return b; };
    const shown = await box('.hoja-carta img');
    const mark = await box('.cruz >> nth=1');
    assert.ok(Math.abs(mark.x - shown.x - 300) < 1.5 && Math.abs(mark.y - shown.y - 30) < 1.5, JSON.stringify({ mark, shown }));
    await p.btn('Acercar').click();
    const near = await box('.hoja-carta img');
    assert.ok(Math.abs(near.width / shown.width - 1.5) < 0.01, `${shown.width} → ${near.width}`);
    await p.locator('.hoja-carta > div').click({ position: { x: 240, y: 180 } });
    await p.btn('WGS84 / SIRGAS').click();
    await p.getByLabel(/Coordenada del punto/).fill('19H 301600 6010800');
    await p.btn('Agregar punto de control').click();
    const rms = parseFloat((await p.fact('Error medio')).replace(',', '.'));
    assert.ok(rms < 6, `error medio ${rms} m`);
    await p.shot('20-calibrar');
    await p.btn('Agregar al mapa').click();
    await p.getByText('Carta calibrada y agregada al mapa').waitFor();
    // La hoja mide en el terreno lo que mide su imagen: 10 m por cada píxel de la primera vista.
    const chart = (change) => p.evaluate((change) => new Promise((ok) => {
      const r = indexedDB.open('ranav');
      r.onsuccess = () => {
        const s = r.result.transaction('entities', 'readwrite').objectStore('entities');
        const g = s.getAll();
        g.onsuccess = () => { const e = g.result.find((x) => x.data.kind === 'overlay'); if (change) { Object.assign(e.data, change); s.put(e); } s.transaction.oncomplete = () => { r.result.close(); ok(e.data); }; };
      };
    }), change);
    const { corners: [nw, ne, se] } = await chart();
    const M = 111_320, cos = Math.cos(36.02 * Math.PI / 180);
    const [wide, high] = [Math.hypot((ne.lon - nw.lon) * M * cos, (ne.lat - nw.lat) * M), Math.hypot((se.lon - ne.lon) * M * cos, (se.lat - ne.lat) * M)];
    assert.ok(Math.abs(wide / (shown.width * 10) - 1) < 0.015 && Math.abs(high / (shown.height * 10) - 1) < 0.015, `la carta mide ${wide}×${high} m y su imagen ${shown.width}×${shown.height} px`);
    assert.equal(await p.getByText('Mal ubicada').count(), 0);
    await p.waitForTimeout(1200);
    await p.shot('17-carta');
    // Las cartas calibradas con versiones anteriores se señalan: quedaron a otra escala.
    await p.idle(); // si aún sincroniza, la app vuelve a escribir la ficha sobre este cambio
    await chart({ scale_ok: undefined });
    await p.reload();
    await p.getByText(/carta quedó mal ubicada/).waitFor();
    await p.btn('Capas del mapa').click();
    await p.getByText('Mal ubicada: bórrala y vuelve a calibrarla').waitFor();
  },

  async equipo(log) {
    // Se empieza sin cuenta y se comparte después.
    const a = await phone('Gabriela', log, {}, true);
    await operate(a, 'Op Equipo');
    await a.btn('Marcar').click();
    await a.type_('Nombre', 'Puente');
    await a.shut();
    await a.more('Crear ruta');
    await a.taps([[100, 560], [200, 460], [310, 260]]);
    await a.btn('Listo').click();
    await a.getByRole('heading', { name: 'Ruta 1' }).waitFor();
    await a.shut();
    await a.btn('Búsqueda').click();
    await a.getByRole('radio', { name: 'Corredor' }).click();
    assert.ok(await a.btn('Falta elegir la línea').isDisabled());
    await a.getByLabel(/usar uno guardado/).selectOption({ label: 'Ruta 1' });
    await a.waitForTimeout(1200);
    await a.shot('21-corredor');
    await a.btn('Guardar búsqueda').click();
    await a.getByRole('heading', { name: 'Corredor 1' }).waitFor();
    await a.shut();
    await a.btn('Búsqueda').click();
    await a.getByRole('radio', { name: 'Cuadrado' }).click();
    await a.waitForTimeout(1200);
    await a.shot('22-cuadrado');
    await a.btn('Guardar búsqueda').click();
    await a.getByRole('heading', { name: /^Cuadrado/ }).waitFor();
    await a.shut();
    assert.equal(await a.locator('.enlace').textContent(), 'Invitado');
    await a.locator('.enlace').click();
    await a.enter();
    await a.idle();

    const b = await phone('Hugo', log);
    await b.locator('.fila', { hasText: 'Op Equipo' }).click();
    await b.more('Elementos');
    await b.locator('.fila', { hasText: 'Puente' }).click();
    await b.type_('Nombre', 'Puente cortado');
    await b.idle();
    await a.more('Elementos');
    await a.locator('.fila', { hasText: 'Puente cortado' }).waitFor({ timeout: 40_000 });
    await a.locator('.fila', { hasText: 'Corredor 1' }).click();
    await a.btn('Eliminar búsqueda').click();
    await a.btn('Eliminar').click();
    await b.btn('Volver').click();
    await b.locator('.fila', { hasText: 'Corredor 1' }).waitFor({ state: 'detached', timeout: 40_000 });
    assert.equal(await b.locator('.fila', { hasText: 'Ruta 1' }).count(), 1);
  },

  // Líder, planificación y dos cordadas: cada teléfono recibe y cambia solo lo que su rol permite.
  async cordadas(log) {
    const admin = await phone('Oficina', log);
    await operate(admin, 'Op Cordadas');
    const cell = (p, text) => p.locator('.fila', { hasText: text });
    const team = async (p) => { await p.more('Equipo'); await p.getByRole('heading', { name: 'Equipo', exact: true }).waitFor(); };
    await team(admin);
    for (const n of ['Cordada Norte', 'Cordada Sur']) {
      await admin.btn('Agregar cordada').click();
      await admin.getByLabel('Nombre').fill(n);
      await admin.btn('Guardar cordada').click();
      await admin.getByRole('heading', { name: new RegExp(n) }).waitFor();
    }
    const invite = async (name, role, cordada) => {
      await admin.btn('Agregar persona').click();
      await admin.getByLabel('Nombre').fill(name);
      await admin.locator('.campo', { hasText: /^Rol/ }).locator('select').selectOption({ label: role });
      if (cordada) await admin.locator('.campo', { hasText: /^Cordada/ }).locator('select').selectOption({ label: cordada });
      await admin.btn('Crear acceso').click();
      await admin.btn('Enviar invitación').waitFor();
      const [code, key] = await admin.locator('.datos dd').allTextContents();
      if (name === 'Rosa') await admin.shot('50-invitacion');
      await admin.btn('Listo').click();
      return { code, key, link: `${BASE}/#codigo=${encodeURIComponent(code)}&clave=${key}` };
    };
    const N = 'C1 · Cordada Norte', S = 'C2 · Cordada Sur';
    const who = {
      lider: await invite('Laura', 'Líder del grupo'), jefe: await invite('Javier', 'Jefatura de cordada', N), nav: await invite('Nadia', 'Navegación de cordada', S),
      norte: await invite('Rosa', 'Navegante o rescatista', N), sur: await invite('Raúl', 'Navegante o rescatista', S),
    };
    assert.deepEqual(Object.values(who).map((w) => w.code), ['L1', 'C1-J1', 'C2-N1', 'C1-R1', 'C2-R1']);
    await admin.shot('51-equipo');
    await admin.shut();

    // Cada persona abre su invitación.
    const open = async (name, w) => {
      const p = await page(await browser.newContext(profile(name)), name, log);
      await p.goto(w.link);
      await p.btn('Ingresar').click();
      await p.getByRole('heading', { name: 'Operaciones' }).waitFor();
      assert.ok(!p.url().includes('clave'), 'la clave no queda en la dirección');
      await cell(p, 'Op Cordadas').click();
      return p;
    };
    const [lider, norte, sur] = [await open('Laura', who.lider), await open('Rosa', who.norte), await open('Raúl', who.sur)];
    let step = 0;
    const mark = async (p, name) => {
      await p.walk(HOME.latitude + ++step * 0.0003, HOME.longitude, 200); // el GPS sigue entregando lecturas
      await p.btn('Marcar').click();
      await p.type_('Nombre', name);
      return () => p.shut();
    };
    // El líder encarga un punto a la Norte, avisa algo a todas y se guarda uno.
    for (const [n, owner] of [['Quebrada', N], ['Punto de reunión', 'Todas las cordadas'], ['Hipótesis', null]]) {
      const close = await mark(lider, n);
      if (owner) await lider.getByLabel('Quién lo ve').selectOption({ label: owner });
      if (n === 'Quebrada') await lider.shot('52-asignar');
      await close();
    }
    await (await mark(norte, 'Huella norte'))();
    await (await mark(sur, 'Huella sur'))();
    await Promise.all([lider, norte, sur].map((p) => p.idle()));
    const list = async (p) => { await p.more('Elementos'); return p.locator('.hoja'); };
    const sees = async (p, yes, no) => {
      const h = await list(p);
      for (const t of yes) await h.getByText(t, { exact: true }).waitFor({ timeout: 40_000 });
      for (const t of no) assert.equal(await h.getByText(t, { exact: true }).count(), 0, `no debía ver ${t}`);
    };
    await sees(lider, ['Quebrada', 'Punto de reunión', 'Hipótesis', 'Huella norte', 'Huella sur'], []);
    await lider.shot('53-lista-lider');
    await sees(norte, ['Quebrada', 'Punto de reunión', 'Huella norte'], ['Hipótesis', 'Huella sur']);
    await sees(sur, ['Punto de reunión', 'Huella sur'], ['Hipótesis', 'Huella norte', 'Quebrada']);
    // Lo ajeno no está ni guardado en el teléfono, no solo oculto.
    const stored = (p) => p.evaluate(() => new Promise((ok) => { const r = indexedDB.open('ranav'); r.onsuccess = () => { const q = r.result.transaction('entities').objectStore('entities').getAll(); q.onsuccess = () => ok(JSON.stringify(q.result)); }; }));
    assert.ok(!/Hipótesis|Huella norte|Quebrada/.test(await stored(sur)));

    // Lo de todas se lee, no se cambia; lo propio sí.
    await cell(sur, 'Punto de reunión').click();
    await sur.getByText('Solo lectura: es de todas las cordadas.').waitFor();
    assert.ok(await sur.getByLabel('Nombre').isDisabled());
    assert.equal(await sur.btn('Eliminar punto').count() + await sur.btn('Corregir posición').count(), 0);
    await sur.shot('54-solo-lectura');
    await sur.shut();
    await cell2(norte, 'Quebrada');
    async function cell2(p, t) { await cell(p, t).click(); await p.type_('Notas', 'Revisada'); await p.shut(); await p.idle(); }
    await sur.locator('.operacion-actual button').first().click();
    assert.equal(await sur.getByLabel('Nueva operación').count(), 0, 'un rescatista no crea operaciones');
    await sur.shut();

    // Jefatura escribe en cualquiera: traspasa la quebrada a la Sur mientras la Norte está sin señal con algo por enviar.
    await norte.context().setOffline(true);
    await (await mark(norte, 'Sin señal norte'))();
    const jefe = await open('Javier', who.jefe);
    await jefe.more('Elementos');
    await cell(jefe, 'Quebrada').click();
    await jefe.waitForFunction(() => [...document.querySelectorAll('.hoja textarea')].some((t) => t.value === 'Revisada'));
    await jefe.getByLabel('Quién lo ve').selectOption({ label: S });
    await jefe.getByText(/^Editado .* por C1-J1 Javier/).waitFor();
    await jefe.shut();
    await jefe.idle();
    await sees(sur, ['Quebrada'], ['Sin señal norte']);
    await norte.context().setOffline(false);
    await list(norte);
    await cell(norte, 'Quebrada').waitFor({ state: 'detached', timeout: 40_000 });
    assert.ok(!(await stored(norte)).includes('Quebrada'));
    await sees(lider, ['Sin señal norte'], []);

    // Administración cambia el permiso del rol: Raúl pasa a leer todo, y al revertirlo se le borra lo ajeno.
    const level = async (value) => {
      await team(admin);
      await admin.btn('Permisos por rol').click();
      const f = admin.locator('fieldset', { hasText: 'Navegante o rescatista' });
      await f.getByLabel('Lee').selectOption(value);
      await admin.getByText('Permisos guardados').last().waitFor();
      if (value === 'todo') await admin.shot('55-permisos');
      await admin.shut();
      await admin.getByText('Permisos guardados').waitFor({ state: 'detached' });
    };
    await level('todo');
    await sees(sur, ['Hipótesis', 'Huella norte'], []);
    // Cambiar «Lee» no movió «Escribe», y al revés.
    await team(admin);
    await admin.btn('Permisos por rol').click();
    const role = admin.locator('fieldset', { hasText: 'Navegante o rescatista' });
    const both = async () => [await role.getByLabel('Lee').inputValue(), await role.getByLabel('Escribe').inputValue()];
    assert.deepEqual(await both(), ['todo', 'cordada']);
    for (const [label, value, want] of [['Escribe', 'nada', ['todo', 'nada']], ['Lee', 'nada', ['nada', 'nada']], ['Escribe', 'todo', ['nada', 'todo']], ['Lee', 'cordada', ['cordada', 'todo']], ['Escribe', 'cordada', ['cordada', 'cordada']], ['Lee', 'todo', ['todo', 'cordada']]]) {
      const saved = admin.waitForResponse((r) => r.url().endsWith('/api/equipo') && r.ok());
      await role.getByLabel(label).selectOption(value);
      await saved;
      await admin.waitForFunction((w) => [...document.querySelectorAll('fieldset')].find((f) => f.textContent.includes('Navegante o rescatista')).querySelectorAll('select')[w[0] === 'Lee' ? 0 : 1].value === w[1], [label, value]);
      assert.deepEqual(await both(), want);
    }
    await admin.waitForFunction(() => !document.querySelector('.tostadas')?.textContent.includes('Permisos guardados'));
    await admin.shut();
    await sees(sur, ['Hipótesis', 'Huella norte'], []);
    await level('cordada');
    await cell(sur, 'Hipótesis').waitFor({ state: 'detached', timeout: 40_000 });
    assert.ok(!/Hipótesis|Huella norte/.test(await stored(sur)));

    // Teléfono perdido: sin acceso, deja de sincronizar.
    await team(admin);
    await cell(admin, 'Raúl').click();
    await admin.getByRole('switch', { name: /Con acceso/ }).click();
    await admin.btn('Guardar cambios').click();
    await cell(admin, 'sin acceso').waitFor();
    await sur.getByText(/La sesión terminó/).waitFor({ timeout: 40_000 });

    // Desde el sitio de GitHub o la app de Android, que viven en otra dirección: se pega la invitación.
    const site = await pages();
    try {
      const nav = await page(await browser.newContext(profile('Nadia')), 'Nadia', log);
      await nav.goto(site.url);
      await nav.getByLabel('Servidor o invitación').fill(`RAnav: acceso de Nadia (${who.nav.code})\n${who.nav.link}\n\nÁbrelo en el teléfono`);
      assert.equal(await nav.getByLabel('Tu código o nombre').inputValue(), who.nav.code);
      await nav.btn('Ingresar').click();
      await cell(nav, 'Op Cordadas').click();
      await (await mark(nav, 'Desde Android'))();
      await nav.idle();
      await nav.reload();
      await nav.locator('.barra').getByText('Al día').waitFor({ timeout: 20_000 });
      await sees(nav, ['Desde Android', 'Hipótesis', 'Huella norte'], []);
      await sees(lider, ['Desde Android'], []);
    } finally { site.close(); }
  },

  // Sin Starlink, sin computador y sin red móvil: cada quien trabaja en su teléfono y al volver se junta todo en el puesto.
  async sin_red(log) {
    const site = await pages();
    const files = mkdtempSync(join(tmpdir(), 'ranav-red-'));
    const keep = async (p, button) => { // guarda lo que entrega el navegador, con su nombre
      const w = p.waitForEvent('download');
      await p.btn(button).click();
      const d = await w;
      const to = join(files, d.suggestedFilename());
      await d.saveAs(to);
      assert.equal(execFileSync('python3', ['-I', '-m', 'zipfile', '-t', to]).toString().trim(), 'Done testing', 'otro programa abre el archivo');
      return to;
    };
    const inside = (f) => JSON.parse(execFileSync('python3', ['-I', '-c', 'import sys,zipfile; sys.stdout.buffer.write(zipfile.ZipFile(sys.argv[1]).read("paquete.json"))', f], { maxBuffer: 1 << 28 }).toString());
    const api = async (path, body, token) => (await fetch(`${BASE}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: JSON.stringify(body) })).json();
    const { token } = await api('/api/entrar', { name: 'Revisión', key: KEY, token: true });
    let op;
    const saved = async () => { // lo que hay de verdad en el servidor
      const r = await api('/api/sync', { cursor: 0, changes: [] }, token);
      return r.changes.filter((e) => e.op_id === op && !e.deleted && e.data.kind !== 'operation');
    };
    const table = (p) => p.locator('.datos').first().locator('dd').allTextContents();
    try {
      // En el puesto: operación, cordadas y personas.
      const pc = await phone('Puesto', log, { viewport: { width: 1280, height: 800 }, screen: { width: 1280, height: 800 }, deviceScaleFactor: 1, isMobile: false });
      await operate(pc, 'Op Sin Red');
      await pc.locator('.operacion-actual button').first().click();
      await pc.btn('Editar Op Sin Red').click();
      await pc.type_('Antecedentes', 'Reservado del mando');
      await pc.shut();
      await pc.more('Equipo');
      for (const n of ['Red Norte', 'Red Sur']) {
        await pc.btn('Agregar cordada').click();
        await pc.getByLabel('Nombre').fill(n);
        await pc.btn('Guardar cordada').click();
        await pc.getByRole('heading', { name: new RegExp(n) }).waitFor();
      }
      const prepare = async (name, role, team) => {
        await pc.btn('Agregar persona').click();
        await pc.getByLabel('Nombre').fill(name);
        await pc.locator('.campo', { hasText: /^Rol/ }).locator('select').selectOption({ label: role });
        const sel = pc.locator('.campo', { hasText: /^Cordada/ }).locator('select');
        await sel.selectOption({ label: (await sel.locator('option').allTextContents()).find((t) => t.endsWith(team)) });
        await pc.btn('Crear acceso').click();
        await pc.btn('Guardar archivo de acceso').waitFor();
        if (name === 'Renata') await pc.shot('60-preparar');
        const f = await keep(pc, 'Guardar archivo de acceso');
        await pc.btn('Listo').click();
        return f;
      };
      const access = { renata: await prepare('Renata', 'Navegante o rescatista', 'Red Norte'), saul: await prepare('Saúl', 'Navegante o rescatista', 'Red Sur'), julia: await prepare('Julia', 'Jefatura de cordada', 'Red Norte') };
      await pc.shut();
      await pc.idle();
      op = inside(access.renata).op;
      assert.ok(!readFileSync(access.renata).includes('Reservado') && !JSON.stringify(inside(access.renata)).includes('Reservado'), 'el archivo de un rescatista no lleva las notas del mando');
      assert.ok(JSON.stringify(inside(access.julia)).includes('Reservado'));

      // Cada teléfono abre su archivo sin haber tenido nunca contacto con el servidor.
      const start = async (name, file) => {
        const p = await page(await browser.newContext(profile(name)), name, log);
        await p.goto(site.url);
        await p.getByRole('heading', { name: 'Ingresar' }).waitFor();
        await p.evaluate(() => navigator.serviceWorker.ready.then(() => {})); // la app quedó guardada
        await p.context().setOffline(true);
        if (file) {
          await p.file('Abrir archivo de acceso', file);
          await p.btn(`Usar a nombre de ${name}`).waitFor();
          assert.ok(await p.btn('Juntar').isDisabled());
          if (name === 'Renata') await p.shot('61-acceso');
          await p.btn(`Usar a nombre de ${name}`).click();
          await p.btn('Juntar').click();
          await p.btn('Ver en el mapa').click();
          await p.locator('.barra').getByText('Op Sin Red').waitFor();
        } else await p.btn('Entrar como invitado').click();
        await p.getByText('± 6 m').waitFor();
        return p;
      };
      const [renata, saul, julia] = await Promise.all([start('Renata', access.renata), start('Saúl', access.saul), start('Julia', access.julia)]);
      const mark = async (p, name, dy) => { await p.walk(HOME.latitude + dy, HOME.longitude, 200); await p.btn('Marcar').click(); await p.type_('Nombre', name); };
      await mark(renata, 'Huella de Renata', 0.001);
      await renata.file('Tomar foto', picture);
      await renata.type_('Título', 'Suela');
      await renata.btn('Guardar').click();
      await renata.locator('.foto img').waitFor();
      await renata.shut();
      await mark(saul, 'Bastón de Saúl', -0.001);
      await saul.shut();
      await saul.btn('Búsqueda').click();
      await saul.getByRole('radio', { name: 'Abanico' }).click();
      await saul.type_(/^Ángulo a recorrer/, '120');
      await saul.locator('.hoja input[type=range]').fill('60');
      await saul.btn('Guardar búsqueda').click();
      await saul.getByText('72° de 120°').waitFor();
      await saul.shut();
      const share = async (p, options) => { await p.more('Exportar e importar'); await options?.(); const f = await keep(p, 'Guardar archivo'); await p.shut(); return f; };
      const take = async (p, ...list) => { await p.more('Exportar e importar'); await p.file('Elegir archivos', list); await p.getByRole('heading', { name: 'Juntar operación' }).waitFor(); await p.locator('.datos').first().waitFor(); };
      const join_ = async (p) => { await p.btn('Juntar').click(); await p.getByRole('heading', { name: 'Operación junta' }).waitFor(); const t = await p.locator('.junta li').allTextContents(); await p.shut(); return t; };

      // De teléfono a teléfono: la jefatura recibe a Renata, corrige su punto y agrega otro.
      const f1 = await share(renata);
      await take(julia, f1);
      assert.deepEqual(await table(julia), ['2', '0', '1', '1']);
      await julia.shot('62-juntar-telefono');
      await join_(julia);
      await julia.more('Elementos');
      await julia.locator('.fila', { hasText: 'Suela' }).click();
      await julia.locator('.foto img').waitFor();
      await julia.btn('Volver').click();
      await julia.locator('.fila', { hasText: 'Huella de Renata' }).click();
      await julia.type_('Notas', 'Confirmada por Julia');
      await julia.shut();
      await mark(julia, 'Campamento de Julia', 0.002);
      await julia.shut();
      const f3 = await share(julia);
      // Saúl es de la otra cordada: abre el archivo y no recibe nada ajeno.
      await take(saul, f1);
      await saul.getByText('2 elementos son de otras cordadas y tu rol no permite verlos: no se guardan.').waitFor();
      assert.deepEqual((await table(saul)).slice(0, 2), ['0', '0']);
      await join_(saul);
      assert.ok(!/Renata|Suela/.test(await saul.evaluate(() => new Promise((ok) => { const r = indexedDB.open('ranav'); r.onsuccess = () => { const q = r.result.transaction('entities').objectStore('entities').getAll(); q.onsuccess = () => ok(JSON.stringify(q.result)); }; }))));
      const f2 = await share(saul);

      // Alguien que nunca fue registrado trabajó con su propia operación.
      const pedro = await start('Pedro');
      await operate(pedro, 'Búsqueda de Pedro');
      await mark(pedro, 'Mochila de Pedro', 0.003);
      await pedro.shut();
      const f4 = await share(pedro, async () => { assert.ok(await pedro.btn('Guardar archivo').isDisabled(), 'pide el nombre antes de entregar'); await pedro.type_('Tu nombre', 'Pedro'); });

      // Todo llega al puesto. Los archivos cortados o de otra cosa se avisan.
      const cut = join(files, 'cortado.ranav');
      writeFileSync(cut, readFileSync(f3).subarray(0, 900));
      const flip = readFileSync(f1);
      const photoAt = Number(execFileSync('python3', ['-I', '-c', 'import sys,zipfile; print(next(i.header_offset for i in zipfile.ZipFile(sys.argv[1]).infolist() if i.filename.startswith("fotos/")))', f1]));
      flip[photoAt + 500] ^= 1; // un bit de la foto
      const flipped = join(files, 'foto-alterada.ranav');
      writeFileSync(flipped, flip);
      await take(pc, flipped);
      assert.match((await join_(pc))[0], /1 foto llegó dañada: pídelas otra vez/);
      await take(pc, f1, f2, f3, f4, cut);
      await pc.getByText('El archivo está dañado o incompleto: pide que lo envíen de nuevo').waitFor();
      const row = pc.locator('section', { has: pc.getByRole('heading', { name: 'Búsqueda de Pedro' }) });
      await row.locator('.campo', { hasText: 'Juntar en' }).locator('select').selectOption({ label: '«Op Sin Red», si es la misma búsqueda' });
      await row.locator('.campo', { hasText: '¿De quién es?' }).locator('select').selectOption({ label: 'Red Sur' });
      await pc.waitForTimeout(500);
      await pc.shot('63-juntar-puesto');
      const said = await join_(pc);
      assert.match(said[0], /0 elementos nuevos, 1 foto\./, said.join(' | '));
      assert.match(said[1], /2 elementos nuevos/);
      assert.match(said[2], /1 elemento nuevo, 1 actualizado/);
      assert.match(said[3], /1 elemento nuevo/);
      await pc.idle();

      const all = await saved();
      const teams = Object.fromEntries((await (await fetch(`${BASE}/api/equipo`, { headers: { authorization: `Bearer ${token}` } })).json()).cordadas.map((c) => [c.id, c.name]));
      const show = (l) => l.map((e) => [e.data.name, e.updated_by.replace(/C\d+-/, ''), teams[e.cordada]].join(' · ')).sort();
      assert.deepEqual(show(all), ['Abanico 1 · R1 Saúl · Red Sur', 'Bastón de Saúl · R1 Saúl · Red Sur', 'Campamento de Julia · J1 Julia · Red Norte', 'Huella de Renata · J1 Julia · Red Norte',
        'Mochila de Pedro · Pedro (entregó Puesto) · Red Sur', 'Suela · R1 Renata · Red Norte']);
      const fan = all.find((e) => e.data.kind === 'search').data;
      assert.deepEqual([fan.pattern.type, fan.pattern.angle, fan.progress], ['abanico', 120, 60], 'la búsqueda conserva sus parámetros');
      const image = await fetch(`${BASE}/api/archivos/${all.find((e) => e.data.kind === 'photo').id}`, { headers: { authorization: `Bearer ${token}` } });
      assert.ok(image.ok && (await image.arrayBuffer()).byteLength > 1000, 'la foto llegó al servidor');

      // Repetir los archivos no cambia nada.
      await take(pc, f1, f2, f3);
      for (const d of await pc.locator('.datos').all()) assert.deepEqual((await d.locator('dd').allTextContents()).filter((_, i) => i !== 2), ['0', '0', '0']);
      await join_(pc);
      await pc.idle();
      assert.deepEqual(await saved(), all);

      // Vuelve la señal: Renata edita su punto y su teléfono entra solo, con la clave del archivo.
      await renata.more('Elementos');
      await renata.locator('.fila', { hasText: 'Huella de Renata' }).click();
      await renata.type_('Nombre', 'Huella de Renata, talla 41');
      await renata.shut();
      await renata.context().setOffline(false);
      await renata.idle();
      const last = await saved();
      assert.equal(last.length, all.length);
      const mine = last.find((e) => e.data.name === 'Huella de Renata, talla 41');
      assert.match(mine.updated_by, /R1 Renata$/);
      await saul.context().setOffline(false);
      await saul.idle();
      assert.ok(!/Renata|Suela|Julia/.test(await (async () => { await saul.more('Elementos'); return saul.locator('.hoja').textContent(); })()));
      await saul.getByText('Mochila de Pedro').waitFor();
      assert.equal((await saved()).length, all.length, 'los mismos registros por los dos caminos no se duplican');
      await pc.more('Elementos');
      await pc.getByText('Huella de Renata, talla 41').waitFor({ timeout: 40_000 });
      await pc.shot('64-puesto-junto');
    } finally {
      site.close();
      rmSync(files, { recursive: true, force: true });
    }
  },

  async registros(log) {
    // Perfil en disco: lo guardado debe sobrevivir a que maten el navegador completo.
    const disk = join(data, 'perfil-iris');
    const boot = async () => page(await chromium.launchPersistentContext(disk, { executablePath: process.env.CHROMIUM, ...profile('Iris') }), 'Iris', log);
    const p = await boot();
    await p.goto(BASE);
    await p.enter();
    await p.getByRole('heading', { name: 'Operaciones' }).waitFor();
    await operate(p, 'Op Reservada');
    await p.btn('Marcar').click();
    await p.type_('Nombre', 'Hallazgo secreto');
    await p.shut();
    await p.idle();

    await p.more('Ajustes');
    await p.btn('Cuadrícula').click();
    await p.shut();

    // Fallas reales: archivo dañado, GPS sin posición, servidor caído, error del programa y cierre brusco.
    const bad = join(data, 'familia-perez.gpx');
    writeFileSync(bad, '<gpx><wpt lat="-36.02');
    await p.more('Exportar e importar');
    await p.file('Elegir archivos', bad);
    await p.locator('.tostadas .error').first().waitFor();
    await p.shut();
    await p.context().setGeolocation(null);
    await p.waitForTimeout(500);
    await p.context().setGeolocation(HOME);
    await p.route('**/api/sync', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"Falla del servidor"}' }));
    await p.btn('Marcar').click();
    await p.shut();
    await p.locator('.enlace.error').waitFor({ timeout: 20_000 });
    await p.unroute('**/api/sync');
    log.expected = 'Falla en -36.0201234, -71.2001234';
    await p.evaluate((m) => { setTimeout(() => { throw new Error(m); }); }, log.expected);
    await p.btn('Grabar').click();
    await p.btn('Detener').waitFor();
    for (let i = 0; i <= 2; i++) await p.walk(HOME.latitude + i * 0.0005, HOME.longitude);

    // El teléfono se apaga de golpe: nada alcanza a despedirse. Se abre de nuevo y sin señal.
    const gone = p.context().waitForEvent('close');
    execFileSync('pkill', ['-9', '-f', disk]);
    await gone;
    const q = await boot();
    await q.context().setOffline(true);
    await q.goto(BASE);
    await q.getByText('Se retomó la grabación del recorrido').waitFor();
    await q.locator('.barra').getByText('Op Reservada').waitFor();
    await q.more('Ajustes');
    assert.equal(await q.btn('Cuadrícula').getAttribute('aria-pressed'), 'true', 'la referencia de norte sobrevive');
    await q.shut();
    const open = async () => { await q.more('Registros'); await q.getByRole('heading', { name: 'Registros' }).waitFor(); };
    const get = async () => { const w = q.waitForEvent('download'); await q.btn('Descargar').click(); const f = await w; assert.match(f.suggestedFilename(), /^ranav-registro-\d{4}-\d\d-\d\d\.txt$/); return readFileSync(await f.path(), 'utf8'); };
    await open();
    await q.getByText(/^Avisos y fallas \([1-9]/).click();
    await q.locator('.registro li.error').first().waitFor();
    assert.equal(await q.locator('.registro li.info').count(), 0);
    await q.shot('23-registros');
    const text = await get();
    for (const x of [/ERROR aviso .*XML no válido/, /AVISO gps .*Sin lectura: código 2/, /ERROR enlace .*500 Falla del servidor/, /ERROR app .*Error: Falla en \[coord\], \[coord\]/, /INFO +recorrido Comienza la grabación/, /AVISO recorrido Se retoma tras un cierre, con 3 puntos/, /INFO +datos +Crea waypoint/, /Navegador: Mozilla/]) assert.match(text, x);
    // El conteo informado es el de la base de datos del teléfono, leída aparte.
    const n = await q.evaluate(() => new Promise((ok) => { const r = indexedDB.open('ranav'); r.onsuccess = () => { const g = r.result.transaction('entities').objectStore('entities').getAll(); g.onsuccess = () => { r.result.close(); ok(g.result.filter((e) => e.data.kind === 'waypoint').length); }; }; }));
    assert.ok(n >= 2 && new RegExp(`\\nFichas: .*waypoint ${n}(,|\\n)`).test(text), `el registro debe informar ${n} puntos`);
    // Debe poder salir del equipo sin exponer la búsqueda. Sin la hora de cada línea: «20:10:36.021» no es la latitud 36.02.
    const exposes = (t, words) => { for (const l of t.replace(/\b\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+/g, '').split('\n')) for (const x of words) assert.ok(!l.includes(x), `el registro no debe incluir «${x}»: ${l}`); };
    exposes(text, [KEY, 'Reservada', 'secreto', 'perez', '36.02', '71.20', '301754', '6011594', 'Iris']);
    assert.ok(text.includes('== SERVIDOR ==\nNo se pudo obtener'), 'sin señal lo dice');
    if (process.env.EVIDENCIA) writeFileSync(join(process.env.EVIDENCIA, 'registro.txt'), text);

    // La sesión terminó mientras estaba sin señal: lleva al ingreso, y al ingresar está todo.
    await q.context().clearCookies();
    await q.context().setOffline(false);
    await q.getByText('La sesión terminó. Tus datos siguen en el teléfono').waitFor({ timeout: 40_000 });
    await q.getByRole('heading', { name: 'Ingresar' }).waitFor();
    await q.enter();
    await q.idle();
    await q.locator('.barra').getByText('Op Reservada').waitFor();
    if (!await q.getByRole('heading', { name: 'Registros' }).isVisible()) await open();
    const full = await get();
    assert.match(full, /== SERVIDOR ==\n[^]*INFO sincronización: \d+ recibidos/);
    exposes(full, [KEY, 'Reservada', 'secreto', '36.02', 'Iris']);
    await q.getByText(/^Todo \(/).click(); // el panel quedó abierto con su filtro mientras se ingresaba
    await q.getByRole('button', { name: 'Borrar registro' }).click();
    const cleared = await q.evaluate(() => Date.now());
    await q.locator('.confirmar').getByRole('button', { name: 'Borrar registro' }).click();
    await q.getByText('Registro borrado por el usuario').waitFor();
    // Nada anterior sobrevive, leído en la base del teléfono. Lo que la app anote después sí queda.
    const left = await q.evaluate(() => new Promise((ok) => { const r = indexedDB.open('ranav'); r.onsuccess = () => { const g = r.result.transaction('log').objectStore('log').getAll(); g.onsuccess = () => { r.result.close(); ok(g.result); }; }; }));
    assert.ok(left.some((e) => e.text === 'Registro borrado por el usuario'));
    assert.deepEqual(left.filter((e) => e.t < cleared), []);
  },

  async actualizacion(log) {
    // Un teléfono con los datos y ajustes de la primera versión conserva todo al actualizar.
    const p = await page(await browser.newContext(profile('Juan')), 'Juan', log);
    await p.goto(`${BASE}/api/salud`);
    await p.evaluate(() => new Promise((ok, no) => {
      const r = indexedDB.open('ranav', 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        d.createObjectStore('entities', { keyPath: 'id' });
        d.createObjectStore('blobs', { keyPath: 'id' });
        d.createObjectStore('kv');
        d.createObjectStore('live', { autoIncrement: true });
      };
      r.onerror = () => no(r.error);
      r.onsuccess = () => {
        const op = crypto.randomUUID();
        localStorage.setItem('operacion', op);
        localStorage.setItem('ajustes', JSON.stringify({ north: 'verdadero', local: true }));
        const t = r.result.transaction(['entities', 'kv'], 'readwrite');
        const add = (id, data) => t.objectStore('entities').put({ id, op_id: op, updated_at: 1, updated_by: 'Juan', deleted: false, rev: 0, dirty: true, data });
        add(op, { kind: 'operation', name: 'Op Antigua', notes: '', closed: false, created_at: 1 });
        add(crypto.randomUUID(), { kind: 'waypoint', name: 'Punto antiguo', pos: { lat: -36.02, lon: -71.2 }, category: 'otro', notes: '', created_at: 1 });
        t.oncomplete = () => { r.result.close(); ok(); };
        t.onerror = () => no(t.error);
      };
    }));
    await p.goto(BASE);
    for (const again of [false, true]) {
      if (again) await p.reload();
      await p.locator('.barra').getByText('Op Antigua').waitFor();
      await p.more('Elementos');
      await p.locator('.fila', { hasText: 'Punto antiguo' }).waitFor();
      await p.shut();
      await p.more('Ajustes');
      assert.equal(await p.btn('Verdadero').getAttribute('aria-pressed'), 'true');
    }
  },

  async mando(log) {
    const p = await phone('Mando', log, { viewport: { width: 1280, height: 800 }, screen: { width: 1280, height: 800 }, deviceScaleFactor: 1, isMobile: false });
    await operate(p, 'Op Mando');
    await p.more('Ajustes');
    await p.locator('.fila', { hasText: 'Colores y letra' }).click();
    await p.getByRole('radio', { name: /^Noche/ }).click();
    await p.shut();
    await p.btn('Búsqueda').click();
    await p.getByRole('radio', { name: 'Abanico' }).click();
    await p.waitForTimeout(2500);
    await p.shot('18-mando-noche');
  },

  // El puesto envía, los teléfonos suenan y el puesto ve quién confirmó. También con el teléfono sin señal.
  async ubicacion(log) {
    const api = async (path, body, token) => { const r = await fetch(`${BASE}${path}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) }); assert.ok(r.ok, `${path}: ${r.status}`); return r.status === 204 ? null : r.json(); };
    const { token } = await api('/api/entrar', { name: 'Puesto', key: KEY, token: true });
    const c = (await api('/api/equipo/cordadas', { name: 'Ubicación Norte' }, token)).id;
    const enter = async (name, role) => {
      const { person, key } = await api('/api/equipo/personas', { name, role, cordada: c }, token);
      const p = await page(await browser.newContext(profile(name)), name, log);
      await p.goto(`${BASE}/#codigo=${encodeURIComponent(person.code)}&clave=${key}`);
      await p.btn('Ingresar').click();
      await p.getByRole('heading', { name: 'Operaciones' }).waitFor();
      return Object.assign(p, { id: person.id, code: person.code });
    };
    /** Lo que el servidor sabe de una persona, sin pasar por la interfaz. */
    const known = async (p) => (await api('/api/ubicaciones', null, token)).find((m) => m.id === p.id).pos;
    const until = async (what, f, ms = 20_000) => { for (const t = Date.now(); Date.now() - t < ms; await new Promise((r) => setTimeout(r, 300))) { const v = await f(); if (v) return v; } assert.fail(`no ocurrió: ${what}`); };

    const pc = await phone('Puesto', log, { viewport: { width: 1280, height: 800 }, screen: { width: 1280, height: 800 }, deviceScaleFactor: 1, isMobile: false });
    await operate(pc, 'Op Ubicación');
    const nora = await enter('Nora', 'rescatista');
    const simon = await enter('Simón', 'jefe');

    // Apagada de fábrica: nada sale del teléfono sin que la persona lo decida.
    await nora.waitForTimeout(3000);
    assert.equal(await known(nora), null);
    await nora.more('Mi ubicación');
    const toggle = nora.getByRole('switch', { name: /Compartir con el Puesto de Comando/ });
    assert.equal(await toggle.getAttribute('aria-checked'), 'false');
    await nora.btn('30 s').click();
    await toggle.click();
    await nora.getByText(/Llegando al puesto/).waitFor();
    await nora.shot('90-mi-ubicacion');
    const first = await until('llega al servidor', () => known(nora));
    assert.ok(Math.abs(first.lat - HOME.latitude) < 1e-6 && Math.abs(first.lon - HOME.longitude) < 1e-6, JSON.stringify(first));
    assert.equal(first.cada, 30);

    // El puesto la ve en la lista y en el mapa, y se abre tocándola.
    await pc.more('Rescatistas en terreno');
    await pc.getByText('No comparten').waitFor();
    await pc.getByText(/Simón/).waitFor();
    await pc.locator('.fila', { hasText: 'Nora' }).getByText(/recién · ± 6 m/).click();
    await pc.btn('Ver en el mapa').click();
    await pc.waitForTimeout(2500);
    await pc.shot('91-equipo-en-mapa');
    await pc.mouse.click(640, 400);
    await pc.getByRole('heading', { name: `${nora.code} Nora` }).waitFor();
    await pc.getByText(/Medida/).waitFor();

    // Camina: la posición nueva llega sola al puesto, sin tocar nada.
    await nora.walk(HOME.latitude + 0.01, HOME.longitude);
    const t = Date.now();
    await until('llega la posición nueva', async () => Math.abs((await known(nora)).lat - HOME.latitude - 0.01) < 1e-6, 45_000);
    console.log(`  la posición nueva tardó ${Math.round((Date.now() - t) / 1000)} s en llegar, con envío cada 30 s`);

    // Ni la jefatura de cordada ve la ubicación de los demás.
    await simon.more('Mi ubicación');
    await simon.btn('Cerrar').click();
    await simon.getByRole('button', { name: 'Más', exact: true }).click();
    assert.equal(await simon.getByText('Rescatistas en terreno').count(), 0);

    // Sin señal: el teléfono lo dice, y al volver envía solo.
    await nora.context().setOffline(true);
    await nora.walk(HOME.latitude + 0.02, HOME.longitude);
    await nora.getByText(/Sin conexión con el puesto/).waitFor({ timeout: 45_000 });
    assert.ok(Math.abs((await known(nora)).lat - HOME.latitude - 0.01) < 1e-6, 'el puesto conserva la última que llegó');
    await nora.context().setOffline(false);
    await until('se recupera sola', async () => Math.abs((await known(nora)).lat - HOME.latitude - 0.02) < 1e-6, 30_000);

    // Se apaga sin señal: queda pendiente y se borra al volver, aunque se cierre la app entremedio.
    await nora.context().setOffline(true);
    await toggle.click();
    await nora.waitForTimeout(1000);
    assert.ok(await known(nora), 'sin señal el servidor todavía no se entera');
    await nora.reload();
    await nora.locator('.operacion-actual').waitFor();
    await nora.context().setOffline(false);
    await until('se borra del servidor', async () => (await known(nora)) === null, 45_000);
    await pc.more('Rescatistas en terreno');
    await pc.getByText('Nadie está compartiendo su ubicación').waitFor({ timeout: 15_000 });

    // Al cerrar sesión deja de compartir.
    await simon.getByText('Mi ubicación').click();
    await simon.getByRole('switch', { name: /Compartir con el Puesto de Comando/ }).click();
    await until('Simón comparte', () => known(simon));
    await simon.btn('Cerrar').click();
    await simon.more('Equipo');
    await simon.btn('Cerrar sesión').click();
    await until('se borra al salir', async () => (await known(simon)) === null);
  },

  async avisos(log) {
    const api = async (path, body, token) => { const r = await fetch(`${BASE}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: JSON.stringify(body) }); return r.status === 204 ? null : r.json(); };
    const { token } = await api('/api/entrar', { name: 'Puesto', key: KEY, token: true });
    const cordada = async (name) => (await api('/api/equipo/cordadas', { name }, token)).id;
    const [este, oeste] = [await cordada('Avisos Este'), await cordada('Avisos Oeste')];
    const enter = async (name, c) => {
      const { person, key } = await api('/api/equipo/personas', { name, role: 'rescatista', cordada: c }, token);
      const ctx = await browser.newContext(profile(name));
      // Cuenta los tonos que de verdad se piden al parlante, y las vibraciones.
      await ctx.addInitScript(() => {
        window.__tonos = 0; window.__vibra = []; window.__audio = [];
        window.AudioContext = class extends AudioContext { constructor(...a) { super(...a); window.__audio.push(this); } };
        delete AbortSignal.any; // los navegadores internos de Android 14 y anteriores sin actualizar no la tienen
        const start = OscillatorNode.prototype.start;
        OscillatorNode.prototype.start = function (...a) { window.__tonos++; return start.apply(this, a); };
        navigator.vibrate = (v) => { window.__vibra.push(v); return true; };
      });
      const p = await page(ctx, name, log);
      await p.goto(`${BASE}/#codigo=${encodeURIComponent(person.code)}&clave=${key}`);
      await p.btn('Ingresar').click();
      await p.getByRole('heading', { name: 'Operaciones' }).waitFor();
      return Object.assign(p, { code: person.code });
    };
    const pc = await phone('Puesto', log, { viewport: { width: 1280, height: 800 }, screen: { width: 1280, height: 800 }, deviceScaleFactor: 1, isMobile: false });
    await pc.evaluate(() => { window.__tonos = 0; const start = OscillatorNode.prototype.start; OscillatorNode.prototype.start = function (...a) { window.__tonos++; return start.apply(this, a); }; });
    await operate(pc, 'Op Avisos');
    const ester = await enter('Ester', este);
    const omar = await enter('Omar', oeste);
    await ester.waitForFunction(() => window.__audio.length === 1 && window.__audio[0].state === 'suspended', null, { timeout: 5000 }); // el sonido no queda encendido sin nada que sonar
    await pc.more('Avisos');
    const write = async (kind, to, text) => {
      await pc.getByLabel('Tipo').selectOption({ label: kind });
      const sel = pc.locator('.campo', { hasText: /^Para/ }).locator('select');
      await sel.selectOption({ label: (await sel.locator('option').allTextContents()).find((t) => t.endsWith(to)) });
      await pc.getByLabel('Mensaje').fill(text);
      await pc.btn('Enviar aviso').click();
    };
    const dialog = (p) => p.getByRole('alertdialog');

    // Urgente a una sola cordada, con posición: llega en segundos, suena, y a la otra no le aparece.
    await pc.getByRole('switch', { name: /Adjuntar el centro/ }).click();
    const t = Date.now();
    await write('Alerta urgente', 'Avisos Este', 'Repliegue inmediato: crecida del estero');
    await dialog(ester).getByText('Repliegue inmediato: crecida del estero').waitFor({ timeout: 5000 });
    console.log(`  la alerta tardó ${Date.now() - t} ms en verse en el teléfono`);
    assert.equal(await ester.evaluate(() => window.__audio[0].state), 'running', 'el sonido se enciende para la alerta');
    assert.ok(await ester.evaluate(() => window.__tonos) >= 6 && (await ester.evaluate(() => window.__vibra.length)) >= 1, 'suena y vibra');
    await ester.shot('70-alerta');
    const row = (name) => pc.locator('.acuses li', { hasText: name });
    await row('Ester').getByText('Le llegó, sin confirmar').waitFor();
    assert.equal(await row('Omar').count(), 0, 'la otra cordada no es destinataria');
    // Insiste hasta que alguien la confirme.
    const before = await ester.evaluate(() => window.__tonos);
    await ester.waitForFunction((n) => window.__tonos > n, before, { timeout: 8000 });
    // Tapa lo demás: no se puede seguir usando la app sin responder.
    assert.equal(await ester.evaluate(() => !!document.elementFromPoint(innerWidth / 2, innerHeight - 30).closest('.alerta-fondo')), true);
    await dialog(ester).getByRole('button', { name: 'Enterado y ver en el mapa' }).click();
    await dialog(ester).waitFor({ state: 'detached' });
    await ester.locator('.consulta').waitFor();
    await row('Ester').getByText(/^Enterado/).waitFor();
    await pc.getByText('Confirmaron 1 de 1').waitFor();
    await pc.shot('71-acuses');
    assert.equal(await dialog(omar).count(), 0);

    // Playwright sin conexión no corta los pedidos ya abiertos: al volver a la app, la espera vieja se descarta y la nueva ya no sale.
    const cut = async (p) => { await p.context().setOffline(true); await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await p.waitForTimeout(500); };
    // Sin señal: queda en el puesto como «aún no le llega», y aparece sola al volver. Se confirma sin red y el puesto se entera después.
    await cut(omar);
    await write('Instrucción', 'Todas las cordadas', 'Reunión en el puente a las 18:00');
    await dialog(ester).getByText('Reunión en el puente').waitFor({ timeout: 5000 });
    await row('Omar').getByText('Aún no le llega').waitFor();
    assert.equal(await dialog(omar).count(), 0);
    await omar.context().setOffline(false);
    await dialog(omar).getByText('Reunión en el puente').waitFor({ timeout: 20_000 });
    await row('Omar').getByText('Le llegó, sin confirmar').waitFor();
    await cut(omar);
    await dialog(omar).getByRole('button', { name: 'Enterado', exact: true }).click();
    await omar.waitForTimeout(1000);
    // Cerrar y abrir no la repite ni pierde la confirmación.
    await omar.context().setOffline(false);
    await omar.reload();
    await row('Omar').getByText(/^Enterado/).waitFor({ timeout: 20_000 });
    assert.equal(await dialog(omar).count(), 0);

    // Anulada antes de leerla: desaparece de la pantalla y queda marcada en la lista.
    await write('Alerta urgente', 'Avisos Oeste', 'Enviada por error');
    await dialog(omar).getByText('Enviada por error').waitFor({ timeout: 5000 });
    await pc.btn('Anular aviso').click();
    await dialog(omar).waitFor({ state: 'detached', timeout: 5000 });
    await omar.more('Avisos');
    await omar.getByText(/ANULADO/).waitFor();
    // Quien no es del mando lee, pero no envía.
    assert.equal(await omar.btn('Enviar aviso').count(), 0);
    await omar.shot('72-lista');
    // El equipo registra algo: el puesto se entera en segundos, sin tocar nada, y puede abrirlo.
    await pc.shut();
    await omar.shut();
    await omar.locator('.operacion-actual button').first().click();
    await omar.locator('.fila', { hasText: 'Op Avisos' }).click();
    const mark = async (p, name) => { await p.walk(HOME.latitude + 0.001, HOME.longitude, 200); await p.btn('Marcar').click(); await p.type_('Nombre', name); await p.shut(); };
    const tones = await pc.evaluate(() => window.__tonos);
    const t2 = Date.now();
    await mark(omar, 'Mochila azul');
    const card = pc.locator('.novedad');
    await card.getByText('Mochila azul').waitFor({ timeout: 10_000 });
    console.log(`  el registro tardó ${Date.now() - t2} ms en avisarse en el puesto`);
    assert.ok(await pc.evaluate(() => window.__tonos) > tones, 'suena en el puesto');
    assert.match(await card.textContent(), new RegExp(`${omar.code} Omar registró: punto`));
    await pc.shot('74-novedad');
    await pc.getByRole('button', { name: 'Avisos: 1 sin ver' }).waitFor();
    assert.equal(await ester.locator('.novedad').count(), 0, 'solo avisa en el mando');
    await card.getByRole('button').first().click();
    assert.equal(await pc.getByLabel('Nombre').inputValue(), 'Mochila azul');
    await pc.btn('Avisos').waitFor();
    // Lo que registra el propio puesto no se avisa, y con el interruptor apagado tampoco lo de los demás.
    await pc.shut();
    await mark(pc, 'Del puesto');
    await pc.waitForTimeout(3000);
    assert.equal(await card.count(), 0);
    await pc.btn('Avisos').click();
    await pc.getByRole('switch', { name: 'Avisar cuando registren algo' }).click();
    await mark(omar, 'Guante');
    await pc.waitForTimeout(4000);
    assert.equal(await card.count(), 0);
    // Sin servidor no finge que salió.
    await cut(pc);
    await write('Instrucción', 'Todas las cordadas', 'No debe salir');
    await pc.getByText(/^No se envió: sin conexión/).waitFor();
    assert.equal(await pc.getByLabel('Mensaje').inputValue(), 'No debe salir', 'conserva lo escrito');
  },

  // La ventana del computador: nada tapa la operación ni la coordenada, con cualquier letra, formato y tamaño.
  async puesto(log) {
    // Dos veces: como página web y como la ventana de Arch o Windows, que cambia la tarjeta.
    for (const ventana of [false, true]) {
    const pc = await phone(ventana ? 'Ventana' : 'Puesto', log, { viewport: { width: 1280, height: 800 }, screen: { width: 1920, height: 1080 }, deviceScaleFactor: 1, isMobile: false });
    if (ventana) {
      await pc.addInitScript(() => { window.ranavEscritorio = 'linux'; window.ipc = { postMessage() {} }; });
      await pc.reload();
      assert.equal(await pc.locator('.grabar').count(), 0, 'la ventana del computador no graba');
    }
    const name = 'Búsqueda Cajón del Achibueno sector alto';
    if (ventana) { // sin GPS: no hay precisión que esperar
      // Este servidor no tiene cuenta de administración: la ventana pide crearla, y deja seguir sin hacerlo.
      await pc.getByRole('heading', { name: 'Crear la cuenta de administrador' }).waitFor();
      await pc.btn('Volver al mapa').click();
      // Si alcanzó a sincronizar antes de recargar, abre en la operación de la primera vuelta; si no, en la lista.
      await pc.more(/^Operaciones/);
      await pc.getByPlaceholder(/^Búsqueda/).fill(name);
      await pc.btn('Crear operación').click();
      await pc.getByText(name).first().waitFor();
    } else await operate(pc, name);
    const bad = [];
    const check = async (where) => bad.push(...(await pc.evaluate(revisarTarjeta)).map((x) => `${ventana ? 'ventana' : 'web'} ${where}: ${x}`));
    await pc.btn('Más').click();
    for (const [width, height] of [[1280, 800], [1024, 680], [900, 600], [899, 600], [600, 700], [400, 500]]) {
      await pc.setViewportSize({ width, height });
      for (let i = 0; i < 5; i++) { // los cinco formatos
        await pc.waitForTimeout(150);
        await check(`${width}×${height}, ${await pc.locator('.coordenada').textContent()}`);
        await pc.locator('.lectura-pos').click();
      }
    }
    await pc.setViewportSize({ width: 1024, height: 680 });
    await pc.locator('.fila', { hasText: 'Ajustes' }).click();
    await pc.getByText('Colores y letra').first().click();
    const fonts = pc.getByRole('radiogroup', { name: 'Letra' }).getByRole('radio');
    const n = await fonts.count();
    assert.ok(n >= 4, `letras encontradas: ${n}`);
    for (let k = 0; k < n; k++) { await fonts.nth(k).click(); await pc.waitForTimeout(400); await check(`letra ${await fonts.nth(k).textContent()}`); }
    await pc.shot(ventana ? '73-puesto-ventana' : '73-puesto');
    assert.deepEqual(bad, []);
    }
  },
};

const server = spawn(bin, [], { env: { ...process.env, RANAV_DATOS: data, RANAV_WEB: `${root}web/dist`, RANAV_CLAVE: KEY, RANAV_DIRECCION: `127.0.0.1:${PORT}`, RUST_LOG: 'info' }, stdio: ['ignore', 'ignore', 'inherit'] });
let failed = 0;
try {
  for (let i = 0; !(await fetch(`${BASE}/api/salud`).then((r) => r.ok).catch(() => false)); i++) {
    if (i > 50) throw new Error('el servidor no respondió');
    await new Promise((r) => setTimeout(r, 200));
  }
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  const c = await browser.newPage({ viewport: { width: 400, height: 300 } });
  await c.setContent('<body style="background:#486b3d;color:#fff;font:40px sans-serif">Huella</body>');
  picture = join(data, 'foto.png');
  writeFileSync(picture, await c.screenshot());
  await c.close();

  const queue = Object.entries(scenarios).filter(([n]) => !process.argv[2] || process.argv.slice(2).includes(n));
  // «cordadas» cambia por un rato los permisos de un rol, y son los mismos del servidor donde «sin_red» comprueba qué ve cada uno: van por turnos.
  let turn = Promise.resolve();
  const inTurn = (run) => (log) => { const mine = turn.then(() => run(log)); turn = mine.catch(() => {}); return mine; };
  const worker = async () => {
    for (let job; (job = queue.shift());) {
      const name = job[0];
      const run = ['cordadas', 'sin_red', 'avisos'].includes(name) ? inTurn(job[1]) : job[1];
      const log = { pages: [], problems: [] };
      const t = Date.now();
      try {
        await run(log);
        assert.deepEqual(log.problems, [], 'errores en la consola');
        console.log(`✓ ${name} (${((Date.now() - t) / 1000).toFixed(1)} s)`);
      } catch (e) {
        failed++;
        console.error(`✗ ${name}\n${e.stack?.split('\n').filter((l) => !/node_modules|node:/.test(l)).slice(0, 14).join('\n')}`, log.problems.slice(0, 5));
        for (const [i, p] of log.pages.entries()) await p.shot(`fallo-${name}-${i}`).catch(() => {});
      }
      for (const p of log.pages) await p.context().close().catch(() => {});
    }
  };
  // El mapa se dibuja por software en la prueba: más de un teléfono por núcleo falsea los tiempos.
  await Promise.all(Array.from({ length: Math.min(4, Math.max(1, availableParallelism() - 1)) }, worker));
} catch (e) {
  failed++;
  console.error(e);
} finally {
  await browser?.close();
  server.kill();
  rmSync(data, { recursive: true, force: true });
}
console.log(failed ? `${failed} escenario(s) con fallas` : 'Todo correcto');
process.exit(failed ? 1 : 0);
