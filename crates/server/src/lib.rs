//! Servidor de RAnav: sincroniza los teléfonos del equipo y sirve mapas.

pub mod arranque;
pub mod asistencia;
pub mod avisos;
pub mod cargos;
mod cuenta;
pub mod db;
pub mod equipo;
mod gestion;
pub mod logs;
pub mod material;
pub mod movilizacion;
pub mod perfiles;
pub mod planilla;
pub mod respaldo;
pub mod tiles;
pub mod ubicaciones;

use anyhow::Context;
use axum::{
    body::{Body, Bytes},
    extract::{DefaultBodyLimit, FromRequestParts, Path, Query, State},
    http::{header, request::Parts, HeaderMap, HeaderName, HeaderValue, Method, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use futures_util::StreamExt;
use rand::RngExt;
use equipo::{Access, Cordada, Person, Roles, Scope};
use ranav_core::{export, model::Payload};
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    path::PathBuf,
    sync::{atomic::{AtomicBool, Ordering}, Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use subtle::ConstantTimeEq;
use tokio::io::AsyncWriteExt;
use tower_http::{
    compression::CompressionLayer, cors::{Any, CorsLayer}, decompression::RequestDecompressionLayer, services::{ServeDir, ServeFile},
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
    /// Intentos de entrar como administración, por procedencia.
    admin_brake: cuenta::Freno,
    has_admin: AtomicBool,
    /// Cifra las fichas médicas y los documentos.
    vault: perfiles::Cofre,
    tiles: tiles::Tiles,
    login_slots: tokio::sync::Semaphore,
    /// Número de la última alerta: despierta a los teléfonos que esperan.
    alerts: tokio::sync::watch::Sender<i64>,
    /// Última revisión de los registros: despierta al mando.
    data_rev: tokio::sync::watch::Sender<i64>,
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
    std::fs::create_dir_all(cfg.data.join("documentos")).context("no se puede crear la carpeta de datos")?;
    std::fs::create_dir_all(cfg.data.join("archivos"))?;
    let db = db::open(&cfg.data.join("ranav.db"))?;
    let has_admin = cuenta::get(&db)?.is_some();
    let app = Arc::new(App {
        vault: perfiles::Cofre::open(&cfg.data, &db)?,
        alerts: tokio::sync::watch::Sender::new(avisos::last(&db)?),
        data_rev: tokio::sync::watch::Sender::new(db::last_rev(&db)?),
        db: Mutex::new(db),
        tiles: tiles::Tiles::new(&cfg.data, &cfg.user_agent)?,
        key_hash: hash(&cfg.team_key),
        admin_brake: cuenta::Freno::default(),
        has_admin: has_admin.into(),
        data: cfg.data,
        login_slots: tokio::sync::Semaphore::new(4),
    });
    let set = |k: HeaderName, v: &'static str| SetResponseHeaderLayer::if_not_present(k, HeaderValue::from_static(v));
    let site = ServeDir::new(&cfg.web).fallback(ServeFile::new(cfg.web.join("index.html")));
    Ok(Router::new()
        .route("/api/salud", get(|State(app): State<Shared>| async move { Json(json!({"ok": true, "cuenta": app.has_admin.load(Ordering::Relaxed)})) }))
        .route("/api/entrar", post(login))
        .route("/api/salir", post(logout))
        .route("/api/admin", post(make_admin))
        .route("/api/admin/contrasena", post(change_password))
        .route("/api/yo", get(|User(a): User| async move { Json(a) }))
        .route("/api/equipo", get(roster))
        .route("/api/equipo/cordadas", post(save_cordada))
        .route("/api/equipo/personas", post(save_person))
        .route("/api/equipo/personas/{id}/clave", post(renew_key))
        .route("/api/equipo/roles", post(save_roles))
        .route("/api/sync", post(sync).layer(DefaultBodyLimit::max(48 << 20)))
        .route("/api/avisos", get(alerts).post(send_alert))
        .route("/api/avisos/acuse", post(ack_alerts))
        .route("/api/avisos/{id}/acuses", get(receipts))
        .route("/api/avisos/{id}/anular", post(cancel_alert))
        .route("/api/ubicacion", post(report_place))
        .route("/api/ubicacion/detener", post(stop_place))
        .route("/api/ubicaciones", get(team_places))
        .route("/api/archivos/{id}", get(get_blob).put(put_blob).layer(DefaultBodyLimit::max(64 << 20)))
        .route("/api/operaciones/{id}/exportar/{format}", get(export_op))
        .route("/api/mapas", get(list_maps).post(upload_map).layer(DefaultBodyLimit::disable()))
        .merge(gestion::routes())
        .route("/api/registro", get(server_log))
        .route("/api/{*rest}", get(|| async { ApiError::new(StatusCode::NOT_FOUND, "No existe") }))
        .route("/teselas/{source}/{z}/{x}/{y}", get(tile))
        .with_state(app)
        // La app de Android y la del sitio viven en otro dominio y se identifican con `Authorization`.
        // Las cookies no se aceptan desde afuera, así que abrir el origen no expone la sesión de nadie.
        .layer(CorsLayer::new().allow_origin(Any).allow_methods([Method::GET, Method::POST, Method::PUT])
            .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE, header::CONTENT_ENCODING]).max_age(Duration::from_secs(7200)))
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
    if let Some(t) = h.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()?.strip_prefix("Bearer ")) {
        return Some(t);
    }
    h.get_all(header::COOKIE).iter().filter_map(|v| v.to_str().ok()).flat_map(|v| v.split(';')).find_map(|c| {
        c.trim().strip_prefix(COOKIE)?.strip_prefix('=')
    })
}

/// Integrante autenticado.
struct User(Access);

impl FromRequestParts<Shared> for User {
    type Rejection = ApiError;
    async fn from_request_parts(p: &mut Parts, app: &Shared) -> Res<Self> {
        let denied = || ApiError::new(StatusCode::UNAUTHORIZED, "Ingresa con tu código y tu clave");
        let t = hash(token(&p.headers).ok_or_else(denied)?);
        let key = app.key_hash.clone();
        app.db(move |c| db::session_access(c, &t, &key)).await?.map(User).ok_or_else(denied)
    }
}

#[derive(Deserialize)]
struct Login {
    name: String,
    key: String,
    /// La app instalada o abierta desde otro sitio guarda ella misma el identificador de sesión.
    #[serde(default)]
    token: bool,
}

/// Solo quien administra cambia personas y permisos.
struct Admin;

impl FromRequestParts<Shared> for Admin {
    type Rejection = ApiError;
    async fn from_request_parts(p: &mut Parts, app: &Shared) -> Res<Self> {
        let User(a) = User::from_request_parts(p, app).await?;
        a.admin.then_some(Admin).ok_or_else(|| ApiError::new(StatusCode::FORBIDDEN, "Solo el administrador puede hacer esto"))
    }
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
    if app.has_admin.load(Ordering::Relaxed) && cuenta::is_user(&name) {
        let c = check_password(&app, &h, l.key).await?;
        return open_session(&app, &h, l.token, c.nombre.clone(), c.sello(), None).await;
    }
    let team = app.key_hash.clone();
    let owner = bool::from(hash(l.key.trim()).as_bytes().ct_eq(team.as_bytes()));
    if owner && app.has_admin.load(Ordering::Relaxed) {
        return Err(ApiError::new(StatusCode::UNAUTHORIZED, "Esa clave ya no abre sesiones: entra como «admin» con la contraseña de administración"));
    }
    let n = name.clone();
    let entered = app.db(move |c| if owner { Ok(Some((Access::owner(c, n, &team)?, team))) } else { equipo::enter(c, &n, &l.key) }).await?;
    let Some((access, key)) = entered else {
        // Retardo con cupos: frena la fuerza bruta sin dejar fuera al equipo.
        let _slot = app.login_slots.acquire().await?;
        tokio::time::sleep(Duration::from_millis(700)).await;
        return Err(ApiError::new(StatusCode::UNAUTHORIZED, "Código o clave incorrectos"));
    };
    let person = (!access.id.is_empty()).then(|| access.id.clone());
    open_session(&app, &h, l.token, name, key, person).await
}

/// Sin `person` es la administración. `key` es lo que, al cambiar, la deja sin valor.
async fn open_session(app: &Shared, h: &HeaderMap, as_token: bool, name: String, key: String, person: Option<String>) -> Res<Response> {
    let t = random_token(32);
    let th = hash(&t);
    let team = app.key_hash.clone();
    let access = app.db(move |c| {
        db::add_session(c, &th, &name, &key, person.as_deref(), now())?;
        db::session_access(c, &th, &team)
    }).await?.ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "Código o clave incorrectos"))?;
    let mut me = serde_json::to_value(&access)?;
    if as_token {
        me["token"] = t.into();
        return Ok(Json(me).into_response());
    }
    Ok(([(header::SET_COOKIE, cookie(h, &t, 180 * 86_400))], Json(me)).into_response())
}

