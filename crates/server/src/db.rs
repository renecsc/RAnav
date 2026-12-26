//! Persistencia en SQLite: entidades sincronizadas, historial y sesiones.

use anyhow::Result;
use ranav_core::model::{Entity, Payload};
use rusqlite::{params, Connection, OptionalExtension, Row, Transaction};
use serde::Serialize;
use serde_json::Value;
use std::path::Path;

const SCHEMA: &str = "
PRAGMA journal_mode = WAL;
PRAGMA synchronous = FULL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS entities (
  id TEXT PRIMARY KEY, op_id TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL,
  updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL, deleted INTEGER NOT NULL, rev INTEGER NOT NULL UNIQUE);
CREATE INDEX IF NOT EXISTS entities_op ON entities(op_id);
-- Versiones reemplazadas: en una búsqueda no se pierde lo que alguien registró.
CREATE TABLE IF NOT EXISTS history (
  id TEXT NOT NULL, op_id TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL,
  updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL, deleted INTEGER NOT NULL, rev INTEGER NOT NULL,
  applied INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS history_id ON history(id);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, name TEXT NOT NULL, key_hash TEXT NOT NULL, created_at INTEGER NOT NULL);
";

/// Un lote grande de recorridos se reparte en varias respuestas.
const PAGE_BYTES: usize = 4 << 20;
const PAGE_ROWS: usize = 1000;

pub fn open(path: &Path) -> Result<Connection> {
    let c = Connection::open(path)?;
    c.busy_timeout(std::time::Duration::from_secs(10))?;
    c.execute_batch(SCHEMA)?;
    c.execute("INSERT OR IGNORE INTO meta VALUES ('server_id', ?1)", [uuid::Uuid::new_v4().to_string()])?;
    Ok(c)
}

pub fn server_id(c: &Connection) -> Result<String> {
    Ok(c.query_row("SELECT value FROM meta WHERE key = 'server_id'", [], |r| r.get(0))?)
}

#[derive(Serialize)]
pub struct Rejected {
    pub id: String,
    pub error: String,
}

#[derive(Serialize)]
pub struct SyncResult {
    pub server_id: String,
    pub cursor: i64,
    pub more: bool,
    pub changes: Vec<Value>,
    pub rejected: Vec<Rejected>,
}

const COLS: &str = "id, op_id, data, updated_at, updated_by, deleted, rev";

fn to_json(r: &Row) -> rusqlite::Result<(Value, usize)> {
    let data: String = r.get(2)?;
    let n = data.len();
    let v = serde_json::json!({
        "id": r.get::<_, String>(0)?, "op_id": r.get::<_, String>(1)?,
        "data": serde_json::from_str::<Value>(&data).unwrap_or(Value::Null),
        "updated_at": r.get::<_, i64>(3)?, "updated_by": r.get::<_, String>(4)?,
        "deleted": r.get::<_, bool>(5)?, "rev": r.get::<_, i64>(6)?,
    });
    Ok((v, n))
}

fn is_uuid(s: &str) -> bool {
    s.len() == 36 && uuid::Uuid::parse_str(s).is_ok()
}

/// Aplica los cambios del teléfono y devuelve lo que le falta.
///
/// Gana la edición más reciente; la versión que pierde queda en `history`.
/// Un cambio inválido se rechaza solo, sin trabar el resto de la cola.
pub fn sync(c: &mut Connection, user: &str, client_server: Option<&str>, cursor: i64, changes: Vec<Value>, now: i64) -> Result<SyncResult> {
    let sid = server_id(c)?;
    // El cursor solo significa algo en la base que lo emitió.
    let cursor = if client_server == Some(sid.as_str()) { cursor } else { 0 };
    let tx = c.transaction()?;
    let (mut rejected, mut stale) = (vec![], vec![]);
    for v in changes {
        let id = v["id"].as_str().unwrap_or("").to_string();
        match apply(&tx, user, v, now)? {
            Applied::Ok => {}
            Applied::Stale => stale.push(id),
            Applied::Invalid(error) => rejected.push(Rejected { id, error }),
        }
    }
    let mut out = SyncResult { server_id: sid, cursor, more: false, changes: vec![], rejected };
    {
        let mut st = tx.prepare(&format!("SELECT {COLS} FROM entities WHERE rev > ?1 ORDER BY rev"))?;
        let mut rows = st.query([cursor])?;
        let mut bytes = 0;
        while let Some(r) = rows.next()? {
            if bytes > PAGE_BYTES || out.changes.len() >= PAGE_ROWS {
                out.more = true;
                break;
            }
            let (v, n) = to_json(r)?;
            bytes += n;
            out.cursor = r.get(6)?;
            out.changes.push(v);
        }
        // El teléfono envió una versión vieja: recibe la vigente aunque su cursor ya pasó.
        let mut one = tx.prepare(&format!("SELECT {COLS} FROM entities WHERE id = ?1"))?;
        for id in stale {
            if !out.changes.iter().any(|v| v["id"] == id.as_str()) {
                out.changes.push(one.query_row([&id], to_json)?.0);
            }
        }
    }
    tx.commit()?;
    Ok(out)
}

