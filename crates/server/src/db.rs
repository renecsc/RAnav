//! Persistencia en SQLite: entidades sincronizadas, historial y sesiones.

use crate::equipo::{self, Access, Scope, ALL, COMMAND};
use anyhow::Result;
use ranav_core::{model::{Entity, Payload}, paquete};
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
    // Bases anteriores a las cordadas: lo que ya había queda para el mando.
    for (table, column) in [("entities", "cordada TEXT NOT NULL DEFAULT ''"), ("history", "cordada TEXT NOT NULL DEFAULT ''"), ("sessions", "person TEXT")] {
        add_column(&c, table, column)?;
    }
    c.execute_batch(equipo::SCHEMA)?;
    c.execute_batch(crate::cuenta::SCHEMA)?;
    for s in [crate::avisos::SCHEMA, crate::cargos::SCHEMA, crate::perfiles::SCHEMA, crate::asistencia::SCHEMA, crate::material::SCHEMA, crate::movilizacion::SCHEMA, crate::ubicaciones::SCHEMA] {
        c.execute_batch(s)?;
    }
    // Los avisos son anteriores a las activaciones.
    add_column(&c, "alerts", "activacion TEXT")?;
    add_column(&c, "documentos", "sin_vencimiento INTEGER NOT NULL DEFAULT 0")?;
    crate::cargos::teams_schema(&c)?;
    // El grupo lo llama Puesto de Comando. Si alguien ya cambió ese nombre, se respeta.
    c.execute("UPDATE categorias SET nombre = 'Equipamiento de Puesto de Comando' WHERE id = 'puesto' AND nombre = 'Equipamiento de puesto de mando'", [])?;
    c.execute("INSERT OR IGNORE INTO meta VALUES ('server_id', ?1)", [uuid::Uuid::new_v4().to_string()])?;
    Ok(c)
}

pub(crate) fn add_column(c: &Connection, table: &str, column: &str) -> Result<()> {
    let name = column.split(' ').next().unwrap_or_default();
    if !c.prepare("SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2")?.exists([table, name])? {
        c.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {column}"))?;
    }
    Ok(())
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
    /// Lo que esta persona puede leer cambió: se entrega todo de nuevo y el teléfono borra lo demás.
    pub reset: bool,
    pub scope: String,
    /// Fichas que pasaron a otra cordada y ya no le corresponden.
    pub gone: Vec<String>,
    pub me: Access,
    pub team_rev: i64,
    /// Cambia cuando hay algo nuevo en perfiles, cargos o asistencia.
    pub gestion_rev: i64,
    pub changes: Vec<Value>,
    pub rejected: Vec<Rejected>,
}

/// Número del último cambio guardado.
pub fn last_rev(c: &Connection) -> rusqlite::Result<i64> {
    c.query_row("SELECT COALESCE(MAX(rev), 0) FROM entities", [], |r| r.get(0))
}

const COLS: &str = "id, op_id, data, updated_at, updated_by, deleted, rev, cordada, kind";

fn to_json(r: &Row, a: &Access) -> rusqlite::Result<(Value, usize)> {
    let data: String = r.get(2)?;
    let n = data.len();
    let mut v = serde_json::json!({
        "id": r.get::<_, String>(0)?, "op_id": r.get::<_, String>(1)?,
        "data": serde_json::from_str::<Value>(&data).unwrap_or(Value::Null),
        "updated_at": r.get::<_, i64>(3)?, "updated_by": r.get::<_, String>(4)?,
        "deleted": r.get::<_, bool>(5)?, "rev": r.get::<_, i64>(6)?, "cordada": r.get::<_, String>(7)?,
    });
    // De la operación, quien solo lee su cordada recibe el nombre y no las notas del mando.
    if a.read != Scope::Todo && v["data"]["kind"] == "operation" {
        v["data"]["notes"] = "".into();
    }
    Ok((v, n))
}

fn readable(r: &Row, a: &Access) -> rusqlite::Result<bool> {
    Ok(a.reads(&r.get::<_, String>(8)?, &r.get::<_, String>(7)?) || a.wrote(&r.get::<_, String>(4)?))
}

/// La ficha fue alguna vez de su cordada, o de todas.
fn was_readable(c: &Connection, a: &Access, id: &str) -> Result<bool> {
    let mine = a.cordada.as_deref().unwrap_or(ALL);
    Ok(c.prepare_cached("SELECT 1 FROM history WHERE id = ?1 AND applied = 1 AND cordada IN (?2, ?3)")?.exists([id, mine, ALL])?)
}

fn is_uuid(s: &str) -> bool {
    s.len() == 36 && uuid::Uuid::parse_str(s).is_ok()
}