// ---------- Cuenta de administración ----------

/// De dónde viene el pedido. El proxy agrega al final la dirección real; lo anterior puede ser inventado.
fn origin(h: &HeaderMap) -> String {
    h.get_all("x-forwarded-for").iter().next_back().and_then(|v| v.to_str().ok()?.rsplit(',').next()).map_or_else(|| "este equipo".into(), |s| s.trim().into())
}

fn brake(app: &Shared, who: &str) -> Res<()> {
    app.admin_brake.try_from(who).map_err(|d| ApiError::new(StatusCode::TOO_MANY_REQUESTS, &format!("Demasiados intentos. Prueba de nuevo en {} min", d.as_secs().div_ceil(60))))
}

async fn check_password(app: &Shared, h: &HeaderMap, password: String) -> Res<cuenta::Cuenta> {
    let who = origin(h);
    brake(app, &who)?;
    let _slot = app.login_slots.acquire().await?;
    let c = app.db(|c| cuenta::get(c)).await?;
    let ok = tokio::task::spawn_blocking(move || c.filter(|c| c.abre(&password))).await?;
    let Some(c) = ok else {
        tokio::time::sleep(Duration::from_millis(700)).await;
        return Err(ApiError::new(StatusCode::UNAUTHORIZED, "Contraseña incorrecta"));
    };
    app.admin_brake.ok(&who);
    Ok(c)
}

