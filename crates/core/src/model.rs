//! Entidades de una operación. El mismo JSON vive en el teléfono y en el servidor.

use crate::{Error, Result};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Pos {
    pub lat: f64,
    pub lon: f64,
    /// Altitud en metros.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ele: Option<f64>,
    /// Exactitud horizontal del GPS en metros.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub acc: Option<f64>,
    /// Instante de la lectura (ms Unix).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub t: Option<i64>,
}

impl Pos {
    pub fn new(lat: f64, lon: f64) -> Self {
        Self { lat, lon, ele: None, acc: None, t: None }
    }

    fn check(&self) -> Result<()> {
        let ok = self.lat.abs() <= 90.0 && self.lon.abs() <= 180.0; // también descarta NaN
        ok.then_some(()).ok_or_else(|| Error::new("Coordenada fuera de rango"))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    #[default]
    Planificada,
    EnCurso,
    Completada,
    Suspendida,
}

impl Status {
    pub fn label(self) -> &'static str {
        match self {
            Status::Planificada => "Planificada",
            Status::EnCurso => "En curso",
            Status::Completada => "Completada",
            Status::Suspendida => "Suspendida",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum FanStyle {
    /// La línea de rescatistas pivotea en torno al centro.
    #[default]
    Arcos,
    /// Un equipo sale y vuelve al centro cubriendo radios.
    Radiales,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Pattern {
    Rastrillo { polygon: Vec<Pos>, bearing: f64, spacing_m: f64, searchers: u32 },
    Espiral { center: Pos, spacing_m: f64, radius_m: f64, start_bearing: f64, clockwise: bool },
    Abanico {
        center: Pos,
        radius_m: f64,
        start_bearing: f64,
        angle: f64,
        clockwise: bool,
        spacing_m: f64,
        #[serde(default)]
        style: FanStyle,
    },
    Cuadrado { center: Pos, spacing_m: f64, legs: u32, start_bearing: f64, clockwise: bool },
    Corredor { path: Vec<Pos>, spacing_m: f64, searchers: u32 },
}

impl Pattern {
    pub fn label(&self) -> &'static str {
        match self {
            Pattern::Rastrillo { .. } => "Rastrillo",
            Pattern::Espiral { .. } => "Espiral",
            Pattern::Abanico { .. } => "Abanico",
            Pattern::Cuadrado { .. } => "Cuadrado expansivo",
            Pattern::Corredor { .. } => "Corredor",
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ControlPoint {
    /// Píxel en la imagen original.
    pub x: f64,
    pub y: f64,
    pub lat: f64,
    pub lon: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Search {
    pub name: String,
    pub pattern: Pattern,
    #[serde(default)]
    pub status: Status,
    /// Avance 0–100.
    #[serde(default)]
    pub progress: f64,
    #[serde(default)]
    pub team: String,
    /// A pie, K9, montado, dron…
    #[serde(default)]
    pub medium: String,
    #[serde(default)]
    pub target: String,
    /// Ancho efectivo de barrido, para estimar la probabilidad de detección.
    #[serde(default)]
    pub sweep_width_m: Option<f64>,
    #[serde(default)]
    pub speed_kmh: Option<f64>,
    #[serde(default)]
    pub started_at: Option<i64>,
    #[serde(default)]
    pub ended_at: Option<i64>,
    #[serde(default)]
    pub area_id: Option<String>,
    #[serde(default)]
    pub notes: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Payload {
    Operation {
        name: String,
        #[serde(default)]
        notes: String,
        #[serde(default)]
        closed: bool,
        created_at: i64,
    },
    Waypoint {
        name: String,
        pos: Pos,
        #[serde(default)]
        category: String,
        #[serde(default)]
        notes: String,
        created_at: i64,
    },
    Route {
        name: String,
        points: Vec<Pos>,
        #[serde(default)]
        notes: String,
        created_at: i64,
    },
    /// Recorrido grabado. Cada segmento es un tramo sin cortes de GPS.
    Track {
        name: String,
        segments: Vec<Vec<Pos>>,
        #[serde(default)]
        search_id: Option<String>,
        #[serde(default)]
        notes: String,
        created_at: i64,
    },
    Area {
        name: String,
        ring: Vec<Pos>,
        #[serde(default)]
        team: String,
        /// alta | media | baja
        #[serde(default)]
        priority: String,
        #[serde(default)]
        status: Status,
        #[serde(default)]
        notes: String,
        created_at: i64,
    },
    Search {
        #[serde(flatten)]
        search: Search,
        created_at: i64,
    },
    Photo {
        #[serde(default)]
        name: String,
        /// Sin posición mientras no se asocie a un punto.
        pos: Option<Pos>,
        /// Rumbo verdadero de la cámara al tomarla.
        #[serde(default)]
        heading: Option<f64>,
        #[serde(default)]
        waypoint_id: Option<String>,
        /// gps | exif | manual | punto
        #[serde(default)]
        source: String,
        #[serde(default)]
        mime: String,
        #[serde(default)]
        notes: String,
        created_at: i64,
    },
    /// Carta escaneada y calibrada con puntos de control.
    Overlay {
        name: String,
        mime: String,
        width: f64,
        height: f64,
        control: Vec<ControlPoint>,
        /// Esquinas NO, NE, SE, SO.
        corners: Vec<Pos>,
        #[serde(default)]
        rms_m: f64,
        created_at: i64,
        /// Falta en las cartas calibradas hasta la versión 0.5.0, que quedaron a otra escala.
        #[serde(default)]
        scale_ok: bool,
    },
}

const MAX_POINTS: usize = 200_000;

impl Payload {
    pub fn kind(&self) -> &'static str {
        match self {
            Payload::Operation { .. } => "operation",
            Payload::Waypoint { .. } => "waypoint",
            Payload::Route { .. } => "route",
            Payload::Track { .. } => "track",
            Payload::Area { .. } => "area",
            Payload::Search { .. } => "search",
            Payload::Photo { .. } => "photo",
            Payload::Overlay { .. } => "overlay",
        }
    }

    pub fn name(&self) -> &str {
        match self {
            Payload::Operation { name, .. }
            | Payload::Waypoint { name, .. }
            | Payload::Route { name, .. }
            | Payload::Track { name, .. }
            | Payload::Area { name, .. }
            | Payload::Photo { name, .. }
            | Payload::Overlay { name, .. } => name,
            Payload::Search { search, .. } => &search.name,
        }
    }

    pub fn track_points(&self) -> usize {
        match self {
            Payload::Track { segments, .. } => segments.iter().map(Vec::len).sum(),
            _ => 0,
        }
    }

    pub fn validate(&self) -> Result<()> {
        if self.name().chars().count() > 200 {
            return Err(Error::new("Nombre demasiado largo"));
        }
        let all = |pts: &[Pos], min: usize| -> Result<()> {
            if pts.len() < min || pts.len() > MAX_POINTS {
                return Err(Error::new(format!("Se necesitan al menos {min} puntos")));
            }
            pts.iter().try_for_each(Pos::check)
        };
        match self {
            Payload::Operation { .. } => Ok(()),
            Payload::Waypoint { pos, .. } => pos.check(),
            Payload::Route { points, .. } => all(points, 2),
            Payload::Track { segments, .. } => {
                if self.track_points() > MAX_POINTS {
                    return Err(Error::new("Recorrido demasiado largo"));
                }
                segments.iter().try_for_each(|s| all(s, 0))
            }
            Payload::Area { ring, .. } => all(ring, 3),
            Payload::Search { search, .. } => crate::patterns::generate(&search.pattern, search.progress).map(|_| ()),
            Payload::Photo { pos, .. } => pos.as_ref().map_or(Ok(()), Pos::check),
            Payload::Overlay { corners, .. } if corners.len() != 4 => Err(Error::new("La carta necesita 4 esquinas")),
            Payload::Overlay { corners, .. } => all(corners, 4),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Entity {
    pub id: String,
    pub op_id: String,
    pub updated_at: i64,
    #[serde(default)]
    pub updated_by: String,
    #[serde(default)]
    pub deleted: bool,
    #[serde(default)]
    pub rev: i64,
    pub data: Payload,
}
