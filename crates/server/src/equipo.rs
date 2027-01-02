//! Personas, cordadas y permisos.
//!
//! Cada ficha pertenece al mando (`""`), a una cordada (su id) o a todas (`"*"`). El rol dice si la
//! persona lee y escribe todo, solo lo de su cordada o nada. Se comprueba aquí, en el servidor: lo que
//! alguien no puede leer nunca sale hacia su teléfono.

use crate::cargos::{self, Permiso, Permisos};
use anyhow::Result;
use rand::RngExt;
use ranav_core::paquete::{self, Sobre};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS cordadas (
  id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL, active INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS people (
  id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL, role TEXT NOT NULL,
  cordada TEXT REFERENCES cordadas(id), admin INTEGER NOT NULL, active INTEGER NOT NULL, key_hash TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS roles (role TEXT PRIMARY KEY, read TEXT NOT NULL, write TEXT NOT NULL);
INSERT OR IGNORE INTO roles VALUES
  ('lider','todo','todo'), ('planificacion','todo','todo'), ('operaciones','todo','todo'), ('jefe','todo','todo'), ('navegacion','todo','todo'),
  ('rescatista','cordada','cordada');
INSERT OR IGNORE INTO meta VALUES ('equipo_rev', '1');
INSERT OR IGNORE INTO meta VALUES ('firma', lower(hex(randomblob(32))));
";

/// Para todas las cordadas.
pub const ALL: &str = "*";
/// Solo para quienes leen todo.
pub const COMMAND: &str = "";

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Scope {
    Nada,
    Cordada,
    Todo,
}

impl Scope {
    pub(crate) fn parse(s: &str) -> Self {
        match s {
            "todo" => Scope::Todo,
            "cordada" => Scope::Cordada,
            _ => Scope::Nada,
        }
    }
    pub(crate) fn text(self) -> &'static str {
        match self {
            Scope::Todo => "todo",
            Scope::Cordada => "cordada",
            Scope::Nada => "nada",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    Lider,
    Planificacion,
    Operaciones,
    Jefe,
    Navegacion,
    Rescatista,
}

impl Role {
    fn text(self) -> &'static str {
        match self {
            Role::Lider => "lider",
            Role::Planificacion => "planificacion",
            Role::Operaciones => "operaciones",
            Role::Jefe => "jefe",
            Role::Navegacion => "navegacion",
            Role::Rescatista => "rescatista",
        }
    }
    fn parse(s: &str) -> Self {
        match s {
            "lider" => Role::Lider,
            "planificacion" => Role::Planificacion,
            "operaciones" => Role::Operaciones,
            "jefe" => Role::Jefe,
            "navegacion" => Role::Navegacion,
            _ => Role::Rescatista,
        }
    }
    /// El mando no pertenece a una cordada; los demás roles siempre.
    fn in_cordada(self) -> bool {
        !matches!(self, Role::Lider | Role::Planificacion | Role::Operaciones)
    }
    fn prefix(self, cordada: &str) -> String {
        match self {
            Role::Lider => "L".into(),
            Role::Planificacion => "P".into(),
            Role::Operaciones => "O".into(),
            Role::Jefe => format!("{cordada}-J"),
            Role::Navegacion => format!("{cordada}-N"),
            Role::Rescatista => format!("{cordada}-R"),
        }
    }
}

/// Quién es y qué puede hacer la persona de esta sesión.
#[derive(Clone, Debug, Serialize)]
pub struct Access {
    pub name: String,
    pub code: String,
    /// Falta en quien entra con la clave de administración.
    pub role: Option<Role>,
    pub cordada: Option<String>,
    /// Crea personas, da claves y cambia permisos: por su ficha o por su cargo.
    pub admin: bool,
    pub read: Scope,
    pub write: Scope,
    /// Vacío en quien entra con la clave de administración.
    pub id: String,
    /// Llave con que su teléfono firma lo que entrega en archivos. Deja de valer al renovar la clave.
    pub sign: String,
    /// Qué puede ver y registrar en la gestión del grupo: la suma de sus cargos.
    pub permisos: Permisos,
    /// Gerencia y mesa técnica, si alguno de sus cargos las integra.
    pub equipos: Vec<&'static str>,
    /// Entra a Gestión en el computador: administración, el mando y, solo a las fichas médicas, salud.
    pub gestion: bool,
}

impl Access {
    /// La cuenta de administración. Mientras no se crea, la clave del servidor hace casi lo mismo.
    pub fn owner(c: &Connection, name: String, team_hash: &str) -> Result<Self> {
        let cuenta = crate::cuenta::get(c)?;
        let sign = sign_key(c, "", &cuenta.as_ref().map_or_else(|| team_hash.to_string(), |k| k.sello()))?;
        // La cuenta es de alguien en particular: su nombre queda anotado al abrir una ficha médica.
        let code = if cuenta.is_some() { "Admin".into() } else { String::new() };
        Ok(Self { name, code, role: None, cordada: None, admin: true, read: Scope::Todo, write: Scope::Todo, id: String::new(), sign, permisos: cargos::owner(cuenta.is_some()), equipos: vec![], gestion: true })
    }

    /// Firma de cada edición: código y nombre.
    pub fn signature(&self) -> String {
        format!("{} {}", self.code, self.name).trim().into()
    }

    /// Cambia cuando cambia lo que la persona puede leer: el teléfono debe entonces rehacer su copia.
    pub fn scope(&self) -> String {
        match (self.read, &self.cordada) {
            (Scope::Todo, _) => "todo".into(),
            (Scope::Cordada, Some(c)) => format!("cordada:{c}"),
            // Para registrar necesita al menos la lista de operaciones.
            _ if self.write != Scope::Nada => "solo_escribe".into(),
            _ => "nada".into(),
        }
    }

    pub fn can(&self, p: Permiso) -> Permission {
        self.permisos.get(&p).copied().unwrap_or(Permission { read: Scope::Nada, write: Scope::Nada })
    }

    pub(crate) fn mine(&self, cordada: &str) -> bool {
        self.cordada.as_deref().is_some_and(|c| c == cordada)
    }

    /// Las operaciones se listan para todos; sin su nombre nadie podría elegir dónde trabajar.
    pub fn reads(&self, kind: &str, cordada: &str) -> bool {
        match self.read {
            Scope::Todo => true,
            Scope::Cordada => kind == "operation" || cordada == ALL || self.mine(cordada),
            Scope::Nada => kind == "operation" && self.write != Scope::Nada,
        }
    }

    /// Quien escribe más de lo que lee sigue viendo lo que registró: si no, se le borraría del teléfono.
    pub fn wrote(&self, by: &str) -> bool {
        self.write > self.read && !self.id.is_empty() && by == self.signature()
    }

    pub fn writes(&self, kind: &str, cordada: &str) -> bool {
        match self.write {
            Scope::Todo => true,
            Scope::Cordada => kind != "operation" && self.mine(cordada),
            Scope::Nada => false,
        }
    }
}

#[derive(Serialize, Deserialize)]
pub struct Cordada {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub code: String,
    #[serde(default)]
    pub name: String,
    #[serde(default = "yes")]
    pub active: bool,
}

#[derive(Serialize, Deserialize)]
pub struct Person {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub code: String,
    pub name: String,
    pub role: Role,
    #[serde(default)]
    pub cordada: Option<String>,
    #[serde(default)]
    pub admin: bool,
    #[serde(default = "yes")]
    pub active: bool,
}

pub(crate) fn yes() -> bool {
    true
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Permission {
    pub read: Scope,
    pub write: Scope,
}

pub type Roles = BTreeMap<Role, Permission>;

#[derive(Serialize)]
pub struct Roster {
    pub rev: i64,
    pub cordadas: Vec<Cordada>,
    pub people: Vec<Person>,
    pub roles: Roles,
}

pub fn rev(c: &Connection) -> Result<i64> {
    Ok(c.query_row("SELECT CAST(value AS INTEGER) FROM meta WHERE key = 'equipo_rev'", [], |r| r.get(0))?)
}

pub(crate) fn bump(c: &Connection) -> Result<()> {
    c.execute("UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'equipo_rev'", [])?;
    Ok(())
}

/// Quien solo lee su cordada ve solo a su gente.
pub fn roster(c: &Connection, a: &Access) -> Result<Roster> {
    let sees = |cordada: Option<&str>| a.admin || a.can(Permiso::Personal).read == Scope::Todo || a.can(Permiso::Asistencia).read == Scope::Todo || a.can(Permiso::Salud).read == Scope::Todo || a.read == Scope::Todo || cordada.is_some_and(|x| a.mine(x));
    let cordadas = c
        .prepare("SELECT id, code, name, active FROM cordadas ORDER BY length(code), code")?
        .query_map([], |r| Ok(Cordada { id: r.get(0)?, code: r.get(1)?, name: r.get(2)?, active: r.get(3)? }))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let people = c
        .prepare("SELECT id, code, name, role, cordada, admin, active FROM people ORDER BY length(code), code")?
        .query_map([], |r| {
            Ok(Person { id: r.get(0)?, code: r.get(1)?, name: r.get(2)?, role: Role::parse(&r.get::<_, String>(3)?), cordada: r.get(4)?, admin: r.get(5)?, active: r.get(6)? })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let roles = c
        .prepare("SELECT role, read, write FROM roles")?
        .query_map([], |r| {
            let p = Permission { read: Scope::parse(&r.get::<_, String>(1)?), write: Scope::parse(&r.get::<_, String>(2)?) };
            Ok((Role::parse(&r.get::<_, String>(0)?), p))
        })?
        .collect::<rusqlite::Result<Roles>>()?;
    Ok(Roster {
        rev: rev(c)?,
        // Quien escribe en todas necesita sus nombres para elegir, aunque no lea lo que registran.
        cordadas: cordadas.into_iter().filter(|x| a.write == Scope::Todo || sees(Some(&x.id))).collect(),
        people: people.into_iter().filter(|p| sees(p.cordada.as_deref()) || p.id == a.id).collect(),
        roles,
    })
}

/// El error de afuera es una falla; el de adentro, algo que la persona puede corregir.
pub type Checked<T> = Result<std::result::Result<T, &'static str>>;

pub(crate) fn tidy(s: &str, max: usize) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ").chars().filter(|c| !c.is_control()).take(max).collect()
}

fn free_code(c: &Connection, table: &str, prefix: &str) -> Result<String> {
    let mut st = c.prepare(&format!("SELECT 1 FROM {table} WHERE code = ?1"))?;
    let mut n = 1;
    loop {
        let code = format!("{prefix}{n}");
        if !st.exists([&code])? {
            return Ok(code);
        }
        n += 1;
    }
}

fn taken(c: &Connection, table: &str, code: &str, id: &str) -> Result<bool> {
    Ok(c.prepare(&format!("SELECT 1 FROM {table} WHERE code = ?1 AND id <> ?2"))?.exists([code, id])?)
}

pub fn cordada_exists(c: &Connection, id: &str) -> Result<bool> {
    Ok(c.prepare_cached("SELECT 1 FROM cordadas WHERE id = ?1")?.exists([id])?)
}

pub fn save_cordada(c: &mut Connection, mut t: Cordada) -> Checked<Cordada> {
    let tx = c.transaction()?;
    let new = t.id.is_empty();
    if !new && !cordada_exists(&tx, &t.id)? {
        return Ok(Err("Esa cordada ya no existe"));
    }
    t.code = tidy(&t.code, 12);
    if t.code.is_empty() {
        t.code = free_code(&tx, "cordadas", "C")?;
    }
    t.name = tidy(&t.name, 60);
    if t.name.is_empty() {
        t.name = format!("Cordada {}", t.code.trim_start_matches('C'));
    }
    if taken(&tx, "cordadas", &t.code, &t.id)? {
        return Ok(Err("Ya hay una cordada con ese código"));
    }
    if !t.active && tx.prepare("SELECT 1 FROM people WHERE cordada = ?1 AND active = 1")?.exists([&t.id])? {
        return Ok(Err("Primero cambia de cordada o desactiva a sus integrantes"));
    }
    if new {
        t.id = uuid::Uuid::new_v4().to_string();
    }
    tx.execute(
        "INSERT INTO cordadas VALUES (?1,?2,?3,?4) ON CONFLICT(id) DO UPDATE SET code=excluded.code, name=excluded.name, active=excluded.active",
        params![t.id, t.code, t.name, t.active],
    )?;
    bump(&tx)?;
    tx.commit()?;
    Ok(Ok(t))
}

/// Guarda a una persona. Al crearla devuelve también su clave, que no se puede volver a consultar.
/// Quien solo lleva las fichas del personal agrega rescatistas y corrige sus datos. Dar mando o quitar el acceso es de quien administra.
pub fn may_save_person(c: &Connection, a: &Access, p: &Person) -> Result<bool> {
    if a.admin {
        return Ok(true);
    }
    if a.can(Permiso::Personal).write != Scope::Todo {
        return Ok(false);
    }
    let old = c
        .query_row("SELECT role, admin, active FROM people WHERE id = ?1", [&p.id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?, r.get::<_, bool>(2)?)))
        .optional()?;
    Ok(old.map_or(p.role == Role::Rescatista && !p.admin && p.active, |o| o == (p.role.text().into(), p.admin, p.active)))
}

pub fn save_person(c: &mut Connection, mut p: Person) -> Checked<(Person, Option<String>)> {
    let tx = c.transaction()?;
    p.name = tidy(&p.name, 60);
    if p.name.is_empty() {
        return Ok(Err("Escribe el nombre"));
    }
    if !p.role.in_cordada() {
        p.cordada = None;
    }
    let team_code = |id: Option<&str>| -> Result<Option<String>> {
        Ok(tx.query_row("SELECT code FROM cordadas WHERE id = ?1", [id.unwrap_or("")], |r| r.get(0)).optional()?)
    };
    let team = team_code(p.cordada.as_deref())?;
    if p.role.in_cordada() && team.is_none() {
        return Ok(Err("Elige la cordada de esta persona"));
    }
    let prefix = p.role.prefix(team.as_deref().unwrap_or(""));
    p.code = tidy(&p.code, 16);
    let new = p.id.is_empty();
    if !new {
        let old = tx
            .query_row("SELECT code, role, cordada FROM people WHERE id = ?1", [&p.id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?))
            })
            .optional()?;
        let Some((code, role, cordada)) = old else { return Ok(Err("Esa persona ya no existe")) };
        let moved = role != p.role.text() || cordada != p.cordada;
        let auto = Role::parse(&role).prefix(team_code(cordada.as_deref())?.as_deref().unwrap_or(""));
        let numbered = code.strip_prefix(&auto).is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()));
        // Quien cambia de cordada o de rol recibe el código que le corresponde, salvo que tenga uno propio.
        if moved && numbered && p.code == code {
            p.code.clear();
        }
    }
    if p.code.is_empty() {
        p.code = free_code(&tx, "people", &prefix)?;
    }
    if [&p.code, &p.name].iter().any(|x| crate::cuenta::is_user(x)) {
        return Ok(Err("«admin» está reservado para la cuenta de administración"));
    }
    if taken(&tx, "people", &p.code, &p.id)? {
        return Ok(Err("Ya hay una persona con ese código"));
    }
    let key = new.then(new_key);
    if let Some(k) = &key {
        p.id = uuid::Uuid::new_v4().to_string();
        tx.execute(
            "INSERT INTO people VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
            params![p.id, p.code, p.name, p.role.text(), p.cordada, p.admin, p.active, key_hash(k)],
        )?;
    } else {
        tx.execute(
            "UPDATE people SET code=?2, name=?3, role=?4, cordada=?5, admin=?6, active=?7 WHERE id=?1",
            params![p.id, p.code, p.name, p.role.text(), p.cordada, p.admin, p.active],
        )?;
    }
    bump(&tx)?;
    tx.commit()?;
    Ok(Ok((p, key)))
}