async fn save_admin(app: &Shared, h: &HeaderMap, as_token: bool, name: &str, password: String) -> Res<Response> {
    let name: String = name.trim().chars().filter(|c| !c.is_control()).take(60).collect();
    if name.is_empty() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "Escribe tu nombre"));
    }
    let secret = checked(tokio::task::spawn_blocking(move || cuenta::protect(&password)).await??)?;
    let c = app.db(move |c| {
        let tx = c.transaction()?;
        cuenta::save(&tx, &name, &secret, now())?;
        tx.commit()?;
        cuenta::get(c)?.context("la cuenta no quedó guardada")
    }).await?;
    app.has_admin.store(true, Ordering::Relaxed);
    open_session(app, h, as_token, c.nombre.clone(), c.sello(), None).await
}

#[derive(Deserialize)]
struct NewAdmin {
    /// La del servidor: prueba que quien la escribe administra ese computador.
    clave: String,
    nombre: String,
    password: String,
    #[serde(default)]
    token: bool,
}

/// Crea la cuenta, o cambia su contraseña cuando se olvidó.
async fn make_admin(State(app): State<Shared>, h: HeaderMap, Json(n): Json<NewAdmin>) -> Res<Response> {
    let who = origin(&h);
    brake(&app, &who)?;
    if !bool::from(hash(n.clave.trim()).as_bytes().ct_eq(app.key_hash.as_bytes())) {
        tokio::time::sleep(Duration::from_millis(700)).await;
        return Err(ApiError::new(StatusCode::UNAUTHORIZED, "Esa no es la clave de este servidor"));
    }
    app.admin_brake.ok(&who);
    save_admin(&app, &h, n.token, &n.nombre, n.password).await
}

#[derive(Deserialize)]
struct NewPassword {
    actual: String,
    nueva: String,
    #[serde(default)]
    token: bool,
}

/// Con la sesión abierta también se pide la actual: un computador sin bloquear no basta para quedarse con la cuenta.
async fn change_password(State(app): State<Shared>, h: HeaderMap, User(a): User, Json(n): Json<NewPassword>) -> Res<Response> {
    if !a.id.is_empty() {
        return Err(ApiError::new(StatusCode::FORBIDDEN, "Solo la cuenta de administración tiene contraseña"));
    }
    let c = check_password(&app, &h, n.actual).await?;
    save_admin(&app, &h, n.token, &c.nombre, n.nueva).await
}

