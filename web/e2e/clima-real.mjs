// Contrasta el pronóstico con el servicio verdadero: mismas consultas y misma lectura que la app.
// Uso: node e2e/clima-real.mjs (Node 22.18 o posterior). Termina con código 2 si la red agotó la cuota gratuita.
import assert from 'node:assert/strict';
import { alerts, cloudFrames, cloudIndexUrl, cloudUrl, compass, gridFor, gridPoints, gridUrl, parseGrid, parsePoint, pointUrl, sample, skyOf } from '../src/meteo.ts';

const LINARES = { lat: -36.02, lon: -71.2 };
const H = 3600_000;
async function json(url) {
  const r = await fetch(url, { headers: { origin: 'https://renecsc.github.io' } });
  if (r.status === 429) { console.log('SIN COMPROBAR: esta red agotó la cuota gratuita de Open-Meteo'); process.exit(2); }
  assert.equal(r.status, 200, await r.clone().text().then((t) => t.slice(0, 300)));
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
  return r.json();
}
const inside = (v, a, b, n) => { if (v !== null) assert.ok(v >= a && v <= b, `${n} = ${v}`); return v !== null; };

const xml = await (await fetch(cloudIndexUrl(Date.now()))).text();
const ts = cloudFrames(xml);
assert.ok(ts.length >= 4 && Date.now() - ts.at(-1) < 3 * H, xml.slice(0, 500));
const png = await fetch(cloudUrl(ts.at(-1)).replace('{z}', 5).replace('{y}', 19).replace('{x}', 9));
assert.equal(png.headers.get('content-type'), 'image/png');
console.log(`✓ satélite: ${ts.length} imágenes, la última de hace ${Math.round((Date.now() - ts.at(-1)) / 60_000)} min`);

const raw = await json(pointUrl(LINARES, 1300));
const f = parsePoint(raw);
assert.equal(f.hours.length, 123);
assert.equal(f.ele, 1300);
assert.ok(Math.abs(f.hours[3].t - Date.now()) <= H, 'las horas parten en la actual');
f.hours.forEach((h, i) => { if (i) assert.equal(h.t - f.hours[i - 1].t, H); });
const count = {};
for (const h of f.hours) {
  for (const [k, a, b] of [['temp', -40, 45], ['feels', -60, 50], ['humidity', 0, 100], ['rain', 0, 100], ['prob', 0, 100], ['snow', 0, 50], ['cloud', 0, 100], ['vis', 0, 200_000], ['wind', 0, 200], ['dir', 0, 360], ['gust', 0, 300], ['zero', -50, 6500], ['press', 940, 1060]]) if (inside(h[k], a, b, k)) count[k] = (count[k] ?? 0) + 1;
  assert.notEqual(skyOf(h.code).text, 'Sin dato', `código ${h.code}`);
}
for (const [k, n] of Object.entries(count)) assert.ok(n > 60, `${k}: solo ${n} horas con dato`);
assert.equal(Object.keys(count).length, 13, 'todas las variables traen datos');
assert.equal(raw.hourly_units.wind_speed_10m, 'km/h');
assert.equal(raw.hourly_units.freezing_level_height, 'm');
assert.equal(raw.hourly_units.visibility, 'm');
const n = f.hours[4];
console.log(`✓ punto: ${new Date(n.t).toISOString()} ${n.temp} °C, ${skyOf(n.code, n.day).text}, viento ${n.wind} km/h del ${compass(n.dir)}, ráfagas ${n.gust}, isoterma ${n.zero} m, visibilidad ${n.vis} m`);
console.log('  avisos:', alerts(f.hours.slice(4, 16), 1300).map((a) => a.kind).join() || 'ninguno');

const grid = gridFor([-73.2, -38.2, -69.2, -33.9]);
const cells = parseGrid(await json(gridUrl(grid)), grid);
assert.equal(cells.times.length, 51);
// Cada casilla queda en su lugar: una consulta aparte de un punto suelto da el mismo viento.
const k = 25, p = gridPoints(grid)[k];
const lone = parseGrid(await json(gridUrl({ west: p.lon, south: p.lat, step: grid.step, cols: 1, rows: 1 })), { ...grid, cols: 1, rows: 1 });
for (const i of [3, 20, 45]) {
  assert.ok(Math.abs(cells.u[i][k] - lone.u[i][0]) < 0.01 && Math.abs(cells.v[i][k] - lone.v[i][0]) < 0.01, `hora ${i}`);
  assert.ok(Math.abs(sample(grid, cells.gust[i], p.lat, p.lon) - lone.gust[i][0]) < 0.01);
}
console.log(`✓ mapa: ${grid.cols}×${grid.rows} puntos cada ${grid.step}°, 51 horas`);