/// Acceso completo de una persona, para prepararle el teléfono sin señal.
pub fn person_access(c: &Connection, id: &str) -> Result<Option<Access>> {
    seal(c, c.query_row(&format!("{ACCESS} AND p.id = ?1"), [id], |r| Ok((access(r)?, r.get(7)?))).optional()?)
}

fn sign_key(c: &Connection, id: &str, key_hash: &str) -> Result<String> {
    let secret: String = c.query_row("SELECT value FROM meta WHERE key = 'firma'", [], |r| r.get(0))?;
    Ok(paquete::sign(&secret, &format!("{id}:{key_hash}")))
}

fn seal(c: &Connection, found: Option<(Access, String)>) -> Result<Option<Access>> {
    found.map(|(mut a, key_hash)| {
        a.sign = sign_key(c, &a.id, &key_hash)?;
        a.permisos = cargos::of(c, &a.id, a.role.map_or("", Role::text), a.admin)?;
        a.equipos = cargos::teams(c, &a.id)?;
        a.admin = a.can(Permiso::Cargos).write == Scope::Todo;
        a.gestion = a.permisos.iter().any(|(p, v)| *p != Permiso::Alertas && v.read == Scope::Todo);
        Ok(a)
    }).transpose()
}

/// Autor de una ficha que llegó en un archivo, si su firma es válida y sigue con acceso.
pub fn author(c: &Connection, s: &Sobre, name: &str, team_hash: &str) -> Result<Option<Access>> {
    let a = if s.de.is_empty() { Some(Access::owner(c, name.to_string(), team_hash)?) } else { person_access(c, &s.de)? };
    if s.de.is_empty() {
        // Lo que se firmó con la clave del servidor, antes de crear la cuenta, sigue siendo de administración.
        let before = sign_key(c, "", team_hash)?;
        return Ok(a.filter(|a| [&a.sign, &before].iter().any(|k| paquete::verify(k, &s.texto, &s.firma))));
    }
    Ok(a.filter(|a| paquete::verify(&a.sign, &s.texto, &s.firma)))
}

