//! Puente WebAssembly: expone el núcleo al teléfono con JSON como contrato.

use ranav_core::{
    calibrate, coords, datum::Datum, dem, export, geodesy, grid, import, model::*, navigation, paquete, patterns, photo,
};
use serde::{de::DeserializeOwned, Serialize};
use wasm_bindgen::prelude::*;

type R<T> = Result<T, JsError>;

fn from<T: DeserializeOwned>(s: &str) -> R<T> {
    serde_json::from_str(s).map_err(|e| JsError::new(&format!("Datos no válidos: {e}")))
}
fn to<T: Serialize>(v: &T) -> R<String> {
    serde_json::to_string(v).map_err(|e| JsError::new(&e.to_string()))
}
fn core<T>(r: ranav_core::Result<T>) -> R<T> {
    r.map_err(|e| JsError::new(&e.to_string()))
}

#[wasm_bindgen]
pub fn parse_coord(text: &str, options: &str) -> R<String> {
    to(&core(coords::parse(text, from(options)?))?)
}

#[wasm_bindgen]
pub fn format_coord(lat: f64, lon: f64, zone: Option<u8>) -> R<String> {
    to(&coords::format_all(lat, lon, zone))
}

#[wasm_bindgen]
pub fn norths(lat: f64, lon: f64, alt: f64, time_ms: f64) -> R<String> {
    to(&coords::norths(lat, lon, alt, time_ms))
}

#[wasm_bindgen]
pub fn sky(lat: f64, lon: f64, midnight_ms: f64) -> R<String> {
    to(&ranav_core::sky::sky(lat, lon, midnight_ms))
}

#[wasm_bindgen]
pub fn leg(from_pos: &str, to_pos: &str, time_ms: f64) -> R<String> {
    to(&navigation::leg(&from(from_pos)?, &from(to_pos)?, time_ms))
}

#[wasm_bindgen]
pub fn project(pos: &str, bearing: f64, distance: f64) -> R<String> {
    to(&geodesy::direct(&from(pos)?, bearing, distance))
}

#[wasm_bindgen]
pub fn intersect(p1: &str, b1: f64, p2: &str, b2: f64) -> R<String> {
    to(&core(navigation::intersect(&from(p1)?, b1, &from(p2)?, b2))?)
}

#[wasm_bindgen]
pub fn stats(segments: &str, pace: &str) -> R<String> {
    let s: Vec<Vec<Pos>> = from(segments)?;
    to(&navigation::stats(&s, from(pace)?))
}

/// [área m², perímetro m]
#[wasm_bindgen]
pub fn area(ring: &str) -> R<Vec<f64>> {
    let r: Vec<Pos> = from(ring)?;
    let (a, p) = geodesy::area(&r);
    Ok(vec![a, p])
}

#[wasm_bindgen]
pub fn pattern(p: &str, progress: f64) -> R<String> {
    to(&core(patterns::generate(&from(p)?, progress))?)
}

#[wasm_bindgen]
pub fn pod(sweep: f64, spacing: f64) -> f64 {
    patterns::pod(sweep, spacing)
}

#[wasm_bindgen]
pub fn utm_grid(west: f64, south: f64, east: f64, north: f64, step: f64, zone: u8, datum: &str) -> R<String> {
    let d: Datum = from(&format!("\"{datum}\""))?;
    to(&core(grid::utm_grid(west, south, east, north, step, zone, d))?)
}

#[wasm_bindgen]
pub fn calibrate(control: &str, width: f64, height: f64) -> R<String> {
    let c: Vec<ControlPoint> = from(control)?;
    to(&core(calibrate::affine(&c, width, height))?)
}

#[wasm_bindgen]
pub fn decode_dem(png: &[u8]) -> R<Vec<f32>> {
    Ok(core(dem::decode_terrarium(png))?.1)
}

#[wasm_bindgen]
pub fn photo_meta(bytes: &[u8]) -> R<String> {
    to(&photo::read_meta(bytes))
}

#[wasm_bindgen]
pub fn import_file(name: &str, bytes: &[u8], now_ms: f64) -> R<String> {
    to(&core(import::import(name, bytes, now_ms as i64))?)
}

#[wasm_bindgen]
pub fn validate(payload: &str) -> R<()> {
    core(from::<Payload>(payload)?.validate())
}

#[wasm_bindgen]
pub fn sign(key: &str, text: &str) -> String {
    paquete::sign(key, text)
}

/// Fichas de un archivo de operación, ya revisadas.
#[wasm_bindgen]
pub fn check_package(entities: &str) -> R<String> {
    to(&paquete::check(from(entities)?))
}

/// CRC-32 que exige el formato ZIP. `seed` continúa una cuenta anterior.
#[wasm_bindgen]
pub fn crc32(seed: u32, bytes: &[u8]) -> u32 {
    let mut h = crc32fast::Hasher::new_with_initial(seed);
    h.update(bytes);
    h.finalize()
}

/// Acumula entidades y fotos para exportar sin duplicar todo en memoria como JSON.
#[wasm_bindgen]
pub struct Exporter {
    ents: Vec<Entity>,
    photos: Vec<(String, Vec<u8>)>,
}

#[wasm_bindgen]
impl Exporter {
    #[wasm_bindgen(constructor)]
    pub fn new(entities: &str) -> R<Exporter> {
        Ok(Exporter { ents: from(entities)?, photos: vec![] })
    }
    pub fn add_photo(&mut self, id: String, bytes: Vec<u8>) {
        self.photos.push((id, bytes));
    }
    pub fn run(&self, format: &str) -> R<Vec<u8>> {
        Ok(core(export::export(format, &self.ents, &self.photos))?.0)
    }
}
