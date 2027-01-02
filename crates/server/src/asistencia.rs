//! Citaciones, listas y asistencia.
//!
//! La lista se pasa a menudo sin señal: cada marca lleva la hora del teléfono y gana la más reciente,
//! así que enviarla dos veces o llegar tarde no duplica ni pisa nada.

use crate::cargos::{self, Permiso};
use crate::equipo::{cordada_exists, tidy, Access, Scope, ALL, COMMAND};
use crate::perfiles::{note, reaches};
use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS actos (
  id TEXT PRIMARY KEY, titulo TEXT NOT NULL, tipo TEXT NOT NULL, inicio INTEGER NOT NULL, duracion INTEGER NOT NULL, lugar TEXT NOT NULL, objeto TEXT NOT NULL,
  equipo TEXT NOT NULL, cordada TEXT NOT NULL, obliga INTEGER NOT NULL, estado TEXT NOT NULL, por TEXT NOT NULL, creado INTEGER NOT NULL, actualizado INTEGER NOT NULL, cerrado INTEGER);
CREATE TABLE IF NOT EXISTS asistencia (
  acto TEXT NOT NULL REFERENCES actos(id), persona TEXT NOT NULL REFERENCES people(id), estado TEXT, motivo TEXT NOT NULL DEFAULT '', marcado INTEGER NOT NULL DEFAULT 0,
  por TEXT NOT NULL DEFAULT '', asiste INTEGER, excusa TEXT NOT NULL DEFAULT '', respondido INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (acto, persona)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS asistencia_persona ON asistencia(persona);
";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Estado {
    Citado,
    Cerrado,
    Anulado,
}

