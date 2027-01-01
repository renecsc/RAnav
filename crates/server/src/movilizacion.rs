//! Activaciones por fase: en qué va cada una, quién puede ir y quién va.
//!
//! El mando confirma cada fase según lo que indique el Sistema Nacional de Operaciones: aquí nada avanza solo.

use crate::avisos::{self, Level, NewAlert, Point};
use crate::cargos::{self, Permiso};
use crate::equipo::{tidy, Access, Scope, ALL, COMMAND};
use crate::perfiles::{note, Paso};
use anyhow::Result;
use ranav_core::{coords, model::Payload};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS activaciones (
  id TEXT PRIMARY KEY, nombre TEXT NOT NULL, lugar TEXT NOT NULL, lat REAL, lon REAL, detalle TEXT NOT NULL, fase TEXT NOT NULL, operacion TEXT, creada INTEGER NOT NULL);
-- Cada cambio de fase queda: es la cronología de la activación.
CREATE TABLE IF NOT EXISTS fases (
  n INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, activacion TEXT NOT NULL REFERENCES activaciones(id), fase TEXT NOT NULL, mensaje TEXT NOT NULL, at INTEGER NOT NULL, por TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS convocados (
  activacion TEXT NOT NULL REFERENCES activaciones(id), persona TEXT NOT NULL REFERENCES people(id), disponible INTEGER, nota TEXT NOT NULL DEFAULT '',
  respondido INTEGER NOT NULL DEFAULT 0, va INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (activacion, persona)) WITHOUT ROWID;
";

/// Las de la guía nacional, sin «preparación», que es todo el año. «cerrada» la termina.
const FASES: [(&str, &str); 7] = [
    ("monitoreo", "Monitoreo"), ("alerta", "Alerta"), ("movilizacion", "Movilización"), ("operaciones", "Operaciones"),
    ("desmovilizacion", "Desmovilización"), ("post_mision", "Post misión"), ("cerrada", "Cerrada"),
];
fn fase(id: &str) -> Option<&'static str> {
    FASES.iter().find(|f| f.0 == id).map(|f| f.1)
}

/// Mientras solo hay monitoreo la conoce el mando: el grupo entra cuando se le pide disponibilidad.
const DEL_GRUPO: &str = "EXISTS (SELECT 1 FROM fases f WHERE f.activacion = a.id AND f.fase NOT IN ('monitoreo', 'cerrada'))";

const SOLO_JEFES: (u16, &str) = (403, "Las fases y la nómina las lleva el líder o la jefatura de operaciones");
const NO_EXISTE: (u16, &str) = (404, "Esa activación no existe");

#[derive(Serialize)]
pub struct Activacion {
    pub id: String,
    pub nombre: String,
    pub lugar: String,
    pub pos: Option<Point>,
    pub detalle: String,
    pub fase: String,
    /// Operación del mapa de RAnav.
    pub operacion: Option<String>,
    pub creada: i64,
    pub fases: Vec<Cambio>,
    pub personas: Vec<Convocado>,
}

#[derive(Serialize)]
pub struct Cambio {
    pub id: String,
    pub fase: String,
    pub mensaje: String,
    pub at: i64,
    pub por: String,
}

#[derive(Serialize)]
pub struct Convocado {
    pub persona: String,
    pub disponible: Option<bool>,
    pub nota: String,
    pub respondido: i64,
    pub va: bool,
}

/// Abre activaciones, cambia la fase y arma la nómina.
fn leads(a: &Access) -> bool {
    a.can(Permiso::Activaciones).write == Scope::Todo
}
/// Ve también el monitoreo y lo que respondió cada persona.
fn follows(a: &Access) -> bool {
    a.can(Permiso::Activaciones).read == Scope::Todo
}

