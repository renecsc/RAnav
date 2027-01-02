//! Dónde está cada persona que eligió compartir su ubicación, para el Puesto de Comando.
//!
//! Se guarda solo la última posición: el recorrido queda en el teléfono de cada uno, como siempre.

use crate::equipo::{self, Access};
use anyhow::Result;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS ubicaciones (
  person TEXT PRIMARY KEY, lat REAL NOT NULL, lon REAL NOT NULL, acc REAL, ele REAL, at INTEGER NOT NULL, cada INTEGER NOT NULL, bateria INTEGER
) WITHOUT ROWID;
";

/// Quien perdió la señal sigue a la vista con la hora de su última posición; pasado este plazo se borra.
const KEEP_MS: i64 = 24 * 3_600_000;

#[derive(Deserialize)]
pub struct Report {
    pub lat: f64,
    pub lon: f64,
    #[serde(default)]
    pub acc: Option<f64>,
    #[serde(default)]
    pub ele: Option<f64>,
    /// Hace cuántos milisegundos se midió. No se usa la hora del teléfono, que puede estar mal puesta.
    #[serde(default)]
    pub hace: i64,
    /// Cada cuántos segundos la envía: dice cuándo ya se atrasó.
    pub cada: i64,
    #[serde(default)]
    pub bateria: Option<i64>,
}

#[derive(Serialize)]
pub struct Place {
    pub lat: f64,
    pub lon: f64,
    pub acc: Option<f64>,
    pub ele: Option<f64>,
    pub hace: i64,
    pub cada: i64,
    pub bateria: Option<i64>,
}

#[derive(Serialize)]
pub struct Member {
    pub id: String,
    pub code: String,
    pub name: String,
    pub cordada: Option<String>,
    /// Falta en quien no comparte.
    pub pos: Option<Place>,
}

pub fn report(c: &Connection, a: &Access, r: &Report, now: i64) -> equipo::Checked<()> {
    if a.id.is_empty() {
        return Ok(Err("La cuenta de administración no es una persona del equipo: no comparte ubicación"));
    }
    if !(-90.0..=90.0).contains(&r.lat) || !(-180.0..=180.0).contains(&r.lon) {
        return Ok(Err("La posición no es válida"));
    }
    let at = now - r.hace.clamp(0, KEEP_MS);
    // Un envío que se atrasó en el camino no reemplaza a uno más nuevo.
    c.execute(
        "INSERT INTO ubicaciones VALUES (?1,?2,?3,?4,?5,?6,?7,?8) ON CONFLICT(person) DO UPDATE SET
           lat = excluded.lat, lon = excluded.lon, acc = excluded.acc, ele = excluded.ele, at = excluded.at, cada = excluded.cada, bateria = excluded.bateria
         WHERE excluded.at >= ubicaciones.at",
        params![a.id, r.lat, r.lon, r.acc.filter(|x| *x >= 0.0), r.ele, at, r.cada.clamp(5, 3600), r.bateria.filter(|b| (0..=100).contains(b))],
    )?;
    Ok(Ok(()))
}

/// Deja de compartir: se borra lo que había.
pub fn stop(c: &Connection, a: &Access) -> Result<()> {
    c.execute("DELETE FROM ubicaciones WHERE person = ?1", [&a.id])?;
    Ok(())
}

pub fn team(c: &Connection, now: i64) -> Result<Vec<Member>> {
    c.execute("DELETE FROM ubicaciones WHERE at < ?1 OR person NOT IN (SELECT id FROM people WHERE active = 1)", [now - KEEP_MS])?;
    let mut st = c.prepare_cached(
        "SELECT p.id, p.code, p.name, p.cordada, u.lat, u.lon, u.acc, u.ele, u.at, u.cada, u.bateria
         FROM people p LEFT JOIN ubicaciones u ON u.person = p.id WHERE p.active = 1 ORDER BY length(p.code), p.code",
    )?;
    let l = st.query_map([], |r| {
        let pos = match r.get::<_, Option<f64>>(4)? {
            None => None,
            Some(lat) => Some(Place { lat, lon: r.get(5)?, acc: r.get(6)?, ele: r.get(7)?, hace: (now - r.get::<_, i64>(8)?).max(0), cada: r.get(9)?, bateria: r.get(10)? }),
        };
        Ok(Member { id: r.get(0)?, code: r.get(1)?, name: r.get(2)?, cordada: r.get(3)?, pos })
    })?.collect::<rusqlite::Result<_>>()?;
    Ok(l)
}
