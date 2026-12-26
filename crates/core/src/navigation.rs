//! Rumbos, distancias, intersecciones y perfiles.

use crate::{
    coords::{norths, utm_of},
    datum::{Datum, WGS84},
    geodesy::{self, norm360},
    model::Pos,
    utm, Error, Result,
};
use serde::{Deserialize, Serialize};

#[derive(Serialize)]
pub struct Leg {
    pub distance_m: f64,
    pub true_bearing: f64,
    pub magnetic_bearing: f64,
    pub grid_bearing: f64,
    pub back_bearing: f64,
}

pub fn leg(from: &Pos, to: &Pos, time_ms: f64) -> Leg {
    let (distance_m, az) = geodesy::inverse(from, to);
    let n = norths(from.lat, from.lon, from.ele.unwrap_or(0.0), time_ms);
    Leg {
        distance_m,
        true_bearing: az,
        magnetic_bearing: norm360(az - n.declination),
        grid_bearing: norm360(az - n.convergence),
        back_bearing: norm360(az + 180.0),
    }
}

#[derive(Serialize)]
pub struct Fix {
    pub pos: Pos,
    /// Ángulo de corte: bajo 30° el resultado es poco fiable.
    pub cut_angle: f64,
    pub warnings: Vec<String>,
}

/// Corte de dos visuales con rumbo verdadero, cada una desde su punto.
/// Para ubicarse uno mismo (resección) se pasan los contrarrumbos.
pub fn intersect(p1: &Pos, b1: f64, p2: &Pos, b2: f64) -> Result<Fix> {
    let u1 = utm_of(p1.lat, p1.lon, Datum::Wgs84, None);
    let u2 = utm_of(p2.lat, p2.lon, Datum::Wgs84, Some(u1.zone));
    let dir = |b: f64, c: f64| {
        let (s, k) = (b - c).to_radians().sin_cos();
        (s, k)
    };
    let (d1, d2) = (dir(b1, u1.convergence), dir(b2, u2.convergence));
    let det = d1.1 * d2.0 - d1.0 * d2.1;
    let cut = det.abs().min(1.0).asin().to_degrees();
    if cut < 3.0 {
        return Err(Error::new("Las visuales son casi paralelas: no se cortan con precisión"));
    }
    let (de, dn) = (u2.easting - u1.easting, u2.northing - u1.northing);
    let t1 = (dn * d2.0 - de * d2.1) / det;
    let t2 = (dn * d1.0 - de * d1.1) / det;
    if t1 < 0.0 || t2 < 0.0 {
        return Err(Error::new("Las visuales se separan: revisa los rumbos o su sentido"));
    }
    if t1 > 100_000.0 {
        return Err(Error::new("El corte queda a más de 100 km"));
    }
    let (lat, lon) = utm::inverse(&WGS84, u1.zone, u1.south, u1.easting + d1.0 * t1, u1.northing + d1.1 * t1);
    let mut warnings = vec![];
    if cut < 30.0 {
        warnings.push(format!("Ángulo de corte de {cut:.0}°: la posición es poco confiable (ideal 60°–120°)"));
    }
    Ok(Fix { pos: Pos::new(lat, lon), cut_angle: cut, warnings })
}

#[derive(Deserialize, Clone, Copy)]
pub struct Pace {
    pub flat_kmh: f64,
    /// Metros de subida por hora adicional de marcha.
    pub ascent_m_per_h: f64,
}

impl Default for Pace {
    fn default() -> Self {
        Self { flat_kmh: 4.0, ascent_m_per_h: 500.0 }
    }
}

#[derive(Serialize)]
pub struct Stats {
    pub distance_m: f64,
    pub ascent_m: f64,
    pub descent_m: f64,
    pub min_ele: Option<f64>,
    pub max_ele: Option<f64>,
    /// Estimación tipo Naismith; no incluye descansos.
    pub time_h: f64,
    /// Distancia acumulada en cada punto, para dibujar el perfil.
    pub cumulative: Vec<f64>,
    /// Duración real si los puntos llevan hora (ms).
    pub duration_ms: Option<i64>,
}

pub fn stats(segments: &[Vec<Pos>], pace: Pace) -> Stats {
    // El ruido del GPS suma desnivel falso: solo cuentan cambios de 5 m o más.
    const HYST: f64 = 5.0;
    let (mut dist, mut up, mut down) = (0.0, 0.0, 0.0);
    let (mut min_ele, mut max_ele): (Option<f64>, Option<f64>) = (None, None);
    let mut cumulative = vec![];
    for seg in segments {
        let mut anchor: Option<f64> = None;
        for (i, p) in seg.iter().enumerate() {
            if i > 0 {
                dist += geodesy::inverse(&seg[i - 1], p).0;
            }
            cumulative.push(dist);
            if let Some(e) = p.ele {
                min_ele = Some(min_ele.map_or(e, |m| m.min(e)));
                max_ele = Some(max_ele.map_or(e, |m| m.max(e)));
                match anchor {
                    None => anchor = Some(e),
                    Some(a) if (e - a).abs() >= HYST => {
                        if e > a {
                            up += e - a;
                        } else {
                            down += a - e;
                        }
                        anchor = Some(e);
                    }
                    _ => {}
                }
            }
        }
    }
    let times = || segments.iter().flatten().filter_map(|p| p.t);
    Stats {
        distance_m: dist,
        ascent_m: up,
        descent_m: down,
        min_ele,
        max_ele,
        time_h: dist / 1000.0 / pace.flat_kmh.max(0.1) + up / pace.ascent_m_per_h.max(1.0),
        cumulative,
        duration_ms: times().max().zip(times().min()).map(|(a, b)| a - b),
    }
}
