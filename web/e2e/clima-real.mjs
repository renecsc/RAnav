// Contrasta el pronóstico con el servicio verdadero: mismas consultas y misma lectura que la app.
// Uso: node e2e/clima-real.mjs (Node 22.18 o posterior). Termina con código 2 si la red agotó la cuota gratuita.
import assert from 'node:assert/strict';
import { alerts, cloudFrames, cloudIndexUrl, cloudUrl, compass, consensus, gridFor, gridPoints, mapUrl, MODELS, parsePoint, parseRain, parseWind, pointRainUrl, pointUrl, sample, skyOf, totals, withModels } from '../src/meteo.ts';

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

/** Un servicio caído no oculta lo que diga el otro. */
let failed = false;
async function check(name, f) {
  try { await f(); } catch (e) { failed = true; console.error(`✗ ${name}`, e); }
}

await check('satélite', async () => {
  const xml = await (await fetch(cloudIndexUrl(Date.now()))).text();
  const ts = cloudFrames(xml);
  assert.ok(ts.length >= 4 && Date.now() - ts.at(-1) < 3 * H, xml.slice(0, 500));
  const png = await fetch(cloudUrl(ts.at(-1)).replace('{z}', 5).replace('{y}', 19).replace('{x}', 9));
  assert.equal(png.headers.get('content-type'), 'image/png', `${png.status} ${(await png.clone().text()).slice(0, 300)}`);
  console.log(`✓ satélite: ${ts.length} imágenes, la última de hace ${Math.round((Date.now() - ts.at(-1)) / 60_000)} min`);
});

await check('pronóstico', async () => {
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

  // Lluvia de los cinco modelos en el mismo lugar.
  const rains = await json(pointRainUrl(LINARES));
  const g = withModels(f, rains);
  MODELS.forEach(([m, name], j) => {
    const v = g.models[j].filter((x) => x !== null);
    assert.ok(v.length >= 48 && v.every((x) => x >= 0 && x < 100), `${name}: ${v.length} horas`);
    assert.equal(rains.hourly_units[`precipitation_${m}`], 'mm');
  });
  for (let i = 4; i < 48; i++) assert.equal(g.hours[i].of, 5, `hora ${i}: ${g.hours[i].of} modelos`);
  const day = totals(g.models, 4, 28);
  console.log(`✓ modelos, lluvia en 24 h: ${MODELS.map(([, n], j) => `${n} ${day[j]?.toFixed(1)}`).join(' · ')} → ${consensus(day).mid.toFixed(1)} mm`);

  // La pantalla de un teléfono a la escala en que se abre el mapa: puntos cada 0,1°.
  const grid = gridFor([-71.77, -36.96, -70.63, -35.07]);
  assert.equal(grid.step, 0.1);
  const pts = gridPoints(grid);
  const rainUrl = mapUrl('lluvia', pts);
  const list = await json(rainUrl);
  const rain = parseRain(list, grid);
  assert.equal(rain.times.length, 51);
  const distinct = new Set(list.map((c) => c.hourly.precipitation_ecmwf_ifs.join()));
  // Cada casilla queda en su lugar: una consulta aparte de un punto suelto da lo mismo.
  const k = 125, p = pts[k];
  const lone = await json(mapUrl('lluvia', [p]));
  for (const [j, [m]] of MODELS.entries()) for (const i of [3, 20, 45]) assert.ok(Math.abs(rain.by[j][i][k] - lone.hourly[`precipitation_${m}`][i]) < 1e-5, `${m} hora ${i}`);
  const wettest = Math.max(...rain.mid.flatMap((a) => [...a]));
  console.log(`✓ lluvia: ${grid.cols}×${grid.rows} = ${pts.length} puntos cada ${grid.step}°, 51 horas, dirección de ${rainUrl.length} letras; ${distinct.size} series distintas del modelo europeo; máximo ${wettest.toFixed(1)} mm/h`);

  // En Linares pueden ser puros ceros: se repite donde casi siempre llueve, y se exige que llueva.
  const south = { west: -74.6, south: -47.2, step: 0.1, cols: 6, rows: 6 };
  const sp = gridPoints(south);
  const wetList = await json(mapUrl('lluvia', sp));
  const wet = parseRain(wetList, south);
  assert.ok(Math.max(...wet.mid.flatMap((a) => [...a])) >= 0.5, 'llueve en la costa de Aysén');
  for (const c of [7, 22, 35]) {
    const alone = await json(mapUrl('lluvia', [sp[c]]));
    for (const [j, [m]] of MODELS.entries()) for (let i = 0; i < 45; i++) assert.ok(Math.abs(wet.by[j][i][c] - (alone.hourly[`precipitation_${m}`][i] ?? NaN)) < 1e-5, `${m} punto ${c} hora ${i}`);
  }
  const series = (m) => new Set(wetList.map((x) => x.hourly[`precipitation_${m}`].join())).size;
  console.log(`✓ Aysén: ${sp.length} puntos cada 0,1°, máximo ${Math.max(...wet.mid.flatMap((a) => [...a])).toFixed(1)} mm/h; series distintas: ${MODELS.map(([m, n]) => `${n} ${series(m)}`).join(', ')}`);

  const wide = gridFor([-73.2, -38.2, -69.2, -33.9]);
  const wp = gridPoints(wide);
  const wind = parseWind(await json(mapUrl('viento', wp)), wide);
  const q = wp[25];
  const w = parseWind([await json(mapUrl('viento', [q]))], { ...wide, cols: 1, rows: 1 });
  for (const i of [3, 20, 45]) {
    assert.ok(Math.abs(wind.u[i][25] - w.u[i][0]) < 0.01 && Math.abs(wind.v[i][25] - w.v[i][0]) < 0.01, `hora ${i}`);
    assert.ok(Math.abs(sample(wide, wind.gust[i], q.lat, q.lon) - w.gust[i][0]) < 0.01);
  }
  console.log(`✓ viento: ${wide.cols}×${wide.rows} puntos cada ${wide.step}°`);
});
process.exit(failed ? 1 : 0);