/// Quien pide un mapa: una persona con sesión, o quien usa este mismo computador sin ingresar.
struct Viewer(Option<Access>);

impl FromRequestParts<Shared> for Viewer {
    type Rejection = ApiError;
    async fn from_request_parts(p: &mut Parts, app: &Shared) -> Res<Self> {
        let host = p.headers.get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or_default();
        // Lo que llega de internet pasa por un proxy, que siempre lo anota.
        let here = ["localhost", "127.0.0.1", "[::1]"].iter().any(|l| host == *l || host.strip_prefix(l).is_some_and(|r| r.starts_with(':')))
            && !p.headers.keys().any(|k| k.as_str().starts_with("x-forwarded-") || k == header::FORWARDED);
        match User::from_request_parts(p, app).await {
            Ok(User(a)) => Ok(Self(Some(a))),
            Err(_) if here => Ok(Self(None)),
            Err(e) => Err(e),
        }
    }
}

async fn logout(State(app): State<Shared>, h: HeaderMap) -> Res<Response> {
    if let Some(t) = token(&h) {
        let t = hash(t);
        app.db(move |c| db::drop_session(c, &t)).await?;
    }
    Ok(([(header::SET_COOKIE, cookie(&h, "", 0))], Json(json!({"ok": true}))).into_response())
}

// ---------- Equipo ----------

fn checked<T>(r: std::result::Result<T, &'static str>) -> Res<T> {
    r.map_err(|e| ApiError::new(StatusCode::BAD_REQUEST, e))
}

async fn roster(State(app): State<Shared>, User(a): User) -> Res<Json<Value>> {
    let mut r = serde_json::to_value(app.db(move |c| equipo::roster(c, &a)).await?).map_err(anyhow::Error::from)?;
    // Dirección con la que se llega desde afuera. Quien administra puede estar mirando «localhost» en el mismo computador.
    r["public"] = std::env::var("RANAV_PUBLICA").ok().filter(|u| u.starts_with("https://")).into();
    Ok(Json(r))
}

async fn save_cordada(State(app): State<Shared>, _: Admin, Json(t): Json<Cordada>) -> Res<Json<Cordada>> {
    checked(app.db(move |c| equipo::save_cordada(c, t)).await?).map(Json)
}

async fn save_person(State(app): State<Shared>, User(a): User, Json(p): Json<Person>) -> Res<Json<Value>> {
    let saved = app.db(move |c| Ok(if equipo::may_save_person(c, &a, &p)? { Some(equipo::save_person(c, p)?) } else { None })).await?;
    let Some(saved) = saved else { return Err(ApiError::new(StatusCode::FORBIDDEN, "Solo quien administra puede dar mando o cambiar el acceso de una persona")) };
    let (p, key) = checked(saved)?;
    let me = with_key(&app, &p.id, key.is_some()).await?;
    Ok(Json(json!({ "person": p, "key": key, "me": me })))
}

async fn renew_key(State(app): State<Shared>, _: Admin, Path(id): Path<String>) -> Res<Json<Value>> {
    let i = id.clone();
    let key = checked(app.db(move |c| equipo::renew_key(c, &i)).await?)?;
    Ok(Json(json!({ "key": key, "me": with_key(&app, &id, true).await? })))
}

/// Con la clave recién creada va el acceso completo: permite preparar un teléfono que no tendrá señal.
async fn with_key(app: &Shared, id: &str, new: bool) -> Res<Option<Access>> {
    let id = id.to_string();
    Ok(if new { app.db(move |c| equipo::person_access(c, &id)).await? } else { None })
}

async fn save_roles(State(app): State<Shared>, _: Admin, Json(r): Json<Roles>) -> Res<StatusCode> {
    checked(app.db(move |c| equipo::save_roles(c, &r)).await?)?;
    Ok(StatusCode::NO_CONTENT)
}

// ---------- Alertas ----------

/// Bajo los plazos habituales de los intermediarios, para que no corten la espera.
const WAIT_MAX: u64 = 110;

#[derive(Deserialize)]
struct Since {
    #[serde(default)]
    desde: i64,
    /// Segundos que puede esperar la respuesta si aún no hay nada nuevo.
    #[serde(default)]
    espera: u64,
    /// Revisión de registros que ya conoce quien pregunta.
    datos: Option<i64>,
}

