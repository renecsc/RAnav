//! Importación desde GPX, KML/KMZ y GeoJSON (Garmin, Google Earth, QGIS…).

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
    let ext = filename.rsplit('.').next().unwrap_or("").to_lowercase();
    let mut out = match ext.as_str() {
        "kmz" => kml(&unzip_kml(bytes)?, now_ms)?,
        "gpx" => gpx(text(bytes)?, now_ms)?,
        "kml" => kml(text(bytes)?, now_ms)?,
        "geojson" | "json" => geojson(text(bytes)?, now_ms)?,
        _ => return Err(Error::new("Archivo no soportado: usa GPX, KML, KMZ o GeoJSON")),
    };
    out.retain(|p| p.validate().is_ok());
    if out.is_empty() {
        return Err(Error::new("El archivo no contiene puntos, líneas ni áreas reconocibles"));
    }
    Ok(out)
}

fn text(b: &[u8]) -> Result<&str> {
    let b = b.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(b);
    std::str::from_utf8(b).map_err(|_| Error::new("El archivo no está en UTF-8"))
}

fn unzip_kml(bytes: &[u8]) -> Result<String> {
    let bad = |_| Error::new("KMZ dañado");
    let mut z = zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(bad)?;
    let name = z.file_names().find(|n| n.to_lowercase().ends_with(".kml")).map(String::from);
    let name = name.ok_or_else(|| Error::new("El KMZ no contiene un KML"))?;
    let mut s = String::new();
    let n = z.by_name(&name).map_err(bad)?.take(MAX_XML).read_to_string(&mut s).map_err(|_| Error::new("KMZ dañado"))?;
    if n as u64 == MAX_XML {
        return Err(Error::new("KML demasiado grande"));
    }
    Ok(s)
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
