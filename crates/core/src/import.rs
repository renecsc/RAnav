//! Importación desde GPX, KML/KMZ, GeoJSON y CSV (Garmin, Google Earth, QGIS, planillas…).

use crate::{
    model::{Payload, Pos, Status},
    Error, Result,
};
use roxmltree::{Document, Node, ParsingOptions};
use serde_json::Value;
use std::io::Read;
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

const MAX_XML: u64 = 64 << 20;

pub fn import(filename: &str, bytes: &[u8], now_ms: i64) -> Result<Vec<Payload>> {
    if bytes.iter().all(|b| b.is_ascii_whitespace() || *b == 0) {
        return Err(Error::new("El archivo está vacío. Vuelve a exportarlo desde la otra app o descárgalo antes al teléfono"));
    }
    let mut out = match kind(filename, bytes)? {
        Kind::Kmz => kml(&unzip_kml(bytes)?, now_ms)?,
        Kind::Gpx => gpx(&text(bytes), now_ms)?,
        Kind::Kml => kml(&text(bytes), now_ms)?,
        Kind::GeoJson => geojson(&text(bytes), now_ms)?,
        Kind::Csv => csv(&text(bytes), filename, now_ms)?,
    };
    out.retain(|p| p.validate().is_ok());
    if out.is_empty() {
        return Err(Error::new("El archivo no contiene puntos, líneas ni áreas reconocibles"));
    }
    Ok(out)
}

enum Kind {
    Kmz,
    Gpx,
    Kml,
    GeoJson,
    Csv,
}

/// Manda el contenido: al compartir archivos, muchas apps pierden o cambian la extensión.
fn kind(filename: &str, bytes: &[u8]) -> Result<Kind> {
    if bytes.starts_with(b"PK\x03\x04") {
        return Ok(Kind::Kmz);
    }
    let head = text(&bytes[..bytes.len().min(4096)]).to_lowercase();
    let head = head.trim_start();
    if head.starts_with('<') {
        if head.contains("<gpx") {
            return Ok(Kind::Gpx);
        }
        if head.contains("<kml") || head.contains("<placemark") {
            return Ok(Kind::Kml);
        }
    }
    let ext = filename.rsplit_once('.').map(|(_, e)| e.to_lowercase()).unwrap_or_default();
    match ext.as_str() {
        "gpx" => Ok(Kind::Gpx),
        "kml" => Ok(Kind::Kml),
        "kmz" => Ok(Kind::Kmz),
        "geojson" | "json" => Ok(Kind::GeoJson),
        "csv" | "txt" => Ok(Kind::Csv),
        _ if head.starts_with('{') => Ok(Kind::GeoJson),
        _ => Err(Error::new("Archivo no soportado: usa GPX, KML, KMZ, GeoJSON o CSV")),
    }
}

/// UTF-8 o UTF-16 si lo indica su marca inicial; si no es UTF-8 válido, Latin-1, como guardan muchas planillas.
fn text(b: &[u8]) -> String {
    let wide = |b: &[u8], f: fn([u8; 2]) -> u16| String::from_utf16_lossy(&b.chunks_exact(2).map(|c| f([c[0], c[1]])).collect::<Vec<_>>());
    match b {
        [0xFF, 0xFE, r @ ..] => wide(r, u16::from_le_bytes),
        [0xFE, 0xFF, r @ ..] => wide(r, u16::from_be_bytes),
        _ => {
            let b = b.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(b);
            match std::str::from_utf8(b) {
                Ok(s) => s.to_string(),
                // Cortado a mitad de una letra: pasa al mirar solo el comienzo del archivo.
                Err(e) if e.error_len().is_none() => String::from_utf8_lossy(&b[..e.valid_up_to()]).into_owned(),
                Err(_) => b.iter().map(|c| *c as char).collect(),
            }
        }
    }
}

