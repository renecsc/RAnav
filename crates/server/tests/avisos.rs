//! Alertas del mando: a quién llegan, cuándo y quién confirmó, contra el servidor real por HTTP.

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
    async fn alerts(&self, t: &str, since: i64, wait: u64) -> Value {
        let (s, v) = self.raw("GET", &format!("/api/avisos?desde={since}&espera={wait}"), t, "").await;
        assert_eq!(s, 200);
        serde_json::from_slice(&v).unwrap()
    }
    #[allow(dead_code)]
    async fn sync(&self, t: &str, prev: Option<&Value>, changes: Value) -> Value {
        let p = prev.unwrap_or(&Value::Null);
        let (s, v) = self.post("/api/sync", t, json!({"server_id": p["server_id"], "scope": p["scope"], "cursor": p["cursor"].as_i64().unwrap_or(0), "changes": changes})).await;
        assert_eq!(s, 200, "{v}");
        v
    }
}

fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}
fn op(i: &str) -> Value {
    json!({"id": i, "op_id": i, "updated_at": 1, "data": {"kind": "operation", "name": "Achibueno", "notes": "antecedentes reservados", "created_at": 1}})
}
fn wpt(i: &str, op: &str, name: &str, at: i64, cordada: Option<&str>) -> Value {
    let mut v = json!({"id": i, "op_id": op, "updated_at": at, "data": {"kind": "waypoint", "name": name, "pos": {"lat": -35.9, "lon": -71.3}, "created_at": 1}});
    if let Some(c) = cordada {
        v["cordada"] = c.into();
    }
    v
}
fn alert(i: &str, to: &str, text: &str) -> Value {
    json!({"id": i, "level": "urgente", "text": text, "cordada": to, "pos": {"lat": -36.0, "lon": -71.2}})
}
/// Texto y si va dirigida a quien pregunta.
fn seen(v: &Value) -> Vec<(&str, bool)> {
    v["alerts"].as_array().unwrap().iter().map(|a| (a["text"].as_str().unwrap(), a["mine"].as_bool().unwrap())).collect()
}

#[tokio::test]
async fn llegan_a_quien_corresponde_y_solo_el_mando_las_envia() {
    let b = Bench::new().await;
    let (c1, c2) = (b.cordada().await, b.cordada().await);
    let (lead, ..) = b.person("Laura", "lider", None).await;
    let (j1, ..) = b.person("Juana", "jefe", Some(&c1)).await;
    let (r1, ..) = b.person("Rosa", "rescatista", Some(&c1)).await;
    let (r2, ..) = b.person("Raúl", "rescatista", Some(&c2)).await;
    // Aunque el rol no lea nada, las alertas llegan.
    b.post("/api/equipo/roles", &b.admin, json!({"rescatista": {"read": "nada", "write": "nada"}})).await;
    for (t, to, text) in [(&lead, "*", "Repliegue"), (&b.admin, c1.as_str(), "Solo C1"), (&lead, "", "Solo mando")] {
        assert_eq!(b.post("/api/avisos", t, alert(&id(), to, text)).await.0, 204);
    }
    assert_eq!(seen(&b.alerts(&r1, 0, 0).await), [("Repliegue", true), ("Solo C1", true)]);
    assert_eq!(seen(&b.alerts(&r2, 0, 0).await), [("Repliegue", true)]);
    // La jefatura lee todo: ve lo del equipo, pero no lo reservado al mando.
    assert_eq!(seen(&b.alerts(&j1, 0, 0).await), [("Repliegue", true), ("Solo C1", true)]);
    // A quien envía no le suena lo suyo; lo de otra persona sí, si va dirigido al mando.
    assert_eq!(seen(&b.alerts(&lead, 0, 0).await), [("Repliegue", false), ("Solo C1", false), ("Solo mando", false)]);
    let (plan, ..) = b.person("Pía", "planificacion", None).await;
    assert_eq!(seen(&b.alerts(&plan, 0, 0).await), [("Repliegue", true), ("Solo C1", false), ("Solo mando", true)]);

    for t in [&j1, &r1] {
        assert_eq!(b.post("/api/avisos", t, alert(&id(), "*", "x")).await.0, 403);
        assert_eq!(b.post(&format!("/api/avisos/{}/anular", id()), t, json!({})).await.0, 403);
        assert_eq!(b.raw("GET", &format!("/api/avisos/{}/acuses", id()), t, "").await.0, 403);
    }
    assert_eq!(b.raw("GET", "/api/avisos", "falsa", "").await.0, 401);
    for (v, e) in [
        (alert(&id(), "*", "  "), "Escribe el mensaje"),
        (alert(&id(), "*", &"ñ".repeat(501)), "El mensaje es demasiado largo: hasta 500 letras"),
        (alert(&id(), &id(), "x"), "La cordada no existe en el servidor"),
        (alert("1", "*", "x"), "Identificador no válido"),
        (json!({"id": id(), "level": "urgente", "text": "x", "cordada": "*", "pos": {"lat": 91.0, "lon": 0.0}}), "La posición no es válida"),
    ] {
        let (s, r) = b.post("/api/avisos", &lead, v).await;
        assert_eq!((s, r["error"].as_str()), (400, Some(e)));
    }
}

