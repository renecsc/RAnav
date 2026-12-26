//! Geometría de los patrones de búsqueda.
//!
//! Cada patrón se traduce a líneas con una *fase*: las líneas de una misma fase
//! se recorren a la vez (un rescatista por carril) y las fases, en orden. Con
//! eso el avance declarado se reparte en tramos recorridos y pendientes.

use crate::{
    geodesy::{self, norm360, Local},
    model::{FanStyle, Pattern, Pos},
    Error, Result,
};
use serde::Serialize;
use std::f64::consts::TAU;

const MAX_LINES: usize = 1500;

#[derive(Serialize, Clone, Debug)]
pub struct Line {
    pub points: Vec<Pos>,
    pub phase: usize,
    pub searcher: usize,
    pub done: bool,
}

#[derive(Serialize, Clone, Debug)]
pub struct Label {
    pub pos: Pos,
    pub text: String,
    /// Si el rótulo es un rumbo, su valor verdadero: la interfaz lo muestra
    /// respecto del norte que use el equipo.
    pub bearing: Option<f64>,
}

#[derive(Serialize, Clone, Debug)]
pub struct Geometry {
    pub outline: Vec<Pos>,
    /// Superficie ya cubierta, cuando el patrón permite dibujarla (abanico).
    pub covered: Vec<Pos>,
    pub lines: Vec<Line>,
    pub labels: Vec<Label>,
    /// Metros sumados de todos los rescatistas.
    pub length_m: f64,
    /// Metros que camina el equipo como conjunto: base para el tiempo.
    pub team_length_m: f64,
    pub area_m2: f64,
    pub phases: usize,
    pub summary: String,
}

fn check(name: &str, v: f64, min: f64, max: f64) -> Result<()> {
    if v >= min && v <= max {
        Ok(())
    } else {
        Err(Error::new(format!("{name} debe estar entre {min} y {max}")))
    }
}

fn spacing_ok(s: f64) -> Result<()> {
    check("La separación (m)", s, 0.5, 2000.0)
}

struct Raw {
    pts: Vec<(f64, f64)>,
    phase: usize,
    searcher: usize,
}

fn len_xy(p: &[(f64, f64)]) -> f64 {
    p.windows(2).map(|w| (w[1].0 - w[0].0).hypot(w[1].1 - w[0].1)).sum()
}

fn polar(r: f64, bearing: f64) -> (f64, f64) {
    let (s, c) = bearing.to_radians().sin_cos();
    (r * s, r * c)
}

fn arc(r: f64, from: f64, sweep: f64) -> Vec<(f64, f64)> {
    let n = ((sweep.abs() / 4.0).ceil() as usize).max(1);
    (0..=n).map(|i| polar(r, from + sweep * i as f64 / n as f64)).collect()
}

/// Divide una línea a `d` metros del inicio.
fn cut(p: &[(f64, f64)], d: f64) -> (Vec<(f64, f64)>, Vec<(f64, f64)>) {
    let mut acc = 0.0;
    for i in 1..p.len() {
        let l = (p[i].0 - p[i - 1].0).hypot(p[i].1 - p[i - 1].1);
        if acc + l >= d {
            let k = if l > 0.0 { (d - acc) / l } else { 0.0 };
            let m = (p[i - 1].0 + k * (p[i].0 - p[i - 1].0), p[i - 1].1 + k * (p[i].1 - p[i - 1].1));
            let mut a = p[..i].to_vec();
            a.push(m);
            let mut b = vec![m];
            b.extend_from_slice(&p[i..]);
            return (a, b);
        }
        acc += l;
    }
    (p.to_vec(), vec![])
}

struct Build<'a> {
    local: &'a Local,
    raw: Vec<Raw>,
    progress: f64,
}