fn unzip_kml(bytes: &[u8]) -> Result<String> {
    let bad = |_| Error::new("KMZ dañado");
    let mut z = zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(bad)?;
    let name = z.file_names().flatten().find(|n| n.to_lowercase().ends_with(".kml")).map(String::from);
    let name = name.ok_or_else(|| Error::new("El KMZ no contiene un KML"))?;
    let mut raw = vec![];
    let n = z.by_name(&name).map_err(bad)?.take(MAX_XML).read_to_end(&mut raw).map_err(|_| Error::new("KMZ dañado"))?;
    if n as u64 == MAX_XML {
        return Err(Error::new("KML demasiado grande"));
    }
    Ok(text(&raw))
}

fn child<'a>(n: Node<'a, '_>, tag: &str) -> Option<&'a str> {
    n.children().find(|c| c.tag_name().name() == tag).and_then(|c| c.text()).map(str::trim).filter(|t| !t.is_empty())
}

fn parse_xml(s: &str) -> Result<Document<'_>> {
    let opt = ParsingOptions { allow_dtd: false, ..Default::default() };
    Document::parse_with_options(s, opt).map_err(|e| Error::new(format!("XML no válido: {e}")))
}

fn ms(s: &str) -> Option<i64> {
    OffsetDateTime::parse(s, &Rfc3339).ok().map(|t| (t.unix_timestamp_nanos() / 1_000_000) as i64)
}

fn waypoint(name: String, pos: Pos, notes: String, now: i64) -> Payload {
    Payload::Waypoint { name, created_at: pos.t.unwrap_or(now), pos: Pos { t: None, ..pos }, category: "otro".into(), notes }
}

fn area(name: String, mut ring: Vec<Pos>, notes: String, now: i64) -> Payload {
    if ring.len() > 3 && ring.first().map(|p| (p.lat, p.lon)) == ring.last().map(|p| (p.lat, p.lon)) {
        ring.pop();
    }
    Payload::Area { name, ring, team: String::new(), priority: String::new(), status: Status::Planificada, notes, created_at: now }
}

fn gpx(s: &str, now: i64) -> Result<Vec<Payload>> {
    let doc = parse_xml(s)?;
    let pt = |n: Node| -> Option<Pos> {
        Some(Pos {
            lat: n.attribute("lat")?.trim().parse().ok()?,
            lon: n.attribute("lon")?.trim().parse().ok()?,
            ele: child(n, "ele").and_then(|e| e.parse().ok()),
            acc: None,
            t: child(n, "time").and_then(ms),
        })
    };
    let named = |n: Node, def: &str| child(n, "name").unwrap_or(def).chars().take(200).collect::<String>();
    let notes = |n: Node| child(n, "desc").or_else(|| child(n, "cmt")).unwrap_or("").to_string();
    let mut out = vec![];
    for n in doc.root_element().children() {
        match n.tag_name().name() {
            "wpt" => {
                if let Some(p) = pt(n) {
                    out.push(waypoint(named(n, "Punto"), p, notes(n), now));
                }
            }
            "rte" => {
                let points = n.children().filter(|c| c.tag_name().name() == "rtept").filter_map(pt).collect();
                out.push(Payload::Route { name: named(n, "Ruta"), points, notes: notes(n), created_at: now });
            }
            "trk" => {
                let segments: Vec<Vec<Pos>> = n
                    .children()
                    .filter(|c| c.tag_name().name() == "trkseg")
                    .map(|s| s.children().filter(|c| c.tag_name().name() == "trkpt").filter_map(pt).collect::<Vec<_>>())
                    .filter(|s| !s.is_empty())
                    .collect();
                if segments.is_empty() {
                    continue;
                }
                let name = named(n, "Recorrido");
                if child(n, "type") == Some("Area") && segments.len() == 1 {
                    out.push(area(name, segments.into_iter().next().unwrap(), notes(n), now));
                } else {
                    let created_at = segments[0][0].t.unwrap_or(now);
                    out.push(Payload::Track { name, segments, search_id: None, notes: notes(n), created_at });
                }
            }
            _ => {}
        }
    }
    Ok(out)
}

