//! Cargos del grupo y lo que cada uno permite hacer en la gestión.
//!
//! El rol de una persona en el mapa es su cargo de base; puede tener además otros (salud, logística…).
//! Los permisos de todos se suman. Lo que alguien registra en el mapa lo rige `equipo`, no esto.

use crate::equipo::{self, tidy, Access, Checked, Permission, Scope};
use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS cargos (
  id TEXT PRIMARY KEY, nombre TEXT NOT NULL, depende TEXT, del_mapa INTEGER NOT NULL DEFAULT 0, orden INTEGER NOT NULL, activo INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS cargo_permiso (
  cargo TEXT NOT NULL REFERENCES cargos(id), permiso TEXT NOT NULL, ver TEXT NOT NULL, registrar TEXT NOT NULL, PRIMARY KEY (cargo, permiso)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS persona_cargo (
  persona TEXT NOT NULL REFERENCES people(id), cargo TEXT NOT NULL REFERENCES cargos(id), suplente INTEGER NOT NULL, desde INTEGER NOT NULL, hasta INTEGER);
CREATE UNIQUE INDEX IF NOT EXISTS persona_cargo_vigente ON persona_cargo(persona, cargo) WHERE hasta IS NULL;
INSERT OR IGNORE INTO cargos (id, nombre, depende, del_mapa, orden) VALUES
  ('lider', 'Líder del grupo', NULL, 1, 1),
  ('planificacion', 'Jefatura de planificación', 'lider', 1, 2),
  ('operaciones', 'Jefatura de operaciones', 'lider', 1, 3),
  ('logistica', 'Jefatura de logística', 'lider', 0, 4),
  ('salud', 'Encargado de salud', 'lider', 0, 5),
  ('seguridad', 'Encargado de seguridad', 'lider', 0, 6),
  ('rescate_tecnico', 'Encargado de rescate técnico', 'operaciones', 0, 7),
  ('telecomunicaciones', 'Encargado de telecomunicaciones', 'logistica', 0, 8),
  ('jefe', 'Jefatura de cordada', 'operaciones', 1, 9),
  ('navegacion', 'Encargado de navegación', 'jefe', 1, 10),
  ('rescatista', 'Rescatista', 'jefe', 1, 11);
-- Un permiso quitado se guarda como «nada»: así no vuelve solo al reiniciar.
INSERT OR IGNORE INTO cargo_permiso VALUES
  ('lider','personal','todo','todo'), ('lider','salud','todo','todo'), ('lider','asistencia','todo','todo'), ('lider','cargos','todo','todo'), ('lider','alertas','todo','todo'),
  ('lider','inventario','todo','todo'), ('lider','bitacoras','todo','todo'), ('lider','hojas','todo','todo'),
  ('planificacion','personal','todo','todo'), ('planificacion','salud','todo','todo'), ('planificacion','asistencia','todo','todo'), ('planificacion','alertas','todo','todo'),
  ('planificacion','inventario','todo','todo'), ('planificacion','bitacoras','todo','todo'), ('planificacion','hojas','todo','todo'),
  ('operaciones','personal','todo','nada'), ('operaciones','salud','todo','todo'), ('operaciones','asistencia','todo','todo'), ('operaciones','alertas','todo','todo'),
  ('operaciones','inventario','todo','todo'), ('operaciones','bitacoras','todo','todo'), ('operaciones','hojas','todo','todo'),
  -- Las fases las confirman el líder y operaciones. Planificación las sigue y ve quién puede ir.
  ('lider','activaciones','todo','todo'), ('operaciones','activaciones','todo','todo'), ('planificacion','activaciones','todo','nada'),
  ('salud','salud','todo','todo'),
  -- Las listas, el inventario, las bitácoras y las hojas de cargo son solo del mando: líder, planificación y operaciones.
  ('jefe','personal','cordada','nada');
INSERT OR IGNORE INTO meta VALUES ('gestion_rev', '1');
";

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Permiso {
    /// Fichas personales y documentos.
    Personal,
    /// Fichas médicas.
    Salud,
    Asistencia,
    /// Cargos, permisos y claves de acceso.
    Cargos,
    Alertas,
    /// Movilizaciones: abrirlas, cambiar la fase y armar la nómina. Con solo verlas se sigue el monitoreo y quién puede ir.
    Activaciones,
    /// Artículos del grupo.
    Inventario,
    /// Uso y revisión de cualquier artículo. Quien está a cargo de una categoría anota en ella sin este permiso.
    Bitacoras,
    /// Hojas de cargo: lo que se entrega a cada persona.
    Hojas,
}

impl Permiso {
    pub const ALL: [Self; 9] = [Self::Personal, Self::Salud, Self::Asistencia, Self::Cargos, Self::Alertas, Self::Activaciones, Self::Inventario, Self::Bitacoras, Self::Hojas];
    fn text(self) -> &'static str {
        match self {
            Self::Personal => "personal",
            Self::Salud => "salud",
            Self::Asistencia => "asistencia",
            Self::Cargos => "cargos",
            Self::Alertas => "alertas",
            Self::Activaciones => "activaciones",
            Self::Inventario => "inventario",
            Self::Bitacoras => "bitacoras",
            Self::Hojas => "hojas",
        }
    }
    fn parse(s: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|p| p.text() == s)
    }
}

