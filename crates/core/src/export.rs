//! Exportación a GPX, KML, KMZ, GeoJSON y CSV.

use crate::{
    coords::{format_all, utm_of},
    datum::Datum,
    model::{Entity, Payload, Pos, Search},
    patterns::{self, Geometry},
    Error, Result,
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fmt::Write as _,
    io::{Cursor, Write as _},
};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

/// Nombre visible de cada categoría de punto y símbolo Garmin equivalente.
pub const CATEGORIES: &[(&str, &str, &str)] = &[
    ("ultimo_avistamiento", "Último avistamiento", "Flag, Red"),
    ("indicio", "Indicio", "Pin, Yellow"),
    ("hallazgo", "Hallazgo", "Pin, Red"),
    ("peligro", "Peligro", "Danger Area"),
    ("puesto_mando", "Puesto de Comando (PC)", "Building"),
    ("campamento", "Campamento", "Campground"),
    ("helipunto", "Helipunto", "Heliport"),
    ("agua", "Agua", "Drinking Water"),
    ("refugio", "Refugio", "Lodge"),
    ("vehiculo", "Vehículo", "Car"),
    ("acceso", "Acceso", "Trail Head"),
    ("radio", "Radio / señal", "Tall Tower"),
    ("otro", "Punto", "Waypoint"),
];

fn category(id: &str) -> (&'static str, &'static str) {
    let c = CATEGORIES.iter().find(|c| c.0 == id).unwrap_or(&CATEGORIES[CATEGORIES.len() - 1]);
    (c.1, c.2)
}

pub fn iso(ms: i64) -> String {
    OffsetDateTime::from_unix_timestamp_nanos(i128::from(ms) * 1_000_000)
        .ok()
        .and_then(|t| t.format(&Rfc3339).ok())
        .unwrap_or_default()
}

/// Escapa XML y descarta caracteres que XML 1.0 prohíbe.
fn esc(s: &str) -> String {
    let mut o = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => o.push_str("&amp;"),
            '<' => o.push_str("&lt;"),
            '>' => o.push_str("&gt;"),
            '"' => o.push_str("&quot;"),
            '\t' | '\n' | '\r' => o.push(c),
            c if c < ' ' || c == '\u{FFFE}' || c == '\u{FFFF}' => {}
            c => o.push(c),
        }
    }
    o
}

fn live(ents: &[Entity]) -> impl Iterator<Item = &Entity> {
    ents.iter().filter(|e| !e.deleted)
}

fn op_name(ents: &[Entity]) -> String {
    live(ents)
        .find_map(|e| if let Payload::Operation { name, .. } = &e.data { Some(name.clone()) } else { None })
        .unwrap_or_else(|| "RAnav".into())
}

fn area_notes(team: &str, priority: &str, status: &str, notes: &str) -> String {
    let mut v = vec![format!("Estado: {status}")];
    for (k, x) in [("Equipo", team), ("Prioridad", priority)] {
        if !x.is_empty() {
            v.push(format!("{k}: {x}"));
        }
    }
    if !notes.is_empty() {
        v.push(notes.into());
    }
    v.join("\n")
}

pub fn search_notes(s: &Search, g: &Geometry) -> String {
    let mut v = vec![
        format!("{} · {}", s.pattern.label(), g.summary),
        format!("Estado: {} · avance {:.0}%", s.status.label(), s.progress),
        format!("Superficie: {:.2} ha · recorrido total {:.2} km", g.area_m2 / 1e4, g.length_m / 1000.0),
    ];
    for (k, x) in [("Equipo", &s.team), ("Medio", &s.medium), ("Objetivo", &s.target)] {
        if !x.is_empty() {
            v.push(format!("{k}: {x}"));
        }
    }
    if let Some(w) = s.sweep_width_m.filter(|w| *w > 0.0) {
        let pod = patterns::pod(w, patterns::spacing_of(&s.pattern));
        v.push(format!("POD teórica: {:.0}% (ancho de barrido {w} m)", pod * 100.0));
    }
    if let Some(t) = s.started_at {
        v.push(format!("Inicio: {}", iso(t)));
    }
    if let Some(t) = s.ended_at {
        v.push(format!("Término: {}", iso(t)));
    }
    if !s.notes.is_empty() {
        v.push(s.notes.clone());
    }
    v.join("\n")
}

