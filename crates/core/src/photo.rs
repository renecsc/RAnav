//! Posición, rumbo y hora desde los metadatos EXIF de una foto.

use exif::{In, Tag, Value};
use serde::Serialize;

#[derive(Serialize, Default, Debug)]
pub struct PhotoMeta {
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    pub ele: Option<f64>,
    pub heading: Option<f64>,
    /// "AAAA-MM-DDTHH:MM:SS" en hora local de la cámara (EXIF no guarda el huso).
    pub taken_local: Option<String>,
}

pub fn read_meta(bytes: &[u8]) -> PhotoMeta {
    let mut out = PhotoMeta::default();
    let Ok(ex) = exif::Reader::new().read_from_container(&mut std::io::Cursor::new(bytes)) else {
        return out;
    };
    let rats = |t: Tag| match ex.get_field(t, In::PRIMARY).map(|f| &f.value) {
        Some(Value::Rational(v)) => v.iter().map(|r| r.to_f64()).collect::<Vec<_>>(),
        _ => vec![],
    };
    let text = |t: Tag| match ex.get_field(t, In::PRIMARY).map(|f| &f.value) {
        Some(Value::Ascii(v)) => v.first().map(|b| String::from_utf8_lossy(b).trim_matches(['\0', ' ']).to_string()),
        _ => None,
    };
    let angle = |t: Tag, r: Tag, neg: &str| {
        let v = rats(t);
        let d = v.first()? + v.get(1).unwrap_or(&0.0) / 60.0 + v.get(2).unwrap_or(&0.0) / 3600.0;
        // Sin referencia de hemisferio no se adivina: la posición sería dudosa.
        let r = text(r)?;
        d.is_finite().then_some(if r.eq_ignore_ascii_case(neg) { -d } else { d })
    };
    let lat = angle(Tag::GPSLatitude, Tag::GPSLatitudeRef, "S");
    let lon = angle(Tag::GPSLongitude, Tag::GPSLongitudeRef, "W");
    if let (Some(la), Some(lo)) = (lat, lon) {
        // Muchas cámaras escriben 0,0 cuando no tienen señal.
        if la.abs() <= 90.0 && lo.abs() <= 180.0 && (la != 0.0 || lo != 0.0) {
            out.lat = Some(la);
            out.lon = Some(lo);
            let below = matches!(ex.get_field(Tag::GPSAltitudeRef, In::PRIMARY).map(|f| &f.value), Some(Value::Byte(b)) if b.first() == Some(&1));
            out.ele = rats(Tag::GPSAltitude).first().filter(|e| e.is_finite()).map(|e| if below { -e } else { *e });
        }
    }
    // Solo se acepta si es rumbo verdadero ("T"); "M" sería magnético.
    if text(Tag::GPSImgDirectionRef).as_deref() == Some("T") {
        out.heading = rats(Tag::GPSImgDirection).first().copied().filter(|h| h.is_finite());
    }
    out.taken_local = text(Tag::DateTimeOriginal).filter(|s| s.len() == 19 && s.is_ascii()).map(|s| {
        format!("{}T{}", s[..10].replace(':', "-"), &s[11..])
    });
    out
}