pub type Permisos = BTreeMap<Permiso, Permission>;

const FULL: Permission = Permission { read: Scope::Todo, write: Scope::Todo };

/// La cuenta de administración lo maneja todo. Con la clave del servidor, todo menos la salud de las personas: esa clave no dice quién la usa.
pub fn owner(cuenta: bool) -> Permisos {
    Permiso::ALL.into_iter().filter(|p| cuenta || *p != Permiso::Salud).map(|p| (p, FULL)).collect()
}

/// Suma de los cargos vigentes de una persona.
pub fn of(c: &Connection, person: &str, role: &str, admin: bool) -> Result<Permisos> {
    let mut st = c.prepare_cached(
        "SELECT k.permiso, k.ver, k.registrar FROM cargo_permiso k JOIN cargos g ON g.id = k.cargo AND g.activo = 1
         WHERE k.cargo = ?2 OR k.cargo IN (SELECT cargo FROM persona_cargo WHERE persona = ?1 AND hasta IS NULL)",
    )?;
    let mut rows = st.query([person, role])?;
    let mut out = Permisos::new();
    let mut add = |p: Permiso, v: Permission| {
        let e = out.entry(p).or_insert(Permission { read: Scope::Nada, write: Scope::Nada });
        // Quien registra algo siempre puede verlo.
        *e = Permission { read: e.read.max(v.read).max(v.write), write: e.write.max(v.write) };
    };
    while let Some(r) = rows.next()? {
        if let Some(p) = Permiso::parse(&r.get::<_, String>(0)?) {
            add(p, Permission { read: Scope::parse(&r.get::<_, String>(1)?), write: Scope::parse(&r.get::<_, String>(2)?) });
        }
    }
    if admin {
        add(Permiso::Cargos, FULL);
        add(Permiso::Personal, FULL);
    }
    Ok(out)
}

/// Equipos que forman algunos cargos y que se pueden citar juntos: cómo se guardan en una citación y su columna en `cargos`.
pub const EQUIPOS: [(&str, &str); 2] = [("@gerencia", "gerencia"), ("@mesa_tecnica", "mesa_tecnica")];

