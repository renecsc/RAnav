//! Calibración de una carta escaneada con puntos de control.
//!
//! Se ajusta una transformación afín píxel → UTM por mínimos cuadrados. Las
//! cartas topográficas chilenas están en proyección UTM, de modo que una hoja
//! bien escaneada calza con error de pocos metros; una foto en perspectiva no,
//! y el residuo lo delata.

use crate::{
    datum::WGS84,
    model::{ControlPoint, Pos},
    utm, Error, Result,
};
use serde::Serialize;

#[derive(Serialize)]
pub struct Calibration {
    /// Esquinas NO, NE, SE, SO de la imagen.
    pub corners: Vec<Pos>,
    pub rms_m: f64,
    pub residuals_m: Vec<f64>,
    pub meters_per_px: f64,
    pub warnings: Vec<String>,
}

fn solve3(mut m: [[f64; 4]; 3]) -> Option<[f64; 3]> {
    for i in 0..3 {
        let p = (i..3).max_by(|a, b| m[*a][i].abs().total_cmp(&m[*b][i].abs()))?;
        m.swap(i, p);
        if m[i][i].abs() < 1e-9 {
            return None;
        }
        for r in 0..3 {
            if r != i {
                let f = m[r][i] / m[i][i];
                let pivot = m[i];
                for (x, y) in m[r].iter_mut().zip(pivot) {
                    *x -= f * y;
                }
            }
        }
    }
    Some([m[0][3] / m[0][0], m[1][3] / m[1][1], m[2][3] / m[2][2]])
}

pub fn affine(control: &[ControlPoint], width: f64, height: f64) -> Result<Calibration> {
    if control.len() < 3 {
        return Err(Error::new("Se necesitan al menos 3 puntos de control"));
    }
    if !(width >= 1.0 && height >= 1.0) {
        return Err(Error::new("Imagen sin dimensiones"));
    }
    let n = control.len() as f64;
    let mean = |f: fn(&ControlPoint) -> f64| control.iter().map(f).sum::<f64>() / n;
    let zone = utm::zone_for(mean(|c| c.lon));
    let south = mean(|c| c.lat) < 0.0;
    let world: Vec<(f64, f64)> = control
        .iter()
        .map(|c| utm::forward(&WGS84, c.lat, c.lon, zone, south))
        .map(|u| (u.easting, u.northing))
        .collect();
    // Se centra y normaliza para que el sistema quede bien condicionado.
    let (cx, cy, s) = (mean(|c| c.x), mean(|c| c.y), width.max(height));
    let (we, wn) = (world.iter().map(|w| w.0).sum::<f64>() / n, world.iter().map(|w| w.1).sum::<f64>() / n);
    let px: Vec<(f64, f64)> = control.iter().map(|c| ((c.x - cx) / s, (c.y - cy) / s)).collect();
    let fit = |t: &dyn Fn(usize) -> f64| {
        let mut m = [[0.0; 4]; 3];
        for (i, (x, y)) in px.iter().enumerate() {
            let row = [*x, *y, 1.0];
            for r in 0..3 {
                for c in 0..3 {
                    m[r][c] += row[r] * row[c];
                }
                m[r][3] += row[r] * t(i);
            }
        }
        solve3(m)
    };
    let e2 = Error::new("Los puntos de control están alineados: elige puntos más repartidos");
    let (Some(a), Some(b)) = (fit(&|i| world[i].0 - we), fit(&|i| world[i].1 - wn)) else {
        return Err(e2);
    };
    // Triángulo casi degenerado: la solución existe, pero extrapola disparates.
    let spread = |px: &[(f64, f64)]| {
        let (mut xx, mut xy, mut yy) = (0.0, 0.0, 0.0);
        for (x, y) in px {
            xx += x * x;
            xy += x * y;
            yy += y * y;
        }
        let (tr, det) = (xx + yy, xx * yy - xy * xy);
        ((tr - (tr * tr - 4.0 * det).max(0.0).sqrt()) / 2.0 / n).max(0.0).sqrt()
    };
    if spread(&px) < 0.01 {
        return Err(e2);
    }
    let map = |x: f64, y: f64| {
        let (u, v) = ((x - cx) / s, (y - cy) / s);
        (we + a[0] * u + a[1] * v + a[2], wn + b[0] * u + b[1] * v + b[2])
    };
    let residuals_m: Vec<f64> = control
        .iter()
        .zip(&world)
        .map(|(c, w)| {
            let (e, n) = map(c.x, c.y);
            (e - w.0).hypot(n - w.1)
        })
        .collect();
    let rms_m = (residuals_m.iter().map(|r| r * r).sum::<f64>() / n).sqrt();
    let det = (a[0] * b[1] - a[1] * b[0]) / (s * s);
    let mut warnings = vec![];
    if control.len() == 3 {
        warnings.push("Con 3 puntos no se puede comprobar el error: agrega un cuarto".to_string());
    }
    // La y de la imagen crece hacia abajo: una hoja normal da determinante negativo.
    if det > 0.0 {
        warnings.push("La carta queda reflejada: revisa que los puntos no estén cruzados".into());
    }
    let mpp = det.abs().sqrt();
    if rms_m > 50.0_f64.max(8.0 * mpp) {
        warnings.push(format!("Error medio de {rms_m:.0} m: revisa coordenadas, datum o usa una imagen sin perspectiva"));
    }
    let corners = [(0.0, 0.0), (width, 0.0), (width, height), (0.0, height)]
        .iter()
        .map(|(x, y)| {
            let (e, n) = map(*x, *y);
            let (lat, lon) = utm::inverse(&WGS84, zone, south, e, n);
            Pos::new(lat, lon)
        })
        .collect();
    Ok(Calibration { corners, rms_m, residuals_m, meters_per_px: mpp, warnings })
}
