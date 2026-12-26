//! Modelo Magnético Mundial WMM2025 (NOAA/NCEI–BGS), válido 2025.0–2030.0.

use crate::datum::WGS84;
use std::sync::OnceLock;

const COF: &str = include_str!("../data/WMM2025.COF");
const N: usize = 12;
const EPOCH: f64 = 2025.0;
const RE_KM: f64 = 6371.2;

struct Coef {
    g: [[f64; N + 1]; N + 1],
    h: [[f64; N + 1]; N + 1],
    dg: [[f64; N + 1]; N + 1],
    dh: [[f64; N + 1]; N + 1],
}

fn coef() -> &'static Coef {
    static C: OnceLock<Coef> = OnceLock::new();
    C.get_or_init(|| {
        let z = [[0.0; N + 1]; N + 1];
        let mut c = Coef { g: z, h: z, dg: z, dh: z };
        for line in COF.lines().skip(1) {
            let v: Vec<f64> = line.split_whitespace().filter_map(|x| x.parse().ok()).collect();
            if v.len() != 6 {
                break;
            }
            let (n, m) = (v[0] as usize, v[1] as usize);
            c.g[n][m] = v[2];
            c.h[n][m] = v[3];
            c.dg[n][m] = v[4];
            c.dh[n][m] = v[5];
        }
        c
    })
}

pub fn model_valid(year: f64) -> bool {
    (EPOCH..=EPOCH + 5.0).contains(&year)
}

/// Declinación en grados, positiva al este. `alt_m` sobre el elipsoide.
pub fn declination(lat: f64, lon: f64, alt_m: f64, year: f64) -> f64 {
    let c = coef();
    let dt = year - EPOCH;
    let (sp, cp) = lat.clamp(-89.999, 89.999).to_radians().sin_cos();
    let lam = lon.to_radians();
    let (a, e2, h) = (WGS84.a / 1000.0, WGS84.e2(), alt_m / 1000.0);
    let rc = a / (1.0 - e2 * sp * sp).sqrt();
    let (p, z) = ((rc + h) * cp, (rc * (1.0 - e2) + h) * sp);
    let r = p.hypot(z);
    let (st, ct) = (p / r, z / r); // seno y coseno de la colatitud geocéntrica

    // Legendre asociados con normalización de Schmidt y su derivada en theta.
    let mut pl = [[0.0; N + 1]; N + 1];
    let mut dp = [[0.0; N + 1]; N + 1];
    pl[0][0] = 1.0;
    let (mut bn, mut be, mut bd) = (0.0, 0.0, 0.0);
    for n in 1..=N {
        let nf = n as f64;
        for m in 0..=n {
            let mf = m as f64;
            if n == m {
                let k = if n == 1 { 1.0 } else { ((2.0 * nf - 1.0) / (2.0 * nf)).sqrt() };
                pl[n][n] = k * st * pl[n - 1][n - 1];
                dp[n][n] = k * (st * dp[n - 1][n - 1] + ct * pl[n - 1][n - 1]);
            } else {
                let k = (nf * nf - mf * mf).sqrt();
                let j = ((nf - 1.0) * (nf - 1.0) - mf * mf).max(0.0).sqrt();
                let (p2, d2) = if n >= 2 { (pl[n - 2][m], dp[n - 2][m]) } else { (0.0, 0.0) };
                pl[n][m] = ((2.0 * nf - 1.0) * ct * pl[n - 1][m] - j * p2) / k;
                dp[n][m] = ((2.0 * nf - 1.0) * (ct * dp[n - 1][m] - st * pl[n - 1][m]) - j * d2) / k;
            }
        }
        let rr = (RE_KM / r).powi(n as i32 + 2);
        for m in 0..=n {
            let mf = m as f64;
            let (g, h) = (c.g[n][m] + dt * c.dg[n][m], c.h[n][m] + dt * c.dh[n][m]);
            let (sm, cm) = (mf * lam).sin_cos();
            bn += rr * (g * cm + h * sm) * dp[n][m];
            be += rr * mf * (g * sm - h * cm) * pl[n][m] / st;
            bd -= rr * (nf + 1.0) * (g * cm + h * sm) * pl[n][m];
        }
    }
    // De ejes geocéntricos a geodésicos: psi = latitud geocéntrica − geodésica.
    let psi = ct.asin() - lat.to_radians();
    let north = bn * psi.cos() - bd * psi.sin();
    be.atan2(north).to_degrees()
}

/// Año decimal desde milisegundos Unix (suficiente para el modelo).
pub fn decimal_year(ms: f64) -> f64 {
    1970.0 + ms / 86_400_000.0 / 365.2425
}
