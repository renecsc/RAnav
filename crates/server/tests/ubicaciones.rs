//! Ubicación compartida: quién la entrega, quién la ve y qué se guarda, contra el servidor real por HTTP.

use axum::{body::Body, http::{header, Request}, Router};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::path::PathBuf;
use tower::ServiceExt;

const KEY: &str = "clave-de-prueba-123";

struct Bench {
    dir: PathBuf,
    app: Router,
    admin: String,
}
impl Drop for Bench {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn router(dir: &std::path::Path) -> Router {
    ranav_server::router(ranav_server::Config { data: dir.into(), web: dir.join("web"), team_key: KEY.into(), user_agent: "t".into() }).unwrap()
}

impl Bench {
    async fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("ranav-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut b = Self { app: router(&dir), dir, admin: String::new() };
        b.admin = b.enter("Oficina", KEY).await.unwrap().0;
        b
    }
    async fn raw(&self, method: &str, uri: &str, token: &str, body: impl Into<Body>) -> (u16, Vec<u8>) {
        let r = Request::builder().method(method).uri(uri).header(header::AUTHORIZATION, format!("Bearer {token}")).header(header::CONTENT_TYPE, "application/json");
        let r = self.app.clone().oneshot(r.body(body.into()).unwrap()).await.unwrap();
        let s = r.status().as_u16();
        (s, r.into_body().collect().await.unwrap().to_bytes().to_vec())
    }
    async fn post(&self, uri: &str, token: &str, body: Value) -> (u16, Value) {
        let (s, b) = self.raw("POST", uri, token, body.to_string()).await;
        (s, serde_json::from_slice(&b).unwrap_or(Value::Null))
    }
    /// Identificador de sesión y datos de quien entra.
    async fn enter(&self, who: &str, key: &str) -> Option<(String, Value)> {
        let (s, v) = self.post("/api/entrar", "", json!({"name": who, "key": key, "token": true})).await;
        (s == 200).then(|| (v["token"].as_str().unwrap().to_string(), v))
    }
    async fn cordada(&self) -> String {
        let (s, v) = self.post("/api/equipo/cordadas", &self.admin, json!({})).await;
        assert_eq!(s, 200, "{v}");
        v["id"].as_str().unwrap().into()
    }
    /// Crea a la persona y entra con su clave: sesión, ficha y clave.
    async fn person(&self, name: &str, role: &str, cordada: Option<&str>) -> (String, Value, String) {
        let (s, v) = self.post("/api/equipo/personas", &self.admin, json!({"name": name, "role": role, "cordada": cordada})).await;
        assert_eq!(s, 200, "{v}");
        let key = v["key"].as_str().unwrap().to_string();
        let t = self.enter(v["person"]["code"].as_str().unwrap(), &key).await.expect("entra con su código y clave").0;
        (t, v["person"].clone(), key)
    }
    async fn team(&self, t: &str) -> (u16, Value) {
        let (s, v) = self.raw("GET", "/api/ubicaciones", t, "").await;
        (s, serde_json::from_slice(&v).unwrap_or(Value::Null))
    }
    /// Lo que el puesto sabe de una persona.
    async fn place(&self, who: &Value) -> Value {
        let (s, v) = self.team(&self.admin).await;
        assert_eq!(s, 200, "{v}");
        v.as_array().unwrap().iter().find(|m| m["id"] == who["id"]).map_or(json!("no está"), |m| m["pos"].clone())
    }
    fn sql(&self, q: &str) -> i64 {
        rusqlite::Connection::open(self.dir.join("ranav.db")).unwrap().query_row(q, [], |r| r.get(0)).unwrap()
    }
}

fn at(lat: f64, hace: i64) -> Value {
    json!({"lat": lat, "lon": -71.2, "acc": 6.0, "ele": 812.5, "hace": hace, "cada": 60, "bateria": 74})
}

#[tokio::test]
async fn solo_el_mando_ve_donde_esta_cada_persona() {
    let b = Bench::new().await;
    let c = b.cordada().await;
    let (rosa, r, _) = b.person("Rosa Vidal", "rescatista", Some(&c)).await;
    let (jefe, _, _) = b.person("Juan Jara", "jefe", Some(&c)).await;
    let (lider, _, _) = b.person("Lía Lagos", "lider", None).await;
    let (plani, _, _) = b.person("Pía Pinto", "planificacion", None).await;

    assert_eq!(b.place(&r).await, Value::Null, "mientras no comparte, no hay posición");
    assert_eq!(b.post("/api/ubicacion", &rosa, at(-36.0, 0)).await.0, 204);

    for t in [&b.admin, &lider, &plani] {
        let (s, v) = b.team(t).await;
        assert_eq!(s, 200);
        let m = v.as_array().unwrap().iter().find(|m| m["id"] == r["id"]).unwrap().clone();
        assert_eq!((&m["code"], &m["name"], &m["cordada"]), (&r["code"], &json!("Rosa Vidal"), &json!(c)));
        let p = &m["pos"];
        assert_eq!((&p["lat"], &p["lon"], &p["acc"], &p["ele"], &p["cada"], &p["bateria"]), (&json!(-36.0), &json!(-71.2), &json!(6.0), &json!(812.5), &json!(60), &json!(74)));
        assert!(p["hace"].as_i64().unwrap() < 5_000);
    }
    // Ni siquiera su jefatura de cordada, ni la misma persona.
    for t in [&jefe, &rosa] {
        assert_eq!(b.team(t).await.0, 403);
    }
    assert_eq!(b.team("inventada").await.0, 401);
    assert_eq!(b.post("/api/ubicacion", "inventada", at(-36.0, 0)).await.0, 401);
}

#[tokio::test]
async fn guarda_solo_la_ultima_y_no_retrocede() {
    let b = Bench::new().await;
    let c = b.cordada().await;
    let (rosa, r, _) = b.person("Rosa Vidal", "rescatista", Some(&c)).await;
    for lat in [-36.0, -36.1, -36.2] {
        b.post("/api/ubicacion", &rosa, at(lat, 0)).await;
    }
    // Medida hace diez minutos, llega recién ahora.
    assert_eq!(b.post("/api/ubicacion", &rosa, at(-35.0, 600_000)).await.0, 204);
    assert_eq!(b.place(&r).await["lat"], json!(-36.2));
    assert_eq!(b.sql("SELECT COUNT(*) FROM ubicaciones"), 1, "no queda el recorrido de nadie");
}

#[tokio::test]
async fn la_antiguedad_no_depende_de_la_hora_del_telefono() {
    let b = Bench::new().await;
    let c = b.cordada().await;
    let (rosa, r, _) = b.person("Rosa Vidal", "rescatista", Some(&c)).await;
    b.post("/api/ubicacion", &rosa, at(-36.0, 300_000)).await;
    let hace = b.place(&r).await["hace"].as_i64().unwrap();
    assert!((300_000..305_000).contains(&hace), "{hace}");
    // Una edad negativa sería una posición del futuro, que ninguna otra podría reemplazar.
    b.post("/api/ubicacion", &rosa, at(-36.1, -9_000_000)).await;
    assert_eq!(b.post("/api/ubicacion", &rosa, at(-36.2, 0)).await.0, 204);
    assert_eq!(b.place(&r).await["lat"], json!(-36.2));
}

#[tokio::test]
async fn dejar_de_compartir_la_borra() {
    let b = Bench::new().await;
    let c = b.cordada().await;
    let (rosa, r, _) = b.person("Rosa Vidal", "rescatista", Some(&c)).await;
    let (ivan, i, _) = b.person("Iván Soto", "rescatista", Some(&c)).await;
    b.post("/api/ubicacion", &rosa, at(-36.0, 0)).await;
    b.post("/api/ubicacion", &ivan, at(-36.5, 0)).await;
    assert_eq!(b.post("/api/ubicacion/detener", &rosa, json!({})).await.0, 204);
    assert_eq!(b.place(&r).await, Value::Null);
    assert_eq!(b.place(&i).await["lat"], json!(-36.5), "la de otra persona sigue");
    assert_eq!(b.sql("SELECT COUNT(*) FROM ubicaciones"), 1);
}

#[tokio::test]
async fn se_borra_al_dia_siguiente_y_al_quitar_el_acceso() {
    let b = Bench::new().await;
    let c = b.cordada().await;
    let (rosa, r, _) = b.person("Rosa Vidal", "rescatista", Some(&c)).await;
    let (ivan, i, _) = b.person("Iván Soto", "rescatista", Some(&c)).await;
    b.post("/api/ubicacion", &rosa, at(-36.0, 24 * 3_600_000 - 60_000)).await;
    b.post("/api/ubicacion", &ivan, at(-36.5, 0)).await;
    assert_eq!(b.place(&r).await["lat"], json!(-36.0), "a las 23:59 todavía está: puede ser lo último que se supo");
    rusqlite::Connection::open(b.dir.join("ranav.db")).unwrap().execute("UPDATE ubicaciones SET at = at - 120000", []).unwrap();
    assert_eq!(b.place(&r).await, Value::Null);

    let mut out = i.clone();
    out["active"] = json!(false);
    assert_eq!(b.post("/api/equipo/personas", &b.admin, out).await.0, 200);
    assert_eq!(b.place(&i).await, json!("no está"));
    assert_eq!(b.sql("SELECT COUNT(*) FROM ubicaciones"), 0);
    assert_eq!(b.post("/api/ubicacion", &ivan, at(-36.5, 0)).await.0, 401, "sin acceso ya no entrega nada");
}

#[tokio::test]
async fn rechaza_lo_que_no_es_una_posicion() {
    let b = Bench::new().await;
    let c = b.cordada().await;
    let (rosa, r, _) = b.person("Rosa Vidal", "rescatista", Some(&c)).await;
    assert_eq!(b.post("/api/ubicacion", &rosa, at(91.0, 0)).await.0, 400);
    assert!(b.post("/api/ubicacion", &rosa, json!({"lat": "x"})).await.0 >= 400);
    assert_eq!(b.post("/api/ubicacion", &b.admin, at(-36.0, 0)).await.0, 400, "la administración no es una persona en terreno");
    let mut rara = at(-36.0, 0);
    rara["bateria"] = json!(900);
    rara["acc"] = json!(-1.0);
    assert_eq!(b.post("/api/ubicacion", &rosa, rara).await.0, 204);
    let p = b.place(&r).await;
    assert_eq!((&p["bateria"], &p["acc"]), (&Value::Null, &Value::Null));
}