async fn alerts(State(app): State<Shared>, User(a): User, Query(q): Query<Since>) -> Res<Json<avisos::Page>> {
    let mut new = app.alerts.subscribe();
    let mut data = app.data_rev.subscribe();
    let known = q.datos.filter(|_| avisos::commands(&a));
    let end = tokio::time::Instant::now() + Duration::from_secs(q.espera.min(WAIT_MAX));
    let mut cursor = q.desde;
    loop {
        new.borrow_and_update();
        let rev = *data.borrow_and_update();
        let who = a.clone();
        let mut page = app.db(move |c| avisos::since(c, &who, cursor)).await?;
        // Una base restaurada parte de más atrás: el teléfono debe volver a empezar.
        if cursor > *new.borrow() {
            let who = a.clone();
            page = app.db(move |c| avisos::since(c, &who, 0)).await?;
        }
        page.data = known.map(|_| rev);
        if !page.alerts.is_empty() || (page.cursor < q.desde && !page.more) || known.is_some_and(|k| k != rev) {
            return Ok(Json(page));
        }
        cursor = page.cursor;
        if !page.more {
            tokio::select! {
                r = new.changed() => if r.is_err() { return Ok(Json(page)) },
                r = data.changed(), if known.is_some() => if r.is_err() { return Ok(Json(page)) },
                () = tokio::time::sleep_until(end) => return Ok(Json(page)),
            }
        }
    }
}

fn command(a: &Access) -> Res<()> {
    if avisos::commands(a) { Ok(()) } else { Err(ApiError::new(StatusCode::FORBIDDEN, "Solo el mando envía alertas")) }
}

async fn send_alert(State(app): State<Shared>, User(a): User, Json(n): Json<avisos::NewAlert>) -> Res<StatusCode> {
    command(&a)?;
    let last = app.db(move |c| {
        let r = avisos::send(c, &a, &n, now())?;
        Ok(match r { Ok(()) => Ok(avisos::last(c)?), Err(e) => Err(e) })
    }).await?;
    app.alerts.send_replace(checked(last)?);
    tracing::info!("alerta enviada");
    Ok(StatusCode::NO_CONTENT)
}

async fn cancel_alert(State(app): State<Shared>, User(a): User, Path(id): Path<String>) -> Res<StatusCode> {
    command(&a)?;
    let last = app.db(move |c| { avisos::cancel(c, &id)?; avisos::last(c) }).await?;
    app.alerts.send_replace(last);
    Ok(StatusCode::NO_CONTENT)
}

// ---------- Ubicación del equipo ----------

