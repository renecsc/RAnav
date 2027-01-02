//! Copias de la base de datos mientras el equipo la usa. En Arch Linux lo hace `ranav respaldar`; aquí está para Windows.

use anyhow::{ensure, Result};
use rusqlite::{Connection, OpenFlags};
use std::{collections::HashSet, path::{Path, PathBuf}, time::Duration};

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
    all.reverse();
    all.truncate(KEEP);
    keep_files(db.parent().unwrap_or(Path::new(".")), &files(dir), &all)?;
    Ok(path)
}

/// Dónde quedan la llave de las fichas médicas y los documentos: aparte de las copias de la base, para que una
/// copia suelta no revele la salud de nadie. Para recuperar todo hacen falta las dos carpetas.
pub fn files(dir: &Path) -> PathBuf {
    dir.with_file_name(format!("{}-fichas", dir.file_name().unwrap_or_default().to_string_lossy()))
}

/// Copia la llave y los documentos nuevos. Un documento quitado se conserva mientras alguna copia de la base lo nombre.
fn keep_files(data: &Path, dir: &Path, copies: &[PathBuf]) -> Result<()> {
    let key = data.join("salud.clave");
    if !key.exists() { return Ok(()); }
    let docs = dir.join("documentos");
    std::fs::create_dir_all(&docs)?;
    let put = |from: &Path, to: &Path| -> Result<()> {
        // Con otro nombre hasta terminar: un corte de luz no deja un archivo a medias que parezca bueno.
        let part = dir.join(".copiando");
        std::fs::copy(from, &part)?;
        std::fs::rename(&part, to)?;
        Ok(())
    };
    let saved = dir.join("salud.clave");
    if std::fs::read(&saved).ok() != Some(std::fs::read(&key)?) {
        // Una llave distinta no borra la anterior: con ella se abren las copias antiguas.
        if saved.exists() {
            let n = (1..).map(|n| dir.join(format!("salud.clave.anterior-{n}"))).find(|p| !p.exists()).unwrap_or_else(|| dir.join("salud.clave.anterior"));
            std::fs::rename(&saved, n)?;
        }
        put(&key, &saved)?;
    }
    let names = |d: &Path| -> HashSet<String> { std::fs::read_dir(d).into_iter().flatten().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect() };
    let (live, old) = (names(&data.join("documentos")), names(&docs));
    for n in live.difference(&old) {
        put(&data.join("documentos").join(n), &docs.join(n))?;
    }
    let mut gone: HashSet<&String> = old.difference(&live).collect();
    for c in copies {
        if gone.is_empty() { break; }
        let c = Connection::open_with_flags(c, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        for table in ["documentos", "anexos"] {
            // Las copias de una versión anterior no tienen estas tablas.
            let Ok(mut q) = c.prepare(&format!("SELECT id FROM {table}")) else { continue };
            for id in q.query_map([], |r| r.get::<_, String>(0))?.flatten() { gone.remove(&id); }
        }
    }
    for n in gone {
        std::fs::remove_file(docs.join(n))?;
    }
    Ok(())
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

    #[test]
    fn la_llave_y_los_documentos_se_copian_aparte() {
        let d = std::env::temp_dir().join(format!("ranav-resp-doc-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("datos/documentos")).unwrap();
        let (db, out) = (d.join("datos/ranav.db"), d.join("respaldos"));
        let live = Connection::open(&db).unwrap();
        live.execute_batch("CREATE TABLE documentos (id TEXT); CREATE TABLE anexos (id TEXT); INSERT INTO documentos VALUES ('uno'); INSERT INTO anexos VALUES ('dos');").unwrap();
        for (n, t) in [("salud.clave", "llave-1"), ("documentos/uno", "1"), ("documentos/dos", "2")] { std::fs::write(d.join("datos").join(n), t).unwrap(); }
        let first = copy(&db, &out).unwrap();
        let kept = files(&out);
        assert_eq!(kept, d.join("respaldos-fichas"));
        let has = |n: &str| std::fs::read_to_string(kept.join(n)).ok();
        assert_eq!((has("salud.clave"), has("documentos/uno"), has("documentos/dos")), (Some("llave-1".into()), Some("1".into()), Some("2".into())));
        assert!(std::fs::read_dir(&out).unwrap().flatten().all(|e| e.path() == first), "la carpeta de las copias trae solo la base");

        // Se quita un documento: sigue en el respaldo mientras una copia lo nombre, y después se va.
        live.execute("DELETE FROM documentos WHERE id = 'uno'", []).unwrap();
        std::fs::remove_file(d.join("datos/documentos/uno")).unwrap();
        std::fs::rename(&first, out.join("ranav-2020-01-01_000000.db")).unwrap();
        copy(&db, &out).unwrap();
        assert_eq!(has("documentos/uno"), Some("1".into()));
        std::fs::remove_file(out.join("ranav-2020-01-01_000000.db")).unwrap();
        // Una llave distinta tampoco pisa la anterior, y si falta no se pierde la copia.
        std::fs::write(d.join("datos/salud.clave"), "llave-2").unwrap();
        copy(&db, &out).unwrap();
        assert_eq!((has("documentos/uno"), has("documentos/dos")), (None, Some("2".into())));
        assert_eq!((has("salud.clave"), has("salud.clave.anterior-1")), (Some("llave-2".into()), Some("llave-1".into())));
        std::fs::remove_file(d.join("datos/salud.clave")).unwrap();
        copy(&db, &out).unwrap();
        assert_eq!(has("salud.clave"), Some("llave-2".into()));
        drop(live);
        std::fs::remove_dir_all(&d).unwrap();
    }
}
