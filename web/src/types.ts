export interface Pos { lat: number; lon: number; ele?: number; acc?: number; t?: number }
export type Status = 'planificada' | 'en_curso' | 'completada' | 'suspendida';

export type Pattern =
  | { type: 'rastrillo'; polygon: Pos[]; bearing: number; spacing_m: number; searchers: number }
  | { type: 'espiral'; center: Pos; spacing_m: number; radius_m: number; start_bearing: number; clockwise: boolean }
  | { type: 'abanico'; center: Pos; radius_m: number; start_bearing: number; angle: number; clockwise: boolean; spacing_m: number; style: 'arcos' | 'radiales' }
  | { type: 'cuadrado'; center: Pos; spacing_m: number; legs: number; start_bearing: number; clockwise: boolean }
  | { type: 'corredor'; path: Pos[]; spacing_m: number; searchers: number };

export interface Operation { kind: 'operation'; name: string; notes: string; closed: boolean; created_at: number }
export interface Waypoint { kind: 'waypoint'; name: string; pos: Pos; category: string; notes: string; created_at: number }
export interface Route { kind: 'route'; name: string; points: Pos[]; notes: string; created_at: number }
export interface Track { kind: 'track'; name: string; segments: Pos[][]; search_id: string | null; notes: string; created_at: number }
export interface Area { kind: 'area'; name: string; ring: Pos[]; team: string; priority: string; status: Status; notes: string; created_at: number }
export interface Search {
  kind: 'search'; name: string; pattern: Pattern; status: Status; progress: number; team: string; medium: string; target: string;
  sweep_width_m: number | null; speed_kmh: number | null; started_at: number | null; ended_at: number | null;
  area_id: string | null; notes: string; created_at: number;
}
export interface Photo {
  kind: 'photo'; name: string; pos: Pos | null; heading: number | null; waypoint_id: string | null;
  source: string; mime: string; notes: string; created_at: number;
}
export interface ControlPoint { x: number; y: number; lat: number; lon: number }
export interface Overlay {
  kind: 'overlay'; name: string; mime: string; width: number; height: number; control: ControlPoint[];
  corners: Pos[]; rms_m: number; created_at: number; scale_ok?: boolean;
}
export type Payload = Operation | Waypoint | Route | Track | Area | Search | Photo | Overlay;
export type Kind = Payload['kind'];

export interface Entity<P extends Payload = Payload> {
  id: string; op_id: string; updated_at: number; updated_by: string; deleted: boolean; rev: number; data: P;
  /** Solo en el teléfono: cambio pendiente de enviar y último rechazo del servidor. */
  dirty?: boolean; error?: string;
  /** Cordada dueña: su id, '*' para todas o '' para el mando. Falta si se creó sin servidor. */
  cordada?: string;
  /** Llegó en un archivo y aún no está en el servidor: firmada por su autor, o sin firma y a nombre de otro. */
  sobre?: Sobre; ajeno?: boolean;
}
export interface Sobre { de: string; texto: string; firma: string }

export interface PatternLine { points: Pos[]; phase: number; searcher: number; done: boolean }
export interface PatternGeometry {
  outline: Pos[]; covered: Pos[]; lines: PatternLine[]; labels: { pos: Pos; text: string; bearing: number | null }[];
  length_m: number; team_length_m: number; area_m2: number; phases: number; summary: string;
}
export interface MapSource {
  id: string; name: string; kind: 'dem' | 'raster' | 'vector'; minzoom: number; maxzoom: number; attribution: string; bulk: boolean; bounds?: number[]; note?: string;
}

export type LogLevel = 'info' | 'aviso' | 'error';
export interface LogEntry { t: number; level: LogLevel; area: string; text: string }