/// Clave nueva: la anterior y las sesiones abiertas con ella dejan de servir.
pub fn renew_key(c: &Connection, id: &str) -> Checked<String> {
    let k = new_key();
    let n = c.execute("UPDATE people SET key_hash = ?2 WHERE id = ?1", [id, &key_hash(&k)])?;
    Ok(if n == 1 { Ok(k) } else { Err("Esa persona ya no existe") })
}

pub fn save_roles(c: &mut Connection, roles: &Roles) -> Checked<()> {
    let tx = c.transaction()?;
    for (r, p) in roles {
        tx.execute("UPDATE roles SET read = ?2, write = ?3 WHERE role = ?1", [r.text(), p.read.text(), p.write.text()])?;
    }
    bump(&tx)?;
    tx.commit()?;
    Ok(Ok(()))
}

/// Doce signos sin letras que se confundan al dictarlos por radio: 60 bits.
fn new_key() -> String {
    const ABC: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    let mut r = rand::rng();
    let k: String = (0..12).map(|_| ABC[r.random_range(0..32)] as char).collect();
    format!("{}-{}-{}", &k[..4], &k[4..8], &k[8..])
}

fn key_hash(k: &str) -> String {
    let k: String = k
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| match c.to_ascii_uppercase() {
            'O' => '0',
            'I' | 'L' => '1',
            c => c,
        })
        .collect();
    crate::hash(&format!("persona:{k}"))
}

