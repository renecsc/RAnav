import { useEffect, useState } from 'preact/hooks';
import { intersect, norths, project } from '../core';
import { elevation } from '../elevation';
import { Icon } from '../icons';
import { goTo, pickPoint, view } from '../map';
import { compassPoor, compassState, fix, headingAccuracy, startCompass, trueHeading } from '../sensors';
import { bearingText, dist, fmtCoord, fromTrue, msg, NORTH_NAME, num, probe, setting, settings, toTrue, type NorthRef } from '../state';
import type { Pos } from '../types';
import { Bearing, Choice, CoordInput, CoordTable, Facts, Num, PosPicker, Sheet, Text, Warn } from './bits';
import { navigate } from './detail';
import { quickMark } from './photo';

const NORTHS = [['magnetico', 'Magnético'], ['verdadero', 'Verdadero'], ['cuadricula', 'Cuadrícula']] as const;
const POINTS = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];
const signed = (v: number) => `${num(Math.abs(v), 1)}° al ${v >= 0 ? 'este' : 'oeste'}`;

/** Limbo con marcas cada 10°; gira para que el rumbo quede bajo el índice. */
export function Dial({ value }: { value: number }) {
  return (
    <svg class="limbo" viewBox="-100 -100 200 200" aria-hidden="true">
      <g transform={`rotate(${-value})`}>
        <circle r="92" />
        {Array.from({ length: 72 }, (_, i) => <line key={i} transform={`rotate(${i * 5})`} y1="-92" y2={i % 6 === 0 ? -78 : i % 2 === 0 ? -83 : -87} class={i === 0 ? 'norte' : ''} />)}
        {POINTS.map((p, i) => <text key={p} transform={`rotate(${i * 45}) translate(0 -64)`} class={i === 0 ? 'norte' : i % 2 ? 'menor' : ''}>{p}</text>)}
        <path class="aguja" d="M0 -50L9 0H-9z" />
        <path class="cola" d="M0 50L9 0H-9z" />
      </g>
      <path class="indice" d="M0 -99l7 14h-14z" />
    </svg>
  );
}

export function Compass() {
  const at = fix.value ?? view.value.center;
  const n = norths(at);
  const h = trueHeading();
  const north = settings.value.north;
  const [b, setB] = useState(0);
  useEffect(() => { void startCompass(); }, []);
  return (
    <Sheet title="Brújula" back={{ t: 'menu' }} tall>
      <Dial value={h === null ? 0 : fromTrue(h, at)} />
      <p class="rumbo-grande">{h === null ? '—' : bearingText(h, at)}<small>norte {NORTH_NAME[north]}</small></p>
      {compassState.value !== 'activa' && <p class="nota">{{
        apagada: 'El sensor está apagado.', denegada: 'El navegador bloqueó los sensores de movimiento. Permítelos en los ajustes del sitio.', sin_sensor: 'Este equipo no entrega lectura de brújula. Las conversiones de abajo funcionan igual.',
      }[compassState.value]}{compassState.value === 'denegada' || compassState.value === 'apagada' ? <button type="button" onClick={() => void startCompass()}>Activar brújula</button> : null}</p>}
      {(headingAccuracy.value ?? 0) > 20 && <Warn list={[`Sensor descalibrado (± ${Math.round(headingAccuracy.value!)}°): mueve el teléfono dibujando un 8`]} />}
      {compassPoor.value && <Warn list={['Sensor descalibrado: mueve el teléfono dibujando un 8 y aléjate de metales']} />}
      <p class="nota">Aléjate de radios, vehículos y objetos metálicos. Contrasta siempre con una brújula de mano.</p>
      <Choice label="Mostrar rumbos con norte" value={north} options={NORTHS} onChange={(v: NorthRef) => setting({ north: v })} />
      <Choice label="Unidad" value={settings.value.mils ? 'm' : 'g'} options={[['g', 'Grados'], ['m', 'Milésimas (6400)']]} onChange={(v) => setting({ mils: v === 'm' })} />
      <h3>Los tres nortes {fix.value ? 'donde estás' : 'en el centro del mapa'}</h3>
      <Facts rows={[['Declinación magnética', signed(n.declination)], ['Convergencia de cuadrícula', signed(n.convergence)], ['Modelo', `WMM2025${n.model_valid ? '' : ' (vencido)'}`]]} />
      <h3>Convertir un rumbo</h3>
      <Num label={`Rumbo leído, norte ${NORTH_NAME[north]}`} unit="°" wrap value={b} onChange={setB} />
      <Facts rows={NORTHS.map(([k, l]) => [l, `${num(fromTrue(toTrue(b, at), at, k), 1)}°`])} />
    </Sheet>
  );
}