async fn report_place(State(app): State<Shared>, User(a): User, Json(r): Json<ubicaciones::Report>) -> Res<StatusCode> {
    checked(app.db(move |c| ubicaciones::report(c, &a, &r, now())).await?)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn stop_place(State(app): State<Shared>, User(a): User) -> Res<StatusCode> {
    app.db(move |c| ubicaciones::stop(c, &a)).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Solo el mando: es información de personas, no de la búsqueda.
async fn team_places(State(app): State<Shared>, User(a): User) -> Res<Json<Vec<ubicaciones::Member>>> {
    command(&a)?;
    Ok(Json(app.db(|c| ubicaciones::team(c, now())).await?))
}

async fn ack_alerts(State(app): State<Shared>, User(a): User, Json(l): Json<Vec<avisos::Ack>>) -> Res<StatusCode> {
    app.db(move |c| avisos::ack(c, &a, &l, now())).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn receipts(State(app): State<Shared>, User(a): User, Path(id): Path<String>) -> Res<Json<Vec<avisos::Receipt>>> {
    command(&a)?;
    Ok(Json(app.db(move |c| avisos::receipts(c, &id)).await?))
}

// ---------- Sincronización ----------

#[derive(Deserialize)]
struct SyncReq {
    #[serde(default)]
    server_id: Option<String>,
    #[serde(default)]
    scope: Option<String>,
    #[serde(default)]
    cursor: i64,
    #[serde(default)]
    changes: Vec<Value>,
}

async fn sync(State(app): State<Shared>, User(a): User, Json(r): Json<SyncReq>) -> Res<Json<db::SyncResult>> {
    let sent = r.changes.len();
    let team = app.key_hash.clone();
    let (res, rev) = app.db(move |c| {
        let r = db::sync(c, &a, &team, r.server_id.as_deref(), r.scope.as_deref(), r.cursor, r.changes, now())?;
        Ok((r, db::last_rev(c)?))
    }).await?;
    app.data_rev.send_if_modified(|v| { let new = *v != rev; *v = rev; new });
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

async fn put_blob(State(app): State<Shared>, User(a): User, Path(id): Path<String>, body: Bytes) -> Res<StatusCode> {
    let path = blob_path(&app, &id)?;
    if image_mime(&body).is_none() {
        return Err(ApiError::new(StatusCode::UNSUPPORTED_MEDIA_TYPE, "Solo se aceptan imágenes JPG, PNG o WebP"));
    }
    match app.db(move |c| db::blob_access(c, &a, &id)).await? {
        (_, true) => {}
        (true, false) => return Err(ApiError::new(StatusCode::FORBIDDEN, "Solo puedes escribir en lo de tu cordada")),
        _ => return Err(ApiError::new(StatusCode::NOT_FOUND, "Primero sincroniza la ficha de la foto")),
    }
    // Una foto es evidencia: una vez guardada no se reemplaza.
    if !tokio::fs::try_exists(&path).await? {
        tiles::save(&path, &body).await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn get_blob(State(app): State<Shared>, User(a): User, Path(id): Path<String>) -> Res<Response> {
    let path = blob_path(&app, &id)?;
    let missing = || ApiError::new(StatusCode::NOT_FOUND, "La imagen aún no llega al servidor");
    // Quien no puede leerla recibe la misma respuesta que si no existiera.
    if !app.db(move |c| db::blob_access(c, &a, &id)).await?.0 {
        return Err(missing());
    }
    let b = tokio::fs::read(path).await.map_err(|_| missing())?;
    let mime = image_mime(&b).unwrap_or("application/octet-stream");
    Ok(([(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, "private, max-age=31536000, immutable")], b).into_response())
}

async fn export_op(State(app): State<Shared>, User(a): User, Path((id, format)): Path<(String, String)>) -> Res<Response> {
    let ents = app.db(move |c| db::operation(c, &a, &id)).await?;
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

async fn server_log(State(app): State<Shared>, _: Admin) -> Res<Response> {
    let text = tokio::task::spawn_blocking(move || logs::tail(&app.data)).await??;
    Ok(([(header::CONTENT_TYPE, "text/plain; charset=utf-8")], text).into_response())
}

// ---------- Mapas ----------

async fn list_maps(State(app): State<Shared>, Viewer(v): Viewer) -> Res<Json<Vec<tiles::Source>>> {
    Ok(Json(tokio::task::spawn_blocking(move || {
        app.tiles.scan();
        let mut l = app.tiles.list();
        // Las cartas que subió el grupo son del grupo.
        l.retain(|s| v.is_some() || app.tiles.public(&s.id));
        l
    })
    .await?))
}

#[derive(Deserialize)]
struct Upload {
    name: String,
}

/// Recibe un MBTiles por partes: pueden pesar gigabytes y no caben en memoria.
async fn upload_map(State(app): State<Shared>, User(a): User, Query(q): Query<Upload>, body: Body) -> Res<Json<tiles::Source>> {
    if a.write != Scope::Todo {
        return Err(ApiError::new(StatusCode::FORBIDDEN, "Tu rol no permite subir mapas para todo el equipo"));
    }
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

async fn tile(State(app): State<Shared>, Viewer(v): Viewer, Path((source, z, x, y)): Path<(String, u8, u32, u32)>) -> Res<Response> {
    if v.is_none() && !app.tiles.public(&source) {
        return Err(ApiError::new(StatusCode::UNAUTHORIZED, "Ingresa con tu código y tu clave"));
    }
    Ok(match app.tiles.get(&source, z, x, y).await? {
        tiles::Tile::Found(b, m) => ([(header::CONTENT_TYPE, m), (header::CACHE_CONTROL, "private, max-age=2592000")], b).into_response(),
        tiles::Tile::Missing => StatusCode::NOT_FOUND.into_response(),
        tiles::Tile::Unavailable => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    })
}
