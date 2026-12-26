//! Lectura y escritura de coordenadas en los formatos que se usan en terreno.

use crate::{
    datum::{Datum, WGS84},
    utm, Error, Result,
};
use serde::{Deserialize, Serialize};

#[derive(Serialize)]
pub struct Formatted {
    pub id: &'static str,
    pub label: &'static str,
    pub text: String,
}

fn hemi(v: f64, pos: char, neg: char) -> char {
    if v < 0.0 { neg } else { pos }
}

fn dm(v: f64, w: usize, pos: char, neg: char) -> String {
    // Se redondea la unidad mínima antes de separar, para no escribir 60.000'.
    let t = (v.abs() * 60_000.0).round() as i64;
    format!("{:0w$}° {:02}.{:03}' {}", t / 60_000, t % 60_000 / 1000, t % 1000, hemi(v, pos, neg))
}

fn dms(v: f64, w: usize, pos: char, neg: char) -> String {
    let t = (v.abs() * 36_000.0).round() as i64;
    format!(
        "{:0w$}° {:02}' {:02}.{}\" {}",
        t / 36_000, t % 36_000 / 600, t % 600 / 10, t % 10, hemi(v, pos, neg)
    )
}

pub fn utm_of(lat: f64, lon: f64, datum: Datum, zone: Option<u8>) -> utm::Utm {
    let (la, lo) = datum.from_wgs84(lat, lon);
    utm::forward(&datum.ellipsoid(), la, lo, zone.unwrap_or_else(|| utm::zone_for(lon)), lat < 0.0)
}

fn utm_text(lat: f64, lon: f64, datum: Datum, zone: Option<u8>) -> String {
    let u = utm_of(lat, lon, datum, zone);
    let band = utm::band_for(lat).unwrap_or('?');
    format!("{}{band} {:06.0} E {:07.0} N", u.zone, u.easting, u.northing)
}

/// Un punto WGS84 en todos los formatos. `zone` fuerza el huso (carta vecina).
pub fn format_all(lat: f64, lon: f64, zone: Option<u8>) -> Vec<Formatted> {
    let f = |id, label, text| Formatted { id, label, text };
    let mut v = vec![
        f("utm", "UTM WGS84", utm_text(lat, lon, Datum::Wgs84, zone)),
        f("mgrs", "MGRS", utm::to_mgrs(lat, &utm_of(lat, lon, Datum::Wgs84, None), 5).unwrap_or_else(|| "fuera de rango".into())),
        f("dd", "Grados decimales", format!("{lat:.6}, {lon:.6}")),
        f("dm", "Grados y minutos", format!("{}  {}", dm(lat, 2, 'N', 'S'), dm(lon, 3, 'E', 'W'))),
        f("dms", "Grados, minutos, segundos", format!("{}  {}", dms(lat, 2, 'N', 'S'), dms(lon, 3, 'E', 'W'))),
    ];
    // Los parámetros PSAD56/SAD69 solo valen para Chile.
    if (-56.0..=-17.0).contains(&lat) && (-77.0..=-66.0).contains(&lon) {
        v.push(f("utm_psad56", "UTM PSAD56 (carta antigua)", utm_text(lat, lon, Datum::Psad56, zone)));
        v.push(f("utm_sad69", "UTM SAD69 (carta antigua)", utm_text(lat, lon, Datum::Sad69, zone)));
    }
    v
}

#[derive(Deserialize, Clone, Copy)]
#[serde(default)]
pub struct ParseOptions {
    pub datum: Datum,
    /// Huso que se asume si el texto no lo indica.
    pub zone: u8,
}

impl Default for ParseOptions {
    fn default() -> Self {
        Self { datum: Datum::Wgs84, zone: 19 }
    }
}

#[derive(Serialize, Debug)]
pub struct Parsed {
    /// Siempre WGS84.
    pub lat: f64,
    pub lon: f64,
    pub detected: String,
    pub precision_m: f64,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, PartialEq)]
enum Tok {
    Num(f64),
    Word(String),
    Deg,
    Min,
    Sec,
}