fn geometry(s: &Search) -> Result<Geometry> {
    patterns::generate(&s.pattern, s.progress)
}

fn closed(ring: &[Pos]) -> impl Iterator<Item = &Pos> {
    ring.iter().chain(ring.first())
}

// ---------- GPX ----------

fn gpx_pt(o: &mut String, tag: &str, p: &Pos, extra: &str) {
    let _ = write!(o, "<{tag} lat=\"{:.8}\" lon=\"{:.8}\">", p.lat, p.lon);
    if let Some(e) = p.ele {
        let _ = write!(o, "<ele>{e:.1}</ele>");
    }
    if let Some(t) = p.t {
        let _ = write!(o, "<time>{}</time>", iso(t));
    }
    let _ = writeln!(o, "{extra}</{tag}>");
}

pub fn gpx(ents: &[Entity]) -> Result<String> {
    // GPX 1.1 exige el orden wpt, rte, trk.
    let (mut wpt, mut rte, mut trk) = (String::new(), String::new(), String::new());
    let track = |o: &mut String, name: &str, desc: &str, kind: &str, segs: &mut dyn Iterator<Item = Vec<Pos>>| {
        let _ = writeln!(o, "<trk><name>{}</name><desc>{}</desc><type>{kind}</type>", esc(name), esc(desc));
        for s in segs {
            o.push_str("<trkseg>\n");
            s.iter().for_each(|p| gpx_pt(o, "trkpt", p, ""));
            o.push_str("</trkseg>\n");
        }
        o.push_str("</trk>\n");
    };
    for e in live(ents) {
        match &e.data {
            Payload::Waypoint { name, pos, category: c, notes, created_at } => {
                let (label, sym) = category(c);
                let p = Pos { t: Some(*created_at), ..*pos };
                let x = format!("<name>{}</name><desc>{}</desc><sym>{sym}</sym><type>{label}</type>", esc(name), esc(notes));
                gpx_pt(&mut wpt, "wpt", &p, &x);
            }
            Payload::Photo { name, pos: Some(pos), notes, created_at, .. } => {
                let p = Pos { t: Some(*created_at), ..*pos };
                let x = format!("<name>{}</name><desc>{}</desc><sym>Scenic Area</sym><type>Foto</type>", esc(name), esc(notes));
                gpx_pt(&mut wpt, "wpt", &p, &x);
            }
            Payload::Route { name, points, notes, .. } => {
                let _ = writeln!(rte, "<rte><name>{}</name><desc>{}</desc>", esc(name), esc(notes));
                for (i, p) in points.iter().enumerate() {
                    gpx_pt(&mut rte, "rtept", p, &format!("<name>{}</name>", i + 1));
                }
                rte.push_str("</rte>\n");
            }
            Payload::Track { name, segments, notes, .. } => {
                track(&mut trk, name, notes, "Recorrido", &mut segments.iter().filter(|s| !s.is_empty()).cloned());
            }
            // GPX no conoce polígonos: el contorno viaja como track cerrado.
            Payload::Area { name, ring, team, priority, status, notes, .. } => {
                let d = area_notes(team, priority, status.label(), notes);
                track(&mut trk, name, &d, "Area", &mut std::iter::once(closed(ring).copied().collect()));
            }
            Payload::Search { search, .. } => {
                let g = geometry(search)?;
                let d = search_notes(search, &g);
                track(&mut trk, &search.name, &d, "Busqueda", &mut g.lines.into_iter().map(|l| l.points));
            }
            _ => {}
        }
    }
    Ok(format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<gpx version=\"1.1\" creator=\"RAnav\" xmlns=\"http://www.topografix.com/GPX/1/1\">\n<metadata><name>{}</name></metadata>\n{wpt}{rte}{trk}</gpx>\n",
        esc(&op_name(ents))
    ))
}

// ---------- KML / KMZ ----------

