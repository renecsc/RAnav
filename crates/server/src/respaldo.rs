//! Copias de la base de datos mientras el equipo la usa. En Arch Linux lo hace `ranav respaldar`; aquí está para Windows.

use anyhow::{ensure, Result};
use rusqlite::{Connection, OpenFlags};
use std::{path::{Path, PathBuf}, time::Duration};

/// Tres días encendido, con una copia por hora.
const KEEP: usize = 72;

/// Copia coherente e íntegra de `db` en `dir`. Conserva las más recientes y no toca otros archivos.
pub fn copy(db: &Path, dir: &Path) -> Result<PathBuf> {
    std::fs::create_dir_all(dir)?;
    let part = dir.join(".respaldo.db");
    let _ = std::fs::remove_file(&part);
    let c = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    c.busy_timeout(Duration::from_secs(10))?;
    c.execute("VACUUM INTO ?1", [part.to_string_lossy()])?;
    let name: String = c.query_row("SELECT strftime('ranav-%Y-%m-%d_%H%M%S.db', 'now', 'localtime')", [], |r| r.get(0))?;
    {
        let new = Connection::open_with_flags(&part, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let state: String = new.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
        ensure!(state == "ok", "la copia salió dañada: {state}");
    }
    let path = dir.join(name);
    std::fs::rename(&part, &path)?;
    let mut all: Vec<_> = std::fs::read_dir(dir)?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.file_name().is_some_and(|n| { let n = n.to_string_lossy(); n.starts_with("ranav-") && n.ends_with(".db") }))
        .collect();
    all.sort();
    for old in all.iter().rev().skip(KEEP) {
        std::fs::remove_file(old)?;
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copia_en_uso_y_borra_solo_las_viejas() {
        let d = std::env::temp_dir().join(format!("ranav-resp-{}", std::process::id()));
        std::fs::create_dir_all(d.join("copias")).unwrap();
        let db = d.join("ranav.db");
        let live = Connection::open(&db).unwrap();
        live.execute_batch("PRAGMA journal_mode = WAL; CREATE TABLE t (n TEXT); INSERT INTO t VALUES ('Norte'); BEGIN IMMEDIATE; INSERT INTO t VALUES ('sin confirmar');").unwrap();
        for i in 10..90 {
            std::fs::write(d.join(format!("copias/ranav-2020-01-01_0000{i}.db")), "").unwrap();
        }
        std::fs::write(d.join("copias/ajeno.db"), "").unwrap();
        let p = copy(&db, &d.join("copias")).unwrap();
        let got: Vec<String> = Connection::open(&p).unwrap().prepare("SELECT n FROM t").unwrap().query_map([], |r| r.get(0)).unwrap().flatten().collect();
        assert_eq!(got, ["Norte"]);
        let left: Vec<_> = std::fs::read_dir(d.join("copias")).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(left.iter().filter(|n| n.starts_with("ranav-")).count(), KEEP);
        assert!(left.contains(&"ajeno.db".to_string()) && left.contains(&"ranav-2020-01-01_000089.db".to_string()) && !left.contains(&"ranav-2020-01-01_000010.db".to_string()));
        drop(live);
        std::fs::remove_dir_all(&d).unwrap();
    }
}
