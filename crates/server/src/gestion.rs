//! Direcciones de la gestión del grupo: cargos, perfiles, asistencia y material.

use crate::{asistencia, avisos, cargos, db, equipo, material, movilizacion, perfiles, planilla, tiles, Admin, ApiError, Res, Shared, User, now, checked, image_mime};
use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post, put},
    Json, Router,
};
use serde_json::{json, Value};

pub fn routes() -> Router<Shared> {
    Router::new()
        .route("/api/gestion", get(pulse))
        .route("/api/gestion/cargos", get(chart).post(save_cargo))
        .route("/api/gestion/cargos/orden", post(arrange))
        .route("/api/gestion/personas", get(summary))
        .route("/api/gestion/personas/{id}/cargos", post(assign))
        .route("/api/gestion/personas/{id}/ficha", get(personal).post(save_personal))
        .route("/api/gestion/personas/{id}/salud", get(medical).post(save_medical))
        .route("/api/gestion/personas/{id}/documentos", get(documents).post(add_document))
        .route("/api/gestion/personas/{id}/historial", get(history))
        .route("/api/gestion/documentos/{id}", put(put_file).get(get_file).layer(DefaultBodyLimit::max(MAX_FILE + 1024)))
        .route("/api/gestion/documentos/{id}/quitar", post(drop_document))
        .route("/api/gestion/asistencia", get(book).post(attend).layer(DefaultBodyLimit::max(8 << 20)))
        .route("/api/gestion/material", get(my_material).post(write_material).layer(DefaultBodyLimit::max(8 << 20)))
        .route("/api/gestion/movilizaciones", get(activations).post(save_activation))
        .route("/api/gestion/movilizaciones/respuestas", post(answer_activations))
        .route("/api/gestion/movilizaciones/{id}/fase", post(advance))
        .route("/api/gestion/movilizaciones/{id}/nomina", post(activation_roster))
        .route("/api/gestion/movilizaciones/{id}/anexos", post(attach).layer(DefaultBodyLimit::max(MAX_FILE + 1024)))
        .route("/api/gestion/anexos/{id}", get(get_attachment))
        .route("/api/gestion/anexos/{id}/quitar", post(detach))
        .route("/api/gestion/movilizaciones/{id}/formularios", get(forms).post(save_form))
        .route("/api/gestion/formularios/{id}/quitar", post(drop_form))
        .route("/api/gestion/categorias", post(save_category))
        .route("/api/gestion/articulos", post(save_items).layer(DefaultBodyLimit::max(8 << 20)))
        .route("/api/gestion/articulos/{id}/bitacora", get(item_log))
        .route("/api/gestion/articulos/{id}/quitar", post(drop_item))
        .route("/api/gestion/bitacora", get(whole_log))
        .route("/api/gestion/bitacora/{id}/anular", post(cancel_entry))
        .route("/api/gestion/bitacora/{id}/visto", post(approve_entry))
        .route("/api/gestion/inventario/leer", post(read_sheet).layer(DefaultBodyLimit::max(8 << 20)))
        .route("/api/gestion/hojas", get(all_sheets))
        .route("/api/gestion/personas/{id}/hojas", get(sheets).post(save_sheet))
}

const MAX_FILE: usize = 15 << 20;