/// Todas para el mando. El resto ve las del grupo, su propia respuesta y quiénes van, sin lo que respondió cada uno.
pub fn list(c: &Connection, a: &Access) -> Result<Vec<Activacion>> {
    let all = follows(a);
    let mut l = c
        .prepare(&format!("SELECT id, nombre, lugar, lat, lon, detalle, fase, operacion, creada FROM activaciones a WHERE ?1 OR {DEL_GRUPO} ORDER BY creada DESC, id LIMIT 200"))?
        .query_map([all], |r| {
            let (lat, lon): (Option<f64>, Option<f64>) = (r.get(3)?, r.get(4)?);
            Ok(Activacion {
                id: r.get(0)?, nombre: r.get(1)?, lugar: r.get(2)?, pos: lat.zip(lon).map(|(lat, lon)| Point { lat, lon }), detalle: r.get(5)?, fase: r.get(6)?,
                operacion: r.get(7)?, creada: r.get(8)?, fases: vec![], personas: vec![],
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let at: HashMap<String, usize> = l.iter().enumerate().map(|(i, x)| (x.id.clone(), i)).collect();
    let mut st = c.prepare("SELECT activacion, id, fase, mensaje, at, por FROM fases ORDER BY n")?;
    let mut rows = st.query([])?;
    while let Some(r) = rows.next()? {
        if let Some(&i) = at.get(&r.get::<_, String>(0)?) {
            l[i].fases.push(Cambio { id: r.get(1)?, fase: r.get(2)?, mensaje: r.get(3)?, at: r.get(4)?, por: r.get(5)? });
        }
    }
    let mut st = c.prepare("SELECT activacion, persona, disponible, nota, respondido, va FROM convocados")?;
    let mut rows = st.query([])?;
    while let Some(r) = rows.next()? {
        let Some(&i) = at.get(&r.get::<_, String>(0)?) else { continue };
        let mut p = Convocado { persona: r.get(1)?, disponible: r.get(2)?, nota: r.get(3)?, respondido: r.get(4)?, va: r.get(5)? };
        if !all && p.persona != a.id {
            if !p.va {
                continue;
            }
            p = Convocado { disponible: None, nota: String::new(), respondido: 0, ..p };
        }
        l[i].personas.push(p);
    }
    Ok(l)
}

#[derive(Deserialize)]
pub struct Datos {
    /// Lo elige quien la crea: repetir el envío no crea otra.
    pub id: String,
    pub nombre: String,
    #[serde(default)]
    pub lugar: String,
    #[serde(default)]
    pub detalle: String,
    /// Como se dictan: UTM, MGRS, grados. Vacío si aún no se sabe.
    #[serde(default)]
    pub coordenadas: String,
}

/// Crea una activación, en monitoreo, o corrige sus datos.
pub fn save(c: &mut Connection, a: &Access, d: &Datos, now: i64) -> Paso<()> {
    if !leads(a) {
        return Ok(Err(SOLO_JEFES));
    }
    let (nombre, lugar) = (tidy(&d.nombre, 80), tidy(&d.lugar, 120));
    if nombre.is_empty() {
        return Ok(Err((400, "Ponle un nombre a la activación")));
    }
    if uuid::Uuid::parse_str(&d.id).is_err() {
        return Ok(Err((400, "Identificador no válido")));
    }
    let pos = match d.coordenadas.trim() {
        "" => None,
        t => match coords::parse(t, coords::ParseOptions::default()) {
            Ok(p) => Some(Point { lat: p.lat, lon: p.lon }),
            Err(_) => return Ok(Err((400, "No se entienden las coordenadas. Ejemplo: 19H 301754 6011594"))),
        },
    };
    let detalle: String = d.detalle.trim().chars().take(2000).collect();
    let tx = c.transaction()?;
    let new = tx.execute(
        "INSERT INTO activaciones (id, nombre, lugar, lat, lon, detalle, fase, creada) VALUES (?1,?2,?3,?4,?5,?6,'monitoreo',?7) ON CONFLICT DO NOTHING",
        params![d.id, nombre, lugar, pos.map(|p| p.lat), pos.map(|p| p.lon), detalle, now],
    )? > 0;
    if new {
        tx.execute("INSERT INTO fases (id, activacion, fase, mensaje, at, por) VALUES (?1, ?1, 'monitoreo', '', ?2, ?3)", params![d.id, now, a.signature()])?;
    } else {
        tx.execute("UPDATE activaciones SET nombre = ?2, lugar = ?3, lat = ?4, lon = ?5, detalle = ?6 WHERE id = ?1", params![d.id, nombre, lugar, pos.map(|p| p.lat), pos.map(|p| p.lon), detalle])?;
    }
    note(&tx, a, if new { "activacion" } else { "edita_activacion" }, "", &nombre, now)?;
    cargos::bump(&tx)?;
    tx.commit()?;
    Ok(Ok(()))
}

#[derive(Deserialize)]
pub struct Avance {
    /// Repetir el envío tras un corte no cambia la fase ni avisa dos veces.
    pub id: String,
    /// Fase que veía quien la cambia.
    pub base: String,
    pub fase: String,
    #[serde(default)]
    pub mensaje: String,
    /// Con qué fuerza avisar. Sin esto no suena en ningún teléfono.
    #[serde(default)]
    pub avisar: Option<Level>,
}

/// Cambia la fase y avisa. Al movilizar queda creada la operación en el mapa.
pub fn advance(c: &mut Connection, a: &Access, id: &str, p: &Avance, now: i64) -> Paso<()> {
    if !leads(a) {
        return Ok(Err(SOLO_JEFES));
    }
    // Avisar es otro permiso: un cargo puede llevar las fases sin poder enviar alertas.
    if p.avisar.is_some() && !avisos::commands(a) {
        return Ok(Err((403, "Tu cargo no permite enviar alertas: elige «No avisar»")));
    }
    let Some(name) = fase(&p.fase) else { return Ok(Err((400, "Esa fase no existe"))) };
    if uuid::Uuid::parse_str(&p.id).is_err() {
        return Ok(Err((400, "Identificador no válido")));
    }
    let tx = c.transaction()?;
    let found: Option<(String, String, String, Option<String>, Option<f64>, Option<f64>)> = tx
        .query_row("SELECT nombre, lugar, fase, operacion, lat, lon FROM activaciones WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)))
        .optional()?;
    let Some((nombre, lugar, now_in, op, lat, lon)) = found else { return Ok(Err(NO_EXISTE)) };
    if tx.prepare("SELECT 1 FROM fases WHERE id = ?1")?.exists([&p.id])? {
        return Ok(Ok(()));
    }
    if now_in != p.base {
        return Ok(Err((409, "Otra persona del mando acaba de cambiar la fase. Revisa en cuál va antes de seguir.")));
    }
    if now_in == p.fase {
        return Ok(Err((400, "La activación ya está en esa fase")));
    }
    let mensaje: String = p.mensaje.trim().chars().take(300).collect();
    tx.execute("INSERT INTO fases (id, activacion, fase, mensaje, at, por) VALUES (?1,?2,?3,?4,?5,?6)", params![p.id, id, p.fase, mensaje, now, a.signature()])?;
    let op = if op.is_none() && matches!(p.fase.as_str(), "movilizacion" | "operaciones") { Some(operation(&tx, a, &nombre, now)?) } else { op };
    tx.execute("UPDATE activaciones SET fase = ?2, operacion = ?3 WHERE id = ?1", params![id, p.fase, op])?;
    if let Some(level) = p.avisar {
        let known: bool = tx.query_row(&format!("SELECT {DEL_GRUPO} FROM activaciones a WHERE id = ?1"), [id], |r| r.get(0))?;
        let where_ = if lugar.is_empty() { String::new() } else { format!(", {lugar}") };
        let state = if p.fase == "cerrada" { "activación cerrada".into() } else { format!("fase de {}", name.to_lowercase()) };
        let text = format!("{nombre}{where_}: {state}.{}{mensaje}", if mensaje.is_empty() { "" } else { " " });
        let n = NewAlert { id: p.id.clone(), level, text, cordada: if known { ALL } else { COMMAND }.into(), pos: lat.zip(lon).map(|(lat, lon)| Point { lat, lon }), activacion: Some(id.into()) };
        if let Err(m) = avisos::send(&tx, a, &n, now)? {
            return Ok(Err((400, m)));
        }
    }
    note(&tx, a, "fase", "", &format!("{nombre}: {name}"), now)?;
    cargos::bump(&tx)?;
    tx.commit()?;
    Ok(Ok(()))
}

/// La operación del mapa, con el nombre de la activación. Las personas y sus permisos ya son los mismos.
fn operation(c: &Connection, a: &Access, name: &str, now: i64) -> Result<String> {
    let id = uuid::Uuid::new_v4().to_string();
    let data = serde_json::to_string(&Payload::Operation { name: name.into(), notes: String::new(), closed: false, created_at: now })?;
    c.execute(
        "INSERT INTO entities (id, op_id, kind, data, updated_at, updated_by, deleted, rev, cordada) VALUES (?1, ?1, 'operation', ?2, ?3, ?4, 0, (SELECT COALESCE(MAX(rev),0)+1 FROM entities), ?5)",
        params![id, data, now, a.signature(), COMMAND],
    )?;
    Ok(id)
}

/// Agrega o saca personas de la nómina.
pub fn roster(c: &mut Connection, a: &Access, id: &str, people: &[String], va: bool, now: i64) -> Paso<()> {
    if !leads(a) {
        return Ok(Err(SOLO_JEFES));
    }
    let tx = c.transaction()?;
    let Some((nombre, f)) = tx.query_row("SELECT nombre, fase FROM activaciones WHERE id = ?1", [id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))).optional()? else {
        return Ok(Err(NO_EXISTE));
    };
    if f == "cerrada" {
        return Ok(Err((409, "La activación está cerrada: la nómina ya no cambia")));
    }
    for p in people {
        if va && !tx.prepare_cached("SELECT 1 FROM people WHERE id = ?1 AND active = 1")?.exists([p])? {
            return Ok(Err((404, "Esa persona no existe o ya no tiene acceso")));
        }
        let changed = tx.execute("INSERT INTO convocados (activacion, persona, va) SELECT ?1, id, ?3 FROM people WHERE id = ?2 ON CONFLICT DO UPDATE SET va = excluded.va WHERE va <> excluded.va", params![id, p, va])?;
        if changed > 0 {
            note(&tx, a, if va { "nomina" } else { "sale_nomina" }, p, &nombre, now)?;
        }
    }
    cargos::bump(&tx)?;
    tx.commit()?;
    Ok(Ok(()))
}

#[derive(Deserialize)]
pub struct Respuesta {
    pub activacion: String,
    /// Otra persona, cuando el mando anota lo que alguien avisó por teléfono o radio.
    #[serde(default)]
    pub persona: Option<String>,
    pub disponible: bool,
    #[serde(default)]
    pub nota: String,
    /// Hora del teléfono: se puede responder sin señal.
    pub at: i64,
}

#[derive(Serialize)]
pub struct Rechazo {
    pub id: String,
    pub error: &'static str,
}

/// Gana la respuesta más reciente: repetirla o que llegue tarde no cambia nada.
pub fn answer(c: &mut Connection, a: &Access, l: Vec<Respuesta>, now: i64) -> Result<Vec<Rechazo>> {
    let tx = c.transaction()?;
    let mut out = vec![];
    for r in l {
        let who = r.persona.as_deref().unwrap_or(&a.id);
        let f: Option<String> = tx.prepare_cached(&format!("SELECT fase FROM activaciones a WHERE id = ?1 AND (?2 OR {DEL_GRUPO})"))?.query_row(params![r.activacion, follows(a)], |x| x.get(0)).optional()?;
        let error = match f.as_deref() {
            None => Some("Esa activación no existe"),
            _ if who.is_empty() => Some("La clave de administración no es una persona del grupo"),
            _ if who != a.id && !leads(a) => Some("Solo quien lleva la nómina anota lo que respondió otra persona"),
            Some("cerrada") => Some("La activación ya está cerrada"),
            _ => None,
        };
        if let Some(error) = error {
            out.push(Rechazo { id: r.activacion, error });
            continue;
        }
        // Un reloj adelantado no debe ganar para siempre.
        let n = tx.execute(
            "INSERT INTO convocados (activacion, persona, disponible, nota, respondido) SELECT ?1, id, ?3, ?4, ?5 FROM people WHERE id = ?2
             ON CONFLICT DO UPDATE SET disponible = excluded.disponible, nota = excluded.nota, respondido = excluded.respondido WHERE excluded.respondido > respondido",
            params![r.activacion, who, r.disponible, tidy(&r.nota, 200), r.at.min(now)],
        )?;
        if n > 0 && who != a.id {
            note(&tx, a, "disponibilidad", who, if r.disponible { "Disponible" } else { "No disponible" }, now)?;
        }
    }
    cargos::bump(&tx)?;
    tx.commit()?;
    Ok(out)
}
