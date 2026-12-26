import { useEffect, useRef, useState } from 'preact/hooks';
import { stats, type Stats } from '../core';
import { terrain } from '../elevation';
import { dist, hours, num } from '../state';
import type { Pos } from '../types';
import { Facts } from './bits';

const W = 340, H = 130, L = 40, R = 8, T = 10, B = 22;

/** Perfil con altitud del terreno (DEM), no del GPS: es más estable en desnivel. */
export function Profile({ points, onHover }: { points: Pos[]; onHover?: (p: Pos | null) => void }) {
  const [data, setData] = useState<{ pts: Pos[]; s: Stats } | null>(null);
  const [at, setAt] = useState<number | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  // Por contenido: una sincronización trae el mismo trazado en un objeto nuevo.
  const key = JSON.stringify(points);
  useEffect(() => {
    let live = true;
    setData(null);
    const total = stats([points]).distance_m;
    void terrain(points, total).then((pts) => { if (live) setData({ pts, s: stats([pts]) }); });
    return () => { live = false; onHover?.(null); };
  }, [key]);

  if (!data) return <p class="nota">Calculando perfil…</p>;
  const { pts, s } = data;
  if (s.min_ele === null || s.max_ele === null) {
    return <p class="nota">Largo {dist(s.distance_m)}. Sin datos de altitud guardados aquí: descarga el relieve de la zona en «Mapas sin señal».</p>;
  }
  const missing = pts.some((p) => p.ele === undefined);
  const span = Math.max(s.max_ele - s.min_ele, 40);
  const step = [10, 20, 50, 100, 200, 500, 1000].find((x) => span / x <= 3) ?? 1000;
  const y0 = Math.floor(s.min_ele / step) * step;
  const y1 = Math.max(Math.ceil(s.max_ele / step) * step, y0 + step);
  const x = (d: number) => L + (d / (s.distance_m || 1)) * (W - L - R);
  const y = (e: number) => T + (1 - (e - y0) / (y1 - y0)) * (H - T - B);
  const valid = pts.map((p, i) => ({ i, e: p.ele, d: s.cumulative[i] })).filter((p): p is { i: number; e: number; d: number } => p.e !== undefined);
  const path = valid.map((p, k) => `${k ? 'L' : 'M'}${x(p.d).toFixed(1)} ${y(p.e).toFixed(1)}`).join('');
  const ticks = Array.from({ length: Math.round((y1 - y0) / step) + 1 }, (_, i) => y0 + i * step);
  const move = (cx: number) => {
    const r = svg.current!.getBoundingClientRect();
    const d = ((((cx - r.left) / r.width) * W - L) / (W - L - R)) * s.distance_m;
    const n = valid.reduce((a, b) => (Math.abs(b.d - d) < Math.abs(a.d - d) ? b : a));
    setAt(valid.indexOf(n));
    onHover?.(pts[n.i]);
  };
  const cur = at === null ? null : valid[at];
  const out = () => { setAt(null); onHover?.(null); };
  return (
    <div class="perfil">
      <p class="lectura" aria-live="polite">{cur ? <><b>{num(cur.e)} m</b> a {dist(cur.d)} del inicio</> : <><b>{num(s.min_ele)}–{num(s.max_ele)} m</b> de altitud</>}</p>
      <svg ref={svg} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Perfil de elevación: de ${num(s.min_ele)} a ${num(s.max_ele)} metros en ${dist(s.distance_m)}`}
        onPointerDown={(e) => move(e.clientX)} onPointerMove={(e) => move(e.clientX)} onPointerLeave={out}>
        {ticks.map((t) => <g key={t}><line class="guia" x1={L} x2={W - R} y1={y(t)} y2={y(t)} /><text x={L - 6} y={y(t) + 3.5} text-anchor="end">{num(t)}</text></g>)}
        <text x={L} y={H - 6}>0</text><text x={W - R} y={H - 6} text-anchor="end">{dist(s.distance_m)}</text>
        <path class="relleno" d={`${path}L${x(valid.at(-1)!.d)} ${y(y0)}L${x(valid[0].d)} ${y(y0)}Z`} />
        <path class="linea" d={path} />
        {cur && <g><line class="cursor" x1={x(cur.d)} x2={x(cur.d)} y1={T} y2={H - B} /><circle class="marca" cx={x(cur.d)} cy={y(cur.e)} r="4.5" /></g>}
      </svg>
      <Facts rows={[
        ['Largo', dist(s.distance_m)], ['Subida', `${num(s.ascent_m)} m`], ['Bajada', `${num(s.descent_m)} m`],
        ['Tiempo estimado', hours(s.time_h)],
      ]} />
      <p class="nota">Tiempo a 4 km/h más 1 h por cada 500 m de subida, sin descansos.{missing ? ' Faltan altitudes en parte del trazado.' : ''}</p>
    </div>
  );
}