impl Build<'_> {
    fn finish(self, outline: Vec<Pos>, area_m2: f64, summary: String) -> Geometry {
        let phases = self.raw.iter().map(|l| l.phase + 1).max().unwrap_or(0);
        let mut phase_len = vec![0.0_f64; phases];
        for l in &self.raw {
            phase_len[l.phase] = phase_len[l.phase].max(len_xy(&l.pts));
        }
        let team: f64 = phase_len.iter().sum();
        let mut starts = vec![0.0; phases];
        for i in 1..phases {
            starts[i] = starts[i - 1] + phase_len[i - 1];
        }
        let done_m = team * self.progress / 100.0;
        let mut lines = vec![];
        let mut length = 0.0;
        for l in self.raw {
            let own = len_xy(&l.pts);
            length += own;
            let pl = phase_len[l.phase];
            let f = if pl > 0.0 { ((done_m - starts[l.phase]) / pl).clamp(0.0, 1.0) } else { 0.0 };
            let (a, b) = match f {
                f if f <= 0.0 => (vec![], l.pts),
                f if f >= 1.0 => (l.pts, vec![]),
                f => cut(&l.pts, f * own),
            };
            for (pts, done) in [(a, true), (b, false)] {
                if pts.len() > 1 {
                    lines.push(Line {
                        points: pts.iter().map(|(x, y)| self.local.to_pos(*x, *y)).collect(),
                        phase: l.phase,
                        searcher: l.searcher,
                        done,
                    });
                }
            }
        }
        Geometry {
            outline,
            covered: vec![],
            lines,
            labels: vec![],
            length_m: length,
            team_length_m: team,
            area_m2,
            phases,
            summary,
        }
    }
}

fn km(m: f64) -> String {
    if m >= 1000.0 { format!("{:.2} km", m / 1000.0) } else { format!("{m:.0} m") }
}