fn kml(s: &str, now: i64) -> Result<Vec<Payload>> {
    let doc = parse_xml(s)?;
    let coords = |n: Node| -> Vec<Pos> {
        n.descendants()
            .find(|c| c.tag_name().name() == "coordinates")
            .and_then(|c| c.text())
            .unwrap_or("")
            .split_whitespace()
            .filter_map(|t| {
                let v: Vec<f64> = t.split(',').filter_map(|x| x.parse().ok()).collect();
                (v.len() >= 2).then(|| Pos { ele: v.get(2).copied().filter(|e| *e != 0.0), ..Pos::new(v[1], v[0]) })
            })
            .collect()
    };
    let mut out = vec![];
    for pm in doc.descendants().filter(|n| n.tag_name().name() == "Placemark") {
        let name: String = child(pm, "name").unwrap_or("Sin nombre").chars().take(200).collect();
        let notes = strip_tags(child(pm, "description").unwrap_or(""));
        let mut lines = vec![];
        for g in pm.descendants() {
            match g.tag_name().name() {
                "Point" => out.extend(coords(g).first().map(|p| waypoint(name.clone(), *p, notes.clone(), now))),
                "LineString" => lines.push(coords(g)),
                "Polygon" => out.push(area(name.clone(), coords(g), notes.clone(), now)),
                _ => {}
            }
        }
        match lines.len() {
            0 => {}
            1 => out.push(Payload::Route { name, points: lines.remove(0), notes, created_at: now }),
            _ => out.push(Payload::Track { name, segments: lines, search_id: None, notes, created_at: now }),
        }
    }
    Ok(out)
}

fn strip_tags(s: &str) -> String {
    let (mut o, mut inside) = (String::new(), false);
    for c in s.replace("<br>", "\n").chars() {
        match c {
            '<' => inside = true,
            '>' if inside => inside = false,
            c if !inside => o.push(c),
            _ => {}
        }
    }
    o.trim().to_string()
}

fn geojson(s: &str, now: i64) -> Result<Vec<Payload>> {
    let v: Value = serde_json::from_str(s).map_err(|e| Error::new(format!("GeoJSON no válido: {e}")))?;
    let mut out = vec![];
    match v["type"].as_str() {
        Some("FeatureCollection") => v["features"].as_array().into_iter().flatten().for_each(|f| feature(f, now, &mut out)),
        Some("Feature") => feature(&v, now, &mut out),
        _ => feature(&serde_json::json!({"properties":{},"geometry":v}), now, &mut out),
    }
    Ok(out)
}

fn feature(f: &Value, now: i64, out: &mut Vec<Payload>) {
    let p = &f["properties"];
    let get = |ks: &[&str]| ks.iter().find_map(|k| p[*k].as_str()).unwrap_or("").to_string();
    let name: String = get(&["name", "nombre", "Name", "title"]).chars().take(200).collect();
    let name = if name.is_empty() { "Sin nombre".into() } else { name };
    geom(&f["geometry"], &name, &get(&["notes", "notas", "description", "desc"]), now, out);
}