fn paso<T>(r: std::result::Result<T, (u16, &'static str)>) -> Res<T> {
    r.map_err(|(s, m)| ApiError::new(StatusCode::from_u16(s).unwrap_or(StatusCode::BAD_REQUEST), m))
}

/// Lo mínimo para saber si hay algo nuevo.
async fn pulse(State(app): State<Shared>, User(a): User) -> Res<Json<Value>> {
    let (rev, team) = app.db(|c| Ok((cargos::rev(c)?, equipo::rev(c)?))).await?;
    Ok(Json(json!({ "rev": rev, "team_rev": team, "me": a })))
}

async fn chart(State(app): State<Shared>, _: User) -> Res<Json<cargos::Organigrama>> {
    Ok(Json(app.db(|c| cargos::chart(c)).await?))
}

async fn save_cargo(State(app): State<Shared>, User(a): User, _: Admin, Json(k): Json<cargos::Cargo>) -> Res<Json<Value>> {
    let id = checked(app.db(move |c| cargos::save(c, &a, k, now())).await?)?;
    Ok(Json(json!({ "id": id })))
}

async fn arrange(State(app): State<Shared>, User(a): User, _: Admin, Json(l): Json<Vec<cargos::Lugar>>) -> Res<StatusCode> {
    checked(app.db(move |c| cargos::arrange(c, &a, &l, now())).await?)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn assign(State(app): State<Shared>, User(a): User, _: Admin, Path(id): Path<String>, Json(l): Json<Vec<cargos::Asignado>>) -> Res<StatusCode> {
    checked(app.db(move |c| cargos::assign(c, &a, &id, &l, now())).await?)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn summary(State(app): State<Shared>, User(a): User) -> Res<Json<Vec<perfiles::Resumen>>> {
    let s = app.clone();
    Ok(Json(app.db(move |c| perfiles::summary(c, &s.vault, &a)).await?))
}

async fn personal(State(app): State<Shared>, User(a): User, Path(id): Path<String>) -> Res<Json<perfiles::Ficha<perfiles::Personal>>> {
    paso(app.db(move |c| perfiles::personal(c, &a, &id)).await?).map(Json)
}

async fn save_personal(State(app): State<Shared>, User(a): User, Path(id): Path<String>, Json(d): Json<perfiles::Personal>) -> Res<StatusCode> {
    paso(app.db(move |c| perfiles::save_personal(c, &a, &id, d, now())).await?)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn medical(State(app): State<Shared>, User(a): User, Path(id): Path<String>) -> Res<Response> {
    let s = app.clone();
    let f = paso(app.db(move |c| perfiles::medical(c, &s.vault, &a, &id, now())).await?)?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(f)).into_response())
}

async fn save_medical(State(app): State<Shared>, User(a): User, Path(id): Path<String>, Json(d): Json<perfiles::Medica>) -> Res<StatusCode> {
    let s = app.clone();
    paso(app.db(move |c| perfiles::save_medical(c, &s.vault, &a, &id, d, now())).await?)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn history(State(app): State<Shared>, User(a): User, Path(id): Path<String>) -> Res<Json<Vec<perfiles::Anotacion>>> {
    paso(app.db(move |c| perfiles::history(c, &a, &id)).await?).map(Json)
}

// ---------- Documentos ----------

async fn documents(State(app): State<Shared>, User(a): User, Path(id): Path<String>) -> Res<Json<Vec<perfiles::Documento>>> {
    paso(app.db(move |c| perfiles::documents(c, &a, &id)).await?).map(Json)
}

async fn add_document(State(app): State<Shared>, User(a): User, Path(id): Path<String>, Json(d): Json<perfiles::Documento>) -> Res<Json<Value>> {
    let id = paso(app.db(move |c| perfiles::add_document(c, &a, &id, &d, now())).await?)?;
    Ok(Json(json!({ "id": id })))
}

fn missing() -> ApiError {
    ApiError::new(StatusCode::NOT_FOUND, "Ese documento no existe o no lo puedes ver")
}

/// Solo si el id existe en la base: nunca sale de la carpeta.
fn path(app: &Shared, id: &str) -> std::path::PathBuf {
    app.data.join("documentos").join(id)
}

fn accepted(body: &Bytes) -> Res<&'static str> {
    let mime = if body.starts_with(b"%PDF-") { Some("application/pdf") } else { image_mime(body) };
    let Some(mime) = mime else { return Err(ApiError::new(StatusCode::UNSUPPORTED_MEDIA_TYPE, "Solo se aceptan archivos PDF, JPG, PNG o WebP")) };
    if body.len() > MAX_FILE {
        return Err(ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "El archivo pesa más de 15 MB"));
    }
    Ok(mime)
}

fn no_key() -> ApiError {
    ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "Falta la llave de los documentos en el servidor (salud.clave)")
}