#[tokio::test]
async fn el_mando_sabe_a_quien_le_llego_y_quien_confirmo() {
    let b = Bench::new().await;
    let (c1, c2) = (b.cordada().await, b.cordada().await);
    let (lead, ..) = b.person("Laura", "lider", None).await;
    let (r1, ..) = b.person("Rosa", "rescatista", Some(&c1)).await;
    let (r2, ..) = b.person("Raúl", "rescatista", Some(&c2)).await;
    b.person("Ramón", "rescatista", Some(&c1)).await;
    let a = id();
    // Repetir el envío tras un corte no la duplica.
    for _ in 0..2 {
        assert_eq!(b.post("/api/avisos", &lead, alert(&a, &c1, "Alto")).await.0, 204);
    }
    let v = b.alerts(&r1, 0, 0).await;
    assert_eq!((v["alerts"].as_array().unwrap().len(), &v["alerts"][0]["seen"]), (1, &Value::Null));
    let who = async || -> Vec<(String, bool, Option<i64>)> {
        let l: Vec<Value> = serde_json::from_slice(&b.raw("GET", &format!("/api/avisos/{a}/acuses"), &lead, "").await.1).unwrap();
        l.iter().map(|x| (x["name"].as_str().unwrap().into(), !x["received"].is_null(), x["seen"].as_i64())).collect()
    };
    assert_eq!(who().await, [("Rosa".into(), false, None), ("Ramón".into(), false, None)]);
    let ack = async |t: &str, seen: bool, at: i64| assert_eq!(b.post("/api/avisos/acuse", t, json!([{"id": a, "seen": seen, "at": at}])).await.0, 204);
    ack(&r1, false, 1000).await;
    assert_eq!(who().await[0], ("Rosa".into(), true, None));
    // Confirmada sin señal: vale la hora del teléfono, y repetir el acuse no la mueve.
    ack(&r1, true, 2000).await;
    ack(&r1, true, 9000).await;
    ack(&r1, false, 9500).await;
    // Raúl es de otra cordada: su acuse no cuenta.
    ack(&r2, true, 3000).await;
    assert_eq!(who().await, [("Rosa".into(), true, Some(2000)), ("Ramón".into(), false, None)]);
    assert_eq!(b.alerts(&r1, 0, 0).await["alerts"][0]["seen"], 2000);
}

#[tokio::test]
async fn despierta_a_quien_espera_y_avisa_si_se_anula() {
    let b = Bench::new().await;
    let (c1, c2) = (b.cordada().await, b.cordada().await);
    let (r1, ..) = b.person("Rosa", "rescatista", Some(&c1)).await;
    let t = std::time::Instant::now();
    assert_eq!(seen(&b.alerts(&r1, 0, 1).await), []);
    assert!((900..5000).contains(&t.elapsed().as_millis()), "debía esperar un segundo: {:?}", t.elapsed());

    let a = id();
    let t = std::time::Instant::now();
    let (v, ()) = tokio::join!(b.alerts(&r1, 0, 60), async {
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        // La de otra cordada no la despierta con las manos vacías.
        b.post("/api/avisos", &b.admin, alert(&id(), &c2, "Ajena")).await;
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        b.post("/api/avisos", &b.admin, alert(&a, &c1, "Alto")).await;
    });
    assert_eq!(seen(&v), [("Alto", true)]);
    assert!(t.elapsed().as_secs() < 10, "no despertó: {:?}", t.elapsed());

    let cursor = v["cursor"].as_i64().unwrap();
    let (v, ()) = tokio::join!(b.alerts(&r1, cursor, 60), async {
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        b.post(&format!("/api/avisos/{a}/anular"), &b.admin, json!({})).await;
    });
    assert_eq!((v["alerts"].as_array().unwrap().len(), &v["alerts"][0]["id"], &v["alerts"][0]["cancelled"]), (1, &json!(a), &json!(true)));
    // Después de anular, la siguiente tiene un número mayor y también llega.
    let cursor = v["cursor"].as_i64().unwrap();
    b.post("/api/avisos", &b.admin, alert(&id(), "*", "Sigue")).await;
    assert_eq!(seen(&b.alerts(&r1, cursor, 0).await), [("Sigue", true)]);
    // Una base restaurada parte de más atrás: se entrega todo otra vez en vez de callar.
    assert_eq!(b.alerts(&r1, 9999, 60).await["alerts"].as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn el_mando_se_entera_al_momento_de_lo_que_registra_el_equipo() {
    let b = Bench::new().await;
    let c1 = b.cordada().await;
    let (r1, ..) = b.person("Rosa", "rescatista", Some(&c1)).await;
    let o = id();
    b.sync(&b.admin, None, json!([op(&o)])).await;
    let ask = async |t: &str, known: i64, wait: u64| -> Value {
        serde_json::from_slice(&b.raw("GET", &format!("/api/avisos?desde=0&espera={wait}&datos={known}"), t, "").await.1).unwrap()
    };
    let known = ask(&b.admin, -1, 0).await["data"].as_i64().unwrap();
    let t = std::time::Instant::now();
    let (v, _) = tokio::join!(ask(&b.admin, known, 60), async {
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        b.sync(&r1, None, json!([wpt(&id(), &o, "Huella", 1, None)])).await
    });
    assert!(v["data"].as_i64().unwrap() > known && t.elapsed().as_secs() < 10, "{v}");
    // A quien no es del mando no lo despierta ni le dice que otros registraron algo.
    let t = std::time::Instant::now();
    let v = ask(&r1, 0, 1).await;
    assert!(v.get("data").is_none() && t.elapsed().as_millis() >= 900, "{v}");
}