pub fn generate(p: &Pattern, progress: f64) -> Result<Geometry> {
    check("El avance (%)", progress, 0.0, 100.0)?;
    match p {
        Pattern::Rastrillo { polygon, bearing, spacing_m, searchers } => {
            rastrillo(polygon, *bearing, *spacing_m, *searchers, progress)
        }
        Pattern::Espiral { center, spacing_m, radius_m, start_bearing, clockwise } => {
            spacing_ok(*spacing_m)?;
            check("El radio (m)", *radius_m, *spacing_m, 50_000.0)?;
            let turns = radius_m / spacing_m;
            if turns > 400.0 {
                return Err(Error::new("Demasiadas vueltas: aumenta la separación"));
            }
            let dir = if *clockwise { 1.0 } else { -1.0 };
            let n = (turns * 72.0).ceil() as usize;
            let pts = (0..=n)
                .map(|i| {
                    let t = turns * i as f64 / n as f64;
                    polar(spacing_m * t, start_bearing + dir * 360.0 * t)
                })
                .collect();
            let local = Local(*center);
            let raw = vec![Raw { pts, phase: 0, searcher: 0 }];
            let outline = arc(*radius_m, 0.0, 360.0).iter().map(|(x, y)| local.to_pos(*x, *y)).collect();
            Ok(Build { local: &local, raw, progress }.finish(
                outline,
                TAU / 2.0 * radius_m * radius_m,
                format!("{turns:.1} vueltas cada {}", km(*spacing_m)),
            ))
        }
        Pattern::Abanico { center, radius_m, start_bearing, angle, clockwise, spacing_m, style } => {
            spacing_ok(*spacing_m)?;
            check("El radio (m)", *radius_m, *spacing_m, 50_000.0)?;
            check("El ángulo (°)", *angle, 1.0, 360.0)?;
            let dir = if *clockwise { 1.0 } else { -1.0 };
            let local = Local(*center);
            let mut raw = vec![];
            match style {
                FanStyle::Arcos => {
                    let n = (radius_m / spacing_m).floor() as usize;
                    if n > MAX_LINES {
                        return Err(Error::new("Demasiados arcos: aumenta la separación"));
                    }
                    for i in 0..n {
                        let r = spacing_m * (i as f64 + 1.0);
                        raw.push(Raw { pts: arc(r, *start_bearing, dir * angle), phase: 0, searcher: i });
                    }
                }
                FanStyle::Radiales => {
                    // La separación se cumple en el borde, donde los radios más se abren.
                    let n = (angle.to_radians() * radius_m / spacing_m).ceil() as usize;
                    if n > MAX_LINES {
                        return Err(Error::new("Demasiados radios: aumenta la separación"));
                    }
                    let step = dir * angle / n as f64;
                    let mut pts = vec![(0.0, 0.0)];
                    for i in 0..=n {
                        let b = start_bearing + step * i as f64;
                        // Ida por un radio, arco por el borde y vuelta por el siguiente.
                        if i % 2 == 0 {
                            pts.push(polar(*radius_m, b));
                            if i < n {
                                pts.extend(arc(*radius_m, b, step).into_iter().skip(1));
                            }
                        } else {
                            pts.push((0.0, 0.0));
                        }
                    }
                    raw.push(Raw { pts, phase: 0, searcher: 0 });
                }
            }
            let sector = |sweep: f64| -> Vec<Pos> {
                let mut v = vec![];
                if sweep.abs() < 360.0 {
                    v.push(*center);
                }
                v.extend(arc(*radius_m, *start_bearing, sweep).iter().map(|(x, y)| local.to_pos(*x, *y)));
                v
            };
            let done = angle * progress / 100.0;
            let end = norm360(start_bearing + dir * angle);
            let mut g = Build { local: &local, raw, progress }.finish(
                sector(dir * angle),
                angle / 360.0 * TAU / 2.0 * radius_m * radius_m,
                format!("{angle:.0}° entre {:03.0}° y {end:03.0}° verdaderos", norm360(*start_bearing)),
            );
            if done > 0.0 {
                g.covered = sector(dir * done);
            }
            let (x, y) = polar(radius_m * 1.06, start_bearing + dir * angle / 2.0);
            let text = if progress > 0.0 && progress < 100.0 {
                format!("{done:.0}° de {angle:.0}°")
            } else {
                format!("{angle:.0}°")
            };
            g.labels.push(Label { pos: local.to_pos(x, y), text, bearing: None });
            for b in [*start_bearing, end] {
                if *angle < 360.0 {
                    let (x, y) = polar(radius_m * 1.06, b);
                    g.labels.push(Label { pos: local.to_pos(x, y), text: format!("{:03.0}°", norm360(b)), bearing: Some(norm360(b)) });
                }
            }
            Ok(g)
        }
        Pattern::Cuadrado { center, spacing_m, legs, start_bearing, clockwise } => {
            spacing_ok(*spacing_m)?;
            check("La cantidad de tramos", f64::from(*legs), 1.0, 400.0)?;
            let dir = if *clockwise { 90.0 } else { -90.0 };
            let mut pts = vec![(0.0, 0.0)];
            for i in 0..*legs {
                let l = spacing_m * f64::from(i / 2 + 1);
                let (dx, dy) = polar(l, start_bearing + dir * f64::from(i));
                let (x, y) = pts[i as usize];
                pts.push((x + dx, y + dy));
            }
            let local = Local(*center);
            // Caja en los ejes del patrón, con media separación de margen.
            let h = spacing_m / 2.0;
            let (a, b) = (polar(1.0, *start_bearing), polar(1.0, start_bearing + 90.0));
            let ext = |ax: (f64, f64)| {
                pts.iter().map(|p| p.0 * ax.0 + p.1 * ax.1).fold((f64::MAX, f64::MIN), |m, v| (m.0.min(v), m.1.max(v)))
            };
            let ((a0, a1), (b0, b1)) = (ext(a), ext(b));
            let (a0, a1, b0, b1) = (a0 - h, a1 + h, b0 - h, b1 + h);
            let outline = [(a0, b0), (a1, b0), (a1, b1), (a0, b1)]
                .iter()
                .map(|(u, v)| local.to_pos(u * a.0 + v * b.0, u * a.1 + v * b.1))
                .collect();
            let raw = vec![Raw { pts, phase: 0, searcher: 0 }];
            Ok(Build { local: &local, raw, progress }.finish(
                outline,
                (a1 - a0) * (b1 - b0),
                format!("{legs} tramos cada {}", km(*spacing_m)),
            ))
        }
        Pattern::Corredor { path, spacing_m, searchers } => {
            spacing_ok(*spacing_m)?;
            check("La cantidad de rescatistas", f64::from(*searchers), 1.0, 200.0)?;
            if path.len() < 2 {
                return Err(Error::new("El corredor necesita una línea de al menos 2 puntos"));
            }
            let local = Local(geodesy::centroid(path));
            let mut xy: Vec<(f64, f64)> = path.iter().map(|p| local.to_xy(p)).collect();
            xy.dedup_by(|a, b| (a.0 - b.0).hypot(a.1 - b.1) < 0.1);
            if xy.len() < 2 {
                return Err(Error::new("El corredor no tiene longitud"));
            }
            let half = f64::from(*searchers - 1) / 2.0;
            let raw = (0..*searchers)
                .map(|i| Raw { pts: offset(&xy, (f64::from(i) - half) * spacing_m), phase: 0, searcher: i as usize })
                .collect();
            let width = f64::from(*searchers) * spacing_m;
            let mut ring = offset(&xy, -width / 2.0);
            ring.extend(offset(&xy, width / 2.0).into_iter().rev());
            let outline = ring.iter().map(|(x, y)| local.to_pos(*x, *y)).collect();
            Ok(Build { local: &local, raw, progress }.finish(
                outline,
                len_xy(&xy) * width,
                format!("{searchers} en línea, faja de {}", km(width)),
            ))
        }
    }
}

