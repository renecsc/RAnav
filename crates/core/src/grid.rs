//! Cuadrícula UTM para superponer al mapa, como la de las cartas IGM.

use crate::{datum::Datum, model::Pos, utm, Error, Result};
use serde::Serialize;

#[derive(Serialize)]
pub struct GridLine {
    /// "E" para líneas de este constante, "N" para las de norte constante.
    pub axis: &'static str,
    pub value: f64,
    pub label: String,
    pub points: Vec<Pos>,
}

pub fn utm_grid(west: f64, south: f64, east: f64, north: f64, step: f64, zone: u8, datum: Datum) -> Result<Vec<GridLine>> {
    if !(10.0..=500_000.0).contains(&step) || west >= east || south >= north {
        return Err(Error::new("Cuadrícula fuera de rango"));
    }
    let el = datum.ellipsoid();
    let is_south = (south + north) / 2.0 < 0.0;
    let (mut e0, mut e1, mut n0, mut n1) = (f64::MAX, f64::MIN, f64::MAX, f64::MIN);
    for i in 0..=4 {
        for j in 0..=4 {
            let lat = south + (north - south) * f64::from(i) / 4.0;
            let lon = west + (east - west) * f64::from(j) / 4.0;
            let (la, lo) = datum.from_wgs84(lat, lon);
            let u = utm::forward(&el, la, lo, zone, is_south);
            e0 = e0.min(u.easting);
            e1 = e1.max(u.easting);
            n0 = n0.min(u.northing);
            n1 = n1.max(u.northing);
        }
    }
    let ticks = |a: f64, b: f64| ((a / step).floor() as i64, (b / step).ceil() as i64);
    let ((ea, eb), (na, nb)) = (ticks(e0, e1), ticks(n0, n1));
    if (eb - ea) + (nb - na) > 400 {
        return Err(Error::new("Demasiadas líneas para esta escala"));
    }
    let to = |e: f64, n: f64| {
        let (la, lo) = utm::inverse(&el, zone, is_south, e, n);
        let (la, lo) = datum.to_wgs84(la, lo);
        Pos::new(la, lo)
    };
    let label = |v: f64| {
        let v = v.round() as i64;
        if step >= 1000.0 { format!("{}", v / 1000) } else { format!("{v}") }
    };
    let (elo, ehi) = (ea as f64 * step, eb as f64 * step);
    let (nlo, nhi) = (na as f64 * step, nb as f64 * step);
    let mut out = vec![];
    for k in ea..=eb {
        let e = k as f64 * step;
        let points = (0..=8).map(|i| to(e, nlo + (nhi - nlo) * f64::from(i) / 8.0)).collect();
        out.push(GridLine { axis: "E", value: e, label: label(e), points });
    }
    for k in na..=nb {
        let n = k as f64 * step;
        let points = (0..=8).map(|i| to(elo + (ehi - elo) * f64::from(i) / 8.0, n)).collect();
        out.push(GridLine { axis: "N", value: n, label: label(n), points });
    }
    Ok(out)
}