fn tokenize(s: &str) -> Result<Vec<Tok>> {
    let c: Vec<char> = s.chars().collect();
    let has_dot = c.contains(&'.');
    let digit = |i: usize| c.get(i).is_some_and(char::is_ascii_digit);
    // "35,8467": coma decimal si no hay puntos y está pegada entre cifras.
    let comma_dec = |i: usize| !has_dot && c[i] == ',' && i > 0 && digit(i - 1) && digit(i + 1);
    // "265.768 6.029.949": si algún número lleva dos puntos, son de miles en todos.
    let thousands = s
        .split(|x: char| !x.is_ascii_digit() && x != '.')
        .any(|w| w.trim_matches('.').split('.').skip(1).filter(|g| g.len() == 3).count() > 1);
    let mut out = vec![];
    let mut i = 0;
    while i < c.len() {
        let neg = matches!(c[i], '-' | '−') && digit(i + 1) && !(i > 0 && digit(i - 1));
        if digit(i) || neg {
            let mut t = String::new();
            if neg {
                t.push('-');
                i += 1;
            }
            while i < c.len() && (digit(i) || (c[i] == '.' && digit(i + 1)) || comma_dec(i)) {
                t.push(if c[i] == ',' { '.' } else { c[i] });
                i += 1;
            }
            if thousands {
                t = t.replace('.', "");
            }
            out.push(Tok::Num(t.parse().map_err(|_| Error::new(format!("Número no válido: {t}")))?));
        } else if c[i].is_alphabetic() && !matches!(c[i], 'º' | 'ª') {
            let mut t = String::new();
            while i < c.len() && c[i].is_alphabetic() && !matches!(c[i], 'º' | 'ª') {
                t.push(c[i]);
                i += 1;
            }
            out.push(Tok::Word(t));
        } else {
            let next_same = c.get(i + 1) == Some(&c[i]);
            match c[i] {
                '°' | 'º' | 'ª' | '˚' => out.push(Tok::Deg),
                '\'' | '′' | '’' | '‘' | '´' | '`' if next_same => {
                    out.push(Tok::Sec);
                    i += 1;
                }
                '\'' | '′' | '’' | '‘' | '´' | '`' => out.push(Tok::Min),
                '"' | '″' | '”' | '“' => out.push(Tok::Sec),
                _ => {}
            }
            i += 1;
        }
    }
    Ok(out)
}

/// Interpreta texto libre: decimales, GM, GMS, UTM o MGRS, con o sin datum.
pub fn parse(text: &str, opt: ParseOptions) -> Result<Parsed> {
    if text.len() > 200 {
        return Err(Error::new("Texto demasiado largo para ser una coordenada"));
    }
    let mut s = text.trim().to_uppercase();
    let mut datum = opt.datum;
    for (d, names) in [
        (Datum::Psad56, &["PSAD-56", "PSAD 56", "PSAD56", "PSAD"][..]),
        (Datum::Sad69, &["SAD-69", "SAD 69", "SAD69"]),
        (Datum::Wgs84, &["WGS-84", "WGS 84", "WGS84", "SIRGAS-CHILE", "SIRGAS"]),
    ] {
        if let Some(n) = names.iter().find(|n| s.contains(**n)) {
            s = s.replace(n, " ");
            datum = d;
            break;
        }
    }
    if s.trim().is_empty() {
        return Err(Error::new("Escribe una coordenada"));
    }

    let compact: String = s.replace("MGRS", "").chars().filter(char::is_ascii_alphanumeric).collect();
    let shape = compact.trim_start_matches(|c: char| c.is_ascii_digit());
    let nd = compact.len() - shape.len();
    let looks_mgrs = (1..=2).contains(&nd)
        && shape.len() >= 5
        && shape.bytes().take(3).all(|b| b.is_ascii_uppercase())
        && shape.bytes().skip(3).all(|b| b.is_ascii_digit());
    if looks_mgrs {
        let m = utm::parse_mgrs(&compact, &datum.ellipsoid())?;
        let (z, south, e, n) = m.utm;
        let (la, lo) = utm::inverse(&datum.ellipsoid(), z, south, e, n);
        let mut warnings = vec![];
        if m.precision_m > 10.0 {
            warnings.push(format!("Referencia de {} m: se usa el centro del cuadrado", m.precision_m));
        }
        return finish(datum, la, lo, "MGRS", m.precision_m, warnings);
    }

    let toks = tokenize(&s)?;
    let nums: Vec<f64> = toks.iter().filter_map(|t| if let Tok::Num(n) = t { Some(*n) } else { None }).collect();
    if nums.iter().filter(|n| n.abs() >= 10_000.0).count() == 2 {
        return parse_utm(&toks, datum, opt.zone);
    }
    parse_latlon(&toks, nums.len(), datum)
}

