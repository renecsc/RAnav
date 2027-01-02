//! Alertas e instrucciones del mando a las cordadas, con acuse de cada persona.
//!
//! No viajan con las fichas: no son un registro de la búsqueda, y una versión anterior de la app no sabría mostrarlas.

use crate::cargos::{Permiso, COMMANDERS};
use crate::equipo::{self, Access, Scope, ALL, COMMAND};
use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS alerts (
  rev INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, level TEXT NOT NULL, text TEXT NOT NULL, cordada TEXT NOT NULL,
  lat REAL, lon REAL, at INTEGER NOT NULL, sender TEXT NOT NULL, sender_id TEXT NOT NULL, cancelled INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS acks (
  alert TEXT NOT NULL, person TEXT NOT NULL, received INTEGER NOT NULL, seen INTEGER, PRIMARY KEY (alert, person)
) WITHOUT ROWID;
";

pub const MAX_TEXT: usize = 500;
const PAGE: i64 = 100;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Level {
    Informacion,
    Instruccion,
    Urgente,
}

impl Level {
    fn text(self) -> &'static str {
        match self {
            Level::Informacion => "informacion",
            Level::Instruccion => "instruccion",
            Level::Urgente => "urgente",
        }
    }
    fn parse(s: &str) -> Self {
        match s {
            "urgente" => Level::Urgente,
            "informacion" => Level::Informacion,
            _ => Level::Instruccion,
        }
    }
}

#[derive(Clone, Copy, Serialize, Deserialize)]
pub struct Point {
    pub lat: f64,
    pub lon: f64,
}

#[derive(Deserialize)]
pub struct NewAlert {
    /// Lo elige quien envía: repetir el envío tras un corte no duplica la alerta.
    pub id: String,
    pub level: Level,
    pub text: String,
    /// Id de la cordada, `*` para todas o vacío para el mando.
    pub cordada: String,
    #[serde(default)]
    pub pos: Option<Point>,
    /// La pone el cambio de fase, no quien envía.
    #[serde(skip)]
    pub activacion: Option<String>,
}

#[derive(Serialize)]
pub struct Alert {
    pub rev: i64,
    pub id: String,
    pub level: Level,
    pub text: String,
    pub cordada: String,
    pub pos: Option<Point>,
    pub at: i64,
    pub by: String,
    pub cancelled: bool,
    /// Activación de la que habla: el teléfono pregunta ahí mismo si la persona puede ir.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub activacion: Option<String>,
    /// Va dirigida a esta persona: su teléfono suena y pide confirmar.
    pub mine: bool,
    /// Cuándo la confirmó esta persona.
    pub seen: Option<i64>,
}

#[derive(Serialize)]
pub struct Page {
    pub cursor: i64,
    pub more: bool,
    pub alerts: Vec<Alert>,
    /// Última revisión de los registros. Solo para el mando: así se entera al momento de lo que registra el equipo.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<i64>,
}

#[derive(Serialize)]
pub struct Receipt {
    pub code: String,
    pub name: String,
    pub received: Option<i64>,
    pub seen: Option<i64>,
}

#[derive(Deserialize)]
pub struct Ack {
    pub id: String,
    /// Confirmada por la persona; si no, solo llegó a su teléfono.
    #[serde(default)]
    pub seen: bool,
    /// Hora del teléfono: puede confirmarla sin señal y avisar después.
    pub at: i64,
}

/// El mando: quienes pueden enviar alertas por su cargo, y la clave de administración.
pub fn commands(a: &Access) -> bool {
    a.can(Permiso::Alertas).write == Scope::Todo
}

fn addressed(a: &Access, cordada: &str) -> bool {
    match cordada {
        ALL => true,
        COMMAND => commands(a),
        c => a.cordada.as_deref() == Some(c),
    }
}

/// Las dirigidas a una persona le llegan siempre, aunque su rol no lea nada más.
fn visible(a: &Access, cordada: &str) -> bool {
    commands(a) || addressed(a, cordada) || (cordada != COMMAND && a.read == Scope::Todo)
}

pub fn send(c: &Connection, a: &Access, n: &NewAlert, now: i64) -> equipo::Checked<()> {
    let text = n.text.trim();
    if text.is_empty() {
        return Ok(Err("Escribe el mensaje"));
    }
    if text.chars().count() > MAX_TEXT {
        return Ok(Err("El mensaje es demasiado largo: hasta 500 letras"));
    }
    if uuid::Uuid::parse_str(&n.id).is_err() {
        return Ok(Err("Identificador no válido"));
    }
    if n.pos.is_some_and(|p| !(-90.0..=90.0).contains(&p.lat) || !(-180.0..=180.0).contains(&p.lon)) {
        return Ok(Err("La posición no es válida"));
    }
    if !matches!(n.cordada.as_str(), ALL | COMMAND) && !equipo::cordada_exists(c, &n.cordada)? {
        return Ok(Err("La cordada no existe en el servidor"));
    }
    c.execute(
        "INSERT INTO alerts (id, level, text, cordada, lat, lon, at, sender, sender_id, activacion) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10) ON CONFLICT(id) DO NOTHING",
        params![n.id, n.level.text(), text, n.cordada, n.pos.map(|p| p.lat), n.pos.map(|p| p.lon), now, a.signature(), a.id, n.activacion],
    )?;
    Ok(Ok(()))
}

