//! Lectura de teselas de elevación en formato Terrarium.
//!
//! Se decodifica aquí y no en un canvas porque algunos navegadores alteran los
//! píxeles (gestión de color, protección anti-huella) y falsean la altitud.

use crate::{Error, Result};

/// Devuelve (lado, altitudes en metros por filas).
pub fn decode_terrarium(png_bytes: &[u8]) -> Result<(u32, Vec<f32>)> {
    let bad = |e: String| Error::new(format!("Tesela de elevación ilegible: {e}"));
    let mut dec = png::Decoder::new(std::io::Cursor::new(png_bytes));
    dec.set_transformations(png::Transformations::normalize_to_color8());
    let mut r = dec.read_info().map_err(|e| bad(e.to_string()))?;
    let size = r.output_buffer_size().ok_or_else(|| bad("tamaño".into()))?;
    if size > 16 << 20 {
        return Err(bad("tamaño".into()));
    }
    let mut buf = vec![0; size];
    let info = r.next_frame(&mut buf).map_err(|e| bad(e.to_string()))?;
    let ch = info.color_type.samples();
    if ch < 3 || info.width != info.height {
        return Err(bad("formato inesperado".into()));
    }
    let out = buf[..info.buffer_size()]
        .chunks_exact(ch)
        .map(|p| f32::from(p[0]) * 256.0 + f32::from(p[1]) + f32::from(p[2]) / 256.0 - 32768.0)
        .collect();
    Ok((info.width, out))
}
