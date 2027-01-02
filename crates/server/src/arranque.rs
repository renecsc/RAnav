//! Partida del servidor: la misma en Linux, en Docker y como servicio de Windows.

use anyhow::{ensure, Context, Result};
use std::{env, future::Future, path::{Path, PathBuf}};
use tracing_subscriber::{fmt, layer::SubscriberExt, util::SubscriberInitExt};

fn var(k: &str, def: &str) -> String {
    env::var(k).ok().filter(|v| !v.is_empty()).unwrap_or_else(|| def.into())
}

/// La clave viene del entorno o se genera una vez y se guarda en la carpeta de datos.
fn team_key(data: &Path) -> Result<String> {
    if let Some(k) = env::var("RANAV_CLAVE").ok().filter(|k| !k.is_empty()) {
        ensure!(k.trim().chars().count() >= 12, "RANAV_CLAVE debe tener al menos 12 caracteres");
        return Ok(k.trim().into());
    }
    let file = data.join("clave.txt");
    if let Ok(k) = std::fs::read_to_string(&file) {
        ensure!(k.trim().len() >= 12, "{} está vacío o es muy corto", file.display());
        return Ok(k.trim().into());
    }
    let hex = crate::random_token(8);
    let k = hex.as_bytes().chunks(4).map(|c| std::str::from_utf8(c).unwrap()).collect::<Vec<_>>().join("-");
    let mut opt = std::fs::OpenOptions::new();
    opt.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut opt, 0o600);
    std::io::Write::write_all(&mut opt.open(&file)?, k.as_bytes())?;
    // El diario de systemd lo leen otras cuentas del computador: ahí solo se dice dónde está.
    let shown = if env::var_os("JOURNAL_STREAM").is_some() { "" } else { &k };
    println!("Clave del servidor generada, para crear la cuenta de administrador: {shown}\n(guardada en {})", file.display());
    Ok(k)
}

/// Atiende hasta que termine `stop`. Se configura con las variables RANAV_*.
pub async fn serve(stop: impl Future<Output = ()> + Send + 'static) -> Result<()> {
    let data = PathBuf::from(var("RANAV_DATOS", "data"));
    std::fs::create_dir_all(&data).with_context(|| format!("no se puede crear {}", data.display()))?;
    tracing_subscriber::registry()
        .with(tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .with(fmt::layer())
        .with(fmt::layer().with_ansi(false).with_target(false).with_writer(crate::logs::appender(&data)?))
        .init();
    let addr = var("RANAV_DIRECCION", "127.0.0.1:8080");
    let app = crate::router(crate::Config {
        team_key: team_key(&data)?,
        web: var("RANAV_WEB", "web/dist").into(),
        user_agent: var("RANAV_USER_AGENT", concat!("ranav/", env!("CARGO_PKG_VERSION"))),
        data,
    })?;
    let listener = tokio::net::TcpListener::bind(&addr).await.with_context(|| format!("no se puede escuchar en {addr}"))?;
    tracing::info!("RAnav {} en http://{addr}", env!("CARGO_PKG_VERSION"));
    // Los teléfonos dejan pedidos abiertos esperando alertas: al apagar no se los espera hasta el final.
    let (tx, rx) = tokio::sync::oneshot::channel();
    let stop = async move { stop.await; let _ = tx.send(()); };
    let limit = async move { if rx.await.is_err() { std::future::pending::<()>().await } tokio::time::sleep(std::time::Duration::from_secs(5)).await };
    tokio::select! {
        r = async { axum::serve(listener, app).with_graceful_shutdown(stop).await } => r?,
        () = limit => {}
    }
    Ok(())
}