/// Aplica los cambios del teléfono y devuelve lo que le falta.
///
/// Gana la edición más reciente; la versión que pierde queda en `history`.
/// Un cambio inválido se rechaza solo, sin trabar el resto de la cola.
pub fn sync(c: &mut Connection, a: &Access, team_hash: &str, client_server: Option<&str>, client_scope: Option<&str>, cursor: i64, changes: Vec<Value>, now: i64) -> Result<SyncResult> {
    let sid = server_id(c)?;
    // El cursor solo significa algo en la base que lo emitió.
    let scope = a.scope();
    // Los teléfonos que aún no informan su alcance recibieron siempre todo.
    let reset = client_server == Some(sid.as_str()) && client_scope.unwrap_or("todo") != scope;
    let cursor = if client_server == Some(sid.as_str()) && !reset { cursor } else { 0 };
    let tx = c.transaction()?;
    let (mut rejected, mut stale) = (vec![], vec![]);
    for v in changes {
        let id = v["id"].as_str().unwrap_or("").to_string();
        match apply(&tx, a, team_hash, v, now)? {
            Applied::Ok => {}
            Applied::Stale => stale.push(id),
            Applied::Invalid(error) => rejected.push(Rejected { id, error }),
        }
    }
    let mut out = SyncResult { server_id: sid, cursor, more: false, reset, scope, gone: vec![], me: a.clone(), team_rev: equipo::rev(&tx)?, gestion_rev: crate::cargos::rev(&tx)?, changes: vec![], rejected };
    {
        let mut st = tx.prepare(&format!("SELECT {COLS} FROM entities WHERE rev > ?1 ORDER BY rev"))?;
        let mut rows = st.query([cursor])?;
        let mut bytes = 0;
        while let Some(r) = rows.next()? {
            if bytes > PAGE_BYTES || out.changes.len() >= PAGE_ROWS {
                out.more = true;
                break;
            }
            if readable(r, a)? {
                let (v, n) = to_json(r, a)?;
                bytes += n;
                out.changes.push(v);
            } else {
                let id: String = r.get(0)?;
                if !reset && was_readable(&tx, a, &id)? {
                    out.gone.push(id);
                }
            }
            out.cursor = r.get(6)?;
        }
        // El teléfono envió una versión vieja: recibe la vigente aunque su cursor ya pasó.
        let mut one = tx.prepare(&format!("SELECT {COLS} FROM entities WHERE id = ?1"))?;
        for id in stale {
            if out.changes.iter().any(|v| v["id"] == id.as_str()) {
                continue;
            }
            // Quien entrega fichas de otra persona puede no tener permiso para leer la vigente.
            match one.query_row([&id], |r| Ok(if readable(r, a)? { Some(to_json(r, a)?.0) } else { None }))? {
                Some(v) => out.changes.push(v),
                None if !out.gone.contains(&id) => out.gone.push(id),
                None => {}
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

fn apply(tx: &Transaction, sender: &Access, team_hash: &str, v: Value, now: i64) -> Result<Applied> {
    let foreign = v["ajeno"] == true;
    let (v, sobre) = match paquete::open(v) {
        Ok(x) => x,
        Err(e) => return Ok(Applied::Invalid(e.to_string())),
    };
    let by: String = v["updated_by"].as_str().unwrap_or("").chars().filter(|c| !c.is_control()).take(130).collect();
    // Una ficha firmada vale por su autor: rigen sus permisos, la entregue quien la entregue.
    let author = match &sobre {
        Some(s) => equipo::author(tx, s, &by, team_hash)?,
        None => None,
    };
    let user = match &author {
        Some(a) => a.signature(),
        // Sin firma válida responde quien la trae, y queda dicho.
        None if (sobre.is_some() || foreign) && by != sender.signature() => format!("{} (entregó {})", if by.is_empty() { "Sin nombre" } else { &by }, sender.signature()),
        None => sender.signature(),
    };
    let a = author.as_ref().unwrap_or(sender);
    let asked = v["cordada"].as_str().map(str::to_string);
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
        .query_row("SELECT kind, data, updated_at, updated_by, deleted, cordada FROM entities WHERE id = ?1", [&e.id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?, r.get::<_, String>(3)?, r.get::<_, bool>(4)?, r.get::<_, String>(5)?))
        })
        .optional()?;
    let own = a.cordada.clone().unwrap_or_default();
    let cordada = match (&prev, asked) {
        _ if kind == "operation" => COMMAND.to_string(),
        (Some(p), None) => p.5.clone(),
        // Quien solo escribe en su cordada no elige: lo que crea es de ella.
        (None, Some(c)) if c.is_empty() && a.write == Scope::Cordada => own,
        (_, Some(c)) => c,
        (None, None) => own,
    };
    if a.write == Scope::Nada {
        return Ok(Applied::Invalid("Tu rol solo permite leer".into()));
    }
    if a.write == Scope::Cordada && a.cordada.is_none() {
        return Ok(Applied::Invalid("Aún no tienes cordada: pídele al administrador que te asigne una".into()));
    }
    if prev.as_ref().is_some_and(|p| !a.writes(&p.0, &p.5)) || !a.writes(kind, &cordada) {
        let what = if kind == "operation" { "Tu rol no permite crear ni cambiar operaciones" } else { "Solo puedes escribir en lo de tu cordada" };
        return Ok(Applied::Invalid(what.into()));
    }
    if !matches!(cordada.as_str(), COMMAND | ALL) && !equipo::cordada_exists(tx, &cordada)? {
        return Ok(Applied::Invalid("La cordada no existe en el servidor".into()));
    }
    if let Some((pkind, pdata, pat, pby, pdel, pcordada)) = prev {
        if pkind != kind {
            return Ok(Applied::Invalid("El elemento ya existe con otro tipo".into()));
        }
        if pdata == data && pdel == e.deleted && pcordada == cordada {
            return Ok(if updated_at >= pat { Applied::Ok } else { Applied::Stale });
        }
        // A igual hora queda la que llegó primero: una copia recortada no pisa a la original.
        if updated_at <= pat {
            tx.execute(
                "INSERT INTO history VALUES (?1,?2,?3,?4,?5,?6,?7,0,0,?8)",
                params![e.id, e.op_id, kind, data, updated_at, user, e.deleted, cordada],
            )?;
            return Ok(Applied::Stale);
        }
        // Un recorrido en grabación se reenvía creciendo: guardar cada versión
        // llenaría el disco sin aportar nada.
        let growing = pby == user && pcordada == cordada && !e.deleted && !pdel && e.data.track_points() > 0
            && serde_json::from_str::<Payload>(&pdata).is_ok_and(|p| p.track_points() <= e.data.track_points());
        if !growing {
            tx.execute("INSERT INTO history SELECT id, op_id, kind, data, updated_at, updated_by, deleted, rev, 1, cordada FROM entities WHERE id = ?1", [&e.id])?;
        }
    }
    tx.execute(
        "INSERT INTO entities VALUES (?1,?2,?3,?4,?5,?6,?7,(SELECT COALESCE(MAX(rev),0)+1 FROM entities),?8)
         ON CONFLICT(id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at,
           updated_by=excluded.updated_by, deleted=excluded.deleted, rev=excluded.rev, cordada=excluded.cordada",
        params![e.id, e.op_id, kind, data, updated_at, user, e.deleted, cordada],
    )?;
    Ok(Applied::Ok)
}

pub fn operation(c: &Connection, a: &Access, op: &str) -> Result<Vec<Entity>> {
    let mut st = c.prepare(&format!("SELECT {COLS} FROM entities WHERE (op_id = ?1 OR id = ?1) AND deleted = 0 ORDER BY rev"))?;
    let mut rows = st.query([op])?;
    let mut out = vec![];
    while let Some(r) = rows.next()? {
        if readable(r, a)? {
            out.push(serde_json::from_value(to_json(r, a)?.0)?);
        }
    }
    Ok(out)
}

/// Si puede leer y si puede enviar la imagen de una foto o carta.
pub fn blob_access(c: &Connection, a: &Access, id: &str) -> Result<(bool, bool)> {
    let found: Option<(String, String, String)> = c
        .query_row("SELECT kind, cordada, updated_by FROM entities WHERE id = ?1 AND kind IN ('photo','overlay')", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional()?;
    let Some((kind, cordada, by)) = found else { return Ok((false, false)) };
    // Si la foto cambió de cordada antes de que llegara la imagen, quien la tomó todavía puede enviarla.
    let late = a.write != Scope::Nada && was_readable(c, a, id)?;
    Ok((a.reads(&kind, &cordada) || a.wrote(&by), a.writes(&kind, &cordada) || late))
}

/// Sin `person` es la clave de administración.
pub fn add_session(c: &Connection, token_hash: &str, name: &str, key_hash: &str, person: Option<&str>, now: i64) -> Result<()> {
    c.execute("INSERT INTO sessions VALUES (?1,?2,?3,?4,?5)", params![token_hash, name, key_hash, now, person])?;
    Ok(())
}

/// Cambiar la contraseña de administración invalida todas las sesiones que la usaron. Con cuenta creada, la clave del servidor no abre sesiones.
pub fn session_access(c: &Connection, token_hash: &str, team_hash: &str) -> Result<Option<Access>> {
    let s: Option<(String, String, Option<String>)> =
        c.query_row("SELECT name, key_hash, person FROM sessions WHERE token_hash = ?1", [token_hash], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional()?;
    Ok(match s {
        Some((_, key, Some(p))) => equipo::session(c, &p, &key)?,
        Some((name, key, None)) => {
            let valid = crate::cuenta::get(c)?.map_or_else(|| team_hash.to_string(), |k| k.sello());
            if key == valid { Some(Access::owner(c, name, team_hash)?) } else { None }
        }
        None => None,
    })
}

pub fn drop_session(c: &Connection, token_hash: &str) -> Result<()> {
    c.execute("DELETE FROM sessions WHERE token_hash = ?1", [token_hash])?;
    Ok(())
}