fn finish(datum: Datum, la: f64, lo: f64, kind: &str, precision_m: f64, warnings: Vec<String>) -> Result<Parsed> {
    let (lat, lon) = datum.to_wgs84(la, lo);
    if !(-90.0..=90.0).contains(&lat) || !(-180.0..=180.0).contains(&lon) {
        return Err(Error::new("La coordenada queda fuera de rango"));
    }
    if datum != Datum::Wgs84 && !((-56.0..=-17.0).contains(&lat) && (-77.0..=-66.0).contains(&lon)) {
        return Err(Error::new(format!("La conversión {} solo está disponible dentro de Chile", datum.label())));
    }
    Ok(Parsed { lat, lon, detected: format!("{kind} · {}", datum.label()), precision_m, warnings })
}

fn parse_utm(toks: &[Tok], datum: Datum, default_zone: u8) -> Result<Parsed> {
    let mut warnings = vec![];
    let (mut zone, mut south) = (None, None);
    let mut big: Vec<(f64, Option<char>)> = vec![];
    // Con prefijo ("E 265768") la letra va antes del número; si no, después.
    let axis = |t: Option<&Tok>| match t {
        Some(Tok::Word(w)) => match w.as_str() {
            "E" | "ESTE" | "X" | "ME" => Some('E'),
            "N" | "NORTE" | "Y" | "MN" => Some('N'),
            _ => None,
        },
        _ => None,
    };
    let bigs: Vec<usize> = (0..toks.len()).filter(|i| matches!(toks[*i], Tok::Num(n) if n.abs() >= 10_000.0)).collect();
    let (first_big, last_big) = (bigs[0], bigs[1]);
    // "19 N 265768 6029948": ahí la N es del huso. Solo hay prefijos si ambos
    // números llevan letra delante y el último no la lleva detrás.
    let before = |i: usize| i.checked_sub(1).and_then(|j| axis(toks.get(j)));
    let prefixed = before(first_big).is_some() && before(last_big).is_some() && axis(toks.get(last_big + 1)).is_none();
    for (i, t) in toks.iter().enumerate() {
        match t {
            Tok::Num(n) if n.abs() >= 10_000.0 => {
                let lab = if prefixed { before(i) } else { axis(toks.get(i + 1)) };
                big.push((*n, lab));
            }
            Tok::Num(n) => {
                if n.fract() != 0.0 || !(1.0..=60.0).contains(n) || zone.is_some() {
                    return Err(Error::new("No se entiende el huso UTM"));
                }
                zone = Some(*n as u8);
                if let Some(Tok::Word(w)) = toks.get(i + 1) {
                    let next_is_axis = prefixed && i + 2 == first_big && axis(Some(&toks[i + 1])).is_some();
                    let b = w.chars().next().unwrap();
                    if w.len() == 1 && !next_is_axis {
                        // En Chile "19S" es "19 Sur", no la banda S del hemisferio norte.
                        south = match b {
                            'S' => Some(true),
                            'C'..='M' if b != 'I' => Some(true),
                            'N'..='X' if b != 'O' => Some(false),
                            _ => return Err(Error::new(format!("Banda UTM desconocida: {b}"))),
                        };
                    }
                }
            }
            Tok::Word(w) if matches!(w.as_str(), "SUR" | "SOUTH") => south = Some(true),
            _ => {}
        }
    }
    let (e, n) = match (big[0], big[1]) {
        ((a, Some('N')), (b, _)) | ((b, _), (a, Some('N'))) => (b, a),
        ((a, _), (b, _)) if a > 1_000_000.0 && b < 1_000_000.0 => (b, a),
        ((a, _), (b, _)) => (a, b),
    };
    if !(100_000.0..=900_000.0).contains(&e) || !(0.0..=10_000_000.0).contains(&n) {
        return Err(Error::new("Este debe tener 6 cifras y norte 7 (en Chile)"));
    }
    let z = zone.unwrap_or_else(|| {
        warnings.push(format!("Sin huso: se asumió {default_zone}"));
        default_zone
    });
    let (la, lo) = utm::inverse(&datum.ellipsoid(), z, south.unwrap_or(true), e, n);
    finish(datum, la, lo, &format!("UTM huso {z}"), 1.0, warnings)
}

