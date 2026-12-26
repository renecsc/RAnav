//! Servidor de RAnav: sincroniza los teléfonos del equipo y sirve mapas.

pub mod db;
pub mod logs;
pub mod tiles;

use anyhow::Context;
use axum::{
    body::{Body, Bytes},
    extract::{DefaultBodyLimit, FromRequestParts, Path, Query, State},
    http::{header, request::Parts, HeaderMap, HeaderName, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use futures_util::StreamExt;
use rand::RngExt;
use ranav_core::{export, model::Payload};
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use subtle::ConstantTimeEq;
use tokio::io::AsyncWriteExt;
use tower_http::{
    compression::CompressionLayer, decompression::RequestDecompressionLayer, services::{ServeDir, ServeFile},
    set_header::SetResponseHeaderLayer,
};

pub struct Config {
    pub data: PathBuf,
    pub web: PathBuf,
    pub team_key: String,
    pub user_agent: String,
}

pub struct App {
    db: Mutex<Connection>,
    data: PathBuf,
    key_hash: String,
    tiles: tiles::Tiles,
    login_slots: tokio::sync::Semaphore,
}

type Shared = Arc<App>;

pub struct ApiError(StatusCode, String);

impl ApiError {
    fn new(s: StatusCode, m: impl Into<String>) -> Self {
        Self(s, m.into())
    }
}

impl<E: Into<anyhow::Error>> From<E> for ApiError {
    fn from(e: E) -> Self {
        let e = e.into();
        tracing::error!("{e:#}");
        Self(StatusCode::INTERNAL_SERVER_ERROR, "Error interno del servidor".into())
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

type Res<T> = Result<T, ApiError>;

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

fn hash(s: &str) -> String {
    Sha256::digest(s.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

pub fn random_token(bytes: usize) -> String {
    let mut rng = rand::rng();
    (0..bytes).map(|_| format!("{:02x}", rng.random::<u8>())).collect()
}

impl App {
    async fn db<T: Send + 'static>(self: &Arc<Self>, f: impl FnOnce(&mut Connection) -> anyhow::Result<T> + Send + 'static) -> anyhow::Result<T> {
        let app = self.clone();
        tokio::task::spawn_blocking(move || f(&mut app.db.lock().unwrap_or_else(|e| e.into_inner()))).await?
    }
}

pub fn router(cfg: Config) -> anyhow::Result<Router> {
    std::fs::create_dir_all(cfg.data.join("archivos")).context("no se puede crear la carpeta de datos")?;
    let app = Arc::new(App {
        db: Mutex::new(db::open(&cfg.data.join("ranav.db"))?),
        tiles: tiles::Tiles::new(&cfg.data, &cfg.user_agent)?,
        key_hash: hash(&cfg.team_key),
        data: cfg.data,
        login_slots: tokio::sync::Semaphore::new(4),
    });
    let set = |k: HeaderName, v: &'static str| SetResponseHeaderLayer::if_not_present(k, HeaderValue::from_static(v));
    let site = ServeDir::new(&cfg.web).fallback(ServeFile::new(cfg.web.join("index.html")));
    Ok(Router::new()
        .route("/api/salud", get(|| async { Json(json!({"ok": true})) }))
        .route("/api/entrar", post(login))
        .route("/api/salir", post(logout))
        .route("/api/yo", get(|User(name): User| async move { Json(json!({ "name": name })) }))
        .route("/api/sync", post(sync).layer(DefaultBodyLimit::max(48 << 20)))
        .route("/api/archivos/{id}", get(get_blob).put(put_blob).layer(DefaultBodyLimit::max(64 << 20)))
        .route("/api/operaciones/{id}/exportar/{format}", get(export_op))
        .route("/api/mapas", get(list_maps).post(upload_map).layer(DefaultBodyLimit::disable()))
        .route("/api/registro", get(server_log))
        .route("/api/{*rest}", get(|| async { ApiError::new(StatusCode::NOT_FOUND, "No existe") }))
        .route("/teselas/{source}/{z}/{x}/{y}", get(tile))
        .with_state(app)
        .layer(axum::middleware::from_fn(logs::requests))
        .fallback_service(site)
        .layer(RequestDecompressionLayer::new())
        .layer(CompressionLayer::new())
        .layer(set(header::X_CONTENT_TYPE_OPTIONS, "nosniff"))
        .layer(set(header::REFERRER_POLICY, "same-origin"))
        .layer(set(header::CACHE_CONTROL, "no-cache"))
        .layer(set(
            header::CONTENT_SECURITY_POLICY,
            "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; img-src 'self' blob: data:; \
             style-src 'self' 'unsafe-inline'; connect-src 'self' blob: data: https://api.open-meteo.com https://gibs.earthdata.nasa.gov; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        )))
}

// ---------- Sesión ----------

const COOKIE: &str = "ranav_sesion";

fn token(h: &HeaderMap) -> Option<&str> {
    h.get_all(header::COOKIE).iter().filter_map(|v| v.to_str().ok()).flat_map(|v| v.split(';')).find_map(|c| {
        c.trim().strip_prefix(COOKIE)?.strip_prefix('=')
    })
}

/// Integrante autenticado.
struct User(String);

impl FromRequestParts<Shared> for User {
    type Rejection = ApiError;
    async fn from_request_parts(p: &mut Parts, app: &Shared) -> Res<Self> {
        let denied = || ApiError::new(StatusCode::UNAUTHORIZED, "Ingresa con la clave del equipo");
        let t = hash(token(&p.headers).ok_or_else(denied)?);
        let key = app.key_hash.clone();
        app.db(move |c| db::session_user(c, &t, &key)).await?.map(User).ok_or_else(denied)
    }
}

#[derive(Deserialize)]
struct Login {
    name: String,
    key: String,
}

fn cookie(h: &HeaderMap, value: &str, age: u32) -> String {
    // Detrás del proxy HTTPS la cookie nunca debe viajar en claro.
    let secure = h.get("x-forwarded-proto").is_some_and(|v| v == "https");
    format!("{COOKIE}={value}; Path=/; HttpOnly; SameSite=Strict; Max-Age={age}{}", if secure { "; Secure" } else { "" })
}

async fn login(State(app): State<Shared>, h: HeaderMap, Json(l): Json<Login>) -> Res<Response> {
    let name: String = l.name.trim().chars().filter(|c| !c.is_control()).take(60).collect();
    if name.is_empty() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "Escribe tu nombre"));
    }
    if !bool::from(hash(l.key.trim()).as_bytes().ct_eq(app.key_hash.as_bytes())) {
        // Retardo con cupos: frena la fuerza bruta sin dejar fuera al equipo.
        let _slot = app.login_slots.acquire().await?;
        tokio::time::sleep(Duration::from_millis(700)).await;
        return Err(ApiError::new(StatusCode::UNAUTHORIZED, "Clave incorrecta"));
    }
    let t = random_token(32);
    let (th, key, n) = (hash(&t), app.key_hash.clone(), name.clone());
    app.db(move |c| db::add_session(c, &th, &n, &key, now())).await?;
    Ok(([(header::SET_COOKIE, cookie(&h, &t, 180 * 86_400))], Json(json!({ "name": name }))).into_response())
}

async fn logout(State(app): State<Shared>, h: HeaderMap) -> Res<Response> {
    if let Some(t) = token(&h) {
        let t = hash(t);
        app.db(move |c| db::drop_session(c, &t)).await?;
    }
    Ok(([(header::SET_COOKIE, cookie(&h, "", 0))], Json(json!({"ok": true}))).into_response())
}

// ---------- Sincronización ----------

#[derive(Deserialize)]
struct SyncReq {
    #[serde(default)]
    server_id: Option<String>,
    #[serde(default)]
    cursor: i64,
    #[serde(default)]
    changes: Vec<Value>,
}

async fn sync(State(app): State<Shared>, User(name): User, Json(r): Json<SyncReq>) -> Res<Json<db::SyncResult>> {
    let sent = r.changes.len();
    let res = app.db(move |c| db::sync(c, &name, r.server_id.as_deref(), r.cursor, r.changes, now())).await?;
    if sent > 0 || !res.changes.is_empty() {
        tracing::info!("sincronización: {sent} recibidos, {} entregados, {} rechazados", res.changes.len(), res.rejected.len());
    }
    Ok(Json(res))
}

fn blob_path(app: &App, id: &str) -> Res<PathBuf> {
    let id = uuid::Uuid::parse_str(id).map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "Identificador no válido"))?;
    Ok(app.data.join("archivos").join(id.to_string()))
}

fn image_mime(b: &[u8]) -> Option<&'static str> {
    match b {
        [0xFF, 0xD8, 0xFF, ..] => Some("image/jpeg"),
        [0x89, b'P', b'N', b'G', ..] => Some("image/png"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("image/webp"),
        _ => None,
    }
}

async fn put_blob(State(app): State<Shared>, _: User, Path(id): Path<String>, body: Bytes) -> Res<StatusCode> {
    let path = blob_path(&app, &id)?;
    if image_mime(&body).is_none() {
        return Err(ApiError::new(StatusCode::UNSUPPORTED_MEDIA_TYPE, "Solo se aceptan imágenes JPG, PNG o WebP"));
    }
    if app.db(move |c| db::blob_mime(c, &id)).await?.is_none() {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "Primero sincroniza la ficha de la foto"));
    }
    // Una foto es evidencia: una vez guardada no se reemplaza.
    if !tokio::fs::try_exists(&path).await? {
        tiles::save(&path, &body).await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn get_blob(State(app): State<Shared>, _: User, Path(id): Path<String>) -> Res<Response> {
    let Ok(b) = tokio::fs::read(blob_path(&app, &id)?).await else {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "La imagen aún no llega al servidor"));
    };
    let mime = image_mime(&b).unwrap_or("application/octet-stream");
    Ok(([(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, "private, max-age=31536000, immutable")], b).into_response())
}

async fn export_op(State(app): State<Shared>, _: User, Path((id, format)): Path<(String, String)>) -> Res<Response> {
    let ents = app.db(move |c| db::operation(c, &id)).await?;
    if ents.is_empty() {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "Operación no encontrada"));
    }
    let mut photos = vec![];
    if format == "kmz" {
        for e in ents.iter().filter(|e| matches!(e.data, Payload::Photo { pos: Some(_), .. })) {
            if let Ok(b) = tokio::fs::read(blob_path(&app, &e.id)?).await {
                photos.push((e.id.clone(), b));
            }
        }
    }
    let f = format.clone();
    let r = tokio::task::spawn_blocking(move || export::export(&f, &ents, &photos)).await?;
    let (bytes, mime) = r.map_err(|e| ApiError::new(StatusCode::BAD_REQUEST, e.to_string()))?;
    let cd = format!("attachment; filename=\"ranav.{format}\"");
    Ok(([(header::CONTENT_TYPE, mime.to_string()), (header::CONTENT_DISPOSITION, cd)], bytes).into_response())
}