fn kml_coords<'a>(pts: impl Iterator<Item = &'a Pos>) -> String {
    pts.map(|p| match p.ele {
        Some(e) => format!("{:.8},{:.8},{e:.1}", p.lon, p.lat),
        None => format!("{:.8},{:.8}", p.lon, p.lat),
    })
    .collect::<Vec<_>>()
    .join(" ")
}

fn kml_line(pts: &[Pos]) -> String {
    format!("<LineString><tessellate>1</tessellate><coordinates>{}</coordinates></LineString>", kml_coords(pts.iter()))
}

fn kml_poly(ring: &[Pos]) -> String {
    format!(
        "<Polygon><tessellate>1</tessellate><outerBoundaryIs><LinearRing><coordinates>{}</coordinates></LinearRing></outerBoundaryIs></Polygon>",
        kml_coords(closed(ring))
    )
}

fn placemark(name: &str, desc: &str, style: &str, geom: &str) -> String {
    let desc = esc(desc).replace('\n', "&lt;br&gt;");
    format!("<Placemark><name>{}</name><description>{desc}</description><styleUrl>#{style}</styleUrl>{geom}</Placemark>\n", esc(name))
}

/// `photos` asocia id de foto → archivo dentro del KMZ.
fn kml_with(ents: &[Entity], photos: &HashMap<String, String>) -> Result<String> {
    // Colores KML en orden AABBGGRR.
    let styles = [
        ("punto", "ff0a3fe0", ""), ("foto", "ffb0701c", ""), ("ruta", "ffb0701c", "00ffffff"),
        ("recorrido", "ff0a3fe0", "00ffffff"), ("area", "ff2a2a2a", "332a2a2a"),
        ("contorno", "ff8a2f7a", "228a2f7a"), ("cubierto", "ff3c8c1e", "663c8c1e"),
        ("pendiente", "ff8a2f7a", "00ffffff"), ("hecho", "ff3c8c1e", "00ffffff"),
    ]
    .iter()
    .map(|(id, line, fill)| {
        let fill = if fill.is_empty() { String::new() } else { format!("<PolyStyle><color>{fill}</color></PolyStyle>") };
        format!("<Style id=\"{id}\"><IconStyle><color>{line}</color></IconStyle><LineStyle><color>{line}</color><width>3</width></LineStyle>{fill}</Style>\n")
    })
    .collect::<String>();
    let mut f: [(&str, String); 6] = ["Puntos", "Fotos", "Rutas", "Recorridos", "Áreas", "Búsquedas"].map(|n| (n, String::new()));
    for e in live(ents) {
        match &e.data {
            Payload::Waypoint { name, pos, category: c, notes, .. } => {
                let d = format!("{}\n{}\n{notes}", category(c).0, format_all(pos.lat, pos.lon, None)[0].text);
                let g = format!("<Point><coordinates>{}</coordinates></Point>", kml_coords(std::iter::once(pos)));
                f[0].1 += &placemark(name, &d, "punto", &g);
            }
            Payload::Photo { name, pos: Some(pos), notes, created_at, .. } => {
                let mut d = format!("{}\n{}\n{notes}", iso(*created_at), format_all(pos.lat, pos.lon, None)[0].text);
                if let Some(file) = photos.get(&e.id) {
                    d = format!("<img src=\"{file}\" width=\"480\">\n{}", esc(&d));
                }
                let g = format!("<Point><coordinates>{}</coordinates></Point>", kml_coords(std::iter::once(pos)));
                f[1].1 += &placemark(name, &d, "foto", &g);
            }
            Payload::Route { name, points, notes, .. } => f[2].1 += &placemark(name, notes, "ruta", &kml_line(points)),
            Payload::Track { name, segments, notes, .. } => {
                let g: String = segments.iter().filter(|s| s.len() > 1).map(|s| kml_line(s)).collect();
                f[3].1 += &placemark(name, notes, "recorrido", &format!("<MultiGeometry>{g}</MultiGeometry>"));
            }
            Payload::Area { name, ring, team, priority, status, notes, .. } => {
                f[4].1 += &placemark(name, &area_notes(team, priority, status.label(), notes), "area", &kml_poly(ring));
            }
            Payload::Search { search, .. } => {
                let g = geometry(search)?;
                let mut x = format!("<Folder><name>{}</name>\n", esc(&search.name));
                x += &placemark(&search.name, &search_notes(search, &g), "contorno", &kml_poly(&g.outline));
                if !g.covered.is_empty() {
                    x += &placemark("Cubierto", "", "cubierto", &kml_poly(&g.covered));
                }
                for (done, name, style) in [(true, "Recorrido", "hecho"), (false, "Pendiente", "pendiente")] {
                    let l: String = g.lines.iter().filter(|l| l.done == done).map(|l| kml_line(&l.points)).collect();
                    if !l.is_empty() {
                        x += &placemark(name, "", style, &format!("<MultiGeometry>{l}</MultiGeometry>"));
                    }
                }
                f[5].1 += &(x + "</Folder>\n");
            }
            _ => {}
        }
    }
    let folders: String = f.iter().filter(|(_, b)| !b.is_empty()).map(|(n, b)| format!("<Folder><name>{n}</name>\n{b}</Folder>\n")).collect();
    Ok(format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<kml xmlns=\"http://www.opengis.net/kml/2.2\"><Document><name>{}</name>\n{styles}{folders}</Document></kml>\n",
        esc(&op_name(ents))
    ))
}