enum Applied {
    Ok,
    Stale,
    Invalid(String),
}

fn apply(tx: &Transaction, user: &str, v: Value, now: i64) -> Result<Applied> {
    let e: Entity = match serde_json::from_value(v) {
        Ok(e) => e,
        Err(e) => return Ok(Applied::Invalid(format!("Formato no válido: {e}"))),
    };
    if !is_uuid(&e.id) || !is_uuid(&e.op_id) {
        return Ok(Applied::Invalid("Identificador no válido".into()));
    }
    if let Err(err) = e.data.validate() {
        return Ok(Applied::Invalid(err.to_string()));
    }
    // Un reloj adelantado no debe ganar para siempre.
    let updated_at = e.updated_at.min(now + 60_000);
    let kind = e.data.kind();
    let data = serde_json::to_string(&e.data)?;
    let prev = tx
        .query_row("SELECT kind, data, updated_at, updated_by, deleted FROM entities WHERE id = ?1", [&e.id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?, r.get::<_, String>(3)?, r.get::<_, bool>(4)?))
        })
        .optional()?;
    if let Some((pkind, pdata, pat, pby, pdel)) = prev {
        if pkind != kind {
            return Ok(Applied::Invalid("El elemento ya existe con otro tipo".into()));
        }
        if pdata == data && pdel == e.deleted {
            return Ok(if updated_at >= pat { Applied::Ok } else { Applied::Stale });
        }
        if updated_at < pat {
            tx.execute(
                "INSERT INTO history VALUES (?1,?2,?3,?4,?5,?6,?7,0,0)",
                params![e.id, e.op_id, kind, data, updated_at, user, e.deleted],
            )?;
            return Ok(Applied::Stale);
        }
        // Un recorrido en grabación se reenvía creciendo: guardar cada versión
        // llenaría el disco sin aportar nada.
        let growing = pby == user && !e.deleted && !pdel && e.data.track_points() > 0
            && serde_json::from_str::<Payload>(&pdata).is_ok_and(|p| p.track_points() <= e.data.track_points());
        if !growing {
            tx.execute("INSERT INTO history SELECT id, op_id, kind, data, updated_at, updated_by, deleted, rev, 1 FROM entities WHERE id = ?1", [&e.id])?;
        }
    }
    tx.execute(
        "INSERT INTO entities VALUES (?1,?2,?3,?4,?5,?6,?7,(SELECT COALESCE(MAX(rev),0)+1 FROM entities))
         ON CONFLICT(id) DO UPDATE SET op_id=excluded.op_id, data=excluded.data, updated_at=excluded.updated_at,
           updated_by=excluded.updated_by, deleted=excluded.deleted, rev=excluded.rev",
        params![e.id, e.op_id, kind, data, updated_at, user, e.deleted],
    )?;
    Ok(Applied::Ok)
}

pub fn operation(c: &Connection, op: &str) -> Result<Vec<Entity>> {
    let mut st = c.prepare(&format!("SELECT {COLS} FROM entities WHERE (op_id = ?1 OR id = ?1) AND deleted = 0 ORDER BY rev"))?;
    let rows = st.query_map([op], to_json)?;
    let mut out = vec![];
    for r in rows {
        out.push(serde_json::from_value(r?.0)?);
    }
    Ok(out)
}

pub fn blob_mime(c: &Connection, id: &str) -> Result<Option<String>> {
    let data: Option<String> = c
        .query_row("SELECT data FROM entities WHERE id = ?1 AND kind IN ('photo','overlay')", [id], |r| r.get(0))
        .optional()?;
    Ok(data.and_then(|d| serde_json::from_str::<Value>(&d).ok()).map(|v| v["mime"].as_str().unwrap_or("").to_string()))
}

pub fn add_session(c: &Connection, token_hash: &str, name: &str, key_hash: &str, now: i64) -> Result<()> {
    c.execute("INSERT INTO sessions VALUES (?1,?2,?3,?4)", params![token_hash, name, key_hash, now])?;
    Ok(())
}

/// Cambiar la clave del equipo invalida todas las sesiones anteriores.
pub fn session_user(c: &Connection, token_hash: &str, key_hash: &str) -> Result<Option<String>> {
    Ok(c.query_row("SELECT name FROM sessions WHERE token_hash = ?1 AND key_hash = ?2", [token_hash, key_hash], |r| r.get(0)).optional()?)
}

pub fn drop_session(c: &Connection, token_hash: &str) -> Result<()> {
    c.execute("DELETE FROM sessions WHERE token_hash = ?1", [token_hash])?;
    Ok(())
}