async fn server_log(State(app): State<Shared>, _: User) -> Res<Response> {
    let text = tokio::task::spawn_blocking(move || logs::tail(&app.data)).await??;
    Ok(([(header::CONTENT_TYPE, "text/plain; charset=utf-8")], text).into_response())
}

// ---------- Mapas ----------

async fn list_maps(State(app): State<Shared>, _: User) -> Res<Json<Vec<tiles::Source>>> {
    Ok(Json(tokio::task::spawn_blocking(move || {
        app.tiles.scan();
        app.tiles.list()
    })
    .await?))
}

#[derive(Deserialize)]
struct Upload {
    name: String,
}

/// Recibe un MBTiles por partes: pueden pesar gigabytes y no caben en memoria.
async fn upload_map(State(app): State<Shared>, _: User, Query(q): Query<Upload>, body: Body) -> Res<Json<tiles::Source>> {
    const MAX: u64 = 8 << 30;
    let tmp = app.data.join("mapas").join(format!(".{}.tmp", uuid::Uuid::new_v4()));
    let write = async {
        let mut f = tokio::fs::File::create(&tmp).await?;
        let mut s = body.into_data_stream();
        let mut n = 0_u64;
        while let Some(chunk) = s.next().await {
            let chunk = chunk?;
            n += chunk.len() as u64;
            anyhow::ensure!(n <= MAX, "archivo demasiado grande");
            f.write_all(&chunk).await?;
        }
        f.flush().await?;
        f.sync_all().await?;
        anyhow::Ok(())
    };
    let r = match write.await {
        Ok(()) => {
            let (a, t) = (app.clone(), tmp.clone());
            tokio::task::spawn_blocking(move || a.tiles.install(&t, &q.name)).await?
        }
        Err(e) => Err(e),
    };
    if r.is_err() {
        let _ = tokio::fs::remove_file(&tmp).await;
    }
    r.map(Json).map_err(|e| ApiError::new(StatusCode::BAD_REQUEST, format!("No se pudo instalar el mapa: {e}")))
}

async fn tile(State(app): State<Shared>, _: User, Path((source, z, x, y)): Path<(String, u8, u32, u32)>) -> Res<Response> {
    Ok(match app.tiles.get(&source, z, x, y).await? {
        tiles::Tile::Found(b, m) => ([(header::CONTENT_TYPE, m), (header::CACHE_CONTROL, "private, max-age=2592000")], b).into_response(),
        tiles::Tile::Missing => StatusCode::NOT_FOUND.into_response(),
        tiles::Tile::Unavailable => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    })
}
