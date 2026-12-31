//! Registro del servidor: un archivo por día en `registros/`, para revisar fallas después.
//! No guarda la clave, coordenadas, nombres ni contenido de las fichas.

use anyhow::Result;
use axum::{extract::Request, middleware::Next, response::Response};
use std::{
    io::{Read, Seek, SeekFrom},
    path::Path,
    time::Instant,
};
use tracing_appender::rolling::{RollingFileAppender, Rotation};

const DAYS: usize = 14;
/// Lo que se entrega al exportar: alcanza para varias jornadas y viaja por enlaces lentos.
const TAIL: u64 = 1 << 20;

pub fn appender(data: &Path) -> Result<RollingFileAppender> {
    let dir = data.join("registros");
    std::fs::create_dir_all(&dir)?;
    Ok(RollingFileAppender::builder()
        .rotation(Rotation::DAILY)
        .filename_prefix("ranav")
        .filename_suffix("log")
        .max_log_files(DAYS)
        .build(dir)?)
}

/// Últimas líneas, de la más antigua a la más nueva.
pub fn tail(data: &Path) -> Result<String> {
    let mut files: Vec<_> = std::fs::read_dir(data.join("registros"))
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "log"))
        .collect();
    files.sort();
    let (mut parts, mut left) = (vec![], TAIL);
    for p in files.iter().rev() {
        if left == 0 {
            break;
        }
        let mut f = std::fs::File::open(p)?;
        let len = f.metadata()?.len();
        let take = len.min(left);
        f.seek(SeekFrom::Start(len - take))?;
        let mut b = Vec::new();
        f.take(take).read_to_end(&mut b)?;
        let mut s = String::from_utf8_lossy(&b).into_owned();
        if take < len {
            // El corte cae a mitad de una línea: se descarta ese resto.
            s = s.split_once('\n').map(|x| x.1.to_string()).unwrap_or_default();
        }
        parts.push(s);
        left -= take;
    }
    parts.reverse();
    Ok(parts.concat())
}

/// Anota lo que salió mal o tardó. Solo la ruta: los parámetros pueden traer nombres.
/// Una tesela que falta o se pide sin sesión no se anota: son cientos por pantalla.
pub async fn requests(r: Request, next: Next) -> Response {
    let (method, path, t) = (r.method().clone(), r.uri().path().to_string(), Instant::now());
    let res = next.run(r).await;
    let (status, ms) = (res.status().as_u16(), t.elapsed().as_millis());
    if status >= 500 {
        tracing::error!("{method} {path} {status} en {ms} ms");
    } else if status >= 400 && !path.starts_with("/teselas/") {
        tracing::warn!("{method} {path} {status} en {ms} ms");
    } else if ms > 3000 && path != "/api/avisos" {
        tracing::warn!("{method} {path} {status} lento: {ms} ms");
    }
    res
}