fn parse_latlon(toks: &[Tok], count: usize, datum: Datum) -> Result<Parsed> {
    let hemi = |t: &Tok| match t {
        Tok::Word(w) => match w.as_str() {
            "N" | "NORTE" => Some('N'),
            "S" | "SUR" => Some('S'),
            "E" | "ESTE" => Some('E'),
            "W" | "O" | "OESTE" | "WEST" => Some('W'),
            _ => None,
        },
        _ => None,
    };
    let lon_label = |t: &Tok| matches!(t, Tok::Word(w) if matches!(w.as_str(), "LON" | "LONG" | "LONGITUD" | "LNG"));
    let relevant: Vec<&Tok> = toks.iter().filter(|t| matches!(t, Tok::Num(_)) || hemi(t).is_some() || **t == Tok::Deg).collect();
    let letters: Vec<char> = toks.iter().filter_map(hemi).collect();
    if letters.len() > 2 {
        return Err(Error::new("Hay más de dos letras de hemisferio"));
    }
    // Dónde empieza el segundo grupo: por símbolo de grado, por letra o por mitades.
    let mut groups: [Vec<f64>; 2] = [vec![], vec![]];
    let deg_count = relevant.iter().filter(|t| ***t == Tok::Deg).count();
    let prefix_letters = letters.len() == 2 && relevant.first().is_some_and(|t| hemi(t).is_some());
    let mut g = 0;
    let mut seen = 0;
    for (i, t) in relevant.iter().enumerate() {
        match t {
            Tok::Num(n) => {
                let new_deg = deg_count == 2 && relevant.get(i + 1).is_some_and(|x| **x == Tok::Deg);
                let after_letter = letters.len() == 2 && !prefix_letters && i > 0 && hemi(relevant[i - 1]).is_some();
                let half = deg_count != 2 && letters.len() < 2 && count.is_multiple_of(2) && seen == count / 2;
                if seen > 0 && g == 0 && (new_deg || after_letter || half) {
                    g = 1;
                }
                groups[g].push(*n);
                seen += 1;
            }
            t if prefix_letters && hemi(t).is_some() && seen > 0 => g = 1,
            _ => {}
        }
    }
    if groups.iter().any(|g| g.is_empty() || g.len() > 3) {
        return Err(Error::new("No se reconoce el formato de la coordenada"));
    }
    let value = |g: &[f64]| -> Result<f64> {
        if g[1..].iter().any(|x| !(0.0..60.0).contains(x)) {
            return Err(Error::new("Minutos y segundos deben ser menores que 60"));
        }
        if g.len() > 1 && g[..g.len() - 1].iter().any(|x| x.fract() != 0.0) {
            return Err(Error::new("Solo la última cifra puede llevar decimales"));
        }
        let v = g[0].abs() + g.get(1).unwrap_or(&0.0) / 60.0 + g.get(2).unwrap_or(&0.0) / 3600.0;
        Ok(if g[0].is_sign_negative() { -v } else { v })
    };
    let (mut a, mut b) = (value(&groups[0])?, value(&groups[1])?);
    let mut warnings = vec![];
    let lon_first = matches!(letters.first(), Some('E' | 'W')) && letters.len() == 2
        || toks.iter().take_while(|t| !matches!(t, Tok::Num(_))).any(lon_label);
    if letters.len() == 2 {
        if matches!(letters[0], 'E' | 'W') == matches!(letters[1], 'E' | 'W') {
            return Err(Error::new("Falta la latitud (N/S) o la longitud (E/O)"));
        }
        let sign = |c: char| if matches!(c, 'S' | 'W') { -1.0 } else { 1.0 };
        a = a.abs() * sign(letters[0]);
        b = b.abs() * sign(letters[1]);
    } else if letters.len() == 1 {
        return Err(Error::new("Indica el hemisferio de ambos valores (S y O) o usa signos"));
    } else if a > 0.0 && b > 0.0 {
        a = -a;
        b = -b;
        warnings.push("Sin signo ni hemisferio: se asumió Sur y Oeste".into());
    }
    let (la, lo) = if lon_first { (b, a) } else { (a, b) };
    if la.abs() > 90.0 || lo.abs() > 180.0 {
        return Err(Error::new("Latitud o longitud fuera de rango (¿están invertidas?)"));
    }
    let kind = ["", "Grados decimales", "Grados y minutos", "Grados, minutos y segundos"][groups[0].len().max(groups[1].len())];
    finish(datum, la, lo, kind, 1.0, warnings)
}

/// Declinación y convergencia en un punto: lo que separa los tres nortes.
#[derive(Serialize)]
pub struct Norths {
    /// Norte verdadero → magnético, positivo al este.
    pub declination: f64,
    /// Norte verdadero → cuadrícula, positivo al este.
    pub convergence: f64,
    pub model_valid: bool,
    pub zone: u8,
}

pub fn norths(lat: f64, lon: f64, alt_m: f64, time_ms: f64) -> Norths {
    let year = crate::geomag::decimal_year(time_ms);
    let zone = utm::zone_for(lon);
    Norths {
        declination: crate::geomag::declination(lat, lon, alt_m, year),
        convergence: utm::forward(&WGS84, lat, lon, zone, lat < 0.0).convergence,
        model_valid: crate::geomag::model_valid(year),
        zone,
    }
}