pub fn kml(ents: &[Entity]) -> Result<String> {
    kml_with(ents, &HashMap::new())
}

/// KMZ con las fotos dentro. `photos`: (id, bytes JPEG).
pub fn kmz(ents: &[Entity], photos: &[(String, Vec<u8>)]) -> Result<Vec<u8>> {
    let safe = |id: &str| id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect::<String>();
    let names: HashMap<String, String> = photos.iter().map(|(id, _)| (id.clone(), format!("fotos/{}.jpg", safe(id)))).collect();
    let mut z = zip::ZipWriter::new(Cursor::new(vec![]));
    let opt = zip::write::SimpleFileOptions::default();
    let zerr = |e: zip::result::ZipError| Error::new(format!("No se pudo crear el KMZ: {e}"));
    let ioerr = |e: std::io::Error| Error::new(format!("No se pudo crear el KMZ: {e}"));
    z.start_file("doc.kml", opt.compression_method(zip::CompressionMethod::Deflated)).map_err(zerr)?;
    z.write_all(kml_with(ents, &names)?.as_bytes()).map_err(ioerr)?;
    for (id, bytes) in photos {
        z.start_file(names[id].as_str(), opt.compression_method(zip::CompressionMethod::Stored)).map_err(zerr)?;
        z.write_all(bytes).map_err(ioerr)?;
    }
    Ok(z.finish().map_err(zerr)?.into_inner())
}

// ---------- GeoJSON ----------

fn xy(p: &Pos) -> Value {
    match p.ele {
        Some(e) => json!([p.lon, p.lat, e]),
        None => json!([p.lon, p.lat]),
    }
}

/// Anillo cerrado y antihorario, como pide RFC 7946.
fn ring_json(ring: &[Pos]) -> Value {
    let a: f64 = ring.iter().zip(ring.iter().cycle().skip(1)).map(|(p, q)| p.lon * q.lat - q.lon * p.lat).sum();
    let mut v: Vec<Value> = closed(ring).map(xy).collect();
    if a < 0.0 {
        v.reverse();
    }
    Value::Array(v)
}

