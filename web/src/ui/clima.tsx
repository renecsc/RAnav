/** Pronóstico de un lugar y mapa del tiempo. */
import { useEffect, useState } from 'preact/hooks';
import { sky, type Sky } from '../core';
import { busy, closeMap, failure, askedAt, forecastAt, frame, frames, layer, type Layer, loading, mapError, openMap, openSaved, place, playing, rainHere, refresh, show, windHere } from '../clima';
import { Icon } from '../icons';
import { pickPoint, view } from '../map';
import { alerts, compass, consensus, type Hour, type Kind, LIMITS, MODELS, RAIN, type Ramp, risks, skyOf, totals, WET, WIND } from '../meteo';
import { fix } from '../sensors';
import { dist, fmtCoord, num, panel } from '../state';
import type { Pos } from '../types';
import { Facts, Sheet, Warn } from './bits';

const HOUR = 3_600_000;
const clock = (t: number) => new Date(t).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit', hour12: false });
const dayKey = (t: number) => new Date(t).toDateString();
const dayName = (t: number) => (dayKey(t) === dayKey(Date.now()) ? 'Hoy' : dayKey(t) === dayKey(Date.now() + 24 * HOUR) ? 'Mañana' : new Date(t).toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric' }));
const span = (ms: number) => { const m = Math.round(Math.abs(ms) / 60_000); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`; };
const show0 = (v: number | null, unit: string, d = 0) => (v === null ? '—' : `${num(v, d)} ${unit}`);
const deg = (v: number | null) => (v === null ? '—' : `${num(v)}°`);
const Wind = ({ dir, size = 18 }: { dir: number | null; size?: number }) => (dir === null ? null
  : <svg class="veleta" width={size} height={size} viewBox="-10 -10 20 20" style={{ transform: `rotate(${dir + 180}deg)` }} aria-hidden="true"><path d="M0-9L6 7 0 3-6 7z" /></svg>);

function alertText(kind: Kind, from: number, h: Hour, now: number): string {
  const since = from <= now ? 'Ahora' : `Desde ${dayKey(from) === dayKey(now) ? 'las' : 'mañana a las'} ${clock(from)}`;
  const at = `a las ${clock(h.t)}`;
  switch (kind) {
    case 'tormenta': return `${since}: ${skyOf(h.code).text.toLowerCase()}. Evita filos, cumbres y árboles aislados`;
    case 'rafagas': return `${since}: ráfagas de hasta ${num(h.gust!)} km/h ${at}`;
    case 'nieve': return `${since}: nieve, hasta ${num(h.snow!, 1)} cm por hora ${at}`;
    case 'lluvia': return `${since}: lluvia de hasta ${num(h.rain!, 1)} mm por hora ${at}`;
    case 'niebla': return `${since}: visibilidad reducida a ${dist(h.vis!)} ${at}`;
    case 'isoterma': return `${since}: bajo 0 °C a tu altura. Isoterma en ${num(h.zero!)} m ${at}`;
    case 'frio': return `${since}: sensación de hasta ${num(h.feels!)} °C ${at}`;
    case 'calor': return `${since}: sensación de hasta ${num(h.feels!)} °C ${at}`;
  }
}

const mm = (v: number) => num(v, v < 10 ? 1 : 0);
const range = (lo: number, hi: number) => (mm(lo) === mm(hi) ? 'todos los modelos coinciden' : `entre ${mm(lo)} y ${mm(hi)} según el modelo`);
const between = (lo: number, hi: number) => (mm(lo) === mm(hi) ? '' : ` (${mm(lo)} a ${mm(hi)})`);
const agree = (wet: number, of: number) => (wet === 0 ? 'ningún modelo' : `${num(wet)} de ${num(of)} modelos`);

interface Bar { t: number; mid: number; lo: number; hi: number }
/** Lluvia por hora: barra, lo más probable; franja clara, de lo que da el modelo más seco al más lluvioso. */
function RainChart({ hours, sel, onPick }: { hours: Bar[]; sel?: number; onPick?: (i: number) => void }) {
  const H = 56;
  const top = Math.max(2, ...hours.map((h) => (h.hi >= 0 ? h.hi : 0)));
  const y = (v: number) => H - (Math.max(0, v || 0) / top) * H;
  const n = hours.length;
  const pick = (e: PointerEvent) => {
    if (!onPick || (e.type === 'pointermove' && !e.buttons)) return;
    const b = (e.currentTarget as Element).getBoundingClientRect();
    onPick(Math.min(n - 1, Math.max(0, Math.floor(((e.clientX - b.left) / b.width) * n))));
  };
  const nights = hours.map((h, i) => ({ i, d: new Date(h.t) })).filter(({ i, d }) => i > 0 && d.getHours() === 0);
  const peak = hours.reduce((a, h) => (h.mid > a.mid ? h : a), hours[0]);
  return (
    <figure class="lluvias">
      <svg viewBox={`0 0 ${n} ${H}`} preserveAspectRatio="none" role="img" aria-label={peak.mid >= WET ? `Lluvia por hora. Máximo ${mm(peak.mid)} milímetros a las ${clock(peak.t)}` : 'Lluvia por hora. Sin lluvia'} onPointerDown={pick} onPointerMove={pick}>
        <rect class="fondo" width={n} height={H} />
        {hours.map((h, i) => h.hi > 0 && <rect key={`r${i}`} class="rango" x={i + 0.08} width={0.84} y={y(h.hi)} height={y(h.lo) - y(h.hi)} />)}
        {hours.map((h, i) => h.mid > 0 && <rect key={i} class="barra-mm" x={i + 0.08} width={0.84} y={y(h.mid)} height={H - y(h.mid)} />)}
        {nights.map(({ i }) => <line key={i} x1={i} x2={i} y1={0} y2={H} vector-effect="non-scaling-stroke" />)}
        {sel !== undefined && <rect class="hora" x={sel} width={1} height={H} vector-effect="non-scaling-stroke" />}
      </svg>
      <figcaption><span class="tope">{mm(top)} mm/h</span>{nights.map(({ i, d }) => <span key={i} class="dia" style={{ left: `${(i / n) * 100}%` }}>{d.toLocaleDateString('es-CL', { weekday: 'short', day: 'numeric' })}</span>)}</figcaption>
    </figure>
  );
}

export function Weather() {
  const [day, setDay] = useState(0);
  const [, tick] = useState(0);
  const p: Pos = place.value ?? fix.value ?? view.value.center;
  useEffect(() => { void openSaved().then(() => refresh(p)); }, [p.lat.toFixed(2), p.lon.toFixed(2)]);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 60_000); return () => clearInterval(t); }, []);
  const now = Date.now();
  const f = forecastAt(p);
  const hours = f?.data.hours ?? [];
  // Cada dato resume la hora que termina en `t`: rige la hora en curso.
  const i = hours.findIndex((h) => h.t > now);
  const cur = i < 0 ? null : hours[i];
  const next = i < 0 ? [] : hours.slice(i, i + 12);
  const days = i < 0 ? [] : [...new Map(hours.slice(i).map((h) => [dayKey(h.t), h.t])).values()].slice(0, 5);
  const pick = async () => {
    const q = await pickPoint('Pronóstico de otro lugar');
    if (q) place.value = q;
    panel.value = { t: 'weather' };
  };
  return (
    <Sheet title="Clima" back={{ t: 'menu' }} tall>
      <p class="nota">{place.value ? 'Lugar elegido' : fix.value ? 'Tu posición' : 'Centro del mapa'} · <span class="mono">{fmtCoord(p)}</span>{f?.data.ele != null && ` · ${num(f.data.ele)} m s.n.m.`}</p>
      <div class="botones">
        <button type="button" class="acento" onClick={() => void openMap('lluvia', p)}><Icon n="lluvia" />Mapa del tiempo</button>
        {place.value ? <button type="button" onClick={() => { place.value = null; }}><Icon n="ubicar" />{fix.value ? 'Mi posición' : 'Centro del mapa'}</button> : <button type="button" onClick={() => void pick()}><Icon n="marcar" />Otro lugar</button>}
      </div>
      {failure.value && <p class="error" role="alert">{failure.value}.{f ? ' Se muestra el pronóstico guardado.' : ''}</p>}
      {loading.value && <p class="nota" aria-live="polite">Consultando el pronóstico…</p>}
      {f && <>
        <Warn list={[
          ...(now - f.at > 6 * HOUR ? [`Pronóstico de hace ${span(now - f.at)}: actualízalo cuando tengas señal`] : []),
          ...(f.away > 3000 ? [`Corresponde a un lugar a ${dist(f.away)} de aquí`] : []),
          ...(cur ? [] : ['El pronóstico guardado ya venció']),
        ]} />
        {cur && <>
          <div class="ahora">
            <Icon n={skyOf(cur.code, cur.day).icon} size={52} />
            <p><b>{deg(cur.temp)}</b><span>{skyOf(cur.code, cur.day).text} · sensación {deg(cur.feels)}</span></p>
            <p><b><Wind dir={cur.dir} size={26} />{num(cur.wind ?? NaN)}</b><span>km/h del {cur.dir === null ? '—' : compass(cur.dir)} · ráfagas {num(cur.gust ?? NaN)}</span></p>
          </div>
          <h3>Próximas 12 horas</h3>
          {alerts(next, f.data.ele).length ? <Warn list={alerts(next, f.data.ele).map((a) => alertText(a.kind, a.from, a.worst, now))} /> : <p class="nota">Sin avisos según los umbrales de abajo.</p>}
          <RainDay models={f.data.models} hours={hours} from={i} />
          <Facts rows={[
            ['Isoterma 0 °C', cur.zero === null ? '—' : `${num(cur.zero)} m${f.data.ele !== null ? ` (${cur.zero < f.data.ele ? 'bajo' : 'sobre'} este lugar)` : ''}`],
            ['Visibilidad', cur.vis === null ? '—' : dist(cur.vis)],
            ['Lluvia', `${show0(cur.rain, 'mm', 1)}${cur.prob === null ? '' : ` · ${cur.prob}% de probabilidad`}`],
            ['Humedad y nubosidad', `${show0(cur.humidity, '%')} · ${show0(cur.cloud, '%')}`],
            ['Presión a nivel del mar', `${show0(cur.press, 'hPa')}${trend(hours, i)}`],
          ]} />
        </>}
        {days.length > 0 && <>
          <h3>Hora a hora</h3>
          <div class="dias" role="tablist" aria-label="Día">{days.map((t, k) => <button type="button" role="tab" key={t} aria-selected={k === Math.min(day, days.length - 1)} onClick={() => setDay(k)}>{dayName(t)}</button>)}</div>
          <Hours hours={hours.slice(i).filter((h) => dayKey(h.t) === dayKey(days[Math.min(day, days.length - 1)]))} ele={f.data.ele} />
          <p class="nota">Viento: velocidad y ráfaga en km/h; la flecha apunta hacia donde sopla. 0 °C: altura de la isoterma en metros. En rojo, lo que pasa un umbral.</p>
        </>}
      </>}
      <Light p={p} t={days[Math.min(day, days.length - 1)] ?? now} />
      <button type="button" disabled={loading.value} onClick={() => void refresh(p, true)}><Icon n="descarga" />Actualizar pronóstico</button>
      <p class="nota">{f && `Consultado hace ${span(now - f.at)}. `}<a href="https://open-meteo.com/" target="_blank" rel="noreferrer">Weather data by Open-Meteo.com</a> (CC BY 4.0). Es un pronóstico, no una medición: el modelo promedia varios kilómetros y en filos y quebradas el viento puede ser mucho mayor. Consulta también los avisos oficiales de la Dirección Meteorológica de Chile.</p>
      <p class="nota">Umbrales referenciales: ráfagas desde {LIMITS.gust} km/h, lluvia desde {LIMITS.rain} mm por hora, visibilidad bajo {LIMITS.vis} m, sensación desde {LIMITS.cold} °C hacia abajo o {LIMITS.heat} °C hacia arriba, y cualquier nieve o tormenta. Para consultar se envía a Open-Meteo la ubicación redondeada a cerca de 1 km.</p>
    </Sheet>
  );
}

/** Lluvia de las próximas 24 horas, comparando modelos. */
function RainDay({ models, hours, from }: { models?: (number | null)[][]; hours: Hour[]; from: number }) {
  if (!models) return <p class="nota">Lluvia según un solo modelo: esta vez no se pudo comparar con otros.</p>;
  const each = totals(models, from, from + 24);
  const sum = consensus(each);
  if (!sum) return null;
  return <>
    <h3>Lluvia · próximas 24 horas</h3>
    <p class="total"><b>{mm(sum.mid)} mm</b> <span>{range(sum.lo, sum.hi)}</span></p>
    <RainChart hours={hours.slice(from, from + 48).map((h) => ({ t: h.t, mid: h.rain ?? NaN, lo: h.lo ?? NaN, hi: h.hi ?? NaN }))} />
    <Facts rows={MODELS.flatMap(([, name], k): [string, string][] => (each[k] === null ? [] : [[name, `${mm(each[k]!)} mm`]]))} />
    <p class="nota">Barra: valor central de los modelos en cada hora, para 48 horas. Franja clara: del más seco al más lluvioso. Mientras más coinciden, más confiable es el pronóstico.</p>
  </>;
}

function trend(hours: Hour[], i: number): string {
  const a = hours[i - 3]?.press, b = hours[i]?.press;
  if (a == null || b == null) return '';
  const d = b - a;
  return ` · ${Math.abs(d) < 1 ? 'estable' : `${d > 0 ? 'sube' : 'baja'} ${num(Math.abs(d), 1)} en 3 h`}`;
}

const Hours = ({ hours, ele }: { hours: Hour[]; ele: number | null }) => (
  <table class="horas">
    <thead><tr><th>Hora</th><th>Cielo</th><th>Lluvia</th><th>Viento</th><th>0 °C</th></tr></thead>
    <tbody>{hours.map((h) => {
      const r = risks(h, ele);
      const bad = (...k: Kind[]) => (k.some((x) => r.includes(x)) ? 'mal' : '');
      const s = skyOf(h.code, h.day);
      return (
        <tr key={h.t}>
          <th scope="row">{clock(h.t)}</th>
          <td class={bad('tormenta', 'niebla', 'frio', 'calor')}><span><Icon n={s.icon} size={22} /><span class="oculto">{s.text}</span>{deg(h.temp)}</span></td>
          <td class={bad('lluvia', 'nieve')}>{h.snow ? `${num(h.snow, 1)} cm` : h.rain ? `${num(h.rain, 1)} mm` : '–'}{h.prob ? <small>{h.prob}%</small> : null}</td>
          <td class={bad('rafagas')}><span><Wind dir={h.dir} />{h.wind === null ? '—' : num(h.wind)}<small>{h.gust === null ? '' : num(h.gust)}</small></span></td>
          <td class={bad('isoterma')}>{h.zero === null ? '—' : num(h.zero)}</td>
        </tr>
      );
    })}</tbody>
  </table>
);

function Light({ p, t }: { p: Pos; t: number }) {
  const s: Sky = sky(p, t);
  const now = Date.now();
  const today = dayKey(t) === dayKey(now);
  const c = (v: number | null) => (v === null ? 'no ocurre' : clock(v));
  const left = today && s.dusk !== null && now < s.dusk && now > (s.dawn ?? 0) ? `Quedan ${span(s.dusk - now)} de luz útil` : null;
  const phase = s.moon < 0.03 ? 'nueva' : s.moon > 0.97 ? 'llena' : s.waxing ? 'creciente' : 'menguante';
  return <>
    <h3>Luz · {dayName(t)}</h3>
    {left && <p class="luz">{left}</p>}
    <Facts rows={[['Primera luz', c(s.dawn)], ['Sale el sol', c(s.sunrise)], ['Se pone el sol', c(s.sunset)], ['Última luz', c(s.dusk)], ['Luna', `${phase}, ${Math.round(s.moon * 100)}% iluminada`]]} />
    <p class="nota">Se calcula en el teléfono, sin señal, para horizonte despejado: entre cerros el sol se oculta antes.</p>
  </>;
}

// ---------- Barra del mapa del tiempo ----------

const LAYERS: [Layer, string, string][] = [['lluvia', 'Lluvia', 'lluvia'], ['viento', 'Viento', 'viento'], ['nubes', 'Nubes', 'nube']];
const Legend = ({ ramp, unit }: { ramp: Ramp; unit: string }) => (
  <p class="leyenda" aria-label={`Escala en ${unit}`}>{ramp.map(([v, c], k) => <span key={v}><i style={{ background: `linear-gradient(90deg, ${c}, ${ramp[k + 1]?.[1] ?? c})` }} />{num(v, v < 1 || v % 1 ? 1 : 0)}</span>)}<span>{unit}</span></p>
);

export function WeatherBar() {
  const l = layer.value!;
  const ts = frames.value;
  const t = ts[Math.min(frame.value, ts.length - 1)];
  const w = windHere.value;
  const rain = l === 'lluvia' ? rainHere.value : null;
  const r = rain?.hours[Math.min(frame.value, ts.length - 1)];
  const now = Date.now();
  const old = askedAt.value !== null && now - askedAt.value > 6 * HOUR;
  const when = t === undefined ? '' : `${new Date(t).toLocaleDateString('es-CL', { weekday: 'short', day: 'numeric' })} ${clock(t)}`;
  const offset = t === undefined ? '' : Math.abs(t - now) < 30 * 60_000 && l !== 'nubes' ? 'ahora' : t > now ? `en ${span(Math.round((t - now) / HOUR) * HOUR)}` : `hace ${span(l === 'nubes' ? now - t : Math.round((now - t) / HOUR) * HOUR)}`;
  const text = l === 'nubes' ? 'Imagen real del satélite GOES'
    : l === 'lluvia' ? (!r || Number.isNaN(r.mid) ? 'Sin dato bajo la mira' : `Bajo la mira: ${r.mid < 0.05 ? 'sin lluvia' : `${mm(r.mid)} mm/h`}${r.hi >= WET ? between(r.lo, r.hi) : ''}${Number.isNaN(r.wet) ? '' : ` · ${agree(r.wet, r.of)}`}`)
    : !w || Number.isNaN(w.wind) ? 'Sin dato bajo la mira'
    : `Bajo la mira: ${num(w.wind)} km/h del ${compass(w.dir)}, ráfagas ${num(w.gust)}`;
  const go = (i: number) => { playing.value = false; frame.value = i; };
  return (
    <section class="dibujar tiempo" aria-label="Mapa del tiempo">
      <div class="capas-tiempo">
        {LAYERS.map(([k, n, i]) => <button type="button" key={k} aria-pressed={l === k} onClick={() => show(k)}><Icon n={i} size={20} />{n}</button>)}
        <button type="button" class="icono" aria-label="Cerrar mapa del tiempo" onClick={closeMap}><Icon n="cerrar" /></button>
      </div>
      {mapError.value && <p class="error" role="alert">{mapError.value}.{ts.length ? ' Se muestra lo último guardado.' : ''}</p>}
      <p><b>{t === undefined ? (busy.value ? 'Consultando…' : 'Sin datos') : `${l === 'nubes' ? 'Satélite' : 'Pronóstico'} · ${when} · ${offset}`}</b>
        <span aria-live={playing.value ? 'off' : 'polite'}>{t === undefined ? '' : old ? `Pronóstico de hace ${span(now - askedAt.value!)}. ${text}` : text}</span>
        {rain?.day && <span class="dia24">Próximas 24 h: {mm(rain.day.mid)} mm{between(rain.day.lo, rain.day.hi)}</span>}</p>
      <div class="linea">
        <button type="button" class="icono" aria-label={playing.value ? 'Pausar' : 'Reproducir'} disabled={ts.length < 2} onClick={() => { playing.value = !playing.value; }}><Icon n={playing.value ? 'pausa' : 'reproducir'} /></button>
        {rain && <RainChart hours={rain.hours} sel={frame.value} onPick={go} />}
        <input class={rain ? 'oculto' : ''} type="range" aria-label="Hora" min={0} max={Math.max(0, ts.length - 1)} value={frame.value} aria-valuetext={when} disabled={ts.length < 2} onInput={(e) => go(Number(e.currentTarget.value))} />
      </div>
      {l === 'lluvia' && <Legend ramp={RAIN} unit="mm/h" />}
      {l === 'viento' && <Legend ramp={WIND} unit="km/h" />}
      <p class="credito">{l === 'nubes' ? 'NASA EOSDIS GIBS · NOAA GOES-East. Al reproducir descarga unos 4 MB.' : <><a href="https://open-meteo.com/" target="_blank" rel="noreferrer">Weather data by Open-Meteo.com</a> · pronóstico, no radar{l === 'lluvia' && ' · entre paréntesis, del modelo más seco al más lluvioso'}</>}</p>
    </section>
  );
}