fn geom(g: &Value, name: &str, notes: &str, now: i64, out: &mut Vec<Payload>) {
    let pos = |c: &Value| Some(Pos { ele: c[2].as_f64(), ..Pos::new(c[1].as_f64()?, c[0].as_f64()?) });
    let line = |c: &Value| c.as_array().map(|a| a.iter().filter_map(pos).collect::<Vec<_>>()).unwrap_or_default();
    let each = |c: &Value| c.as_array().cloned().unwrap_or_default();
    let (n, d, c) = (name.to_string(), notes.to_string(), &g["coordinates"]);
    match g["type"].as_str().unwrap_or("") {
        "Point" => out.extend(pos(c).map(|p| waypoint(n, p, d, now))),
        "MultiPoint" => out.extend(line(c).into_iter().map(|p| waypoint(n.clone(), p, d.clone(), now))),
        "LineString" => out.push(Payload::Route { name: n, points: line(c), notes: d, created_at: now }),
        "MultiLineString" => out.push(Payload::Track {
            name: n, segments: each(c).iter().map(line).collect(), search_id: None, notes: d, created_at: now,
        }),
        "Polygon" => out.push(area(n, line(&c[0]), d, now)),
        "MultiPolygon" => out.extend(each(c).iter().map(|p| area(n.clone(), line(&p[0]), d.clone(), now))),
        "GeometryCollection" => each(&g["geometries"]).iter().for_each(|x| geom(x, name, notes, now, out)),
        _ => {}
    }
}

// ---------- CSV ----------

/// Celdas de una línea; las comillas dobles protegen el separador.
fn cells(line: &str, sep: char) -> Vec<String> {
    let (mut out, mut cur, mut quoted) = (vec![], String::new(), false);
    let mut it = line.chars().peekable();
    while let Some(c) = it.next() {
        match c {
            '"' if quoted && it.peek() == Some(&'"') => {
                it.next();
                cur.push('"');
            }
            '"' => quoted = !quoted,
            c if c == sep && !quoted => out.push(std::mem::take(&mut cur).trim().to_string()),
            c => cur.push(c),
        }
    }
    out.push(cur.trim().to_string());
    out
}

/// Filas de una planilla; un salto de línea entre comillas es parte de la celda.
fn rows(s: &str) -> Vec<String> {
    let (mut out, mut cur, mut quoted) = (vec![], String::new(), false);
    for c in s.chars() {
        match c {
            '"' => {
                quoted = !quoted;
                cur.push(c);
            }
            '\n' | '\r' if !quoted => {
                if !cur.trim().is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
                cur.clear();
            }
            c => cur.push(c),
        }
    }
    if !cur.trim().is_empty() {
        out.push(cur);
    }
    out
}

