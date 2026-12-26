//! Datums usados en la cartografía chilena y su paso a WGS84.
//!
//! Las cartas IGM 1:50.000 antiguas están en PSAD56 o SAD69. Confundirlas con
//! WGS84 desplaza un punto cientos de metros, así que la conversión usa los
//! parámetros por latitud publicados para Chile (EPSG 6971–6977), con una
//! exactitud declarada de 17 m (PSAD56) y 4–7 m (SAD69).

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug)]
pub struct Ellipsoid {
    pub a: f64,
    pub f: f64,
}

pub const WGS84: Ellipsoid = Ellipsoid { a: 6_378_137.0, f: 1.0 / 298.257_223_563 };
const INTL_1924: Ellipsoid = Ellipsoid { a: 6_378_388.0, f: 1.0 / 297.0 };
const GRS67_MOD: Ellipsoid = Ellipsoid { a: 6_378_160.0, f: 1.0 / 298.25 };

impl Ellipsoid {
    pub fn e2(&self) -> f64 {
        self.f * (2.0 - self.f)
    }

    fn to_ecef(self, lat: f64, lon: f64) -> [f64; 3] {
        let (s, c) = lat.to_radians().sin_cos();
        let (sl, cl) = lon.to_radians().sin_cos();
        let n = self.a / (1.0 - self.e2() * s * s).sqrt();
        [n * c * cl, n * c * sl, n * (1.0 - self.e2()) * s]
    }

    fn from_ecef(self, [x, y, z]: [f64; 3]) -> (f64, f64) {
        let e2 = self.e2();
        let p = x.hypot(y);
        let mut lat = (z / (p * (1.0 - e2))).atan();
        for _ in 0..10 {
            let s = lat.sin();
            let n = self.a / (1.0 - e2 * s * s).sqrt();
            lat = ((z + e2 * n * s) / p).atan();
        }
        (lat.to_degrees(), y.atan2(x).to_degrees())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Datum {
    /// Incluye SIRGAS-Chile, equivalente a WGS84 a nivel de navegación.
    #[default]
    Wgs84,
    Psad56,
    Sad69,
}

impl Datum {
    pub fn label(self) -> &'static str {
        match self {
            Datum::Wgs84 => "WGS84",
            Datum::Psad56 => "PSAD56",
            Datum::Sad69 => "SAD69",
        }
    }

    pub fn ellipsoid(self) -> Ellipsoid {
        match self {
            Datum::Wgs84 => WGS84,
            Datum::Psad56 => INTL_1924,
            Datum::Sad69 => GRS67_MOD,
        }
    }

    fn shift(self, lat: f64) -> [f64; 3] {
        match self {
            Datum::Wgs84 => [0.0; 3],
            Datum::Psad56 if lat >= -26.0 => [-302.0, 272.0, -360.0],
            Datum::Psad56 if lat >= -36.0 => [-328.0, 340.0, -329.0],
            Datum::Psad56 => [-352.0, 403.0, -287.0],
            Datum::Sad69 if lat >= -32.0 => [-59.0, -11.0, -52.0],
            Datum::Sad69 if lat >= -36.0 => [-64.0, 0.0, -32.0],
            Datum::Sad69 if lat >= -44.0 => [-72.0, 10.0, -32.0],
            Datum::Sad69 => [-79.0, 13.0, -14.0],
        }
    }

    pub fn to_wgs84(self, lat: f64, lon: f64) -> (f64, f64) {
        if self == Datum::Wgs84 {
            return (lat, lon);
        }
        let apply = |ref_lat: f64| {
            let d = self.shift(ref_lat);
            let p = self.ellipsoid().to_ecef(lat, lon);
            WGS84.from_ecef([p[0] + d[0], p[1] + d[1], p[2] + d[2]])
        };
        // Los tramos se definen por latitud WGS84: se corrige con la latitud ya
        // convertida para que ida y vuelta usen el mismo tramo junto a los 36°S.
        apply(apply(lat).0)
    }

    pub fn from_wgs84(self, lat: f64, lon: f64) -> (f64, f64) {
        if self == Datum::Wgs84 {
            return (lat, lon);
        }
        let d = self.shift(lat);
        let p = WGS84.to_ecef(lat, lon);
        self.ellipsoid().from_ecef([p[0] - d[0], p[1] - d[1], p[2] - d[2]])
    }
}