/// Qué cargos forman cada equipo. La gerencia parte con las jefaturas y encargados de la guía nacional; la mesa técnica
/// la define cada grupo. Solo se siembra al crear la columna: lo que el grupo cambie no vuelve atrás al reiniciar.
pub fn teams_schema(c: &Connection) -> Result<()> {
    let had = c.prepare("SELECT 1 FROM pragma_table_info('cargos') WHERE name = 'gerencia'")?.exists([])?;
    if !had {
        c.execute_batch("BEGIN; ALTER TABLE cargos ADD COLUMN gerencia INTEGER NOT NULL DEFAULT 0;
          UPDATE cargos SET gerencia = 1 WHERE id IN ('lider', 'planificacion', 'operaciones', 'logistica', 'salud', 'seguridad'); COMMIT;")?;
    }
    crate::db::add_column(c, "cargos", "mesa_tecnica INTEGER NOT NULL DEFAULT 0")
}

/// Personas con acceso que forman un equipo.
pub fn members(c: &Connection, team: &str) -> Result<Vec<String>> {
    let Some((_, column)) = EQUIPOS.iter().find(|e| e.0 == team) else { return Ok(vec![]) };
    Ok(c.prepare(&format!("SELECT p.id FROM people p WHERE p.active = 1 AND EXISTS (SELECT 1 FROM cargos g WHERE g.activo = 1 AND g.{column} = 1
          AND (g.id = p.role OR g.id IN (SELECT cargo FROM persona_cargo WHERE persona = p.id AND hasta IS NULL)))"))?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?)
}

pub fn teams(c: &Connection, person: &str) -> Result<Vec<&'static str>> {
    let mut out = vec![];
    for (team, _) in EQUIPOS {
        if members(c, team)?.iter().any(|m| m == person) {
            out.push(team);
        }
    }
    Ok(out)
}

/// Personas con acceso que pueden enviar alertas: las que reciben lo dirigido al mando.
pub const COMMANDERS: &str = "EXISTS (SELECT 1 FROM cargo_permiso k JOIN cargos g ON g.id = k.cargo AND g.activo = 1 WHERE k.permiso = 'alertas' AND k.registrar = 'todo'
  AND (k.cargo = p.role OR k.cargo IN (SELECT cargo FROM persona_cargo WHERE persona = p.id AND hasta IS NULL)))";

/// Cambia con cada registro de la gestión: los teléfonos vuelven a pedir lo suyo.
pub fn rev(c: &Connection) -> Result<i64> {
    Ok(c.query_row("SELECT CAST(value AS INTEGER) FROM meta WHERE key = 'gestion_rev'", [], |r| r.get(0))?)
}

pub fn bump(c: &Connection) -> Result<()> {
    c.execute("UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'gestion_rev'", [])?;
    Ok(())
}

#[derive(Serialize, Deserialize)]
pub struct Cargo {
    #[serde(default)]
    pub id: String,
    pub nombre: String,
    /// Cargo del que depende en el organigrama.
    #[serde(default)]
    pub depende: Option<String>,
    /// Es también un rol del mapa: cada persona tiene uno solo de estos.
    #[serde(default)]
    pub del_mapa: bool,
    #[serde(default = "crate::equipo::yes")]
    pub activo: bool,
    /// Integra la gerencia o la mesa técnica. Sin decirlo, queda como estaba.
    #[serde(default)]
    pub gerencia: Option<bool>,
    #[serde(default)]
    pub mesa_tecnica: Option<bool>,
    #[serde(default)]
    pub permisos: Permisos,
}

#[derive(Serialize)]
pub struct Titular {
    pub persona: String,
    pub code: String,
    pub name: String,
    pub cargo: String,
    pub suplente: bool,
    pub desde: Option<i64>,
}

#[derive(Serialize)]
pub struct Organigrama {
    pub cargos: Vec<Cargo>,
    pub titulares: Vec<Titular>,
}

/// Lo ve todo el grupo: quién cumple cada cargo.
pub fn chart(c: &Connection) -> Result<Organigrama> {
    let mut cargos = c
        .prepare("SELECT id, nombre, depende, del_mapa, activo, gerencia, mesa_tecnica FROM cargos ORDER BY orden, nombre")?
        .query_map([], |r| Ok(Cargo { id: r.get(0)?, nombre: r.get(1)?, depende: r.get(2)?, del_mapa: r.get(3)?, activo: r.get(4)?, gerencia: r.get(5)?, mesa_tecnica: r.get(6)?, permisos: Permisos::new() }))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut st = c.prepare("SELECT cargo, permiso, ver, registrar FROM cargo_permiso")?;
    let mut rows = st.query([])?;
    while let Some(r) = rows.next()? {
        let id: String = r.get(0)?;
        if let (Some(k), Some(p)) = (cargos.iter_mut().find(|k| k.id == id), Permiso::parse(&r.get::<_, String>(1)?)) {
            k.permisos.insert(p, Permission { read: Scope::parse(&r.get::<_, String>(2)?), write: Scope::parse(&r.get::<_, String>(3)?) });
        }
    }
    let titulares = c
        .prepare(
            "SELECT p.id, p.code, p.name, p.role, 0, NULL, length(p.code), 0 FROM people p WHERE p.active = 1
             UNION ALL SELECT p.id, p.code, p.name, a.cargo, a.suplente, a.desde, length(p.code), g.orden FROM persona_cargo a JOIN people p ON p.id = a.persona AND p.active = 1 JOIN cargos g ON g.id = a.cargo WHERE a.hasta IS NULL
             ORDER BY 5, 7, 2, 8",
        )?
        .query_map([], |r| Ok(Titular { persona: r.get(0)?, code: r.get(1)?, name: r.get(2)?, cargo: r.get(3)?, suplente: r.get(4)?, desde: r.get(5)? }))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(Organigrama { cargos, titulares })
}

pub fn save(c: &mut Connection, a: &Access, mut k: Cargo, now: i64) -> Checked<String> {
    let tx = c.transaction()?;
    k.nombre = tidy(&k.nombre, 60);
    if k.nombre.is_empty() {
        return Ok(Err("Escribe el nombre del cargo"));
    }
    // SQLite solo iguala mayúsculas sin tilde: se comparan aquí.
    let taken = tx
        .prepare("SELECT nombre FROM cargos WHERE id <> ?1")?
        .query_map([&k.id], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?
        .iter()
        .any(|n| n.to_lowercase() == k.nombre.to_lowercase());
    if taken {
        return Ok(Err("Ya hay un cargo con ese nombre"));
    }
    if k.id.is_empty() {
        k.id = uuid::Uuid::new_v4().to_string();
        tx.execute("INSERT INTO cargos (id, nombre, depende, orden) VALUES (?1, ?2, NULL, (SELECT MAX(orden) + 1 FROM cargos))", [&k.id, &k.nombre])?;
    } else {
        let Some(del_mapa) = tx.query_row("SELECT del_mapa FROM cargos WHERE id = ?1", [&k.id], |r| r.get::<_, bool>(0)).optional()? else {
            return Ok(Err("Ese cargo ya no existe"));
        };
        if del_mapa && !k.activo {
            return Ok(Err("Este cargo es también un rol del mapa: no se puede cerrar"));
        }
    }
    // Sube por el organigrama: un cargo no puede depender de sí mismo ni de quien depende de él.
    let mut up = k.depende.clone();
    while let Some(id) = up {
        if id == k.id {
            return Ok(Err("Un cargo no puede depender de sí mismo"));
        }
        let Some(next) = tx.query_row("SELECT depende FROM cargos WHERE id = ?1", [&id], |r| r.get::<_, Option<String>>(0)).optional()? else {
            return Ok(Err("El cargo del que depende ya no existe"));
        };
        up = next;
    }
    tx.execute("UPDATE cargos SET nombre = ?2, depende = ?3, activo = ?4, gerencia = COALESCE(?5, gerencia), mesa_tecnica = COALESCE(?6, mesa_tecnica) WHERE id = ?1", params![k.id, k.nombre, k.depende, k.activo, k.gerencia, k.mesa_tecnica])?;
    for (p, v) in &k.permisos {
        // Estos no tienen alcance por cordada: o se pueden o no.
        let whole = matches!(p, Permiso::Cargos | Permiso::Alertas | Permiso::Inventario | Permiso::Bitacoras);
        if whole && (v.read == Scope::Cordada || v.write == Scope::Cordada) {
            return Ok(Err("Ese permiso no se puede limitar a una cordada"));
        }
        tx.execute("INSERT OR REPLACE INTO cargo_permiso VALUES (?1,?2,?3,?4)", params![k.id, p.text(), v.read.max(v.write).text(), v.write.text()])?;
    }
    // Si nadie puede administrar, solo queda la clave del servidor: se permite, pero no para quien lo está cambiando.
    if !a.id.is_empty() && !equipo::person_access(&tx, &a.id)?.is_some_and(|me| me.admin) {
        return Ok(Err("Con ese cambio dejarías de administrar el grupo. Pídeselo a otra persona que administre"));
    }
    crate::perfiles::note(&tx, a, "cargo", "", &k.nombre, now)?;
    equipo::bump(&tx)?;
    bump(&tx)?;
    tx.commit()?;
    Ok(Ok(k.id))
}

#[derive(Deserialize)]
pub struct Lugar {
    pub id: String,
    pub depende: Option<String>,
}

/// Cambia la forma del organigrama de una vez: de quién depende cada cargo y en qué orden van. No toca los permisos.
pub fn arrange(c: &mut Connection, a: &Access, list: &[Lugar], now: i64) -> Checked<()> {
    let tx = c.transaction()?;
    let have = tx.prepare("SELECT id FROM cargos")?.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<std::collections::BTreeSet<_>>>()?;
    let up: BTreeMap<&str, Option<&str>> = list.iter().map(|l| (l.id.as_str(), l.depende.as_deref())).collect();
    if list.len() != have.len() || up.len() != have.len() || !have.iter().all(|h| up.contains_key(h.as_str())) {
        return Ok(Err("Los cargos cambiaron mientras ordenabas. Revisa el organigrama y vuelve a intentarlo"));
    }
    for l in list {
        let (mut at, mut steps) = (l.depende.as_deref(), 0);
        while let Some(x) = at {
            steps += 1;
            if x == l.id || steps > list.len() {
                return Ok(Err("Un cargo no puede depender de sí mismo"));
            }
            let Some(next) = up.get(x) else { return Ok(Err("El cargo del que depende ya no existe")) };
            at = *next;
        }
    }
    for (i, l) in list.iter().enumerate() {
        tx.execute("UPDATE cargos SET depende = ?2, orden = ?3 WHERE id = ?1", params![l.id, l.depende, i as i64 + 1])?;
    }
    crate::perfiles::note(&tx, a, "organigrama", "", "", now)?;
    bump(&tx)?;
    tx.commit()?;
    Ok(Ok(()))
}

#[derive(Deserialize)]
pub struct Asignado {
    pub cargo: String,
    #[serde(default)]
    pub suplente: bool,
}

/// Cargos de una persona además del de base. Los que deja quedan en la historia.
pub fn assign(c: &mut Connection, a: &Access, person: &str, list: &[Asignado], now: i64) -> Checked<()> {
    let tx = c.transaction()?;
    if !tx.prepare("SELECT 1 FROM people WHERE id = ?1")?.exists([person])? {
        return Ok(Err("Esa persona ya no existe"));
    }
    let old = tx
        .prepare("SELECT cargo, suplente FROM persona_cargo WHERE persona = ?1 AND hasta IS NULL")?
        .query_map([person], |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (cargo, suplente) in &old {
        if !list.iter().any(|x| x.cargo == *cargo && x.suplente == *suplente) {
            tx.execute("UPDATE persona_cargo SET hasta = ?3 WHERE persona = ?1 AND cargo = ?2 AND hasta IS NULL", params![person, cargo, now])?;
        }
    }
    for x in list {
        if old.iter().any(|o| o.0 == x.cargo && o.1 == x.suplente) {
            continue;
        }
        if !tx.prepare("SELECT 1 FROM cargos WHERE id = ?1 AND activo = 1 AND del_mapa = 0")?.exists([&x.cargo])? {
            return Ok(Err("Ese cargo no se puede asignar aquí"));
        }
        tx.execute("INSERT OR IGNORE INTO persona_cargo VALUES (?1,?2,?3,?4,NULL)", params![person, x.cargo, x.suplente, now])?;
    }
    if person == a.id && !equipo::person_access(&tx, &a.id)?.is_some_and(|me| me.admin) {
        return Ok(Err("Con ese cambio dejarías de administrar el grupo. Pídeselo a otra persona que administre"));
    }
    let names = tx
        .prepare("SELECT g.nombre FROM persona_cargo a JOIN cargos g ON g.id = a.cargo WHERE a.persona = ?1 AND a.hasta IS NULL ORDER BY g.orden")?
        .query_map([person], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    crate::perfiles::note(&tx, a, "cargos", person, &names.join(", "), now)?;
    equipo::bump(&tx)?;
    bump(&tx)?;
    tx.commit()?;
    Ok(Ok(()))
}
