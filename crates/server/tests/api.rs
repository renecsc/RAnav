use axum::{body::Body, http::{header, Request, StatusCode}, Router};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tower::ServiceExt;

const KEY: &str = "clave-de-prueba-123";

struct Tmp(PathBuf);
impl Drop for Tmp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn tmp() -> Tmp {
    let p = std::env::temp_dir().join(format!("ranav-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&p).unwrap();
    Tmp(p)
}

fn app(dir: &Path, key: &str) -> Router {
    ranav_server::router(ranav_server::Config { data: dir.into(), web: dir.join("web"), team_key: key.into(), user_agent: "t".into() }).unwrap()
}

async fn call(app: &Router, method: &str, uri: &str, cookie: &str, body: impl Into<Body>) -> (StatusCode, Vec<u8>, String) {
    let r = Request::builder().method(method).uri(uri).header(header::COOKIE, cookie).header(header::CONTENT_TYPE, "application/json");
    let r = app.clone().oneshot(r.body(body.into()).unwrap()).await.unwrap();
    let (s, set) = (r.status(), r.headers().get(header::SET_COOKIE).map(|c| c.to_str().unwrap().split(';').next().unwrap().to_string()).unwrap_or_default());
    (s, r.into_body().collect().await.unwrap().to_bytes().to_vec(), set)
}

async fn login(app: &Router, name: &str) -> String {
    let (s, _, c) = call(app, "POST", "/api/entrar", "", json!({"name": name, "key": KEY}).to_string()).await;
    assert_eq!(s, 200);
    c
}

async fn sync(app: &Router, c: &str, server: Option<&str>, cursor: i64, changes: Value) -> Value {
    let (s, b, _) = call(app, "POST", "/api/sync", c, json!({"server_id": server, "cursor": cursor, "changes": changes}).to_string()).await;
    assert_eq!(s, 200, "{}", String::from_utf8_lossy(&b));
    serde_json::from_slice(&b).unwrap()
}

fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}

fn wpt(id: &str, op: &str, name: &str, at: i64) -> Value {
    json!({"id": id, "op_id": op, "updated_at": at, "data": {"kind": "waypoint", "name": name, "pos": {"lat": -35.9, "lon": -71.3}, "created_at": 1}})
}

#[tokio::test]
async fn todo_exige_clave() {
    let d = tmp();
    let a = app(&d.0, KEY);
    for (m, u) in [("POST", "/api/sync"), ("GET", "/api/mapas"), ("POST", "/api/mapas?name=x"), ("GET", "/teselas/dem/1/1/1"), ("GET", "/api/yo"),
        ("GET", "/api/archivos/00000000-0000-4000-8000-000000000000"), ("GET", "/api/operaciones/x/exportar/gpx")] {
        assert_eq!(call(&a, m, u, "ranav_sesion=falsa", "{}").await.0, 401, "{m} {u}");
    }
    assert_eq!(call(&a, "POST", "/api/entrar", "", json!({"name": "x", "key": "mala"}).to_string()).await.0, 401);
    let c = login(&a, "Ana").await;
    assert_eq!(call(&a, "GET", "/api/yo", &c, "").await.0, 200);
    drop(a);
    // Cambiar la clave deja fuera a un teléfono perdido.
    assert_eq!(call(&app(&d.0, "otra-clave-larga"), "GET", "/api/yo", &c, "").await.0, 401);
    let a = app(&d.0, KEY);
    call(&a, "POST", "/api/salir", &c, "").await;
    assert_eq!(call(&a, "GET", "/api/yo", &c, "").await.0, 401);
}

#[tokio::test]
async fn sincroniza_y_conserva_versiones() {
    let d = tmp();
    let a = app(&d.0, KEY);
    let (ana, beto) = (login(&a, "Ana").await, login(&a, "Beto").await);
    let (op, w) = (id(), id());
    let r = sync(&a, &ana, None, 0, json!([wpt(&w, &op, "v1", 100)])).await;
    let sid = r["server_id"].as_str().unwrap().to_string();
    let r = sync(&a, &beto, Some(&sid), 0, json!([])).await;
    assert_eq!((r["changes"][0]["data"]["name"].as_str(), r["changes"][0]["updated_by"].as_str()), (Some("v1"), Some("Ana")));
    let cur = r["cursor"].as_i64().unwrap();
    assert_eq!(sync(&a, &beto, Some(&sid), cur, json!([])).await["changes"], json!([]));
    // Beto edita después; Ana llega tarde con una edición más antigua.
    let cur = sync(&a, &beto, Some(&sid), cur, json!([wpt(&w, &op, "v3", 300)])).await["cursor"].as_i64().unwrap();
    let r = sync(&a, &ana, Some(&sid), cur, json!([wpt(&w, &op, "v2", 200)])).await;
    assert_eq!(r["changes"][0]["data"]["name"], "v3");
    // Reintentar un envío ya aplicado no crea versiones nuevas.
    let r = sync(&a, &beto, Some(&sid), cur, json!([wpt(&w, &op, "v3", 300)])).await;
    assert_eq!((r["cursor"].as_i64().unwrap(), &r["changes"]), (cur, &json!([])));
    let c = rusqlite::Connection::open(d.0.join("ranav.db")).unwrap();
    let mut st = c.prepare("SELECT json_extract(data,'$.name') FROM history ORDER BY updated_at").unwrap();
    let names: Vec<String> = st.query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
    assert_eq!(names, ["v1", "v2"]);
    // Con otra base, el cursor viejo no vale: se entrega todo.
    assert_eq!(sync(&a, &ana, Some("otra"), 999, json!([])).await["changes"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn un_cambio_invalido_no_traba_la_cola() {
    let d = tmp();
    let a = app(&d.0, KEY);
    let c = login(&a, "Ana").await;
    let (op, bad, good) = (id(), id(), id());
    let mut b = wpt(&bad, &op, "x", 1);
    b["data"]["pos"]["lat"] = json!(500);
    let r = sync(&a, &c, None, 0, json!([b, {"id": "../../etc"}, wpt("no-uuid", &op, "x", 1), wpt(&good, &op, "ok", 1)])).await;
    assert_eq!(r["rejected"].as_array().unwrap().len(), 3);
    assert_eq!(r["changes"].as_array().unwrap().len(), 1);
    // Reloj adelantado años: se recorta a la hora del servidor.
    let far = wpt(&good, &op, "futuro", 99_999_999_999_999);
    let r = sync(&a, &c, r["server_id"].as_str(), 0, json!([far])).await;
    assert!(r["changes"][0]["updated_at"].as_i64().unwrap() < 9_999_999_999_999);
}

#[tokio::test]
async fn fotos_y_exportacion() {
    let d = tmp();
    let a = app(&d.0, KEY);
    let c = login(&a, "Ana").await;
    let (op, f) = (id(), id());
    let jpg = vec![0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3];
    let uri = format!("/api/archivos/{f}");
    assert_eq!(call(&a, "PUT", &uri, &c, jpg.clone()).await.0, 404);
    sync(&a, &c, None, 0, json!([
        {"id": op, "op_id": op, "updated_at": 1, "data": {"kind": "operation", "name": "Op", "created_at": 1}},
        {"id": f, "op_id": op, "updated_at": 1, "data": {"kind": "photo", "name": "Huella", "pos": {"lat": -35.9, "lon": -71.3}, "mime": "image/jpeg", "created_at": 1}}])).await;
    assert_eq!(call(&a, "PUT", &uri, &c, "<script>").await.0, 415);
    assert_eq!(call(&a, "PUT", &uri, &c, jpg.clone()).await.0, 204);
    assert_eq!(call(&a, "PUT", &uri, &c, vec![0xFF, 0xD8, 0xFF, 9]).await.0, 204);
    assert_eq!(call(&a, "GET", &uri, &c, "").await.1, jpg, "la foto original no se reemplaza");
    assert_eq!(call(&a, "GET", "/api/archivos/..%2Franav.db", &c, "").await.0, 400);
    for fmt in ["gpx", "kml", "kmz", "geojson", "csv"] {
        let (s, b, _) = call(&a, "GET", &format!("/api/operaciones/{op}/exportar/{fmt}"), &c, "").await;
        assert!(s == 200 && !b.is_empty(), "{fmt}");
        if fmt == "kmz" {
            assert!(b.windows(jpg.len()).any(|w| w == jpg), "la foto va dentro del KMZ");
        }
    }
    assert_eq!(call(&a, "GET", &format!("/api/operaciones/{op}/exportar/exe"), &c, "").await.0, 400);
}

fn mbtiles(p: &Path, tile: &[u8]) {
    let c = rusqlite::Connection::open(p).unwrap();
    c.execute_batch("CREATE TABLE metadata(name TEXT, value TEXT); CREATE TABLE tiles(zoom_level INT, tile_column INT, tile_row INT, tile_data BLOB);
        INSERT INTO metadata VALUES('name','Carta IGM'),('bounds','-72,-36,-71,-35');").unwrap();
    c.execute("INSERT INTO tiles VALUES(2, 1, 1, ?1)", [tile]).unwrap();
}

#[tokio::test]
async fn sube_y_sirve_mbtiles() {
    let d = tmp();
    let a = app(&d.0, KEY);
    let c = login(&a, "Ana").await;
    let png = [0x89, b'P', b'N', b'G', 1, 2];
    mbtiles(&d.0.join("a.db"), &png);
    let (s, b, _) = call(&a, "POST", "/api/mapas?name=Carta%20L-85.mbtiles", &c, std::fs::read(d.0.join("a.db")).unwrap()).await;
    assert_eq!(s, 200, "{}", String::from_utf8_lossy(&b));
    let m: Value = serde_json::from_slice(&b).unwrap();
    assert_eq!((m["name"].as_str(), m["maxzoom"].as_i64(), m["bounds"][1].as_f64()), (Some("Carta IGM"), Some(2), Some(-36.0)));
    let t = |y: u32| format!("/teselas/{}/2/1/{y}", m["id"].as_str().unwrap());
    // Fila 1 en TMS equivale a y=2 en XYZ.
    assert_eq!(call(&a, "GET", &t(2), &c, "").await.1, png);
    assert_eq!(call(&a, "GET", &t(1), &c, "").await.0, 404);
    assert_eq!(call(&a, "GET", &t(9), &c, "").await.0, 404);
    assert_eq!(call(&a, "GET", "/teselas/nada/2/1/2", &c, "").await.0, 404);
    // Vectorial o basura: se rechaza y no queda archivo temporal.
    mbtiles(&d.0.join("b.db"), &[0x1f, 0x8b, 0]);
    for body in [std::fs::read(d.0.join("b.db")).unwrap(), b"basura".to_vec()] {
        assert_eq!(call(&a, "POST", "/api/mapas?name=x", &c, body).await.0, 400);
    }
    assert_eq!(std::fs::read_dir(d.0.join("mapas")).unwrap().count(), 1);
}

#[tokio::test]
async fn registro_exportable_solo_para_el_equipo() {
    let d = tmp();
    let a = app(&d.0, KEY);
    assert_eq!(call(&a, "GET", "/api/registro", "", "").await.0, 401);
    let c = login(&a, "Ana").await;
    // Sin registros todavía: vacío, no un error.
    assert_eq!(call(&a, "GET", "/api/registro", &c, "").await, (StatusCode::OK, vec![], String::new()));

    let dir = d.0.join("registros");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("ranav.2026-01-02.log"), "dos\ntres\n").unwrap();
    std::fs::write(dir.join("ranav.2026-01-01.log"), "uno\n").unwrap();
    std::fs::write(dir.join("otro.txt"), "ajeno\n").unwrap();
    let get = async || String::from_utf8(call(&a, "GET", "/api/registro", &c, "").await.1).unwrap();
    assert_eq!(get().await, "uno\ndos\ntres\n");

    // Con archivos grandes entrega el final, en líneas completas y sin pasar de 1 MiB.
    let big: String = (0..200_000).map(|i| format!("linea {i:06}\n")).collect();
    std::fs::write(dir.join("ranav.2026-01-03.log"), &big).unwrap();
    let t = get().await;
    assert!(t.len() <= 1 << 20 && t.len() > (1 << 20) - 14, "{}", t.len());
    assert!(t.starts_with("linea ") && t.ends_with("linea 199999\n") && big.ends_with(&t));
}
