//! Cuenta de administración: una sola, aparte de las personas del grupo, con la contraseña que eligió quien administra.
//!
//! La clave que se genera al instalar solo sirve para crearla y para cambiar la contraseña si se olvida:
//! está en el computador del servidor y leerla pide permiso de administración.

use anyhow::{anyhow, Result};
use argon2::{password_hash::{phc::PasswordHash, PasswordHasher, PasswordVerifier}, Argon2};
use rusqlite::{params, Connection, OptionalExtension};
use std::{collections::HashMap, sync::Mutex, time::{Duration, Instant}};

/// Con este nombre entra, y nadie más puede usarlo como código.
pub const USER: &str = "admin";

pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS cuenta_admin (id INTEGER PRIMARY KEY CHECK (id = 1), nombre TEXT NOT NULL, secreto TEXT NOT NULL, cambiada INTEGER NOT NULL);
";

pub struct Cuenta {
    pub nombre: String,
    secreto: String,
}

impl Cuenta {
    /// Cambia con la contraseña: las sesiones abiertas con la anterior dejan de valer.
    pub fn sello(&self) -> String {
        crate::hash(&self.secreto)
    }
    /// Lento a propósito: se llama fuera de la base de datos.
    pub fn abre(&self, password: &str) -> bool {
        PasswordHash::new(&self.secreto).is_ok_and(|h| Argon2::default().verify_password(password.as_bytes(), &h).is_ok())
    }
}

pub fn is_user(name: &str) -> bool {
    name.trim().eq_ignore_ascii_case(USER)
}

pub fn get(c: &Connection) -> Result<Option<Cuenta>> {
    Ok(c.query_row("SELECT nombre, secreto FROM cuenta_admin", [], |r| Ok(Cuenta { nombre: r.get(0)?, secreto: r.get(1)? })).optional()?)
}

/// Lo que se guarda en vez de la contraseña.
pub fn protect(password: &str) -> Result<std::result::Result<String, &'static str>> {
    let n = password.chars().count();
    if n < 10 {
        return Ok(Err("La contraseña debe tener al menos 10 caracteres"));
    }
    if n > 200 {
        return Ok(Err("La contraseña es demasiado larga"));
    }
    let mut kinds: Vec<char> = password.to_lowercase().chars().collect();
    kinds.sort_unstable();
    kinds.dedup();
    if kinds.len() < 5 {
        return Ok(Err("Esa contraseña es muy fácil de adivinar"));
    }
    Ok(Ok(Argon2::default().hash_password(password.as_bytes()).map_err(|e| anyhow!("no se pudo proteger la contraseña: {e}"))?.to_string()))
}

pub fn save(c: &Connection, nombre: &str, secreto: &str, now: i64) -> Result<()> {
    c.execute(
        "INSERT INTO cuenta_admin VALUES (1, ?1, ?2, ?3) ON CONFLICT (id) DO UPDATE SET nombre = excluded.nombre, secreto = excluded.secreto, cambiada = excluded.cambiada",
        params![nombre, secreto, now],
    )?;
    // Las sesiones de administración anteriores ya no abren nada.
    c.execute("DELETE FROM sessions WHERE person IS NULL", [])?;
    Ok(())
}

/// Freno por procedencia: después de cinco intentos seguidos hay que esperar, cada vez más. Quien insiste desde
/// internet no le cierra la puerta a quien entra desde otra parte.
#[derive(Default)]
pub struct Freno(Mutex<HashMap<String, (u32, Instant)>>);

impl Freno {
    /// Cuenta el intento antes de revisarlo: muchos a la vez no se saltan la espera. Si hay que esperar, dice cuánto.
    pub fn try_from(&self, who: &str) -> std::result::Result<(), Duration> {
        let mut m = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        if m.len() > 5000 {
            m.retain(|_, (_, at)| now.duration_since(*at) < Duration::from_secs(3600));
        }
        let (n, at) = m.entry(who.into()).or_insert((0, now));
        if *n >= 5 {
            let wait = Duration::from_secs(60 << (*n - 5).min(4));
            let gone = now.duration_since(*at);
            if gone < wait {
                return Err(wait - gone);
            }
        }
        *n += 1;
        *at = now;
        Ok(())
    }
    pub fn ok(&self, who: &str) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).remove(who);
    }
}