/// Tabla con encabezado y columnas de latitud y longitud en grados decimales, de RAnav o de otra app.
/// Con nombres, cada fila es un punto; sin ellos, las filas son un recorrido.
/// Gaia GPS antepone a cada recorrido una fila `TRACK` con su nombre y numera sus tramos en `SEGMENT`.
fn csv(s: &str, filename: &str, now: i64) -> Result<Vec<Payload>> {
    let lines = rows(s);
    let clean = |h: &str| h.to_lowercase().replace('í', "i").replace(|c: char| !c.is_ascii_alphanumeric(), "");
    // Algunas apps anteponen líneas de resumen: el encabezado es la primera que nombra ambas columnas.
    let found = lines.iter().take(60).enumerate().find_map(|(i, l)| {
        [';', ',', '\t'].into_iter().find_map(|sep| {
            let h: Vec<String> = cells(l, sep).iter().map(|c| clean(c)).collect();
            let col = |names: &[&str]| names.iter().find_map(|n| h.iter().position(|c| c == n));
            let lat = col(&["latitud", "latitude", "lat", "latitudedeg", "latdeg", "latitudwgs84", "gpslatitude", "positionlat"])?;
            let lon = col(&["longitud", "longitude", "lon", "lng", "long", "longitudedeg", "londeg", "longitudwgs84", "gpslongitude", "positionlong"])?;
            let ele = col(&["altitudm", "altitud", "altitude", "altitudem", "elevacion", "elevacin", "elevation", "elevationm", "ele", "alt"]);
            let time = col(&["fechautc", "time", "timestamp", "datetime", "fecha", "fechahora", "hora", "date"]);
            let name = col(&["nombre", "name", "title", "titulo", "waypoint"]);
            let notes = col(&["notas", "notes", "description", "descripcion", "desc", "comment"]);
            Some((i, sep, lat, lon, ele, time, name, notes, col(&["tipo", "type"]), col(&["categoria"]), col(&["segment", "segmento", "tramo"])))
        })
    });
    let Some((head, sep, lat, lon, ele, time, name, notes, tipo, cat, seg)) = found else {
        return Err(Error::new("El CSV no tiene columnas de latitud y longitud. Exporta el recorrido o los puntos como GPX desde la otra app"));
    };
    let number = |t: &str| t.replace(',', ".").parse::<f64>().ok();
    let mut out: Vec<Payload> = vec![];
    let stem: String = filename.rsplit_once('.').map_or(filename, |x| x.0).chars().take(200).collect();
    let stem = if stem.is_empty() { "Recorrido".to_string() } else { stem };
    let mut paths: Vec<(String, String, Vec<Vec<Pos>>)> = vec![(stem.clone(), String::new(), vec![])]; // nombre, tramo actual, tramos
    for l in &lines[head + 1..] {
        let c = cells(l, sep);
        // El apóstrofo inicial evita que Excel ejecute la celda como fórmula: no es parte del texto.
        let bare = |t: &'_ String| t.strip_prefix('\'').filter(|r| r.starts_with(['=', '+', '-', '@'])).map_or(t.clone(), String::from);
        let get = |i: Option<usize>| i.and_then(|i| c.get(i)).map(bare).unwrap_or_default();
        if get(Some(lat)).is_empty() && get(tipo).eq_ignore_ascii_case("track") {
            let title: String = get(name).chars().take(200).collect();
            paths.push((if title.is_empty() { stem.clone() } else { title }, String::new(), vec![]));
            continue;
        }
        let (Some(la), Some(lo)) = (number(&get(Some(lat))), number(&get(Some(lon)))) else { continue };
        if !(-90.0..=90.0).contains(&la) || !(-180.0..=180.0).contains(&lo) || (la == 0.0 && lo == 0.0) {
            continue;
        }
        let p = Pos { ele: number(&get(ele)), t: ms(&get(time).replacen(' ', "T", 1)), ..Pos::new(la, lo) };
        let title: String = get(name).chars().take(200).collect();
        // RAnav escribe los vértices de una ruta como «nombre #1», «nombre #2»…
        if let ("ruta", Some((base, _))) = (get(tipo).as_str(), title.rsplit_once(" #")) {
            match out.last_mut() {
                Some(Payload::Route { name, points, .. }) if name == base && !title.ends_with(" #1") => points.push(Pos { t: None, ..p }),
                _ => out.push(Payload::Route { name: base.into(), points: vec![Pos { t: None, ..p }], notes: String::new(), created_at: p.t.unwrap_or(now) }),
            }
        } else if title.is_empty() {
            let (_, now_in, parts) = paths.last_mut().expect("siempre hay uno");
            if parts.is_empty() || *now_in != get(seg) {
                *now_in = get(seg);
                parts.push(vec![]);
            }
            parts.last_mut().expect("recién creado").push(p);
        } else {
            // Hasta la 0.11 el PC se exportaba como «Puesto de mando».
            let name = match get(cat) {
                old if old == "Puesto de mando" => "Puesto de Comando (PC)".into(),
                other => other,
            };
            let id = crate::export::CATEGORIES.iter().find(|x| x.1 == name).map_or("otro", |x| x.0);
            out.push(Payload::Waypoint { name: title, created_at: p.t.unwrap_or(now), pos: Pos { t: None, ..p }, category: id.into(), notes: get(notes) });
        }
    }
    for (name, _, mut segments) in paths {
        if segments.len() == 1 && segments[0].len() == 1 {
            out.push(waypoint(name, segments[0][0], String::new(), now));
            continue;
        }
        segments.retain(|s| s.len() > 1);
        if let Some(created_at) = segments.first().map(|s| s[0].t.unwrap_or(now)) {
            out.push(Payload::Track { name, segments, search_id: None, notes: String::new(), created_at });
        }
    }
    Ok(out)
}
