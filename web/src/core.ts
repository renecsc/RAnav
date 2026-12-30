/** Envoltura con tipos del núcleo Rust compilado a WebAssembly. */
import init, * as w from './wasm/ranav_wasm.js';
import wasmUrl from './wasm/ranav_wasm_bg.wasm?url';
import type { ControlPoint, Entity, Pattern, PatternGeometry, Payload, Pos } from './types';

export const loadCore = () => init({ module_or_path: wasmUrl });

const J = JSON.stringify;

export interface Formatted { id: string; label: string; text: string }
export interface Parsed { lat: number; lon: number; detected: string; precision_m: number; warnings: string[] }
export interface Norths { declination: number; convergence: number; model_valid: boolean; zone: number }
export interface Sky { dawn: number | null; sunrise: number | null; noon: number; sunset: number | null; dusk: number | null; moon: number; waxing: boolean }
export interface Leg { distance_m: number; true_bearing: number; magnetic_bearing: number; grid_bearing: number; back_bearing: number }
export interface Stats {
  distance_m: number; ascent_m: number; descent_m: number; min_ele: number | null; max_ele: number | null;
  time_h: number; cumulative: number[]; duration_ms: number | null;
}
export interface GridLine { axis: 'E' | 'N'; value: number; label: string; points: Pos[] }
export interface Calibration { corners: Pos[]; rms_m: number; residuals_m: number[]; meters_per_px: number; warnings: string[] }
export interface PhotoMeta { lat: number | null; lon: number | null; ele: number | null; heading: number | null; taken_local: string | null }

export const parseCoord = (t: string, datum = 'wgs84', zone = 19): Parsed => JSON.parse(w.parse_coord(t, J({ datum, zone })));
export const formatAll = (p: Pos, zone?: number): Formatted[] => JSON.parse(w.format_coord(p.lat, p.lon, zone));
export const norths = (p: Pos, t = Date.now()): Norths => JSON.parse(w.norths(p.lat, p.lon, p.ele ?? 0, t));
/** Horas de luz del día local que contiene `t`. */
export const sky = (p: Pos, t: number): Sky => JSON.parse(w.sky(p.lat, p.lon, new Date(t).setHours(0, 0, 0, 0)));
export const leg = (a: Pos, b: Pos): Leg => JSON.parse(w.leg(J(a), J(b), Date.now()));
export const project = (p: Pos, bearing: number, m: number): Pos => JSON.parse(w.project(J(p), bearing, m));
export const intersect = (a: Pos, ba: number, b: Pos, bb: number): { pos: Pos; cut_angle: number; warnings: string[] } =>
  JSON.parse(w.intersect(J(a), ba, J(b), bb));
export const stats = (s: Pos[][], pace = { flat_kmh: 4, ascent_m_per_h: 500 }): Stats => JSON.parse(w.stats(J(s), J(pace)));
export const area = (r: Pos[]) => { const v = w.area(J(r)); return { m2: v[0], perimeter: v[1] }; };
export const pattern = (p: Pattern, progress: number): PatternGeometry => JSON.parse(w.pattern(J(p), progress));
export const pod = w.pod;
export const utmGrid = (b: [number, number, number, number], step: number, zone: number, datum: string): GridLine[] =>
  JSON.parse(w.utm_grid(...b, step, zone, datum));
export const calibrate = (c: ControlPoint[], width: number, height: number): Calibration => JSON.parse(w.calibrate(J(c), width, height));
export const decodeDem = w.decode_dem;
export const photoMeta = (b: Uint8Array): PhotoMeta => JSON.parse(w.photo_meta(b));
export const importFile = (name: string, b: Uint8Array): Payload[] => JSON.parse(w.import_file(name, b, Date.now()));
export const sign: (key: string, text: string) => string = w.sign;
export const checkPackage = (l: unknown[]): { entities: Entity[]; invalid: number } => JSON.parse(w.check_package(J(l)));
export const crc32: (seed: number, b: Uint8Array) => number = w.crc32;
export const validate = (p: Payload) => w.validate(J(p));

export function exportAs(format: string, ents: Entity[], photos: [string, Uint8Array][]): Uint8Array {
  const x = new w.Exporter(J(ents));
  try {
    for (const [id, b] of photos) x.add_photo(id, b);
    return x.run(format);
  } finally {
    x.free();
  }
}