impl Estado {
    fn text(self) -> &'static str {
        match self {
            Self::Citado => "citado",
            Self::Cerrado => "cerrado",
            Self::Anulado => "anulado",
        }
    }
    fn parse(s: &str) -> Self {
        match s {
            "cerrado" => Self::Cerrado,
            "anulado" => Self::Anulado,
            _ => Self::Citado,
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Acto {
    pub id: String,
    pub titulo: String,
    pub tipo: String,
    pub inicio: i64,
    /// Minutos previstos; 0 si no se sabe.
    #[serde(default)]
    pub duracion: i64,
    #[serde(default)]
    pub lugar: String,
    #[serde(default)]
    pub objeto: String,
    /// Equipamiento que hay que llevar.
    #[serde(default)]
    pub equipo: String,
    /// Id de la cordada, `*` para todo el grupo, `@gerencia`, `@mesa_tecnica` o vacío para quienes no tienen cordada.
    pub cordada: String,
    /// Lista de obligación. Las de abono se anotan, pero no cuentan para el porcentaje.
    pub obliga: bool,
    pub estado: Estado,
    pub actualizado: i64,
    #[serde(default)]
    pub cerrado: Option<i64>,
    #[serde(default)]
    pub por: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Marca {
    Presente,
    Justificado,
    Ausente,
}

impl Marca {
    fn text(self) -> &'static str {
        match self {
            Self::Presente => "presente",
            Self::Justificado => "justificado",
            Self::Ausente => "ausente",
        }
    }
    fn parse(s: &str) -> Option<Self> {
        [Self::Presente, Self::Justificado, Self::Ausente].into_iter().find(|m| m.text() == s)
    }
}

#[derive(Deserialize)]
pub struct Paso {
    pub acto: String,
    pub persona: String,
    /// `null` deja a la persona sin marcar.
    pub estado: Option<Marca>,
    #[serde(default)]
    pub motivo: String,
    pub at: i64,
}

#[derive(Deserialize)]
pub struct Respuesta {
    pub acto: String,
    pub asiste: bool,
    #[serde(default)]
    pub motivo: String,
    pub at: i64,
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct Envio {
    pub actos: Vec<Acto>,
    pub marcas: Vec<Paso>,
    pub respuestas: Vec<Respuesta>,
}

#[derive(Serialize)]
pub struct Rechazo {
    pub acto: String,
    pub error: &'static str,
}

#[derive(Serialize)]
pub struct Fila {
    pub acto: String,
    pub persona: String,
    pub estado: Option<Marca>,
    pub motivo: String,
    /// 0 si la puso el sistema al cerrar la lista.
    pub marcado: i64,
    pub por: String,
    pub asiste: Option<bool>,
    pub excusa: String,
}

#[derive(Serialize)]
pub struct Libro {
    pub rev: i64,
    pub actos: Vec<Acto>,
    pub marcas: Vec<Fila>,
}

/// «entrenamiento» y «emergencia» son de la 0.11: ya no se ofrecen, pero hay listas y teléfonos que los usan.
const TIPOS: [&str; 7] = ["academia", "reunion", "movilizacion", "servicio", "otro", "entrenamiento", "emergencia"];

fn act(c: &Connection, id: &str) -> Result<Option<Acto>> {
    Ok(c.prepare_cached("SELECT id, titulo, tipo, inicio, duracion, lugar, objeto, equipo, cordada, obliga, estado, actualizado, cerrado, por FROM actos WHERE id = ?1")?.query_row([id], read).optional()?)
}

fn read(r: &rusqlite::Row) -> rusqlite::Result<Acto> {
    Ok(Acto {
        id: r.get(0)?, titulo: r.get(1)?, tipo: r.get(2)?, inicio: r.get(3)?, duracion: r.get(4)?, lugar: r.get(5)?, objeto: r.get(6)?, equipo: r.get(7)?,
        cordada: r.get(8)?, obliga: r.get(9)?, estado: Estado::parse(&r.get::<_, String>(10)?), actualizado: r.get(11)?, cerrado: r.get(12)?, por: r.get(13)?,
    })
}

/// Si cita a esta persona. Las primeras citaciones «al mando» iban a quienes no tienen cordada.
fn called(c: &Connection, act: &str, person: &str, cordada: Option<&str>) -> Result<bool> {
    Ok(if act.starts_with('@') { cargos::members(c, act)?.iter().any(|m| m == person) } else { act == ALL || act == cordada.unwrap_or(COMMAND) })
}

/// Cordada de una persona con acceso.
fn member(c: &Connection, person: &str) -> Result<Option<Option<String>>> {
    Ok(c.prepare_cached("SELECT cordada FROM people WHERE id = ?1 AND active = 1")?.query_row([person], |r| r.get(0)).optional()?)
}

pub fn apply(c: &mut Connection, a: &Access, e: Envio, now: i64) -> Result<Vec<Rechazo>> {
    let tx = c.transaction()?;
    let mut no = vec![];
    let mut closed = BTreeSet::new();
    for x in e.actos {
        let id = x.id.clone();
        match save(&tx, a, x, now)? {
            Ok(true) => { closed.insert(id); }
            Ok(false) => {}
            Err(error) => no.push(Rechazo { acto: id, error }),
        }
    }
    for m in e.marcas {
        if let Err(error) = mark(&tx, a, &m, now)? {
            no.push(Rechazo { acto: m.acto, error });
        }
    }
    for r in e.respuestas {
        if let Err(error) = answer(&tx, a, &r, now)? {
            no.push(Rechazo { acto: r.acto, error });
        }
    }
    // Después de las marcas: cerrar y marcar pueden venir en el mismo envío.
    for id in closed {
        fill(&tx, &id)?;
    }
    cargos::bump(&tx)?;
    tx.commit()?;
    Ok(no)
}

/// Devuelve si con esto la lista quedó cerrada.
fn save(c: &Connection, a: &Access, mut x: Acto, now: i64) -> Result<std::result::Result<bool, &'static str>> {
    let write = a.can(Permiso::Asistencia).write;
    let may = |cordada: &str| write == Scope::Todo || (write == Scope::Cordada && a.mine(cordada));
    let old = act(c, &x.id)?;
    if write == Scope::Nada {
        return Ok(Err("Tu cargo no permite crear ni cambiar listas"));
    }
    if !may(&x.cordada) || old.as_ref().is_some_and(|o| !may(&o.cordada)) {
        return Ok(Err("Solo puedes citar y cerrar listas de tu cordada"));
    }
    if uuid::Uuid::parse_str(&x.id).is_err() {
        return Ok(Err("Identificador no válido"));
    }
    x.titulo = tidy(&x.titulo, 120);
    if x.titulo.is_empty() {
        return Ok(Err("Escribe el nombre de la actividad"));
    }
    if !TIPOS.contains(&x.tipo.as_str()) {
        return Ok(Err("El tipo de actividad no es válido"));
    }
    // Entre 2000 y 2100: una fecha mal escrita no debe perderse en otro siglo.
    if !(946_684_800_000..4_102_444_800_000).contains(&x.inicio) || !(0..=60 * 24 * 30).contains(&x.duracion) {
        return Ok(Err("La fecha o la duración no son válidas"));
    }
    if cargos::EQUIPOS.iter().any(|e| e.0 == x.cordada) {
        if cargos::members(c, &x.cordada)?.is_empty() {
            return Ok(Err("Todavía nadie forma ese equipo: márcalo en los cargos que lo integran"));
        }
    } else if !matches!(x.cordada.as_str(), ALL | COMMAND) && !cordada_exists(c, &x.cordada)? {
        return Ok(Err("La cordada no existe en el servidor"));
    }
    for (v, max) in [(&mut x.lugar, 200), (&mut x.objeto, 1000), (&mut x.equipo, 1000)] {
        *v = v.trim().chars().take(max).collect();
    }
    let at = x.actualizado.min(now + 60_000);
    let was = old.as_ref().map(|o| o.estado);
    if let Some(o) = &old {
        if at <= o.actualizado {
            return Ok(Ok(false));
        }
        // Cerrada, queda en el libro: corregirla es de quien lleva la asistencia de todo el grupo.
        if o.estado == Estado::Cerrado && write != Scope::Todo {
            return Ok(Err("La lista ya está cerrada: pide la corrección a planificación"));
        }
        if o.estado == Estado::Cerrado && x.estado != Estado::Cerrado {
            c.execute("UPDATE asistencia SET estado = NULL, motivo = '', por = '' WHERE acto = ?1 AND marcado = 0", [&x.id])?;
        }
    }
    let cerrado = (x.estado == Estado::Cerrado).then(|| old.as_ref().and_then(|o| o.cerrado).unwrap_or(at));
    c.execute(
        "INSERT INTO actos VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)
         ON CONFLICT(id) DO UPDATE SET titulo=excluded.titulo, tipo=excluded.tipo, inicio=excluded.inicio, duracion=excluded.duracion, lugar=excluded.lugar, objeto=excluded.objeto,
           equipo=excluded.equipo, cordada=excluded.cordada, obliga=excluded.obliga, estado=excluded.estado, actualizado=excluded.actualizado, cerrado=excluded.cerrado",
        params![x.id, x.titulo, x.tipo, x.inicio, x.duracion, x.lugar, x.objeto, x.equipo, x.cordada, x.obliga, x.estado.text(), a.signature(), now, at, cerrado],
    )?;
    if was != Some(x.estado) || was == Some(Estado::Cerrado) {
        let what = match (was, x.estado) {
            (None, Estado::Citado) => "cita",
            (Some(Estado::Cerrado), Estado::Cerrado) => "corrige_lista",
            (_, Estado::Cerrado) => "cierra_lista",
            (_, Estado::Anulado) => "anula_lista",
            (_, Estado::Citado) => "reabre_lista",
        };
        note(c, a, what, "", &x.titulo, now)?;
    }
    Ok(Ok(x.estado == Estado::Cerrado && was != Some(Estado::Cerrado)))
}

/// Al cerrar, quien quedó sin marcar está ausente, o justificado si había avisado con su motivo. Con hora 0: una marca
/// tomada a tiempo en un teléfono sin señal todavía vale cuando llegue.
fn fill(c: &Connection, id: &str) -> Result<()> {
    let Some(x) = act(c, id)? else { return Ok(()) };
    let people = c
        .prepare("SELECT id, cordada FROM people WHERE active = 1")?
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (person, cordada) in people {
        if called(c, &x.cordada, &person, cordada.as_deref())? {
            c.execute(
                "INSERT INTO asistencia (acto, persona, estado, por) VALUES (?1, ?2, 'ausente', 'Al cerrar la lista') ON CONFLICT DO UPDATE SET
                   por = 'Al cerrar la lista', marcado = 0,
                   estado = CASE WHEN asiste = 0 AND excusa <> '' THEN 'justificado' ELSE 'ausente' END, motivo = CASE WHEN asiste = 0 THEN excusa ELSE '' END
                 WHERE estado IS NULL",
                [id, &person],
            )?;
        }
    }
    Ok(())
}

fn mark(c: &Connection, a: &Access, m: &Paso, now: i64) -> Result<std::result::Result<(), &'static str>> {
    let write = a.can(Permiso::Asistencia).write;
    if write == Scope::Nada {
        return Ok(Err("Tu cargo no permite pasar lista"));
    }
    let Some(x) = act(c, &m.acto)? else { return Ok(Err("Esa lista no existe en el servidor")) };
    let Some(cordada) = member(c, &m.persona)? else { return Ok(Err("Una persona de la lista ya no tiene acceso")) };
    if !reaches(a, write, cordada.as_deref()) {
        return Ok(Err("Solo puedes pasar lista a tu cordada"));
    }
    if write != Scope::Todo && !called(c, &x.cordada, &m.persona, cordada.as_deref())? {
        return Ok(Err("Esa actividad no cita a esta persona"));
    }
    if x.estado == Estado::Anulado {
        return Ok(Err("Esa actividad se anuló"));
    }
    let at = m.at.min(now + 60_000);
    let old: Option<(Option<String>, i64)> = c.prepare_cached("SELECT estado, marcado FROM asistencia WHERE acto = ?1 AND persona = ?2")?.query_row([&m.acto, &m.persona], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
    if old.as_ref().is_some_and(|o| at <= o.1) {
        return Ok(Ok(()));
    }
    if let Some(end) = x.cerrado.filter(|_| x.estado == Estado::Cerrado) {
        if write != Scope::Todo && at > end {
            return Ok(Err("La lista ya está cerrada: pide la corrección a planificación"));
        }
        let Some(s) = m.estado else { return Ok(Err("En una lista cerrada cada persona debe quedar marcada")) };
        note(c, a, "marca_tras_cierre", &m.persona, &format!("{}: {}", x.titulo, s.text()), now)?;
    }
    let motivo = tidy(&m.motivo, 300);
    c.execute(
        "INSERT INTO asistencia (acto, persona, estado, motivo, marcado, por) VALUES (?1,?2,?3,?4,?5,?6)
         ON CONFLICT DO UPDATE SET estado=excluded.estado, motivo=excluded.motivo, marcado=excluded.marcado, por=excluded.por",
        params![m.acto, m.persona, m.estado.map(Marca::text), motivo, at, a.signature()],
    )?;
    Ok(Ok(()))
}

fn answer(c: &Connection, a: &Access, r: &Respuesta, now: i64) -> Result<std::result::Result<(), &'static str>> {
    let Some(x) = act(c, &r.acto)? else { return Ok(Err("Esa citación ya no existe")) };
    if a.id.is_empty() || !called(c, &x.cordada, &a.id, a.cordada.as_deref())? {
        return Ok(Err("Esa citación no es para ti"));
    }
    if x.estado == Estado::Anulado {
        return Ok(Ok(()));
    }
    let at = r.at.min(now + 60_000);
    if x.cerrado.is_some_and(|end| at > end) {
        return Ok(Err("La lista ya está cerrada"));
    }
    c.execute(
        "INSERT INTO asistencia (acto, persona, asiste, excusa, respondido) VALUES (?1,?2,?3,?4,?5)
         ON CONFLICT DO UPDATE SET asiste=excluded.asiste, excusa=excluded.excusa, respondido=excluded.respondido WHERE excluded.respondido > respondido",
        params![r.acto, a.id, r.asiste, if r.asiste { String::new() } else { tidy(&r.motivo, 300) }, at],
    )?;
    // Avisó a tiempo, sin señal, y la lista se cerró antes de que llegara.
    if x.estado == Estado::Cerrado {
        c.execute("UPDATE asistencia SET estado = 'justificado', motivo = excusa WHERE acto = ?1 AND persona = ?2 AND marcado = 0 AND asiste = 0 AND excusa <> ''", [&r.acto, &a.id])?;
    }
    Ok(Ok(()))
}

/// Lo que puede ver esta persona: siempre lo suyo.
pub fn book(c: &Connection, a: &Access) -> Result<Libro> {
    let read_scope = a.can(Permiso::Asistencia).read;
    let marcas = c
        .prepare("SELECT s.acto, s.persona, s.estado, s.motivo, s.marcado, s.por, s.asiste, s.excusa, p.cordada FROM asistencia s JOIN people p ON p.id = s.persona ORDER BY s.acto, s.persona")?
        .query_map([], |r| {
            Ok((
                Fila {
                    acto: r.get(0)?, persona: r.get(1)?, estado: r.get::<_, Option<String>>(2)?.as_deref().and_then(Marca::parse), motivo: r.get(3)?, marcado: r.get(4)?,
                    por: r.get(5)?, asiste: r.get(6)?, excusa: r.get(7)?,
                },
                r.get::<_, Option<String>>(8)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?
        .into_iter()
        .filter(|(f, cordada)| f.persona == a.id || reaches(a, read_scope, cordada.as_deref()))
        .map(|x| x.0)
        .collect::<Vec<_>>();
    let listed: BTreeSet<&str> = marcas.iter().map(|m| m.acto.as_str()).collect();
    let actos = c
        .prepare("SELECT id, titulo, tipo, inicio, duracion, lugar, objeto, equipo, cordada, obliga, estado, actualizado, cerrado, por FROM actos ORDER BY inicio DESC")?
        .query_map([], read)?
        .collect::<rusqlite::Result<Vec<_>>>()?
        .into_iter()
        .filter(|x| read_scope == Scope::Todo || listed.contains(x.id.as_str()) || (!a.id.is_empty() && (a.equipos.contains(&x.cordada.as_str()) || (!x.cordada.starts_with('@') && (x.cordada == ALL || x.cordada == a.cordada.as_deref().unwrap_or(COMMAND))))))
        .collect();
    Ok(Libro { rev: cargos::rev(c)?, actos, marcas })
}