const ACCESS: &str = "SELECT p.name, p.code, p.role, p.cordada, p.admin, r.read, r.write, p.key_hash, p.id FROM people p JOIN roles r ON r.role = p.role WHERE p.active = 1";

fn access(r: &rusqlite::Row) -> rusqlite::Result<Access> {
    Ok(Access {
        name: r.get(0)?,
        code: r.get(1)?,
        role: Some(Role::parse(&r.get::<_, String>(2)?)),
        cordada: r.get(3)?,
        admin: r.get(4)?,
        read: Scope::parse(&r.get::<_, String>(5)?),
        write: Scope::parse(&r.get::<_, String>(6)?),
        id: r.get(8)?,
        sign: String::new(),
        permisos: Permisos::new(),
        equipos: vec![],
        gestion: false,
    })
}

/// Persona que entra con su código (o su nombre) y su clave: permisos y huella de la clave.
pub fn enter(c: &Connection, who: &str, key: &str) -> Result<Option<(Access, String)>> {
    let found = c
        .query_row(&format!("{ACCESS} AND p.key_hash = ?1"), [key_hash(key)], |r| Ok((access(r)?, r.get::<_, String>(7)?)))
        .optional()?;
    let who = who.trim().to_lowercase();
    let Some((a, hash)) = found.filter(|(a, _)| a.code.to_lowercase() == who || a.name.to_lowercase() == who) else { return Ok(None) };
    Ok(seal(c, Some((a, hash.clone())))?.map(|a| (a, hash)))
}

/// La sesión vale mientras la persona siga activa y su clave no cambie.
pub fn session(c: &Connection, person: &str, key_hash: &str) -> Result<Option<Access>> {
    seal(c, c.query_row(&format!("{ACCESS} AND p.id = ?1 AND p.key_hash = ?2"), [person, key_hash], |r| Ok((access(r)?, r.get(7)?))).optional()?)
}