/// Paralela a una polilínea, positiva a la derecha del avance. En curvas muy
/// cerradas limita el inglete para no disparar picos.
fn offset(p: &[(f64, f64)], d: f64) -> Vec<(f64, f64)> {
    let normal = |i: usize| {
        let (dx, dy) = (p[i + 1].0 - p[i].0, p[i + 1].1 - p[i].1);
        let l = dx.hypot(dy);
        (dy / l, -dx / l)
    };
    (0..p.len())
        .map(|i| {
            let a = normal(i.max(1) - 1);
            let b = normal(i.min(p.len() - 2));
            let (mx, my) = (a.0 + b.0, a.1 + b.1);
            let l2 = mx * mx + my * my;
            let k = if l2 < 1e-9 { 0.0 } else { (2.0 / l2).min(2.0) };
            let (mx, my) = if l2 < 1e-9 { (a.0, a.1) } else { (mx * k, my * k) };
            (p[i].0 + mx * d, p[i].1 + my * d)
        })
        .collect()
}

fn rastrillo(polygon: &[Pos], bearing: f64, spacing: f64, searchers: u32, progress: f64) -> Result<Geometry> {
    spacing_ok(spacing)?;
    check("La cantidad de rescatistas", f64::from(searchers), 1.0, 200.0)?;
    check("El rumbo (°)", bearing, -360.0, 360.0)?;
    if polygon.len() < 3 {
        return Err(Error::new("El rastrillo necesita un área de al menos 3 puntos"));
    }
    let local = Local(geodesy::centroid(polygon));
    let along = polar(1.0, bearing);
    let across = polar(1.0, bearing + 90.0);
    // (u, v): v avanza con el rumbo, u hacia la derecha.
    let ring: Vec<(f64, f64)> = polygon
        .iter()
        .map(|p| local.to_xy(p))
        .map(|(x, y)| (x * across.0 + y * across.1, x * along.0 + y * along.1))
        .collect();
    let (u0, u1) = ring.iter().fold((f64::MAX, f64::MIN), |m, p| (m.0.min(p.0), m.1.max(p.0)));
    let lanes = (((u1 - u0) / spacing) - 1e-6).ceil().max(1.0) as usize;
    if lanes > MAX_LINES {
        return Err(Error::new(format!("Resultan {lanes} carriles: aumenta la separación")));
    }
    let margin = ((u1 - u0) - (lanes as f64 - 1.0) * spacing) / 2.0;
    let n = searchers as usize;
    let mut raw = vec![];
    for k in 0..lanes {
        let u = u0 + margin + spacing * k as f64;
        let mut vs: Vec<f64> = (0..ring.len())
            .filter_map(|i| {
                let (a, b) = (ring[i], ring[(i + 1) % ring.len()]);
                ((a.0 <= u) != (b.0 <= u)).then(|| a.1 + (u - a.0) / (b.0 - a.0) * (b.1 - a.1))
            })
            .collect();
        vs.sort_by(f64::total_cmp);
        let pass = k / n;
        for s in vs.as_chunks::<2>().0 {
            // Las pasadas alternan sentido: al llegar al borde la línea gira y vuelve.
            let (v0, v1) = if pass.is_multiple_of(2) { (s[0], s[1]) } else { (s[1], s[0]) };
            let to = |v: f64| (u * across.0 + v * along.0, u * across.1 + v * along.1);
            raw.push(Raw { pts: vec![to(v0), to(v1)], phase: pass, searcher: k % n });
        }
    }
    let passes = lanes.div_ceil(n);
    Ok(Build { local: &local, raw, progress }.finish(
        polygon.to_vec(),
        geodesy::area(polygon).0,
        format!("{lanes} carriles cada {} en {passes} pasada{}", km(spacing), if passes == 1 { "" } else { "s" }),
    ))
}

/// Probabilidad de detección según Koopman (búsqueda aleatoria): estimación
/// conservadora, 1 − e^(−W/S). `sweep` es el ancho efectivo y `spacing` la separación.
pub fn pod(sweep: f64, spacing: f64) -> f64 {
    if sweep <= 0.0 || spacing <= 0.0 { 0.0 } else { 1.0 - (-sweep / spacing).exp() }
}

pub fn spacing_of(p: &Pattern) -> f64 {
    match p {
        Pattern::Rastrillo { spacing_m, .. }
        | Pattern::Espiral { spacing_m, .. }
        | Pattern::Abanico { spacing_m, .. }
        | Pattern::Cuadrado { spacing_m, .. }
        | Pattern::Corredor { spacing_m, .. } => *spacing_m,
    }
}