async fn write_file(app: &Shared, id: &str, body: Bytes) -> Res<()> {
    let (s, i) = (app.clone(), id.to_string());
    let sealed = tokio::task::spawn_blocking(move || s.vault.seal(&i, &body)).await??.ok_or_else(no_key)?;
    tiles::save(&path(app, id), &sealed).await?;
    Ok(())
}

async fn read_file(app: &Shared, id: String, mime: String) -> Res<Response> {
    let sealed = tokio::fs::read(path(app, &id)).await.map_err(|_| missing())?;
    let s = app.clone();
    let plain = tokio::task::spawn_blocking(move || s.vault.unseal(&id, &sealed)).await??.ok_or_else(no_key)?;
    Ok(([(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, "no-store".into())], plain).into_response())
}

async fn put_file(State(app): State<Shared>, User(a): User, Path(id): Path<String>, body: Bytes) -> Res<StatusCode> {
    let mime = accepted(&body)?;
    let i = id.clone();
    let Some((_, _, had)) = app.db(move |c| perfiles::document(c, &a, &i, true)).await? else { return Err(missing()) };
    if had.is_some() {
        return Err(ApiError::new(StatusCode::CONFLICT, "Ese documento ya tiene su archivo: quítalo y agrega otro"));
    }
    write_file(&app, &id, body).await?;
    app.db(move |c| perfiles::document_file(c, &id, mime)).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn get_file(State(app): State<Shared>, User(a): User, Path(id): Path<String>) -> Res<Response> {
    let i = id.clone();
    let Some((_, _, Some(mime))) = app.db(move |c| perfiles::document(c, &a, &i, false)).await? else { return Err(missing()) };
    read_file(&app, id, mime).await
}

async fn drop_document(State(app): State<Shared>, User(a): User, Path(id): Path<String>) -> Res<StatusCode> {
    let i = id.clone();
    paso(app.db(move |c| perfiles::drop_document(c, &a, &i, now())).await?)?;
    let _ = tokio::fs::remove_file(path(&app, &id)).await;
    Ok(StatusCode::NO_CONTENT)
}

// ---------- Asistencia ----------

async fn book(State(app): State<Shared>, User(a): User) -> Res<Json<asistencia::Libro>> {
    Ok(Json(app.db(move |c| asistencia::book(c, &a)).await?))
}

async fn attend(State(app): State<Shared>, User(a): User, Json(e): Json<asistencia::Envio>) -> Res<Json<Value>> {
    let (rechazos, libro) = app.db(move |c| {
        let r = asistencia::apply(c, &a, e, now())?;
        Ok((r, asistencia::book(c, &a)?))
    }).await?;
    Ok(Json(json!({ "rechazos": rechazos, "libro": libro })))
}

// ---------- Material ----------

async fn my_material(State(app): State<Shared>, User(a): User) -> Res<Json<material::Material>> {
    Ok(Json(app.db(move |c| material::mine(c, &a)).await?))
}

async fn write_material(State(app): State<Shared>, User(a): User, Json(e): Json<material::Envio>) -> Res<Json<Value>> {
    let (rechazos, m) = app.db(move |c| {
        let r = material::apply(c, &a, e, now())?;
        Ok((r, material::mine(c, &a)?))
    }).await?;
    Ok(Json(json!({ "rechazos": rechazos, "material": m })))
}

async fn save_category(State(app): State<Shared>, User(a): User, Json(k): Json<material::Categoria>) -> Res<Json<Value>> {
    let id = paso(app.db(move |c| material::save_category(c, &a, k, now())).await?)?;
    Ok(Json(json!({ "id": id })))
}

async fn save_items(State(app): State<Shared>, User(a): User, Json(l): Json<Vec<material::Articulo>>) -> Res<Json<Value>> {
    let r = app.db(move |c| Ok(material::save_items(c, &a, l, now()))).await?;
    let ids = r.map_err(|(s, m)| ApiError::new(StatusCode::from_u16(s).unwrap_or(StatusCode::BAD_REQUEST), m))?;
    Ok(Json(json!({ "ids": ids })))
}

async fn drop_item(State(app): State<Shared>, User(a): User, Path(id): Path<String>) -> Res<StatusCode> {
    paso(app.db(move |c| material::drop_item(c, &a, &id, now())).await?)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn item_log(State(app): State<Shared>, User(a): User, Path(id): Path<String>) -> Res<Json<Vec<material::Entrada>>> {
    Ok(Json(app.db(move |c| material::entries(c, &a, Some(&id))).await?))
}

async fn whole_log(State(app): State<Shared>, User(a): User) -> Res<Json<Vec<material::Entrada>>> {
    Ok(Json(app.db(move |c| material::entries(c, &a, None)).await?))
}

#[derive(serde::Deserialize)]
struct Motivo {
    motivo: String,
}

async fn cancel_entry(State(app): State<Shared>, User(a): User, Path(id): Path<String>, Json(m): Json<Motivo>) -> Res<StatusCode> {
    paso(app.db(move |c| material::cancel(c, &a, &id, &m.motivo, now())).await?)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn approve_entry(State(app): State<Shared>, User(a): User, Path(id): Path<String>) -> Res<StatusCode> {
    paso(app.db(move |c| material::approve(c, &a, &id, now())).await?)?;
    Ok(StatusCode::NO_CONTENT)
}

/// Lee la planilla sin guardar nada: la persona revisa y recién entonces la importa.
async fn read_sheet(State(app): State<Shared>, User(a): User, body: Bytes) -> Res<Json<Value>> {
    if a.can(cargos::Permiso::Inventario).write != equipo::Scope::Todo {
        return Err(ApiError::new(StatusCode::FORBIDDEN, perfiles::SIN_PERMISO.1));
    }
    let l = tokio::task::spawn_blocking(move || planilla::read(&body)).await?.map_err(|e| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, format!("No se pudo leer el archivo: {e}")))?;
    let mut titles: Vec<String> = vec![];
    for f in &l.filas {
        if !titles.contains(&f.seccion) {
            titles.push(f.seccion.clone());
        }
    }
    let t = titles.clone();
    let found = app.db(move |c| material::suggest(c, &t)).await?;
    let secciones: Vec<Value> = titles.iter().zip(found).map(|(t, id)| json!({ "titulo": t, "categoria": id })).collect();
    Ok(Json(json!({ "hoja": l.hoja, "filas": l.filas, "avisos": l.avisos, "secciones": secciones })))
}

async fn sheets(State(app): State<Shared>, User(a): User, Path(id): Path<String>) -> Res<Json<Vec<material::Hoja>>> {
    paso(app.db(move |c| material::sheets(c, &a, &id)).await?).map(Json)
}

async fn all_sheets(State(app): State<Shared>, User(a): User) -> Res<Json<Vec<material::Hoja>>> {
    Ok(Json(app.db(move |c| material::all_sheets(c, &a)).await?))
}

async fn save_sheet(State(app): State<Shared>, User(a): User, Path(id): Path<String>, Json(e): Json<material::Entrega>) -> Res<Json<Value>> {
    let id = paso(app.db(move |c| material::save_sheet(c, &a, &id, e, now())).await?)?;
    Ok(Json(json!({ "id": id })))
}

// ---------- Movilizaciones ----------

async fn activations(State(app): State<Shared>, User(a): User) -> Res<Json<Vec<movilizacion::Activacion>>> {
    Ok(Json(app.db(move |c| movilizacion::list(c, &a)).await?))
}

async fn save_activation(State(app): State<Shared>, User(a): User, Json(d): Json<movilizacion::Datos>) -> Res<StatusCode> {
    let alert = paso(app.db(move |c| match movilizacion::save(c, &a, &d, now())? {
        Ok(()) => Ok(Ok(avisos::last(c)?)),
        Err(e) => Ok(Err(e)),
    }).await?)?;
    app.alerts.send_replace(alert);
    Ok(StatusCode::NO_CONTENT)
}

async fn advance(State(app): State<Shared>, User(a): User, Path(id): Path<String>, Json(p): Json<movilizacion::Avance>) -> Res<StatusCode> {
    let (alert, rev) = paso(app.db(move |c| match movilizacion::advance(c, &a, &id, &p, now())? {
        Ok(()) => Ok(Ok((avisos::last(c)?, db::last_rev(c)?))),
        Err(e) => Ok(Err(e)),
    }).await?)?;
    // Despierta a los teléfonos que esperan avisos, y al puesto por la operación nueva.
    app.alerts.send_replace(alert);
    app.data_rev.send_replace(rev);
    Ok(StatusCode::NO_CONTENT)
}

#[derive(serde::Deserialize)]
struct Nomina {
    personas: Vec<String>,
    va: bool,
}

async fn activation_roster(State(app): State<Shared>, User(a): User, Path(id): Path<String>, Json(n): Json<Nomina>) -> Res<StatusCode> {
    paso(app.db(move |c| movilizacion::roster(c, &a, &id, &n.personas, n.va, now())).await?)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn answer_activations(State(app): State<Shared>, User(a): User, Json(l): Json<Vec<movilizacion::Respuesta>>) -> Res<Json<Value>> {
    let (rechazos, list) = app.db(move |c| {
        let r = movilizacion::answer(c, &a, l, now())?;
        Ok((r, movilizacion::list(c, &a)?))
    }).await?;
    Ok(Json(json!({ "rechazos": rechazos, "movilizaciones": list })))
}

#[derive(serde::Deserialize)]
struct Archivo {
    #[serde(default)]
    nombre: String,
}

async fn attach(State(app): State<Shared>, User(a): User, Path(id): Path<String>, Query(q): Query<Archivo>, body: Bytes) -> Res<Json<Value>> {
    let (b, i) = (a.clone(), id.clone());
    paso(app.db(move |c| movilizacion::may_attach(c, &b, &i)).await?)?;
    let mime = accepted(&body)?;
    // El nombre en el disco lo pone el servidor: quien anexa no puede pisar otro documento.
    let file = uuid::Uuid::new_v4().to_string();
    write_file(&app, &file, body).await?;
    let f = file.clone();
    let r = app.db(move |c| movilizacion::attach(c, &a, &id, &f, &q.nombre, mime, now())).await;
    if !matches!(r, Ok(Ok(()))) {
        let _ = tokio::fs::remove_file(path(&app, &file)).await;
    }
    paso(r?)?;
    Ok(Json(json!({ "id": file })))
}

async fn get_attachment(State(app): State<Shared>, User(a): User, Path(id): Path<String>) -> Res<Response> {
    let i = id.clone();
    let mime = app.db(move |c| movilizacion::attachment(c, &a, &i)).await?.ok_or_else(missing)?;
    read_file(&app, id, mime).await
}

async fn detach(State(app): State<Shared>, User(a): User, Path(id): Path<String>) -> Res<StatusCode> {
    let i = id.clone();
    paso(app.db(move |c| movilizacion::detach(c, &a, &i, now())).await?)?;
    let _ = tokio::fs::remove_file(path(&app, &id)).await;
    Ok(StatusCode::NO_CONTENT)
}

async fn forms(State(app): State<Shared>, User(a): User, Path(id): Path<String>) -> Res<Response> {
    let s = app.clone();
    let l = paso(app.db(move |c| movilizacion::forms(c, &s.vault, &a, &id)).await?)?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(l)).into_response())
}

async fn save_form(State(app): State<Shared>, User(a): User, Path(id): Path<String>, Json(f): Json<movilizacion::Formulario>) -> Res<Json<Value>> {
    let s = app.clone();
    let at = paso(app.db(move |c| movilizacion::save_form(c, &s.vault, &a, &id, &f, now())).await?)?;
    Ok(Json(json!({ "actualizado": at })))
}

async fn drop_form(State(app): State<Shared>, User(a): User, Path(id): Path<String>) -> Res<StatusCode> {
    paso(app.db(move |c| movilizacion::drop_form(c, &a, &id, now())).await?)?;
    Ok(StatusCode::NO_CONTENT)
}
