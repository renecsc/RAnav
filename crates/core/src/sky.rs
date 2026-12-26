//! Horas de luz y fase lunar, sin señal ni tablas. Meeus, *Astronomical Algorithms*,
//! caps. 25 (Sol, baja precisión) y 48 (fracción iluminada de la Luna).

use serde::Serialize;

const DAY: f64 = 86_400_000.0;

/// Instantes en milisegundos Unix. `None` si ese día no ocurre (latitudes polares).
#[derive(Debug, Clone, Serialize)]
pub struct Sky {
    /// Comienza el crepúsculo civil: ya se camina sin linterna.
    pub dawn: Option<f64>,
    pub sunrise: Option<f64>,
    pub noon: f64,
    pub sunset: Option<f64>,
    pub dusk: Option<f64>,
    /// Fracción iluminada de la Luna, 0 a 1, a mediodía solar.
    pub moon: f64,
    pub waxing: bool,
}

/// Siglos julianos desde J2000.
fn centuries(ms: f64) -> f64 {
    (ms / DAY + 2_440_587.5 - 2_451_545.0) / 36_525.0
}

/// Declinación y ángulo horario del Sol, en grados.
fn sun(ms: f64, lon: f64) -> (f64, f64) {
    let t = centuries(ms);
    let l0 = 280.46646 + t * (36_000.76983 + t * 0.000_303_2);
    let m = (357.52911 + t * (35_999.05029 - t * 0.000_153_7)).to_radians();
    let c = (1.914602 - t * 0.004817) * m.sin() + 0.019993 * (2.0 * m).sin() + 0.000289 * (3.0 * m).sin();
    let node = (125.04 - 1_934.136 * t).to_radians();
    let lambda = (l0 + c - 0.00569 - 0.00478 * node.sin()).to_radians();
    let eps = (23.439291 - 0.0130042 * t + 0.00256 * node.cos()).to_radians();
    let ra = (eps.cos() * lambda.sin()).atan2(lambda.cos()).to_degrees();
    let sidereal = 280.46061837 + 360.98564736629 * (t * 36_525.0);
    let hour = (sidereal + lon - ra + 180.0).rem_euclid(360.0) - 180.0;
    ((eps.sin() * lambda.sin()).asin().to_degrees(), hour)
}

/// Luz del día que comienza en `midnight_ms`, la medianoche local.
pub fn sky(lat: f64, lon: f64, midnight_ms: f64) -> Sky {
    let mut noon = midnight_ms + DAY / 2.0;
    for _ in 0..3 {
        noon -= sun(noon, lon).1 / 360.0 * DAY;
    }
    let at = |altitude: f64, side: f64| {
        let mut t = noon;
        for _ in 0..5 {
            let (dec, hour) = sun(t, lon);
            let cos = (altitude.to_radians().sin() - lat.to_radians().sin() * dec.to_radians().sin())
                / (lat.to_radians().cos() * dec.to_radians().cos());
            if !(-1.0..=1.0).contains(&cos) {
                return None;
            }
            t += (side * cos.acos().to_degrees() - hour) / 360.0 * DAY;
        }
        Some(t)
    };
    let (moon, waxing) = moon(noon);
    // −0,833°: refracción media más el radio del disco solar.
    Sky { dawn: at(-6.0, -1.0), sunrise: at(-0.833, -1.0), noon, sunset: at(-0.833, 1.0), dusk: at(-6.0, 1.0), moon, waxing }
}

fn moon(ms: f64) -> (f64, bool) {
    let t = centuries(ms);
    let d = (297.8501921 + 445_267.1114034 * t).rem_euclid(360.0);
    let m = (357.5291092 + 35_999.0502909 * t).to_radians();
    let mm = (134.9633964 + 477_198.8675055 * t).to_radians();
    let r = d.to_radians();
    let i = 180.0 - d - 6.289 * mm.sin() + 2.100 * m.sin() - 1.274 * (2.0 * r - mm).sin()
        - 0.658 * (2.0 * r).sin() - 0.214 * (2.0 * mm).sin() - 0.110 * r.sin();
    ((1.0 + i.to_radians().cos()) / 2.0, d < 180.0)
}
