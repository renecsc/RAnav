//! Activaciones por fase: en qué va cada una, quién puede ir y quién va.
//!
//! El mando confirma cada fase según lo que indique el Sistema Nacional de Operaciones: aquí nada avanza solo.

use crate::avisos::{self, Level, NewAlert, Point};
use crate::cargos::{self, Permiso};
use crate::equipo::{tidy, Access, Scope, ALL, COMMAND};
use crate::perfiles::{note, Cofre, Paso};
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
-- El archivo va cifrado en la carpeta de documentos.
CREATE TABLE IF NOT EXISTS anexos (
  id TEXT PRIMARY KEY, activacion TEXT NOT NULL REFERENCES activaciones(id), nombre TEXT NOT NULL, mime TEXT NOT NULL, creado INTEGER NOT NULL, por TEXT NOT NULL);
-- Actas y formularios. Lo escrito va cifrado: puede nombrar a la persona buscada y su estado.
CREATE TABLE IF NOT EXISTS formularios (
  id TEXT PRIMARY KEY, activacion TEXT NOT NULL REFERENCES activaciones(id), tipo TEXT NOT NULL, datos BLOB NOT NULL, creado INTEGER NOT NULL, actualizado INTEGER NOT NULL, por TEXT NOT NULL);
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
const SIN_ALERTAS: (u16, &str) = (403, "Tu cargo no permite enviar alertas: elige «No avisar»");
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
    pub anexos: Vec<Anexo>,
}

#[derive(Serialize)]
pub struct Anexo {
    pub id: String,
    pub nombre: String,
    pub mime: String,
    pub creado: i64,
    pub por: String,
}