/// Queda en la lista, marcada. Recibe un número nuevo para que los teléfonos que ya la tenían se enteren.
pub fn cancel(c: &Connection, id: &str) -> Result<bool> {
    Ok(c.execute("UPDATE alerts SET cancelled = 1, rev = (SELECT seq + 1 FROM sqlite_sequence WHERE name = 'alerts') WHERE id = ?1 AND cancelled = 0", [id])? > 0
        && c.execute("UPDATE sqlite_sequence SET seq = (SELECT MAX(rev) FROM alerts) WHERE name = 'alerts'", [])? > 0)
}

pub fn since(c: &Connection, a: &Access, cursor: i64) -> Result<Page> {
    let mut st = c.prepare_cached(
        "SELECT a.rev, a.id, a.level, a.text, a.cordada, a.lat, a.lon, a.at, a.sender, a.sender_id, a.cancelled, k.seen, a.activacion
         FROM alerts a LEFT JOIN acks k ON k.alert = a.id AND k.person = ?2 WHERE a.rev > ?1 ORDER BY a.rev LIMIT ?3",
    )?;
    let mut rows = st.query(params![cursor, a.id, PAGE])?;
    let mut out = Page { cursor, more: false, alerts: vec![], data: None };
    let mut n = 0;
    while let Some(r) = rows.next()? {
        n += 1;
        out.cursor = r.get(0)?;
        let cordada: String = r.get(4)?;
        if !visible(a, &cordada) {
            continue;
        }
        let (lat, lon): (Option<f64>, Option<f64>) = (r.get(5)?, r.get(6)?);
        let sender: String = r.get(9)?;
        out.alerts.push(Alert {
            rev: out.cursor,
            id: r.get(1)?,
            level: Level::parse(&r.get::<_, String>(2)?),
            text: r.get(3)?,
            // Quien entra con la clave de administración no es una persona del equipo: no confirma.
            mine: !a.id.is_empty() && sender != a.id && addressed(a, &cordada),
            cordada,
            pos: lat.zip(lon).map(|(lat, lon)| Point { lat, lon }),
            at: r.get(7)?,
            by: r.get(8)?,
            cancelled: r.get(10)?,
            seen: r.get(11)?,
            activacion: r.get(12)?,
        });
    }
    out.more = n == PAGE;
    Ok(out)
}

pub fn last(c: &Connection) -> Result<i64> {
    Ok(c.query_row("SELECT COALESCE(MAX(rev), 0) FROM alerts", [], |r| r.get(0))?)
}

/// Anota lo que llegó o se confirmó. Lo que no iba dirigido a esta persona se ignora.
pub fn ack(c: &mut Connection, a: &Access, list: &[Ack], now: i64) -> Result<()> {
    if a.id.is_empty() {
        return Ok(());
    }
    let tx = c.transaction()?;
    let mut fases = false;
    for k in list {
        let to: Option<String> = tx.query_row("SELECT cordada FROM alerts WHERE id = ?1", [&k.id], |r| r.get(0)).optional()?;
        if !to.is_some_and(|t| addressed(a, &t)) {
            continue;
        }
        let at = k.at.min(now);
        // El «Enterado» de una fase se ve en la nómina: hay que avisar que cambió.
        fases |= k.seen && tx.query_row("SELECT EXISTS(SELECT 1 FROM fases WHERE id = ?1) AND NOT EXISTS(SELECT 1 FROM acks WHERE alert = ?1 AND person = ?2 AND seen IS NOT NULL)", [&k.id, &a.id], |r| r.get::<_, bool>(0))?;
        // Vale la primera vez: repetir el acuse no mueve la hora.
        tx.execute(
            "INSERT INTO acks VALUES (?1,?2,?3,?4) ON CONFLICT DO UPDATE SET received = MIN(received, excluded.received), seen = COALESCE(seen, excluded.seen)",
            params![k.id, a.id, at, k.seen.then_some(at)],
        )?;
    }
    if fases {
        crate::cargos::bump(&tx)?;
    }
    tx.commit()?;
    Ok(())
}

/// A quiénes iba y qué se sabe de cada persona. Vacío si la alerta no existe.
pub fn receipts(c: &Connection, id: &str) -> Result<Vec<Receipt>> {
    let mut st = c.prepare(&format!(
        "SELECT p.code, p.name, k.received, k.seen FROM alerts a JOIN people p ON p.active = 1 AND p.id <> a.sender_id
           AND (a.cordada = '*' OR p.cordada = a.cordada OR (a.cordada = '' AND {COMMANDERS}))
         LEFT JOIN acks k ON k.alert = a.id AND k.person = p.id WHERE a.id = ?1 ORDER BY length(p.code), p.code",
    ))?;
    let l = st.query_map([id], |r| Ok(Receipt { code: r.get(0)?, name: r.get(1)?, received: r.get(2)?, seen: r.get(3)? }))?.collect::<rusqlite::Result<_>>()?;
    Ok(l)
}
