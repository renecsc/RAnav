//! Proyección UTM (series de Krüger) y MGRS.

use crate::{datum::Ellipsoid, Error, Result};

const K0: f64 = 0.9996;
const FALSE_E: f64 = 500_000.0;
const FALSE_N_SOUTH: f64 = 10_000_000.0;
const BANDS: &[u8] = b"CDEFGHJKLMNPQRSTUVWX";

#[derive(Clone, Copy, Debug)]
pub struct Utm {
    pub zone: u8,
    pub south: bool,
    pub easting: f64,
    pub northing: f64,
    /// Ángulo desde el norte verdadero al norte de cuadrícula, positivo al este.
    pub convergence: f64,
    pub scale: f64,
}

pub fn zone_for(lon: f64) -> u8 {
    (((lon + 180.0).rem_euclid(360.0) / 6.0).floor() as u8 + 1).min(60)
}

struct Kruger {
    a_rect: f64,
    e: f64,
    alpha: [f64; 4],
    beta: [f64; 4],
}

fn kruger(el: &Ellipsoid) -> Kruger {
    let n = el.f / (2.0 - el.f);
    let (n2, n3, n4) = (n * n, n.powi(3), n.powi(4));
    Kruger {
        a_rect: el.a / (1.0 + n) * (1.0 + n2 / 4.0 + n4 / 64.0),
        e: el.e2().sqrt(),
        alpha: [
            n / 2.0 - 2.0 / 3.0 * n2 + 5.0 / 16.0 * n3 + 41.0 / 180.0 * n4,
            13.0 / 48.0 * n2 - 3.0 / 5.0 * n3 + 557.0 / 1440.0 * n4,
            61.0 / 240.0 * n3 - 103.0 / 140.0 * n4,
            49561.0 / 161280.0 * n4,
        ],
        beta: [
            n / 2.0 - 2.0 / 3.0 * n2 + 37.0 / 96.0 * n3 - n4 / 360.0,
            n2 / 48.0 + n3 / 15.0 - 437.0 / 1440.0 * n4,
            17.0 / 480.0 * n3 - 37.0 / 840.0 * n4,
            4397.0 / 161280.0 * n4,
        ],
    }
}

/// tan de la latitud conforme a partir de tan de la latitud geodésica.
fn conformal_tau(tau: f64, e: f64) -> f64 {
    let sigma = (e * (e * tau / tau.hypot(1.0)).atanh()).sinh();
    tau * sigma.hypot(1.0) - sigma * tau.hypot(1.0)
}

pub fn forward(el: &Ellipsoid, lat: f64, lon: f64, zone: u8, south: bool) -> Utm {
    let k = kruger(el);
    let lon0 = f64::from(zone) * 6.0 - 183.0;
    let dl = ((lon - lon0 + 540.0).rem_euclid(360.0) - 180.0).to_radians();
    let tau = lat.to_radians().tan();
    let taup = conformal_tau(tau, k.e);
    let (sl, cl) = dl.sin_cos();
    let xi0 = taup.atan2(cl);
    let eta0 = (sl / taup.hypot(cl)).asinh();
    let (mut xi, mut eta, mut p, mut q) = (xi0, eta0, 1.0, 0.0);
    for (i, a) in k.alpha.iter().enumerate() {
        let j = 2.0 * (i as f64 + 1.0);
        let (s, c) = (j * xi0).sin_cos();
        let (sh, ch) = ((j * eta0).sinh(), (j * eta0).cosh());
        xi += a * s * ch;
        eta += a * c * sh;
        p += j * a * c * ch;
        q += j * a * s * sh;
    }
    let convergence = (taup / taup.hypot(1.0) * dl.tan()).atan() + q.atan2(p);
    let s = lat.to_radians().sin();
    let scale = K0 * (1.0 - el.e2() * s * s).sqrt() * tau.hypot(1.0) / taup.hypot(cl)
        * (k.a_rect / el.a)
        * p.hypot(q);
    Utm {
        zone,
        south,
        easting: FALSE_E + K0 * k.a_rect * eta,
        northing: K0 * k.a_rect * xi + if south { FALSE_N_SOUTH } else { 0.0 },
        convergence: convergence.to_degrees(),
        scale,
    }
}

