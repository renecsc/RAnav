//! Archivo de operación (`.ranav`): lo que viaja de mano en mano cuando no hay red.
//!
//! Es un ZIP con `paquete.json` y las fotos. Cada ficha que aún no llega al servidor va en un sobre
//! firmado con la llave de su autor. Quien la transporta no puede alterarla, y el servidor la aplica
//! con los permisos de quien la escribió, no con los de quien la entregó.

use crate::{model::Entity, Error, Result};
use hmac::{Hmac, KeyInit, Mac};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Sha256;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Sobre {
    /// Persona que firma; vacío es la clave de administración.
    pub de: String,
    /// La ficha, tal como se firmó: volver a escribir el JSON cambiaría la firma.
    pub texto: String,
    pub firma: String,
}

fn mac(key: &str, text: &str) -> Hmac<Sha256> {
    let mut m = Hmac::<Sha256>::new_from_slice(key.as_bytes()).expect("HMAC acepta llaves de cualquier largo");
    m.update(text.as_bytes());
    m
}

pub fn sign(key: &str, text: &str) -> String {
    mac(key, text).finalize().into_bytes().iter().map(|b| format!("{b:02x}")).collect()
}

pub fn verify(key: &str, text: &str, signature: &str) -> bool {
    let bytes: Option<Vec<u8>> = (signature.len() == 64 && signature.is_ascii())
        .then(|| (0..32).map(|i| u8::from_str_radix(&signature[2 * i..2 * i + 2], 16).ok()).collect())
        .flatten();
    bytes.is_some_and(|b| mac(key, text).verify_slice(&b).is_ok())
}

fn is_uuid(s: &str) -> bool {
    s.len() == 36 && s.bytes().enumerate().all(|(i, b)| if matches!(i, 8 | 13 | 18 | 23) { b == b'-' } else { b.is_ascii_hexdigit() })
}

/// Saca la ficha de su sobre. Sin sobre la devuelve igual.
pub fn open(v: Value) -> Result<(Value, Option<Sobre>)> {
    if v.get("sobre").is_none_or(Value::is_null) {
        return Ok((v, None));
    }
    let bad = |e: serde_json::Error| Error::new(format!("Formato no válido: {e}"));
    let s: Sobre = serde_json::from_value(v["sobre"].clone()).map_err(bad)?;
    let mut inner: Value = serde_json::from_str(&s.texto).map_err(bad)?;
    if inner["id"] != v["id"] || !inner.is_object() {
        return Err(Error::new("El sobre no corresponde a la ficha"));
    }
    // Lo de afuera no está firmado: solo se toma el nombre que se muestra.
    inner["updated_by"] = v["updated_by"].clone();
    Ok((inner, Some(s)))
}

#[derive(Serialize)]
pub struct Checked {
    pub entities: Vec<Value>,
    /// Fichas que no se entienden: de una versión más nueva o dañadas.
    pub invalid: usize,
}

/// Revisa las fichas de un archivo ajeno antes de tocar los datos del teléfono.
pub fn check(list: Vec<Value>) -> Checked {
    let total = list.len();
    let entities: Vec<Value> = list.into_iter().filter_map(check_one).collect();
    Checked { invalid: total - entities.len(), entities }
}

fn check_one(v: Value) -> Option<Value> {
    if !v.is_object() {
        return None;
    }
    let rev = v["rev"].as_i64().unwrap_or(0).max(0);
    let foreign = v["ajeno"] == true;
    let (inner, sobre) = open(v).ok()?;
    let cordada = inner["cordada"].as_str().map(str::to_string);
    let data = inner["data"].clone();
    let by: String = inner["updated_by"].as_str().unwrap_or("").chars().filter(|c| !c.is_control()).take(130).collect();
    let mut plain = inner;
    plain["updated_by"] = by.clone().into();
    let e: Entity = serde_json::from_value(plain).ok()?;
    let known = cordada.as_deref().is_none_or(|c| c.is_empty() || c == "*" || is_uuid(c));
    let own_op = e.data.kind() != "operation" || e.id == e.op_id;
    if !is_uuid(&e.id) || !is_uuid(&e.op_id) || !known || !own_op || e.updated_at < 0 || e.data.validate().is_err() {
        return None;
    }
    let mut out = json!({ "id": e.id, "op_id": e.op_id, "updated_at": e.updated_at, "updated_by": by, "deleted": e.deleted, "rev": rev, "data": data });
    if let Some(c) = cordada {
        out["cordada"] = c.into();
    }
    if let Some(s) = sobre {
        out["sobre"] = serde_json::to_value(s).ok()?;
    }
    if foreign {
        out["ajeno"] = true.into();
    }
    Some(out)
}