#[derive(Serialize)]
pub struct Cambio {
    pub id: String,
    pub fase: String,
    pub mensaje: String,
    pub at: i64,
    pub por: String,
    /// Personas que dieron el «Enterado» en esta fase. Quien no es del mando solo se ve a sí mismo.
    pub enterados: Vec<String>,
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
                operacion: r.get(7)?, creada: r.get(8)?, fases: vec![], personas: vec![], anexos: vec![],
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let at: HashMap<String, usize> = l.iter().enumerate().map(|(i, x)| (x.id.clone(), i)).collect();
    let mut st = c.prepare("SELECT activacion, id, fase, mensaje, at, por FROM fases ORDER BY n")?;
    let mut rows = st.query([])?;
    while let Some(r) = rows.next()? {
        if let Some(&i) = at.get(&r.get::<_, String>(0)?) {
            l[i].fases.push(Cambio { id: r.get(1)?, fase: r.get(2)?, mensaje: r.get(3)?, at: r.get(4)?, por: r.get(5)?, enterados: vec![] });
        }
    }
    // Una fase y su alerta comparten identificador: el «Enterado» vale por cualquiera de los dos caminos.
    let mut st = c.prepare("SELECT f.activacion, f.id, k.person FROM fases f JOIN acks k ON k.alert = f.id AND k.seen IS NOT NULL JOIN people p ON p.id = k.person WHERE ?1 OR k.person = ?2 ORDER BY k.person")?;
    let mut rows = st.query(params![all, a.id])?;
    while let Some(r) = rows.next()? {
        let Some(&i) = at.get(&r.get::<_, String>(0)?) else { continue };
        let id: String = r.get(1)?;
        if let Some(f) = l[i].fases.iter_mut().find(|f| f.id == id) {
            f.enterados.push(r.get(2)?);
        }
    }
    let mut st = c.prepare("SELECT activacion, id, nombre, mime, creado, por FROM anexos ORDER BY creado, id")?;
    let mut rows = st.query([])?;
    while let Some(r) = rows.next()? {
        if let Some(&i) = at.get(&r.get::<_, String>(0)?) {
            l[i].anexos.push(Anexo { id: r.get(1)?, nombre: r.get(2)?, mime: r.get(3)?, creado: r.get(4)?, por: r.get(5)? });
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
    /// Al abrirla en monitoreo, con qué fuerza avisar al mando. Sin esto no suena en ningún teléfono.
    #[serde(default)]
    pub avisar: Option<Level>,
}

/// Crea una activación, en monitoreo, o corrige sus datos.
pub fn save(c: &mut Connection, a: &Access, d: &Datos, now: i64) -> Paso<()> {
    if !leads(a) {
        return Ok(Err(SOLO_JEFES));
    }
    if d.avisar.is_some() && !avisos::commands(a) {
        return Ok(Err(SIN_ALERTAS));
    }
    let (nombre, lugar) = (tidy(&d.nombre, 80), tidy(&d.lugar, 120));
    if nombre.is_empty() {
        return Ok(Err((400, "Escribe el nombre del incidente")));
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
        if let Some(level) = d.avisar {
            if let Err(m) = announce(&tx, a, &d.id, &d.id, level, "fase de monitoreo", "", now)? {
                return Ok(Err((400, m)));
            }
        }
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
        return Ok(Err(SIN_ALERTAS));
    }
    let Some(name) = fase(&p.fase) else { return Ok(Err((400, "Esa fase no existe"))) };
    if uuid::Uuid::parse_str(&p.id).is_err() {
        return Ok(Err((400, "Identificador no válido")));
    }
    let tx = c.transaction()?;
    let found: Option<(String, String, Option<String>)> =
        tx.query_row("SELECT nombre, fase, operacion FROM activaciones WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional()?;
    let Some((nombre, now_in, op)) = found else { return Ok(Err(NO_EXISTE)) };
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
        let state = if p.fase == "cerrada" { "activación cerrada".into() } else { format!("fase de {}", name.to_lowercase()) };
        if let Err(m) = announce(&tx, a, id, &p.id, level, &state, &mensaje, now)? {
            return Ok(Err((400, m)));
        }
    }
    note(&tx, a, "fase", "", &format!("{nombre}: {name}"), now)?;
    cargos::bump(&tx)?;
    tx.commit()?;
    Ok(Ok(()))
}

/// Avisa de una fase: a todo el grupo si ya conoce la activación; si no, solo al mando.
#[allow(clippy::too_many_arguments)]
fn announce(c: &Connection, a: &Access, id: &str, change: &str, level: Level, state: &str, mensaje: &str, now: i64) -> Result<std::result::Result<(), &'static str>> {
    let (nombre, lugar, lat, lon, known): (String, String, Option<f64>, Option<f64>, bool) =
        c.query_row(&format!("SELECT nombre, lugar, lat, lon, {DEL_GRUPO} FROM activaciones a WHERE id = ?1"), [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?;
    let place = if lugar.is_empty() { String::new() } else { format!(", {lugar}") };
    let text = format!("{nombre}{place}: {state}.{}{mensaje}", if mensaje.is_empty() { "" } else { " " });
    let n = NewAlert { id: change.into(), level, text, cordada: if known { ALL } else { COMMAND }.into(), pos: lat.zip(lon).map(|(lat, lon)| Point { lat, lon }), activacion: Some(id.into()) };
    avisos::send(c, a, &n, now)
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
    /// Así responden los teléfonos con la 0.11.
    #[serde(default)]
    pub disponible: Option<bool>,
    #[serde(default)]
    pub estado: Option<Dicho>,
    /// Fase a la que responde. Sin esto, la que esté en curso.
    #[serde(default)]
    pub fase: Option<String>,
    #[serde(default)]
    pub nota: String,
    /// Hora del teléfono: se puede responder sin señal.
    pub at: i64,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Dicho {
    Disponible,
    NoDisponible,
    /// Leyó el aviso. En alerta significa además que todavía no dice si puede ir.
    Enterado,
    /// El mando deshace una respuesta mal anotada.
    SinRespuesta,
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
        let say = r.estado.or(r.disponible.map(|d| if d { Dicho::Disponible } else { Dicho::NoDisponible }));
        let phase: Option<(String, String)> = tx
            .prepare_cached("SELECT id, fase FROM fases WHERE activacion = ?1 AND (?2 IS NULL OR id = ?2) ORDER BY n DESC LIMIT 1")?
            .query_row(params![r.activacion, r.fase], |x| Ok((x.get(0)?, x.get(1)?)))
            .optional()?;
        let (Some(say), Some((phase, kind))) = (say, phase) else {
            out.push(Rechazo { id: r.activacion, error: "La respuesta no es válida" });
            continue;
        };
        // Un reloj adelantado no debe ganar para siempre.
        let at = r.at.min(now);
        let mut changed = match say {
            Dicho::Enterado => tx.execute(
                "INSERT INTO acks SELECT ?1, id, ?3, ?3 FROM people WHERE id = ?2 ON CONFLICT DO UPDATE SET received = MIN(received, excluded.received), seen = excluded.seen WHERE seen IS NULL",
                params![phase, who, at],
            )?,
            Dicho::SinRespuesta => tx.execute("UPDATE acks SET seen = NULL WHERE alert = ?1 AND person = ?2 AND seen IS NOT NULL AND seen < ?3", params![phase, who, at])?,
            _ => 0,
        };
        // Fuera de la alerta, «Enterado» no cambia lo que la persona dijo sobre si puede ir.
        let available = match say {
            Dicho::Disponible => Some(Some(true)),
            Dicho::NoDisponible => Some(Some(false)),
            _ => (kind == "alerta").then_some(None),
        };
        if let Some(available) = available {
            changed += tx.execute(
                "INSERT INTO convocados (activacion, persona, disponible, nota, respondido) SELECT ?1, id, ?3, ?4, ?5 FROM people WHERE id = ?2
                 ON CONFLICT DO UPDATE SET disponible = excluded.disponible, nota = excluded.nota, respondido = excluded.respondido WHERE excluded.respondido > respondido",
                params![r.activacion, who, available, tidy(&r.nota, 200), at],
            )?;
        }
        if changed > 0 && who != a.id {
            let text = match say { Dicho::Disponible => "Disponible", Dicho::NoDisponible => "No disponible", Dicho::Enterado => "Enterado", Dicho::SinRespuesta => "Sin respuesta" };
            note(&tx, a, "disponibilidad", who, text, now)?;
        }
    }
    cargos::bump(&tx)?;
    tx.commit()?;
    Ok(out)
}

// ---------- Anexos ----------

const MAX_ANEXOS: i64 = 30;

/// Revisa que se pueda anexar antes de recibir el archivo entero en el disco.
pub fn may_attach(c: &Connection, a: &Access, id: &str) -> Paso<()> {
    if !leads(a) {
        return Ok(Err((403, "Los documentos los anexa quien lleva la activación")));
    }
    if !c.prepare("SELECT 1 FROM activaciones WHERE id = ?1")?.exists([id])? {
        return Ok(Err(NO_EXISTE));
    }
    if c.query_row("SELECT COUNT(*) FROM anexos WHERE activacion = ?1", [id], |r| r.get::<_, i64>(0))? >= MAX_ANEXOS {
        return Ok(Err((409, "Ya hay 30 documentos anexos: quita alguno antes de agregar otro")));
    }
    Ok(Ok(()))
}

pub fn attach(c: &mut Connection, a: &Access, id: &str, file: &str, nombre: &str, mime: &str, now: i64) -> Paso<()> {
    let tx = c.transaction()?;
    if let Err(e) = may_attach(&tx, a, id)? {
        return Ok(Err(e));
    }
    let nombre = tidy(nombre, 120);
    let nombre = if nombre.is_empty() { "Documento".into() } else { nombre };
    tx.execute("INSERT INTO anexos VALUES (?1,?2,?3,?4,?5,?6)", params![file, id, nombre, mime, now, a.signature()])?;
    note(&tx, a, "anexo", "", &nombre, now)?;
    cargos::bump(&tx)?;
    tx.commit()?;
    Ok(Ok(()))
}

/// Tipo del archivo, si esta persona puede ver la activación.
pub fn attachment(c: &Connection, a: &Access, file: &str) -> Result<Option<String>> {
    Ok(c.query_row(&format!("SELECT x.mime FROM anexos x JOIN activaciones a ON a.id = x.activacion WHERE x.id = ?1 AND (?2 OR {DEL_GRUPO})"), params![file, follows(a)], |r| r.get(0)).optional()?)
}

pub fn detach(c: &mut Connection, a: &Access, file: &str, now: i64) -> Paso<()> {
    if !leads(a) {
        return Ok(Err((403, "Los documentos los quita quien lleva la activación")));
    }
    let tx = c.transaction()?;
    let Some(nombre) = tx.query_row("SELECT nombre FROM anexos WHERE id = ?1", [file], |r| r.get::<_, String>(0)).optional()? else {
        return Ok(Err((404, "Ese documento ya no existe")));
    };
    tx.execute("DELETE FROM anexos WHERE id = ?1", [file])?;
    note(&tx, a, "quita_anexo", "", &nombre, now)?;
    cargos::bump(&tx)?;
    tx.commit()?;
    Ok(Ok(()))
}

// ---------- Actas y formularios ----------

const FORMULARIOS: [&str; 9] = ["acta", "am1", "ac3", "ac3b", "ac7", "o8", "o9", "r1", "r2"];
const SOLO_MANDO: (u16, &str) = (403, "Las actas y los formularios los lleva el mando");
const SIN_LLAVE: (u16, &str) = (503, "Falta la llave de los documentos en el servidor (salud.clave)");

#[derive(Serialize, Deserialize)]
pub struct Formulario {
    /// Lo elige quien lo crea: repetir el envío no lo duplica.
    pub id: String,
    pub tipo: String,
    /// Lo escrito en cada casilla.
    pub datos: std::collections::BTreeMap<String, String>,
    #[serde(default, skip_deserializing)]
    pub creado: i64,
    /// Al guardar, la versión que se estaba editando; 0 si es nuevo.
    #[serde(default)]
    pub actualizado: i64,
    #[serde(default, skip_deserializing)]
    pub por: String,
}

pub fn forms(c: &Connection, v: &Cofre, a: &Access, id: &str) -> Paso<Vec<Formulario>> {
    if !follows(a) {
        return Ok(Err(SOLO_MANDO));
    }
    let rows = c
        .prepare("SELECT id, tipo, datos, creado, actualizado, por FROM formularios WHERE activacion = ?1 ORDER BY creado, id")?
        .query_map([id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Vec<u8>>(2)?, r.get(3)?, r.get(4)?, r.get(5)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut out = vec![];
    for (id, tipo, datos, creado, actualizado, por) in rows {
        let Some(plain) = v.unseal(&id, &datos)? else { return Ok(Err(SIN_LLAVE)) };
        out.push(Formulario { datos: serde_json::from_slice(&plain)?, id, tipo, creado, actualizado, por });
    }
    Ok(Ok(out))
}

/// Devuelve la versión guardada.
pub fn save_form(c: &mut Connection, v: &Cofre, a: &Access, id: &str, f: &Formulario, now: i64) -> Paso<i64> {
    if !follows(a) {
        return Ok(Err(SOLO_MANDO));
    }
    if uuid::Uuid::parse_str(&f.id).is_err() || !FORMULARIOS.contains(&f.tipo.as_str()) {
        return Ok(Err((400, "El formulario no es válido")));
    }
    let plain = serde_json::to_vec(&f.datos)?;
    if plain.len() > 200_000 {
        return Ok(Err((400, "El formulario es demasiado largo")));
    }
    let tx = c.transaction()?;
    let Some(nombre) = tx.query_row("SELECT nombre FROM activaciones WHERE id = ?1", [id], |r| r.get::<_, String>(0)).optional()? else { return Ok(Err(NO_EXISTE)) };
    let old: Option<(String, String, i64)> = tx.query_row("SELECT activacion, tipo, actualizado FROM formularios WHERE id = ?1", [&f.id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional()?;
    if let Some((activation, tipo, at)) = &old {
        if activation != id || *tipo != f.tipo {
            return Ok(Err((400, "El formulario no es válido")));
        }
        if *at != f.actualizado {
            return Ok(Err((409, "Otra persona guardó cambios en este formulario. Copia lo tuyo, vuelve a abrirlo y complétalo")));
        }
    } else if f.actualizado != 0 {
        return Ok(Err((404, "Ese formulario ya no existe")));
    }
    let Some(sealed) = v.seal(&f.id, &plain)? else { return Ok(Err(SIN_LLAVE)) };
    // Siempre avanza, aunque dos cambios caigan en el mismo milisegundo.
    let at = now.max(old.as_ref().map_or(0, |o| o.2 + 1));
    tx.execute(
        "INSERT INTO formularios VALUES (?1,?2,?3,?4,?5,?5,?6) ON CONFLICT(id) DO UPDATE SET datos = excluded.datos, actualizado = excluded.actualizado, por = excluded.por",
        params![f.id, id, f.tipo, sealed, at, a.signature()],
    )?;
    if old.is_none() {
        note(&tx, a, "formulario", "", &format!("{nombre}: {}", f.tipo), now)?;
    }
    cargos::bump(&tx)?;
    tx.commit()?;
    Ok(Ok(at))
}

pub fn drop_form(c: &mut Connection, a: &Access, form: &str, now: i64) -> Paso<()> {
    if !follows(a) {
        return Ok(Err(SOLO_MANDO));
    }
    let tx = c.transaction()?;
    let Some(text) = tx.query_row("SELECT a.nombre || ': ' || f.tipo FROM formularios f JOIN activaciones a ON a.id = f.activacion WHERE f.id = ?1", [form], |r| r.get::<_, String>(0)).optional()? else {
        return Ok(Err((404, "Ese formulario ya no existe")));
    };
    tx.execute("DELETE FROM formularios WHERE id = ?1", [form])?;
    note(&tx, a, "quita_formulario", "", &text, now)?;
    cargos::bump(&tx)?;
    tx.commit()?;
    Ok(Ok(()))
}