pub fn inverse(el: &Ellipsoid, zone: u8, south: bool, easting: f64, northing: f64) -> (f64, f64) {
    let k = kruger(el);
    let xi = (northing - if south { FALSE_N_SOUTH } else { 0.0 }) / (K0 * k.a_rect);
    let eta = (easting - FALSE_E) / (K0 * k.a_rect);
    let (mut xi0, mut eta0) = (xi, eta);
    for (i, b) in k.beta.iter().enumerate() {
        let j = 2.0 * (i as f64 + 1.0);
        xi0 -= b * (j * xi).sin() * (j * eta).cosh();
        eta0 -= b * (j * xi).cos() * (j * eta).sinh();
    }
    let taup = xi0.sin() / eta0.sinh().hypot(xi0.cos());
    let mut tau = taup;
    let e2 = k.e * k.e;
    for _ in 0..8 {
        let ti = conformal_tau(tau, k.e);
        let d = (taup - ti) / ti.hypot(1.0) * (1.0 + (1.0 - e2) * tau * tau)
            / ((1.0 - e2) * tau.hypot(1.0));
        tau += d;
        if d.abs() < 1e-14 {
            break;
        }
    }
    let lon = f64::from(zone) * 6.0 - 183.0 + eta0.sinh().atan2(xi0.cos()).to_degrees();
    (tau.atan().to_degrees(), (lon + 540.0).rem_euclid(360.0) - 180.0)
}

pub fn band_for(lat: f64) -> Option<char> {
    if !(-80.0..=84.0).contains(&lat) {
        return None;
    }
    Some(BANDS[(((lat + 80.0) / 8.0).floor() as usize).min(19)] as char)
}

const COLS: [&[u8]; 3] = [b"STUVWXYZ", b"ABCDEFGH", b"JKLMNPQR"];
const ROWS: &[u8] = b"ABCDEFGHJKLMNPQRSTUV";

/// Referencia MGRS con `digits` cifras por eje (1–5). Trunca, como manda la norma.
pub fn to_mgrs(lat: f64, u: &Utm, digits: u32) -> Option<String> {
    let band = band_for(lat)?;
    let (e, n) = (u.easting.floor() as i64, u.northing.floor() as i64);
    let col = *COLS[usize::from(u.zone % 3)].get(usize::try_from(e / 100_000 - 1).ok()?)? as char;
    let shift = if u.zone.is_multiple_of(2) { 5 } else { 0 };
    let row = ROWS[((n / 100_000 + shift) % 20) as usize] as char;
    let div = 10_i64.pow(5 - digits);
    let w = digits as usize;
    let (e, n) = (e % 100_000 / div, n % 100_000 / div);
    Some(format!("{:02}{band} {col}{row} {e:0w$} {n:0w$}", u.zone))
}

pub struct MgrsParsed {
    pub utm: (u8, bool, f64, f64),
    pub precision_m: f64,
}

/// `s` viene en mayúsculas y sin espacios. Devuelve el centro del cuadrado
/// referido: con 6 cifras (100 m) ir al centro minimiza el error posible.
pub fn parse_mgrs(s: &str, el: &Ellipsoid) -> Result<MgrsParsed> {
    let bad = || Error::new("Referencia MGRS no válida");
    let nd = s.bytes().take_while(u8::is_ascii_digit).count();
    let zone: u8 = s.get(..nd).and_then(|z| z.parse().ok()).ok_or_else(bad)?;
    let b = s.as_bytes();
    if !(1..=60).contains(&zone) || b.len() < nd + 5 {
        return Err(bad());
    }
    let bi = BANDS.iter().position(|x| *x == b[nd]).ok_or_else(bad)?;
    let col = COLS[usize::from(zone % 3)].iter().position(|x| *x == b[nd + 1]);
    let col = col.ok_or_else(|| Error::new(format!("La columna {} no existe en el huso {zone}", b[nd + 1] as char)))?;
    let row = ROWS.iter().position(|x| *x == b[nd + 2]).ok_or_else(bad)? as i64;
    let digits = &b[nd + 3..];
    if !digits.len().is_multiple_of(2) || digits.len() > 10 || !digits.iter().all(u8::is_ascii_digit) {
        return Err(Error::new("MGRS necesita la misma cantidad de cifras para este y norte"));
    }
    let half = digits.len() / 2;
    let size = 10_f64.powi(5 - half as i32);
    let num = |d: &[u8]| std::str::from_utf8(d).unwrap().parse::<f64>().unwrap() * size;
    let mid = if size > 1.0 { size / 2.0 } else { 0.0 };
    let easting = (col as f64 + 1.0) * 1e5 + num(&digits[..half]) + mid;
    let shift = if zone.is_multiple_of(2) { 5 } else { 0 };
    let base = ((row - shift).rem_euclid(20) as f64) * 1e5 + num(&digits[half..]) + mid;
    let south = bi < 10;
    // Las filas se repiten cada 2.000 km: se elige el ciclo que cae en la banda.
    let lat_mid = -80.0 + bi as f64 * 8.0 + 4.0;
    let n_mid = forward(el, lat_mid, f64::from(zone) * 6.0 - 183.0, zone, south).northing;
    let northing = base + ((n_mid - base) / 2e6).round() * 2e6;
    if (northing - n_mid).abs() > 700_000.0 {
        return Err(Error::new("La fila MGRS no corresponde a la banda indicada"));
    }
    Ok(MgrsParsed { utm: (zone, south, easting, northing), precision_m: size })
}
