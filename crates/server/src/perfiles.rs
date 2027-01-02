//! Perfil de cada rescatista: ficha personal, ficha médica y documentos.
//!
//! La ficha médica y los archivos se guardan cifrados. La llave está junto a la base, en `salud.clave`. Las copias
//! de cada hora la dejan en una carpeta aparte: una copia suelta no revela la salud de nadie, y para recuperarla hacen
//! falta las dos.

use crate::cargos::{self, Permiso};
use crate::equipo::{tidy, Access, Scope};
use anyhow::{anyhow, Context, Result};
use chacha20poly1305::{aead::{Aead, KeyInit, Payload}, XChaCha20Poly1305, XNonce};
use rand::RngExt;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{io::Write, path::Path};

pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS ficha_personal (persona TEXT PRIMARY KEY REFERENCES people(id), datos TEXT NOT NULL, actualizado INTEGER NOT NULL, por TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ficha_medica (persona TEXT PRIMARY KEY REFERENCES people(id), cifrado BLOB NOT NULL, actualizado INTEGER NOT NULL, por TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS documentos (
  id TEXT PRIMARY KEY, persona TEXT NOT NULL REFERENCES people(id), tipo TEXT NOT NULL, nombre TEXT NOT NULL, emitido TEXT NOT NULL, vence TEXT NOT NULL,
  mime TEXT, creado INTEGER NOT NULL, por TEXT NOT NULL, por_id TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS documentos_persona ON documentos(persona);
-- Quién cambió qué y quién abrió una ficha médica. Dice qué datos cambiaron, nunca su contenido.
CREATE TABLE IF NOT EXISTS gestion_log (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, quien TEXT NOT NULL, quien_id TEXT NOT NULL, que TEXT NOT NULL, persona TEXT NOT NULL, detalle TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS gestion_log_persona ON gestion_log(persona);
";

/// Un rechazo que la persona puede entender: código HTTP y motivo.
pub type Paso<T> = Result<std::result::Result<T, (u16, &'static str)>>;
pub const SIN_PERMISO: (u16, &str) = (403, "Tu cargo no permite hacer esto");
pub const NO_EXISTE: (u16, &str) = (404, "Esa persona ya no existe");
const SIN_LLAVE: (u16, &str) = (503, "Falta la llave de las fichas médicas en el servidor (salud.clave). Recupérala de la carpeta de respaldos");

/// Deja constancia. `persona` vacía si no se trata de alguien en particular.
pub fn note(c: &Connection, a: &Access, que: &str, persona: &str, detalle: &str, now: i64) -> Result<()> {
    let quien = if a.id.is_empty() { format!("{} (administración)", a.name) } else { a.signature() };
    c.execute("INSERT INTO gestion_log (at, quien, quien_id, que, persona, detalle) VALUES (?1,?2,?3,?4,?5,?6)", params![now, quien, a.id, que, persona, detalle])?;
    Ok(())
}

// ---------- Cifrado ----------

pub struct Cofre(Option<XChaCha20Poly1305>);

impl Cofre {
    /// La llave se crea una sola vez. Si la base ya usó una y no está, no se inventa otra: se perdería lo guardado.
    pub fn open(data: &Path, c: &Connection) -> Result<Self> {
        let file = data.join("salud.clave");
        let used: Option<String> = c.query_row("SELECT value FROM meta WHERE key = 'salud_huella'", [], |r| r.get(0)).optional()?;
        if !file.exists() && used.is_none() {
            let mut opt = std::fs::OpenOptions::new();
            opt.write(true).create_new(true);
            #[cfg(unix)]
            std::os::unix::fs::OpenOptionsExt::mode(&mut opt, 0o600);
            let mut f = opt.open(&file).context("no se puede crear salud.clave")?;
            f.write_all(crate::random_token(32).as_bytes())?;
            f.sync_all()?;
        }
        let Some(key) = std::fs::read_to_string(&file).ok().and_then(|t| unhex(t.trim())) else {
            tracing::error!("falta {} o está dañada: las fichas médicas no se pueden abrir", file.display());
            return Ok(Self(None));
        };
        let mark = crate::hash(&format!("salud:{}", key.iter().map(|b| format!("{b:02x}")).collect::<String>()));
        if used.is_some_and(|u| u != mark) {
            tracing::error!("{} no es la llave con que se guardaron las fichas médicas", file.display());
            return Ok(Self(None));
        }
        c.execute("INSERT OR IGNORE INTO meta VALUES ('salud_huella', ?1)", [mark])?;
        Ok(Self(Some(XChaCha20Poly1305::new(&key.into()))))
    }

    /// `id` queda atado al contenido: cambiar de dueño una ficha en la base la vuelve ilegible.
    pub fn seal(&self, id: &str, plain: &[u8]) -> Result<Option<Vec<u8>>> {
        let Some(k) = &self.0 else { return Ok(None) };
        let nonce: [u8; 24] = rand::rng().random();
        let body = k.encrypt(&XNonce::from(nonce), Payload { msg: plain, aad: id.as_bytes() }).map_err(|_| anyhow!("no se pudo cifrar"))?;
        Ok(Some([&nonce[..], &body].concat()))
    }

    pub fn unseal(&self, id: &str, sealed: &[u8]) -> Result<Option<Vec<u8>>> {
        let Some(k) = &self.0 else { return Ok(None) };
        let (nonce, body) = sealed.split_first_chunk::<24>().context("dato cifrado incompleto")?;
        k.decrypt(&XNonce::from(*nonce), Payload { msg: body, aad: id.as_bytes() }).map(Some).map_err(|_| anyhow!("un dato cifrado está dañado: {id}"))
    }
}

fn unhex(t: &str) -> Option<[u8; 32]> {
    if t.len() != 64 || !t.is_ascii() {
        return None;
    }
    let mut out = [0; 32];
    for (i, b) in out.iter_mut().enumerate() {
        *b = u8::from_str_radix(&t[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(out)
}

// ---------- Quién puede ----------

/// El alcance llega hasta esta persona.
pub fn reaches(a: &Access, s: Scope, cordada: Option<&str>) -> bool {
    match s {
        Scope::Todo => true,
        Scope::Cordada => cordada.is_some_and(|c| a.mine(c)),
        Scope::Nada => false,
    }
}

/// `None` si la persona no existe; si no, su cordada.
pub fn cordada_of(c: &Connection, person: &str) -> Result<Option<Option<String>>> {
    Ok(c.query_row("SELECT cordada FROM people WHERE id = ?1", [person], |r| r.get(0)).optional()?)
}

// ---------- Ficha personal ----------

#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Personal {
    pub rut: String,
    pub nacionalidad: String,
    pub nacimiento: String,
    pub lugar_nacimiento: String,
    pub telefono: String,
    pub correo: String,
    pub direccion: String,
    pub comuna: String,
    pub emergencia_nombre: String,
    pub emergencia_parentesco: String,
    pub emergencia_telefono: String,
    pub emergencia_correo: String,
    pub emergencia_direccion: String,
    pub emergencia_comuna: String,
    /// Cuerpo de Bomberos.
    pub cuerpo: String,
    pub compania: String,
    /// Cargos que ha ocupado en su cuerpo, con sus períodos.
    pub cargos_cuerpo: String,
    /// Profesión, oficio o carrera.
    pub ocupacion: String,
    /// Empresa o establecimiento.
    pub empresa: String,
    pub empresa_representante: String,
    pub empresa_telefono: String,
    pub empresa_correo: String,
    pub empresa_direccion: String,
    pub empresa_comuna: String,
    /// Ingreso al grupo.
    pub ingreso: String,
    pub talla_ropa: String,
    pub talla_calzado: String,
}

#[derive(Serialize)]
pub struct Ficha<T> {
    /// Falta mientras nadie la haya llenado.
    pub datos: Option<T>,
    pub actualizado: Option<i64>,
    pub por: Option<String>,
    pub edita: bool,
}

/// `AAAA-MM-DD` o vacía.
pub fn date(s: &str) -> bool {
    if s.is_empty() {
        return true;
    }
    let n = |r: std::ops::Range<usize>| s.get(r).filter(|x| x.bytes().all(|b| b.is_ascii_digit())).and_then(|x| x.parse::<u32>().ok());
    let (Some(y), Some(m), Some(d)) = (n(0..4), n(5..7), n(8..10)) else { return false };
    let leap = y.is_multiple_of(4) && !y.is_multiple_of(100) || y.is_multiple_of(400);
    let days = [31, if leap { 29 } else { 28 }, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    s.len() == 10 && &s[4..5] == "-" && &s[7..8] == "-" && (1900..2200).contains(&y) && (1..=12).contains(&m) && d >= 1 && d <= days[m as usize - 1]
}

/// Deja el RUT como 12345678-5. `None` si el dígito verificador no corresponde.
fn rut(s: &str) -> Option<String> {
    let t: String = s.chars().filter(|c| c.is_alphanumeric()).collect::<String>().to_uppercase();
    if t.is_empty() {
        return Some(String::new());
    }
    let (body, dv) = t.split_at_checked(t.len().checked_sub(1)?)?;
    if !(6..=8).contains(&body.len()) || !body.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let sum: u32 = body.bytes().rev().zip([2, 3, 4, 5, 6, 7].into_iter().cycle()).map(|(b, k)| u32::from(b - b'0') * k).sum();
    let want = match 11 - sum % 11 {
        11 => "0".to_string(),
        10 => "K".to_string(),
        n => n.to_string(),
    };
    (dv == want).then(|| format!("{}-{dv}", body.trim_start_matches('0')))
}

fn load_personal(c: &Connection, person: &str) -> Result<Option<(Personal, i64, String)>> {
    c.query_row("SELECT datos, actualizado, por FROM ficha_personal WHERE persona = ?1", [person], |r| Ok((r.get::<_, String>(0)?, r.get(1)?, r.get(2)?)))
        .optional()?
        .map(|(d, at, by)| Ok((serde_json::from_str(&d)?, at, by)))
        .transpose()
}

pub fn personal(c: &Connection, a: &Access, person: &str) -> Paso<Ficha<Personal>> {
    let Some(cordada) = cordada_of(c, person)? else { return Ok(Err(NO_EXISTE)) };
    let p = a.can(Permiso::Personal);
    if person != a.id && !reaches(a, p.read, cordada.as_deref()) {
        return Ok(Err(SIN_PERMISO));
    }
    let f = load_personal(c, person)?;
    let edita = person == a.id || reaches(a, p.write, cordada.as_deref());
    Ok(Ok(match f {
        Some((d, at, by)) => Ficha { datos: Some(d), actualizado: Some(at), por: Some(by), edita },
        None => Ficha { datos: None, actualizado: None, por: None, edita },
    }))
}

/// Nombres de los campos que cambiaron.
fn changed<T: Serialize>(old: &T, new: &T) -> Result<String> {
    let (o, n) = (serde_json::to_value(old)?, serde_json::to_value(new)?);
    let (Some(o), Some(n)) = (o.as_object(), n.as_object()) else { return Ok(String::new()) };
    Ok(n.iter().filter(|(k, v)| o.get(*k) != Some(v)).map(|(k, _)| k.as_str()).collect::<Vec<_>>().join(", "))
}

pub fn save_personal(c: &mut Connection, a: &Access, person: &str, mut d: Personal, now: i64) -> Paso<()> {
    let tx = c.transaction()?;
    let Some(cordada) = cordada_of(&tx, person)? else { return Ok(Err(NO_EXISTE)) };
    let all = reaches(a, a.can(Permiso::Personal).write, cordada.as_deref());
    if person != a.id && !all {
        return Ok(Err(SIN_PERMISO));
    }
    let old = load_personal(&tx, person)?.map(|x| x.0).unwrap_or_default();
    for (v, max) in [
        (&mut d.nacionalidad, 40), (&mut d.lugar_nacimiento, 80), (&mut d.telefono, 30), (&mut d.correo, 120), (&mut d.direccion, 200), (&mut d.comuna, 60),
        (&mut d.emergencia_nombre, 80), (&mut d.emergencia_parentesco, 40), (&mut d.emergencia_telefono, 30), (&mut d.emergencia_correo, 120), (&mut d.emergencia_direccion, 200),
        (&mut d.emergencia_comuna, 60), (&mut d.cuerpo, 80), (&mut d.compania, 80), (&mut d.ocupacion, 80), (&mut d.empresa, 120), (&mut d.empresa_representante, 80),
        (&mut d.empresa_telefono, 30), (&mut d.empresa_correo, 120), (&mut d.empresa_direccion, 200), (&mut d.empresa_comuna, 60), (&mut d.talla_ropa, 20), (&mut d.talla_calzado, 20),
    ] {
        *v = tidy(v, max);
    }
    d.cargos_cuerpo = d.cargos_cuerpo.trim().chars().take(1000).collect();
    let Some(r) = rut(&d.rut) else { return Ok(Err((400, "El RUT no es válido: revisa los números y el dígito verificador"))) };
    d.rut = r;
    if !date(&d.nacimiento) || !date(&d.ingreso) {
        return Ok(Err((400, "Una fecha no es válida")));
    }
    let mail = |m: &str| m.is_empty() || m.split_once('@').is_some_and(|(u, h)| !u.is_empty() && h.contains('.') && !m.contains(' '));
    if ![&d.correo, &d.emergencia_correo, &d.empresa_correo].into_iter().all(|m| mail(m)) {
        return Ok(Err((400, "Un correo no es válido")));
    }
    // La antigüedad y la compañía las confirma quien lleva las fichas.
    if !all && (d.ingreso != old.ingreso || d.compania != old.compania || d.cuerpo != old.cuerpo) {
        return Ok(Err((403, "El cuerpo, la compañía y la fecha de ingreso los registra el mando")));
    }
    let what = changed(&old, &d)?;
    if what.is_empty() {
        return Ok(Ok(()));
    }
    tx.execute("INSERT OR REPLACE INTO ficha_personal VALUES (?1,?2,?3,?4)", params![person, serde_json::to_string(&d)?, now, a.signature()])?;
    note(&tx, a, "ficha_personal", person, &what, now)?;
    cargos::bump(&tx)?;
    tx.commit()?;
    Ok(Ok(()))
}

// ---------- Ficha médica ----------

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Aptitud {
    #[default]
    SinEvaluar,
    Apto,
    ConRestricciones,
    NoApto,
}

#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Medica {
    pub grupo_sanguineo: String,
    pub alergias: String,
    pub enfermedades: String,
    pub medicamentos: String,
    pub antecedentes: String,
    pub prevision: String,
    pub centro: String,
    pub aptitud: Aptitud,
    pub restricciones: String,
    pub evaluacion: String,
    pub vence: String,
    pub observaciones: String,
}

const GRUPOS: [&str; 9] = ["", "O+", "O-", "A+", "A-", "B+", "B-", "AB+", "AB-"];

fn load_medical(c: &Connection, v: &Cofre, person: &str) -> Paso<Option<(Medica, i64, String)>> {
    let found = c
        .query_row("SELECT cifrado, actualizado, por FROM ficha_medica WHERE persona = ?1", [person], |r| Ok((r.get::<_, Vec<u8>>(0)?, r.get(1)?, r.get(2)?)))
        .optional()?;
    let Some((sealed, at, by)) = found else { return Ok(Ok(None)) };
    let Some(plain) = v.unseal(person, &sealed)? else { return Ok(Err(SIN_LLAVE)) };
    Ok(Ok(Some((serde_json::from_slice(&plain)?, at, by))))
}

/// Cada persona lee la suya. Las demás, solo quien tiene el permiso, y queda anotado.
pub fn medical(c: &Connection, v: &Cofre, a: &Access, person: &str, now: i64) -> Paso<Ficha<Medica>> {
    let Some(cordada) = cordada_of(c, person)? else { return Ok(Err(NO_EXISTE)) };
    let p = a.can(Permiso::Salud);
    if person != a.id && !reaches(a, p.read, cordada.as_deref()) {
        return Ok(Err(if a.id.is_empty() { (403, "Para las fichas médicas crea la cuenta de administración o ingresa con tu propio código: así queda anotado quién las vio") } else { SIN_PERMISO }));
    }
    let edita = reaches(a, p.write, cordada.as_deref());
    let f = match load_medical(c, v, person)? {
        Ok(f) => f,
        Err(e) => return Ok(Err(e)),
    };
    if person != a.id && f.is_some() {
        note(c, a, "vio_salud", person, "", now)?;
    }
    Ok(Ok(match f {
        Some((d, at, by)) => Ficha { datos: Some(d), actualizado: Some(at), por: Some(by), edita },
        None => Ficha { datos: None, actualizado: None, por: None, edita },
    }))
}

pub fn save_medical(c: &mut Connection, v: &Cofre, a: &Access, person: &str, mut d: Medica, now: i64) -> Paso<()> {
    let tx = c.transaction()?;
    let Some(cordada) = cordada_of(&tx, person)? else { return Ok(Err(NO_EXISTE)) };
    // Ni siquiera la propia: la registra el mando o salud.
    if !reaches(a, a.can(Permiso::Salud).write, cordada.as_deref()) {
        return Ok(Err(SIN_PERMISO));
    }
    for s in [&mut d.alergias, &mut d.enfermedades, &mut d.medicamentos, &mut d.antecedentes, &mut d.prevision, &mut d.centro, &mut d.restricciones, &mut d.observaciones] {
        *s = s.trim().chars().take(1000).collect();
    }
    if !GRUPOS.contains(&d.grupo_sanguineo.as_str()) {
        return Ok(Err((400, "El grupo sanguíneo no es válido")));
    }
    if !date(&d.evaluacion) || !date(&d.vence) {
        return Ok(Err((400, "Una fecha no es válida")));
    }
    if !d.vence.is_empty() && !d.evaluacion.is_empty() && d.vence < d.evaluacion {
        return Ok(Err((400, "La evaluación no puede vencer antes de hacerse")));
    }
    let old = match load_medical(&tx, v, person)? {
        Ok(x) => x.map(|x| x.0).unwrap_or_default(),
        Err(e) => return Ok(Err(e)),
    };
    let what = changed(&old, &d)?;
    if what.is_empty() {
        return Ok(Ok(()));
    }
    let Some(sealed) = v.seal(person, &serde_json::to_vec(&d)?)? else { return Ok(Err(SIN_LLAVE)) };
    tx.execute("INSERT OR REPLACE INTO ficha_medica VALUES (?1,?2,?3,?4)", params![person, sealed, now, a.signature()])?;
    note(&tx, a, "ficha_medica", person, &what, now)?;
    cargos::bump(&tx)?;
    tx.commit()?;
    Ok(Ok(()))
}

// ---------- Documentos ----------

#[derive(Serialize, Deserialize)]
pub struct Documento {
    #[serde(default)]
    pub id: String,
    pub tipo: String,
    pub nombre: String,
    #[serde(default)]
    pub emitido: String,
    #[serde(default)]
    pub vence: String,
    /// Dicho a propósito: no es lo mismo que no saber cuándo vence.
    #[serde(default)]
    pub sin_vencimiento: bool,
    #[serde(default, skip_deserializing)]
    pub mime: Option<String>,
    #[serde(default, skip_deserializing)]
    pub por: String,
    #[serde(default, skip_deserializing)]
    pub creado: i64,
    /// Esta persona lo puede quitar.
    #[serde(default, skip_deserializing)]
    pub quita: bool,
}

const TIPOS: [&str; 4] = ["curso", "certificado", "licencia", "otro"];

pub fn documents(c: &Connection, a: &Access, person: &str) -> Paso<Vec<Documento>> {
    let Some(cordada) = cordada_of(c, person)? else { return Ok(Err(NO_EXISTE)) };
    let p = a.can(Permiso::Personal);
    if person != a.id && !reaches(a, p.read, cordada.as_deref()) {
        return Ok(Err(SIN_PERMISO));
    }
    let edits = reaches(a, p.write, cordada.as_deref());
    let l = c
        .prepare("SELECT id, tipo, nombre, emitido, vence, mime, por, creado, por_id, sin_vencimiento FROM documentos WHERE persona = ?1 ORDER BY nombre")?
        .query_map([person], |r| {
            Ok(Documento {
                id: r.get(0)?, tipo: r.get(1)?, nombre: r.get(2)?, emitido: r.get(3)?, vence: r.get(4)?, mime: r.get(5)?, por: r.get(6)?, creado: r.get(7)?, sin_vencimiento: r.get(9)?,
                quita: edits || (!a.id.is_empty() && r.get::<_, String>(8)? == a.id),
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(Ok(l))
}

/// Cada persona puede agregar los suyos.
pub fn add_document(c: &mut Connection, a: &Access, person: &str, d: &Documento, now: i64) -> Paso<String> {
    let tx = c.transaction()?;
    let Some(cordada) = cordada_of(&tx, person)? else { return Ok(Err(NO_EXISTE)) };
    if person != a.id && !reaches(a, a.can(Permiso::Personal).write, cordada.as_deref()) {
        return Ok(Err(SIN_PERMISO));
    }
    let nombre = tidy(&d.nombre, 120);
    if nombre.is_empty() {
        return Ok(Err((400, "Escribe el nombre del documento")));
    }
    if !TIPOS.contains(&d.tipo.as_str()) {
        return Ok(Err((400, "El tipo de documento no es válido")));
    }
    if !date(&d.emitido) || !date(&d.vence) {
        return Ok(Err((400, "Una fecha no es válida")));
    }
    if d.sin_vencimiento && !d.vence.is_empty() {
        return Ok(Err((400, "Un documento sin vencimiento no lleva fecha de término")));
    }
    let id = uuid::Uuid::new_v4().to_string();
    tx.execute("INSERT INTO documentos (id, persona, tipo, nombre, emitido, vence, creado, por, por_id, sin_vencimiento) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)", params![id, person, d.tipo, nombre, d.emitido, d.vence, now, a.signature(), a.id, d.sin_vencimiento])?;
    note(&tx, a, "documento", person, &nombre, now)?;
    cargos::bump(&tx)?;
    tx.commit()?;
    Ok(Ok(id))
}

/// Dueño, nombre y tipo de archivo, si esta persona puede verlo (`write`: si puede completarlo o quitarlo).
pub fn document(c: &Connection, a: &Access, id: &str, write: bool) -> Result<Option<(String, String, Option<String>)>> {
    let found = c
        .query_row(
            "SELECT d.persona, d.nombre, d.mime, d.por_id, p.cordada FROM documentos d JOIN people p ON p.id = d.persona WHERE d.id = ?1",
            [id],
            |r| Ok((r.get::<_, String>(0)?, r.get(1)?, r.get(2)?, r.get::<_, String>(3)?, r.get::<_, Option<String>>(4)?)),
        )
        .optional()?;
    Ok(found.and_then(|(person, name, mime, by, cordada)| {
        let p = a.can(Permiso::Personal);
        let own = !a.id.is_empty() && if write { by == a.id } else { person == a.id || by == a.id };
        (own || reaches(a, if write { p.write } else { p.read }, cordada.as_deref())).then_some((person, name, mime))
    }))
}

pub fn document_file(c: &Connection, id: &str, mime: &str) -> Result<()> {
    c.execute("UPDATE documentos SET mime = ?2 WHERE id = ?1", [id, mime])?;
    cargos::bump(c)
}

pub fn drop_document(c: &mut Connection, a: &Access, id: &str, now: i64) -> Paso<()> {
    let tx = c.transaction()?;
    let Some((person, name, _)) = document(&tx, a, id, true)? else { return Ok(Err((404, "Ese documento no existe o no lo puedes quitar"))) };
    tx.execute("DELETE FROM documentos WHERE id = ?1", [id])?;
    note(&tx, a, "quita_documento", &person, &name, now)?;
    cargos::bump(&tx)?;
    tx.commit()?;
    Ok(Ok(()))
}

// ---------- Vista general ----------

#[derive(Serialize)]
pub struct Salud {
    pub aptitud: Aptitud,
    pub vence: String,
}

/// Lo que muestra la lista del personal, según lo que puede ver quien la pide.
#[derive(Serialize)]
pub struct Resumen {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub personal: Option<Personal>,
    /// Nombre y vencimiento de los documentos que vencen.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub vencimientos: Vec<(String, String)>,
    /// `null` si puede verla pero nadie la ha llenado; falta si no puede verla.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub salud: Option<Option<Salud>>,
}

pub fn summary(c: &Connection, v: &Cofre, a: &Access) -> Result<Vec<Resumen>> {
    let (p, s) = (a.can(Permiso::Personal).read, a.can(Permiso::Salud).read);
    let people = c
        .prepare("SELECT id, cordada FROM people")?
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut out = vec![];
    for (id, cordada) in people {
        let (sees_p, sees_s) = (reaches(a, p, cordada.as_deref()), reaches(a, s, cordada.as_deref()));
        if !sees_p && !sees_s {
            continue;
        }
        let vencimientos = if sees_p {
            c.prepare_cached("SELECT nombre, vence FROM documentos WHERE persona = ?1 AND vence <> '' ORDER BY vence")?
                .query_map([&id], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<rusqlite::Result<_>>()?
        } else {
            vec![]
        };
        // Sin la llave, la lista sigue sirviendo para lo demás.
        let salud = match sees_s.then(|| load_medical(c, v, &id)).transpose()? {
            Some(Ok(f)) => Some(f.map(|(d, ..)| Salud { aptitud: d.aptitud, vence: d.vence })),
            _ => None,
        };
        out.push(Resumen { personal: if sees_p { load_personal(c, &id)?.map(|x| x.0) } else { None }, vencimientos, salud, id });
    }
    Ok(out)
}

#[derive(Serialize)]
pub struct Anotacion {
    pub at: i64,
    pub quien: String,
    pub que: String,
    pub detalle: String,
}

/// Lo que se hizo con el perfil de una persona. Lo ven ella misma y quien administra.
pub fn history(c: &Connection, a: &Access, person: &str) -> Paso<Vec<Anotacion>> {
    if person != a.id && a.can(Permiso::Cargos).read != Scope::Todo {
        return Ok(Err(SIN_PERMISO));
    }
    let l = c
        .prepare("SELECT at, quien, que, detalle FROM gestion_log WHERE persona = ?1 ORDER BY id DESC LIMIT 200")?
        .query_map([person], |r| Ok(Anotacion { at: r.get(0)?, quien: r.get(1)?, que: r.get(2)?, detalle: r.get(3)? }))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(Ok(l))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rut_con_digito_verificador() {
        // Calculados a mano con el módulo 11.
        assert_eq!(rut("12.345.678-5").as_deref(), Some("12345678-5"));
        assert_eq!(rut("11111111-1").as_deref(), Some("11111111-1"));
        assert_eq!(rut("1.000.005-k").as_deref(), Some("1000005-K"));
        assert_eq!(rut("").as_deref(), Some(""));
        for bad in ["12.345.678-4", "5", "abc", "12345678-ñ", "ñ", "123-4"] {
            assert_eq!(rut(bad), None, "{bad}");
        }
    }

    #[test]
    fn fechas_que_existen() {
        for ok in ["", "2024-02-29", "2026-12-31", "1958-01-01"] {
            assert!(date(ok), "{ok}");
        }
        for bad in ["2026-02-29", "1900-02-29", "2026-13-01", "2026-00-10", "2026-04-31", "26-04-30", "2026/04/30", "2026-4-3", "mañana", "2026-04-3ñ"] {
            assert!(!date(bad), "{bad}");
        }
    }
}