pub fn geojson(ents: &[Entity]) -> Result<String> {
    let mut feats = vec![];
    let line = |pts: &[Pos]| Value::Array(pts.iter().map(xy).collect());
    for e in live(ents) {
        let mut props = serde_json::to_value(&e.data).unwrap_or(Value::Null);
        let geom = match &e.data {
            Payload::Waypoint { pos, .. } | Payload::Photo { pos: Some(pos), .. } => json!({"type":"Point","coordinates":xy(pos)}),
            Payload::Route { points, .. } => json!({"type":"LineString","coordinates":line(points)}),
            Payload::Track { segments, .. } => {
                let l: Vec<Value> = segments.iter().filter(|s| s.len() > 1).map(|s| line(s)).collect();
                json!({"type":"MultiLineString","coordinates":l})
            }
            Payload::Area { ring, .. } => json!({"type":"Polygon","coordinates":[ring_json(ring)]}),
            Payload::Search { search, .. } => {
                let g = geometry(search)?;
                if let Some(o) = props.as_object_mut() {
                    o.insert("resumen".into(), search_notes(search, &g).into());
                }
                let l: Vec<Value> = g.lines.iter().map(|l| line(&l.points)).collect();
                json!({"type":"GeometryCollection","geometries":[
                    {"type":"Polygon","coordinates":[ring_json(&g.outline)]},
                    {"type":"MultiLineString","coordinates":l}]})
            }
            _ => continue,
        };
        if let Some(o) = props.as_object_mut() {
            ["pos", "points", "segments", "ring"].iter().for_each(|k| {
                o.remove(*k);
            });
        }
        feats.push(json!({"type":"Feature","id":e.id,"properties":props,"geometry":geom}));
    }
    Ok(json!({"type":"FeatureCollection","name":op_name(ents),"features":feats}).to_string())
}

// ---------- CSV ----------

fn cell(s: &str) -> String {
    // Una celda que empieza con = + - @ se ejecutaría como fórmula en Excel.
    let s = if s.starts_with(['=', '+', '-', '@', '\t', '\r']) { format!("'{s}") } else { s.to_string() };
    format!("\"{}\"", s.replace('"', "\"\""))
}

/// Puntos, fotos y vértices de rutas, con ; como separador (Excel en español).
pub fn csv(ents: &[Entity]) -> Result<String> {
    let mut o = String::from("\u{FEFF}tipo;nombre;categoria;latitud;longitud;altitud_m;huso;este;norte;mgrs;fecha_utc;notas\r\n");
    let mut row = |kind: &str, name: &str, cat: &str, p: &Pos, t: i64, notes: &str| {
        let u = utm_of(p.lat, p.lon, Datum::Wgs84, None);
        let mgrs = crate::utm::to_mgrs(p.lat, &u, 5).unwrap_or_default();
        let ele = p.ele.map(|e| format!("{e:.0}")).unwrap_or_default();
        let h = if u.south { 'S' } else { 'N' };
        let _ = write!(
            o, "{kind};{};{};{:.6};{:.6};{ele};{}{h};{:.0};{:.0};{mgrs};{};{}\r\n",
            cell(name), cell(cat), p.lat, p.lon, u.zone, u.easting, u.northing, iso(t), cell(notes)
        );
    };
    for e in live(ents) {
        match &e.data {
            Payload::Waypoint { name, pos, category: c, notes, created_at } => row("punto", name, category(c).0, pos, *created_at, notes),
            Payload::Photo { name, pos: Some(p), notes, created_at, .. } => row("foto", name, "", p, *created_at, notes),
            Payload::Route { name, points, created_at, .. } => {
                for (i, p) in points.iter().enumerate() {
                    row("ruta", &format!("{name} #{}", i + 1), "", p, *created_at, "");
                }
            }
            _ => {}
        }
    }
    Ok(o)
}

/// Exporta por nombre de formato. Devuelve (bytes, tipo MIME).
pub fn export(format: &str, ents: &[Entity], photos: &[(String, Vec<u8>)]) -> Result<(Vec<u8>, &'static str)> {
    Ok(match format {
        "gpx" => (gpx(ents)?.into_bytes(), "application/gpx+xml"),
        "kml" => (kml(ents)?.into_bytes(), "application/vnd.google-earth.kml+xml"),
        "kmz" => (kmz(ents, photos)?, "application/vnd.google-earth.kmz"),
        "geojson" => (geojson(ents)?.into_bytes(), "application/geo+json"),
        "csv" => (csv(ents)?.into_bytes(), "text/csv; charset=utf-8"),
        _ => return Err(Error::new("Formato no soportado (gpx, kml, kmz, geojson, csv)")),
    })
}
