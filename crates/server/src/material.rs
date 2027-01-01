//! Material del grupo: inventario, bitácoras de uso y revisión, y hojas de cargo.
//!
//! Las bitácoras se llenan a menudo sin señal. Una anotación no se cambia ni se borra: si está mal, se anula con su motivo.
//! El estado de un artículo sale de la última anotación válida según la hora en que se hizo, así que da lo mismo
//! en qué orden lleguen o si llegan dos veces.

use crate::cargos::{self, Permiso};
use crate::equipo::{tidy, Access, Scope};
use crate::perfiles::{cordada_of, date, note, reaches, Paso, NO_EXISTE, SIN_PERMISO};
use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS categorias (id TEXT PRIMARY KEY, nombre TEXT NOT NULL, encargado TEXT, orden INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS articulos (
  id TEXT PRIMARY KEY, codigo TEXT NOT NULL, nombre TEXT NOT NULL, categoria TEXT NOT NULL REFERENCES categorias(id), accesorios TEXT NOT NULL, cantidad INTEGER, peso REAL,
  ubicacion TEXT NOT NULL, notas TEXT NOT NULL, estado TEXT NOT NULL DEFAULT 'servicio', proximo TEXT NOT NULL DEFAULT '', fijado INTEGER NOT NULL DEFAULT 0, creado INTEGER NOT NULL, actualizado INTEGER NOT NULL, por TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS bitacora (
  id TEXT PRIMARY KEY, articulo TEXT NOT NULL REFERENCES articulos(id), tipo TEXT NOT NULL, fecha TEXT NOT NULL, at INTEGER NOT NULL, motivo TEXT NOT NULL, horas REAL NOT NULL, incidente INTEGER NOT NULL,
  detalle TEXT NOT NULL, proximo TEXT NOT NULL, queda TEXT NOT NULL, unidades TEXT NOT NULL, por TEXT NOT NULL, por_id TEXT NOT NULL, recibido INTEGER NOT NULL,
  anulada TEXT NOT NULL DEFAULT '', visto TEXT NOT NULL DEFAULT '', visto_at INTEGER);
CREATE INDEX IF NOT EXISTS bitacora_articulo ON bitacora(articulo, at);
-- Cada entrega es una versión nueva de la hoja: la última es la vigente y las anteriores son la historia.
CREATE TABLE IF NOT EXISTS hojas_cargo (
  id TEXT PRIMARY KEY, persona TEXT NOT NULL REFERENCES people(id), version INTEGER NOT NULL, items TEXT NOT NULL, nota TEXT NOT NULL, at INTEGER NOT NULL, por TEXT NOT NULL, recibida INTEGER, UNIQUE (persona, version));
INSERT INTO categorias SELECT * FROM (VALUES
  ('cuerdas', 'Material de cuerdas', 'rescate_tecnico', 1), ('comunicaciones', 'Equipo de comunicaciones', 'telecomunicaciones', 2), ('navegacion', 'Equipo de navegación', NULL, 3),
  ('medico', 'Equipamiento médico', 'salud', 4), ('campamento', 'Equipamiento de campamento', NULL, 5), ('puesto', 'Equipamiento de puesto de mando', NULL, 6), ('bolsos', 'Bolsos, mochilas y otros', NULL, 7))
  WHERE NOT EXISTS (SELECT 1 FROM categorias);
";

// ---------- Categorías ----------

#[derive(Clone, Serialize, Deserialize)]
pub struct Categoria {
    #[serde(default)]
    pub id: String,
    pub nombre: String,
    /// Cargo que puede anotar en sus bitácoras.
    #[serde(default)]
    pub encargado: Option<String>,
}

fn categories(c: &Connection) -> Result<Vec<Categoria>> {
    Ok(c.prepare_cached("SELECT id, nombre, encargado FROM categorias ORDER BY orden, nombre")?
        .query_map([], |r| Ok(Categoria { id: r.get(0)?, nombre: r.get(1)?, encargado: r.get(2)? }))?
        .collect::<rusqlite::Result<_>>()?)
}

/// Categorías que esta persona tiene a cargo por alguno de sus cargos vigentes.
fn in_charge(c: &Connection, a: &Access) -> Result<BTreeSet<String>> {
    if a.id.is_empty() {
        return Ok(BTreeSet::new());
    }
    Ok(c.prepare_cached(
        "SELECT t.id FROM categorias t JOIN cargos g ON g.id = t.encargado AND g.activo = 1
         WHERE t.encargado = (SELECT role FROM people WHERE id = ?1) OR t.encargado IN (SELECT cargo FROM persona_cargo WHERE persona = ?1 AND hasta IS NULL)",
    )?
    .query_map([&a.id], |r| r.get(0))?
    .collect::<rusqlite::Result<_>>()?)
}

/// Compara nombres y códigos como los escribe la gente: sin importar mayúsculas, tildes ni espacios.
fn key(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .filter_map(|c| match c {
            'á' => Some('a'), 'é' => Some('e'), 'í' => Some('i'), 'ó' => Some('o'), 'ú' | 'ü' => Some('u'),
            c if c.is_alphanumeric() => Some(c),
            _ => None,
        })
        .collect()
}

/// Categoría que más se parece al título de una sección, por sus palabras propias: «EQUIPO DE NAVEGACIONES» es «Equipo de navegación».
pub fn suggest(c: &Connection, titles: &[String]) -> Result<Vec<Option<String>>> {
    let words = |s: &str| -> BTreeSet<String> {
        s.split(|c: char| !c.is_alphanumeric())
            .map(key)
            .filter(|w| w.len() > 3 && !["equipo", "equipamiento", "material", "otros"].contains(&w.as_str()))
            .map(|w| w.chars().take(6).collect())
            .collect()
    };
    let all: Vec<_> = categories(c)?.into_iter().map(|k| (words(&k.nombre), key(&k.nombre), k.id)).collect();
    Ok(titles
        .iter()
        .map(|t| {
            let (w, k) = (words(t), key(t));
            all.iter().find(|x| x.1 == k).or_else(|| all.iter().filter(|x| !x.0.is_disjoint(&w)).max_by_key(|x| x.0.intersection(&w).count())).map(|x| x.2.clone())
        })
        .collect())
}

pub fn save_category(c: &mut Connection, a: &Access, mut k: Categoria, now: i64) -> Paso<String> {
    if a.can(Permiso::Inventario).write != Scope::Todo {
        return Ok(Err(SIN_PERMISO));
    }
    let tx = c.transaction()?;
    k.nombre = tidy(&k.nombre, 60);
    if key(&k.nombre).is_empty() {
        return Ok(Err((400, "Escribe el nombre de la categoría")));
    }
    if categories(&tx)?.iter().any(|x| x.id != k.id && key(&x.nombre) == key(&k.nombre)) {
        return Ok(Err((400, "Ya hay una categoría con ese nombre")));
    }
    let k_charge = k.encargado.filter(|x| !x.is_empty());
    if let Some(g) = &k_charge {
        if !tx.prepare("SELECT 1 FROM cargos WHERE id = ?1 AND activo = 1")?.exists([g])? {
            return Ok(Err((400, "Ese cargo ya no existe")));
        }
    }
    if k.id.is_empty() {
        k.id = uuid::Uuid::new_v4().to_string();
        tx.execute("INSERT INTO categorias VALUES (?1, ?2, ?3, (SELECT COALESCE(MAX(orden), 0) + 1 FROM categorias))", params![k.id, k.nombre, k_charge])?;
    } else if tx.execute("UPDATE categorias SET nombre = ?2, encargado = ?3 WHERE id = ?1", params![k.id, k.nombre, k_charge])? == 0 {
        return Ok(Err((404, "Esa categoría ya no existe")));
    }
    note(&tx, a, "categoria", "", &k.nombre, now)?;
    cargos::bump(&tx)?;
    tx.commit()?;
    Ok(Ok(k.id))
}

// ---------- Artículos ----------

const ESTADOS: [&str; 3] = ["servicio", "revision", "baja"];

/// Lo que se guarda de un artículo. `estado` y `proximo` solo van cuando alguien los cambia a mano: si no, mandan las bitácoras.
#[derive(Clone, Deserialize)]
pub struct Articulo {
    #[serde(default)]
    pub id: String,
    pub codigo: String,
    pub nombre: String,
    pub categoria: String,
    #[serde(default)]
    pub accesorios: String,
    /// Falta cuando no se cuenta por unidades.
    #[serde(default)]
    pub cantidad: Option<i64>,
    /// Kilos de cada unidad.
    #[serde(default)]
    pub peso: Option<f64>,
    /// Lugar o código del bolso en que va.
    #[serde(default)]
    pub ubicacion: String,
    #[serde(default)]
    pub notas: Option<String>,
    #[serde(default)]
    pub estado: Option<String>,
    #[serde(default)]
    pub proximo: Option<String>,
}

fn codes(c: &Connection) -> Result<BTreeMap<String, String>> {
    Ok(c.prepare("SELECT codigo, id FROM articulos")?
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?
        .into_iter()
        .map(|(k, id)| (key(&k), id))
        .collect())
}

/// Guarda uno o muchos artículos: o entran todos o ninguno. Los que no traen id se reconocen por su código.
pub fn save_items(c: &mut Connection, a: &Access, list: Vec<Articulo>, now: i64) -> std::result::Result<Vec<String>, (u16, String)> {
    let fail = |e: anyhow::Error| { tracing::error!("{e:#}"); (500, "No se pudo guardar el inventario".to_string()) };
    if a.can(Permiso::Inventario).write != Scope::Todo {
        return Err((SIN_PERMISO.0, SIN_PERMISO.1.into()));
    }
    let tx = c.transaction().map_err(|e| fail(e.into()))?;
    let mut known = codes(&tx).map_err(fail)?;
    let cats: BTreeSet<String> = categories(&tx).map_err(fail)?.into_iter().map(|k| k.id).collect();
    let many = list.len() > 1;
    let mut out = vec![];
    for mut x in list {
        x.codigo = tidy(&x.codigo, 30);
        x.nombre = tidy(&x.nombre, 160);
        let bad = |m: &str| Err((400, if many { format!("{}: {m}", if x.codigo.is_empty() { &x.nombre } else { &x.codigo }) } else { m.to_string() }));
        if key(&x.codigo).is_empty() {
            return bad("Falta el número de inventario");
        }
        if x.nombre.is_empty() {
            return bad("Falta la descripción");
        }
        if !cats.contains(&x.categoria) {
            return bad("Elige una categoría");
        }
        if x.cantidad.is_some_and(|n| !(0..=100_000).contains(&n)) {
            return bad("La cantidad no es válida");
        }
        if x.peso.is_some_and(|p| !(0.0..=10_000.0).contains(&p)) {
            return bad("El peso no es válido");
        }
        if x.estado.as_deref().is_some_and(|e| !ESTADOS.contains(&e)) || x.proximo.as_deref().is_some_and(|d| !date(d)) {
            return bad("El estado o la fecha de control no son válidos");
        }
        let same = known.get(&key(&x.codigo)).cloned();
        if !x.id.is_empty() && same.as_ref().is_some_and(|i| *i != x.id) {
            return bad("Ese número de inventario ya lo tiene otro artículo");
        }
        let id = if x.id.is_empty() { same } else { Some(x.id.clone()) };
        let id = save_item(&tx, a, &x, id, now).map_err(fail)?.ok_or((404, "Ese artículo ya no existe".to_string()))?;
        known.insert(key(&x.codigo), id.clone());
        out.push(id);
    }
    let what = if many { format!("{} artículos", out.len()) } else { String::new() };
    if many {
        note(&tx, a, "importa_inventario", "", &what, now).map_err(fail)?;
    }
    cargos::bump(&tx).map_err(fail)?;
    tx.commit().map_err(|e| fail(e.into()))?;
    Ok(out)
}

fn save_item(c: &Connection, a: &Access, x: &Articulo, id: Option<String>, now: i64) -> Result<Option<String>> {
    let (accesorios, ubicacion) = (tidy(&x.accesorios, 300), tidy(&x.ubicacion, 80));
    let notas = x.notas.as_ref().map(|n| n.trim().chars().take(1000).collect::<String>());
    let id = match id {
        Some(id) => {
            let n = c.execute(
                "UPDATE articulos SET codigo=?2, nombre=?3, categoria=?4, accesorios=?5, cantidad=?6, peso=?7, ubicacion=?8, notas=COALESCE(?9, notas), actualizado=?10, por=?11 WHERE id=?1",
                params![id, x.codigo, x.nombre, x.categoria, accesorios, x.cantidad, x.peso, ubicacion, notas, now, a.signature()],
            )?;
            if n == 0 {
                return Ok(None);
            }
            id
        }
        None => {
            let id = uuid::Uuid::new_v4().to_string();
            c.execute(
                "INSERT INTO articulos (id, codigo, nombre, categoria, accesorios, cantidad, peso, ubicacion, notas, creado, actualizado, por) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?10,?11)",
                params![id, x.codigo, x.nombre, x.categoria, accesorios, x.cantidad, x.peso, ubicacion, notas.unwrap_or_default(), now, a.signature()],
            )?;
            id
        }
    };
    if x.estado.is_some() || x.proximo.is_some() {
        let (estado, proximo) = c.query_row(&format!("SELECT {ESTADO}, {PROXIMO} FROM articulos a WHERE id = ?1"), [&id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        let (e, p) = (x.estado.clone().unwrap_or_else(|| estado.clone()), x.proximo.clone().unwrap_or_else(|| proximo.clone()));
        if e != estado {
            note(c, a, "estado_articulo", "", &format!("{}: {e}", x.codigo), now)?;
        }
        // Lo fijado a mano manda hasta la próxima anotación.
        c.execute("UPDATE articulos SET estado = ?2, proximo = ?3, fijado = ?4 WHERE id = ?1", params![id, e, p, now])?;
    }
    Ok(Some(id))
}

/// Solo lo creado por error: lo que tiene bitácora se da de baja y conserva su historia.
pub fn drop_item(c: &mut Connection, a: &Access, id: &str, now: i64) -> Paso<()> {
    if a.can(Permiso::Inventario).write != Scope::Todo {
        return Ok(Err(SIN_PERMISO));
    }
    let tx = c.transaction()?;
    if tx.prepare("SELECT 1 FROM bitacora WHERE articulo = ?1")?.exists([id])? {
        return Ok(Err((409, "Este artículo ya tiene anotaciones: dalo de baja en vez de eliminarlo")));
    }
    let code: Option<String> = tx.query_row("SELECT codigo FROM articulos WHERE id = ?1", [id], |r| r.get(0)).optional()?;
    let Some(code) = code else { return Ok(Err((404, "Ese artículo ya no existe"))) };
    tx.execute("DELETE FROM articulos WHERE id = ?1", [id])?;
    note(&tx, a, "elimina_articulo", "", &code, now)?;
    cargos::bump(&tx)?;
    tx.commit()?;
    Ok(Ok(()))
}

// ---------- Bitácoras ----------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Tipo {
    Uso,
    Revision,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Unidad {
    pub n: u32,
    #[serde(default)]
    pub marca: String,
    #[serde(default)]
    pub modelo: String,
    #[serde(default)]
    pub serie: String,
    pub bueno: bool,
    #[serde(default)]
    pub detalle: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Entrada {
    pub id: String,
    pub articulo: String,
    pub tipo: Tipo,
    pub fecha: String,
    /// Cuándo se anotó, según el teléfono.
    pub at: i64,
    pub motivo: String,
    #[serde(default)]
    pub horas: f64,
    /// Caída, golpe, roce o sobrecarga: el artículo queda para revisión.
    #[serde(default)]
    pub incidente: bool,
    #[serde(default)]
    pub detalle: String,
    /// Próximo control.
    #[serde(default)]
    pub proximo: String,
    /// Estado en que una revisión deja el artículo.
    #[serde(default)]
    pub queda: String,
    #[serde(default)]
    pub unidades: Vec<Unidad>,
    #[serde(default, skip_deserializing)]
    pub por: String,
    #[serde(default, skip_deserializing)]
    pub por_id: String,
    /// Quién la anuló y por qué.
    #[serde(default, skip_deserializing)]
    pub anulada: String,
    /// Visto bueno de la jefatura.
    #[serde(default, skip_deserializing)]
    pub visto: String,
    #[serde(default, skip_deserializing)]
    pub visto_at: Option<i64>,
}

const MOTIVOS_USO: [&str; 5] = ["entrenamiento", "academia", "emergencia", "servicio", "otro"];
const MOTIVOS_REVISION: [&str; 6] = ["trimestral", "movilizacion", "detalle", "alta", "baja", "otro"];
/// Estado y próximo control vigentes: los de la última anotación válida posterior a lo fijado a mano.
const ESTADO: &str = "COALESCE((SELECT queda FROM bitacora b WHERE b.articulo = a.id AND b.anulada = '' AND b.queda <> '' AND b.at > a.fijado ORDER BY b.at DESC, b.id LIMIT 1), a.estado)";
const PROXIMO: &str = "COALESCE((SELECT proximo FROM bitacora b WHERE b.articulo = a.id AND b.anulada = '' AND b.tipo = 'revision' AND b.at > a.fijado ORDER BY b.at DESC, b.id LIMIT 1), a.proximo)";
const ENTRADA: &str = "b.id, b.articulo, b.tipo, b.fecha, b.at, b.motivo, b.horas, b.incidente, b.detalle, b.proximo, b.queda, b.unidades, b.por, b.por_id, b.anulada, b.visto, b.visto_at";

fn read_entry(r: &rusqlite::Row) -> rusqlite::Result<Entrada> {
    Ok(Entrada {
        id: r.get(0)?, articulo: r.get(1)?, tipo: if r.get::<_, String>(2)? == "uso" { Tipo::Uso } else { Tipo::Revision }, fecha: r.get(3)?, at: r.get(4)?, motivo: r.get(5)?, horas: r.get(6)?,
        incidente: r.get(7)?, detalle: r.get(8)?, proximo: r.get(9)?, queda: r.get(10)?, unidades: serde_json::from_str(&r.get::<_, String>(11)?).unwrap_or_default(), por: r.get(12)?, por_id: r.get(13)?,
        anulada: r.get(14)?, visto: r.get(15)?, visto_at: r.get(16)?,
    })
}

#[derive(Deserialize)]
pub struct Recibida {
    pub hoja: String,
    pub at: i64,
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct Envio {
    pub entradas: Vec<Entrada>,
    pub recibidas: Vec<Recibida>,
}

#[derive(Serialize)]
pub struct Rechazo {
    pub id: String,
    pub error: &'static str,
}

pub fn apply(c: &mut Connection, a: &Access, e: Envio, now: i64) -> Result<Vec<Rechazo>> {
    let tx = c.transaction()?;
    let mine = in_charge(&tx, a)?;
    let mut no = vec![];
    for x in e.entradas {
        let id = x.id.clone();
        if let Err(error) = write_down(&tx, a, &mine, x, now)? {
            no.push(Rechazo { id, error });
        }
    }
    for r in e.recibidas {
        if let Err(error) = receive(&tx, a, &r, now)? {
            no.push(Rechazo { id: r.hoja, error });
        }
    }
    cargos::bump(&tx)?;
    tx.commit()?;
    Ok(no)
}

fn write_down(c: &Connection, a: &Access, mine: &BTreeSet<String>, mut x: Entrada, now: i64) -> Result<std::result::Result<(), &'static str>> {
    let cat: Option<String> = c.prepare_cached("SELECT categoria FROM articulos WHERE id = ?1")?.query_row([&x.articulo], |r| r.get(0)).optional()?;
    let Some(cat) = cat else { return Ok(Err("Ese artículo ya no está en el inventario")) };
    if a.can(Permiso::Bitacoras).write != Scope::Todo && !mine.contains(&cat) {
        return Ok(Err("Tu cargo no permite anotar en la bitácora de este artículo"));
    }
    if uuid::Uuid::parse_str(&x.id).is_err() {
        return Ok(Err("Identificador no válido"));
    }
    if x.fecha.is_empty() || !date(&x.fecha) || !date(&x.proximo) {
        return Ok(Err("Una fecha no es válida"));
    }
    x.detalle = x.detalle.trim().chars().take(1000).collect();
    match x.tipo {
        Tipo::Uso => {
            if !MOTIVOS_USO.contains(&x.motivo.as_str()) || !(0.0..=10_000.0).contains(&x.horas) {
                return Ok(Err("El motivo o las horas de uso no son válidos"));
            }
            if x.incidente && x.detalle.is_empty() {
                return Ok(Err("Describe el incidente: qué pasó y a cuál unidad"));
            }
            (x.unidades, x.proximo, x.queda) = (vec![], String::new(), if x.incidente { "revision".into() } else { String::new() });
        }
        Tipo::Revision => {
            if !MOTIVOS_REVISION.contains(&x.motivo.as_str()) || !ESTADOS.contains(&x.queda.as_str()) {
                return Ok(Err("El motivo o el resultado de la revisión no son válidos"));
            }
            if x.unidades.is_empty() || x.unidades.len() > 200 {
                return Ok(Err("Una revisión lleva entre 1 y 200 unidades"));
            }
            for u in &mut x.unidades {
                for (v, max) in [(&mut u.marca, 60), (&mut u.modelo, 60), (&mut u.serie, 60), (&mut u.detalle, 200)] {
                    *v = tidy(v, max);
                }
            }
            (x.horas, x.incidente) = (0.0, false);
        }
    }
    let tipo = if x.tipo == Tipo::Uso { "uso" } else { "revision" };
    // La misma anotación enviada dos veces es una sola.
    c.execute(
        "INSERT OR IGNORE INTO bitacora (id, articulo, tipo, fecha, at, motivo, horas, incidente, detalle, proximo, queda, unidades, por, por_id, recibido) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)",
        params![x.id, x.articulo, tipo, x.fecha, x.at.min(now + 60_000), x.motivo, x.horas, x.incidente, x.detalle, x.proximo, x.queda, serde_json::to_string(&x.unidades)?, a.signature(), a.id, now],
    )?;
    Ok(Ok(()))
}

/// Anotación con su categoría, si la persona alcanza a verla.
fn entry(c: &Connection, a: &Access, id: &str) -> Result<Option<Entrada>> {
    let found = c
        .query_row(&format!("SELECT {ENTRADA}, t.categoria FROM bitacora b JOIN articulos t ON t.id = b.articulo WHERE b.id = ?1"), [id], |r| Ok((read_entry(r)?, r.get::<_, String>(17)?)))
        .optional()?;
    Ok(match found {
        Some((e, cat)) if a.can(Permiso::Bitacoras).read == Scope::Todo || in_charge(c, a)?.contains(&cat) => Some(e),
        _ => None,
    })
}

const SIN_ENTRADA: (u16, &str) = (404, "Esa anotación ya no existe");

/// La anula quien la hizo o quien lleva el inventario. No se borra: queda a la vista con el motivo.
pub fn cancel(c: &mut Connection, a: &Access, id: &str, motivo: &str, now: i64) -> Paso<()> {
    let tx = c.transaction()?;
    let Some(e) = entry(&tx, a, id)? else { return Ok(Err(SIN_ENTRADA)) };
    if a.can(Permiso::Inventario).write != Scope::Todo && (a.id.is_empty() || e.por_id != a.id) {
        return Ok(Err(SIN_PERMISO));
    }
    let motivo = tidy(motivo, 200);
    if motivo.is_empty() {
        return Ok(Err((400, "Escribe por qué la anulas")));
    }
    if e.anulada.is_empty() {
        tx.execute("UPDATE bitacora SET anulada = ?2 WHERE id = ?1", [id, &format!("{}: {motivo}", a.signature())])?;
        note(&tx, a, "anula_bitacora", "", &motivo, now)?;
        cargos::bump(&tx)?;
    }
    tx.commit()?;
    Ok(Ok(()))
}

/// Segunda firma del formulario: la da una persona distinta de quien revisó.
pub fn approve(c: &mut Connection, a: &Access, id: &str, now: i64) -> Paso<()> {
    let tx = c.transaction()?;
    let Some(e) = entry(&tx, a, id)? else { return Ok(Err(SIN_ENTRADA)) };
    if a.can(Permiso::Inventario).write != Scope::Todo {
        return Ok(Err(SIN_PERMISO));
    }
    if a.id.is_empty() {
        return Ok(Err((403, "Para dar el visto bueno ingresa con tu propio código")));
    }
    if e.por_id == a.id {
        return Ok(Err((403, "El visto bueno lo da una persona distinta de quien hizo la anotación")));
    }
    if !e.anulada.is_empty() {
        return Ok(Err((409, "Esa anotación está anulada")));
    }
    if e.visto.is_empty() {
        tx.execute("UPDATE bitacora SET visto = ?2, visto_at = ?3 WHERE id = ?1", params![id, a.signature(), now])?;
        cargos::bump(&tx)?;
    }
    tx.commit()?;
    Ok(Ok(()))
}

/// Anotaciones de un artículo, o las últimas de todos si no se indica ninguno.
pub fn entries(c: &Connection, a: &Access, articulo: Option<&str>) -> Result<Vec<Entrada>> {
    let all = a.can(Permiso::Bitacoras).read == Scope::Todo;
    let mine = in_charge(c, a)?;
    Ok(c.prepare(&format!("SELECT {ENTRADA}, t.categoria FROM bitacora b JOIN articulos t ON t.id = b.articulo WHERE ?1 IS NULL OR b.articulo = ?1 ORDER BY b.fecha DESC, b.at DESC LIMIT 1000"))?
        .query_map([articulo], |r| Ok((read_entry(r)?, r.get::<_, String>(17)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?
        .into_iter()
        .filter(|(_, cat)| all || mine.contains(cat))
        .map(|x| x.0)
        .collect())
}

// ---------- Lo que lleva cada teléfono ----------

#[derive(Serialize)]
pub struct Vigente {
    pub id: String,
    pub codigo: String,
    pub nombre: String,
    pub categoria: String,
    pub accesorios: String,
    pub cantidad: Option<i64>,
    pub peso: Option<f64>,
    pub ubicacion: String,
    pub notas: String,
    pub estado: String,
    pub proximo: String,
    /// Usos anotados y horas que suman.
    pub usos: i64,
    pub horas: f64,
    pub ultimas: Vec<Entrada>,
    /// La última revisión válida: trae marca, modelo y serie de cada unidad.
    pub revision: Option<Entrada>,
}

#[derive(Serialize)]
pub struct Material {
    pub categorias: Vec<Categoria>,
    pub articulos: Vec<Vigente>,
    /// Categorías en que puede anotar.
    pub anota: BTreeSet<String>,
    /// Su propia hoja de cargo vigente.
    pub hoja: Option<Hoja>,
}

pub fn mine(c: &Connection, a: &Access) -> Result<Material> {
    let charge = in_charge(c, a)?;
    let categorias = categories(c)?;
    let logs = a.can(Permiso::Bitacoras);
    let (all, sees_logs) = (a.can(Permiso::Inventario).read == Scope::Todo || logs.read == Scope::Todo, logs.read == Scope::Todo);
    let anota = if logs.write == Scope::Todo { categorias.iter().map(|k| k.id.clone()).collect() } else { charge.clone() };
    let mut articulos = c
        .prepare_cached(&format!("SELECT id, codigo, nombre, categoria, accesorios, cantidad, peso, ubicacion, notas, {ESTADO}, {PROXIMO} FROM articulos a ORDER BY codigo"))?
        .query_map([], |r| {
            Ok(Vigente {
                id: r.get(0)?, codigo: r.get(1)?, nombre: r.get(2)?, categoria: r.get(3)?, accesorios: r.get(4)?, cantidad: r.get(5)?, peso: r.get(6)?, ubicacion: r.get(7)?, notas: r.get(8)?,
                estado: r.get(9)?, proximo: r.get(10)?, usos: 0, horas: 0.0, ultimas: vec![], revision: None,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    articulos.retain(|x| all || charge.contains(&x.categoria));
    let at: BTreeMap<String, usize> = articulos.iter().enumerate().filter(|(_, x)| sees_logs || charge.contains(&x.categoria)).map(|(i, x)| (x.id.clone(), i)).collect();
    if !at.is_empty() {
        let mut st = c.prepare_cached("SELECT articulo, COUNT(*), SUM(horas) FROM bitacora WHERE tipo = 'uso' AND anulada = '' GROUP BY articulo")?;
        let mut rows = st.query([])?;
        while let Some(r) = rows.next()? {
            if let Some(&i) = at.get(&r.get::<_, String>(0)?) {
                (articulos[i].usos, articulos[i].horas) = (r.get(1)?, r.get(2)?);
            }
        }
        let recent = format!("SELECT {ENTRADA} FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY articulo ORDER BY fecha DESC, at DESC) AS lugar FROM bitacora) b WHERE b.lugar <= 5 ORDER BY b.fecha DESC, b.at DESC");
        for e in c.prepare_cached(&recent)?.query_map([], read_entry)?.collect::<rusqlite::Result<Vec<_>>>()? {
            if let Some(&i) = at.get(&e.articulo) {
                articulos[i].ultimas.push(e);
            }
        }
        let last = format!("SELECT {ENTRADA} FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY articulo ORDER BY at DESC, id) AS lugar FROM bitacora WHERE tipo = 'revision' AND anulada = '') b WHERE b.lugar = 1");
        for e in c.prepare_cached(&last)?.query_map([], read_entry)?.collect::<rusqlite::Result<Vec<_>>>()? {
            if let Some(&i) = at.get(&e.articulo) {
                articulos[i].revision = Some(e);
            }
        }
    }
    let hoja = if a.id.is_empty() { None } else { sheets_of(c, &a.id, 1)?.pop() };
    Ok(Material { categorias, articulos, anota, hoja })
}

// ---------- Hojas de cargo ----------

#[derive(Clone, Serialize, Deserialize)]
pub struct Especie {
    /// Uniforme, equipamiento, fungible u otro.
    pub grupo: String,
    pub especie: String,
    pub tiene: bool,
    #[serde(default)]
    pub talla: String,
    #[serde(default)]
    pub codigo: String,
    #[serde(default)]
    pub obs: String,
}

#[derive(Clone, Serialize)]
pub struct Hoja {
    pub id: String,
    pub persona: String,
    pub version: i64,
    pub items: Vec<Especie>,
    pub nota: String,
    pub at: i64,
    pub por: String,
    /// Cuándo la persona confirmó que recibió lo que dice.
    pub recibida: Option<i64>,
}

#[derive(Deserialize)]
pub struct Entrega {
    pub items: Vec<Especie>,
    #[serde(default)]
    pub nota: String,
    /// Versión que se estaba mirando; 0 si no había hoja.
    pub base: i64,
}

fn sheets_of(c: &Connection, persona: &str, max: i64) -> Result<Vec<Hoja>> {
    Ok(c.prepare_cached("SELECT id, persona, version, items, nota, at, por, recibida FROM hojas_cargo WHERE persona = ?1 ORDER BY version DESC LIMIT ?2")?
        .query_map(params![persona, max], |r| {
            Ok(Hoja {
                id: r.get(0)?, persona: r.get(1)?, version: r.get(2)?, items: serde_json::from_str(&r.get::<_, String>(3)?).unwrap_or_default(), nota: r.get(4)?, at: r.get(5)?, por: r.get(6)?,
                recibida: r.get(7)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?)
}

/// La hoja vigente primero y después las anteriores.
pub fn sheets(c: &Connection, a: &Access, persona: &str) -> Paso<Vec<Hoja>> {
    let Some(cordada) = cordada_of(c, persona)? else { return Ok(Err(NO_EXISTE)) };
    if persona != a.id && !reaches(a, a.can(Permiso::Hojas).read, cordada.as_deref()) {
        return Ok(Err(SIN_PERMISO));
    }
    Ok(Ok(sheets_of(c, persona, 200)?))
}

/// La hoja vigente de cada persona que alcanza a ver.
pub fn all_sheets(c: &Connection, a: &Access) -> Result<Vec<Hoja>> {
    let read = a.can(Permiso::Hojas).read;
    let people = c
        .prepare("SELECT id, cordada FROM people")?
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut out = vec![];
    for (id, cordada) in people {
        if reaches(a, read, cordada.as_deref()) {
            out.extend(sheets_of(c, &id, 1)?);
        }
    }
    Ok(out)
}

pub fn save_sheet(c: &mut Connection, a: &Access, persona: &str, mut e: Entrega, now: i64) -> Paso<String> {
    let tx = c.transaction()?;
    let Some(cordada) = cordada_of(&tx, persona)? else { return Ok(Err(NO_EXISTE)) };
    if !reaches(a, a.can(Permiso::Hojas).write, cordada.as_deref()) {
        return Ok(Err(SIN_PERMISO));
    }
    let last: i64 = tx.query_row("SELECT COALESCE(MAX(version), 0) FROM hojas_cargo WHERE persona = ?1", [persona], |r| r.get(0))?;
    if last != e.base {
        return Ok(Err((409, "Otra persona cambió esta hoja mientras la llenabas: vuelve a abrirla")));
    }
    for i in &mut e.items {
        for (v, max) in [(&mut i.grupo, 40), (&mut i.especie, 80), (&mut i.talla, 20), (&mut i.codigo, 30), (&mut i.obs, 200)] {
            *v = tidy(v, max);
        }
    }
    e.items.retain(|i| !i.especie.is_empty());
    if e.items.is_empty() || e.items.len() > 200 {
        return Ok(Err((400, "La hoja lleva entre 1 y 200 especies")));
    }
    let id = uuid::Uuid::new_v4().to_string();
    tx.execute(
        "INSERT INTO hojas_cargo VALUES (?1,?2,?3,?4,?5,?6,?7,NULL)",
        params![id, persona, last + 1, serde_json::to_string(&e.items)?, e.nota.trim().chars().take(1000).collect::<String>(), now, a.signature()],
    )?;
    note(&tx, a, "hoja_cargo", persona, &format!("{} especies a cargo", e.items.iter().filter(|i| i.tiene).count()), now)?;
    cargos::bump(&tx)?;
    tx.commit()?;
    Ok(Ok(id))
}

/// «Recibí conforme»: solo la propia, y solo la vigente.
fn receive(c: &Connection, a: &Access, r: &Recibida, now: i64) -> Result<std::result::Result<(), &'static str>> {
    let Some(h) = (if a.id.is_empty() { None } else { sheets_of(c, &a.id, 1)?.pop() }) else { return Ok(Err("No tienes una hoja de cargo")) };
    if h.id != r.hoja {
        return Ok(Err("Tu hoja de cargo cambió: revísala y confirma la nueva"));
    }
    if h.recibida.is_none() {
        c.execute("UPDATE hojas_cargo SET recibida = ?2 WHERE id = ?1", params![h.id, r.at.min(now + 60_000)])?;
        note(c, a, "recibe_cargo", &a.id, "", now)?;
    }
    Ok(Ok(()))
}