export function Coords() {
  const [p, setP] = useState<Pos | null>(null);
  const [name, setName] = useState('');
  const [ele, setEle] = useState<number | null>(null);
  const [b, setB] = useState(() => toTrue(0, fix.value ?? view.value.center));
  const [d, setD] = useState(500);
  const pick = (q: Pos) => { setP(q); probe.value = q; goTo(q); setEle(null); void elevation(q).then(setEle); };
  return (
    <Sheet title="Coordenadas" back={{ t: 'menu' }}>
      <p class="nota">Escríbela como venga: UTM, MGRS, grados decimales, minutos o segundos.</p>
      <CoordInput button="Ver en el mapa" onPick={pick} />
      <div class="botones">
        <button type="button" disabled={!fix.value} onClick={() => pick(fix.value!)}><Icon n="ubicar" />Mi posición</button>
        <button type="button" onClick={async () => { const q = await pickPoint('Toca el punto a consultar'); if (q) pick(q); }}><Icon n="centrar" />Del mapa</button>
      </div>
      {p && <>
        <h3>En todos los formatos</h3>
        <CoordTable pos={p} />
        <p class="nota">Altitud del terreno: {ele === null ? 'sin datos' : `${num(ele)} m`}. Toca un formato para copiarlo.</p>
        <Text label="Nombre del punto" value={name} onChange={setName} />
        <div class="botones">
          <button type="button" class="acento" onClick={() => void quickMark(p, name)}><Icon n="marcar" />Guardar punto</button>
          <button type="button" onClick={() => navigate(name || 'Coordenada', [p])}><Icon n="ir" />Ir</button>
        </div>
        <h3>Proyectar desde aquí</h3>
        <Bearing label="Rumbo" value={b} at={p} onChange={setB} />
        <Num label="Distancia" unit="m" value={d} step={100} min={1} max={200000} onChange={setD} />
        <button type="button" onClick={() => pick(project(p, b, d))}><Icon n="ir" />Ir al punto proyectado</button>
      </>}
    </Sheet>
  );
}

const SCALES = [10_000, 25_000, 50_000, 100_000, 250_000];

export function ScaleTool() {
  const [den, setDen] = useState(50_000);
  const [cm, setCm] = useState(2);
  const m = (cm / 100) * den;
  return (
    <Sheet title="Escalas" back={{ t: 'menu' }}>
      <Choice label="Escala de la carta" value={String(den)} options={SCALES.map((s) => [String(s), `1:${num(s)}`] as const)} onChange={(v) => setDen(Number(v))} />
      <Num label="Otra escala, 1 a" value={den} step={5000} min={100} max={5_000_000} onChange={setDen} />
      <Num label="Medido en la carta" unit="cm" value={cm} step={0.1} min={0} max={500} onChange={setCm} />
      <Num label="En el terreno" unit="m" value={m} step={50} min={0} max={10_000_000} onChange={(v) => setCm((v / den) * 100)} />
      <Facts rows={[['1 cm equivale a', dist(den / 100)], ['1 mm equivale a', dist(den / 1000)], [`${num(cm, 1)} cm son`, dist(m)]]} />
      <p class="nota">La cuadrícula de 1 km mide {num(100_000 / den, 1)} cm en una carta 1:{num(den)}.</p>
    </Sheet>
  );
}

export function Triangulate() {
  const [mode, setMode] = useState<'objeto' | 'yo'>('objeto');
  const [a, setA] = useState<Pos | null>(null);
  const [b, setB] = useState<Pos | null>(null);
  const here = fix.value ?? view.value.center;
  const [ba, setBa] = useState(() => toTrue(0, here));
  const [bb, setBb] = useState(() => toTrue(0, here));
  let r: ReturnType<typeof intersect> | null = null;
  let err = '';
  if (a && b) try { const k = mode === 'yo' ? 180 : 0; r = intersect(a, (ba + k) % 360, b, (bb + k) % 360); } catch (e) { err = msg(e); }
  return (
    <Sheet title="Triangular" back={{ t: 'menu' }}>
      <Choice label="Qué ubicar" value={mode} options={[['objeto', 'Un objeto lejano'], ['yo', 'Mi posición']]} onChange={setMode} />
      <p class="nota">{mode === 'objeto' ? 'Toma el rumbo hacia el objeto desde dos lugares conocidos.' : 'Toma el rumbo hacia dos hitos que reconozcas en la carta. Sirve si falla el GPS.'}</p>
      <PosPicker label={mode === 'yo' ? 'Primer hito' : 'Primer lugar'} value={a} onChange={setA} />
      <Bearing label="Rumbo tomado" value={ba} at={a} onChange={setBa} />
      <PosPicker label={mode === 'yo' ? 'Segundo hito' : 'Segundo lugar'} value={b} onChange={setB} />
      <Bearing label="Rumbo tomado" value={bb} at={b} onChange={setBb} />
      {err && <p class="error" role="alert">{err}</p>}
      {r && <div class="leida"><b>{fmtCoord(r.pos)}</b><small>Ángulo de corte {num(r.cut_angle)}°</small><Warn list={r.warnings} /></div>}
      <div class="botones">
        <button type="button" class="acento" disabled={!r} onClick={() => { probe.value = r!.pos; goTo(r!.pos); }}><Icon n="centrar" />Ver</button>
        <button type="button" disabled={!r} onClick={() => void quickMark(r!.pos, mode === 'yo' ? 'Mi posición (resección)' : 'Objeto triangulado')}><Icon n="marcar" />Guardar</button>
      </div>
    </Sheet>
  );
}
