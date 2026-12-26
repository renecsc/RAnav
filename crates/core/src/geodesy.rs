//! Geodésicas sobre el elipsoide WGS84 y un plano local para dibujar patrones.

use crate::model::Pos;
use geographiclib_rs::{DirectGeodesic, Geodesic, InverseGeodesic, PolygonArea, Winding};
use std::sync::OnceLock;

fn geod() -> &'static Geodesic {
    static G: OnceLock<Geodesic> = OnceLock::new();
    G.get_or_init(Geodesic::wgs84)
}

pub fn norm360(d: f64) -> f64 {
    let x = d.rem_euclid(360.0);
    if x >= 360.0 { 0.0 } else { x }
}

/// Distancia en metros y rumbo verdadero inicial.
pub fn inverse(a: &Pos, b: &Pos) -> (f64, f64) {
    let (s, az, _, _): (f64, f64, f64, f64) = geod().inverse(a.lat, a.lon, b.lat, b.lon);
    (s, norm360(az))
}

pub fn direct(p: &Pos, bearing: f64, dist: f64) -> Pos {
    let (lat, lon): (f64, f64) = geod().direct(p.lat, p.lon, bearing, dist);
    Pos::new(lat, lon)
}

pub fn length(pts: &[Pos]) -> f64 {
    pts.windows(2).map(|w| inverse(&w[0], &w[1]).0).sum()
}

/// Área (m²) y perímetro (m) de un anillo; no hace falta repetir el primer punto.
pub fn area(ring: &[Pos]) -> (f64, f64) {
    let mut p = PolygonArea::new(geod(), Winding::CounterClockwise);
    for q in ring {
        p.add_point(q.lat, q.lon);
    }
    let (perim, area, _) = p.compute(true);
    (area.abs(), perim)
}

pub fn centroid(pts: &[Pos]) -> Pos {
    let n = pts.len().max(1) as f64;
    Pos::new(pts.iter().map(|p| p.lat).sum::<f64>() / n, pts.iter().map(|p| p.lon).sum::<f64>() / n)
}

/// Plano acimutal equidistante: x al este, y al norte, en metros.
pub struct Local(pub Pos);

impl Local {
    pub fn to_xy(&self, p: &Pos) -> (f64, f64) {
        let (d, az) = inverse(&self.0, p);
        let (s, c) = az.to_radians().sin_cos();
        (d * s, d * c)
    }

    pub fn to_pos(&self, x: f64, y: f64) -> Pos {
        direct(&self.0, x.atan2(y).to_degrees(), x.hypot(y))
    }
}
