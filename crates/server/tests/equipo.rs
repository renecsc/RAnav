//! Personas, cordadas y permisos, contra el servidor real por HTTP.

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
fn names(r: &Value) -> Vec<&str> {
    let mut n: Vec<_> = r["changes"].as_array().unwrap().iter().map(|e| e["data"]["name"].as_str().unwrap()).collect();
    n.sort_unstable();
    n
}
fn errors(r: &Value) -> Vec<&str> {
    r["rejected"].as_array().unwrap().iter().map(|e| e["error"].as_str().unwrap()).collect()
}

#[tokio::test]
async fn cada_rol_ve_y_escribe_lo_suyo() {
    let b = Bench::new().await;
    let (c1, c2) = (b.cordada().await, b.cordada().await);
    let (lead, lp, _) = b.person("Laura", "lider", None).await;
    let (plan, pp, _) = b.person("Pedro", "planificacion", None).await;
    let (boss, bp, _) = b.person("Javier", "jefe", Some(&c1)).await;
    let (nav, np, _) = b.person("Nadia", "navegacion", Some(&c2)).await;
    let (r1, rp, _) = b.person("Rosa", "rescatista", Some(&c1)).await;
    let (r2, _, _) = b.person("Raúl", "rescatista", Some(&c2)).await;
    assert_eq!([&lp, &pp, &bp, &np, &rp].map(|p| p["code"].as_str().unwrap()), ["L1", "P1", "C1-J1", "C2-N1", "C1-R1"]);

    let o = id();
    b.sync(&lead, None, json!([op(&o), wpt(&id(), &o, "Mando", 1, None), wpt(&id(), &o, "Aviso general", 1, Some("*")), wpt(&id(), &o, "Orden C1", 1, Some(&c1))])).await;
    // Lo que se crea sin decir de quién es queda en la cordada de su autor.
    let own1 = id();
    let r = b.sync(&r1, None, json!([wpt(&own1, &o, "Huella C1", 1, Some("")), wpt(&id(), &o, "Intruso", 1, Some(&c2)), wpt(&id(), &o, "Para todos", 1, Some("*")), op(&id())])).await;
    assert_eq!(errors(&r), ["Solo puedes escribir en lo de tu cordada", "Solo puedes escribir en lo de tu cordada", "Tu rol no permite crear ni cambiar operaciones"]);
    b.sync(&nav, None, json!([wpt(&id(), &o, "Paso C2", 1, None)])).await;

    let all = ["Achibueno", "Aviso general", "Huella C1", "Mando", "Orden C1", "Paso C2"];
    for t in [&lead, &plan, &boss, &nav, &b.admin] {
        assert_eq!(names(&b.sync(t, None, json!([])).await), all);
    }
    let r = b.sync(&r1, None, json!([])).await;
    assert_eq!(names(&r), ["Achibueno", "Aviso general", "Huella C1", "Orden C1"]);
    assert!(!r.to_string().contains("reservados"), "las notas de la operación son del mando");
    assert_eq!(names(&b.sync(&r2, None, json!([])).await), ["Achibueno", "Aviso general", "Paso C2"]);
    // La firma lleva el código.
    let e = r["changes"].as_array().unwrap().iter().find(|e| e["id"] == own1.as_str()).unwrap().clone();
    assert_eq!((e["updated_by"].as_str(), e["cordada"].as_str()), (Some("C1-R1 Rosa"), Some(c1.as_str())));

    // No puede tocar lo de otra cordada, tampoco conociendo su id, ni regalar lo propio.
    let r = b.sync(&r2, None, json!([wpt(&own1, &o, "Alterada", 9, None)])).await;
    assert_eq!(errors(&r), ["Solo puedes escribir en lo de tu cordada"]);
    assert_eq!(errors(&b.sync(&r1, None, json!([wpt(&own1, &o, "Regalo", 9, Some(&c2))])).await).len(), 1);
    // Jefatura y navegación escriben en cualquiera.
    assert_eq!(errors(&b.sync(&nav, None, json!([wpt(&own1, &o, "Huella verificada", 10, None)])).await), [""; 0]);
    let r = b.sync(&r1, None, json!([])).await;
    assert!(names(&r).contains(&"Huella verificada"));
    // Exportar respeta lo mismo.
    let text = String::from_utf8(b.raw("GET", &format!("/api/operaciones/{o}/exportar/geojson"), &r2, "").await.1).unwrap();
    assert!(text.contains("Paso C2") && !text.contains("Huella") && !text.contains("Mando"), "{text}");
}

#[tokio::test]
async fn lo_que_deja_de_corresponder_sale_del_telefono() {
    let b = Bench::new().await;
    let (c1, c2) = (b.cordada().await, b.cordada().await);
    let (r1, mut person, _) = b.person("Rosa", "rescatista", Some(&c1)).await;
    let (o, a, z) = (id(), id(), id());
    b.sync(&b.admin, None, json!([op(&o), wpt(&a, &o, "A", 1, Some(&c1)), wpt(&z, &o, "Z", 1, Some(&c2))])).await;
    let s = b.sync(&r1, None, json!([])).await;
    assert_eq!(names(&s), ["A", "Achibueno"]);
    // A pasa a la otra cordada: Rosa recibe el aviso de borrarla y nada sobre la que nunca vio.
    b.sync(&b.admin, None, json!([wpt(&a, &o, "A", 2, Some(&c2)), wpt(&z, &o, "Z2", 2, Some(&c2))])).await;
    let s = b.sync(&r1, Some(&s), json!([])).await;
    assert_eq!((&s["gone"], &s["changes"], &s["reset"]), (&json!([a]), &json!([]), &json!(false)));
    assert!(!s.to_string().contains(&z));
    assert_eq!(b.sync(&r1, Some(&s), json!([])).await["gone"], json!([]));

    // Rosa cambia de cordada: se le entrega todo de nuevo y su código cambia.
    person["cordada"] = c2.clone().into();
    let (_, v) = b.post("/api/equipo/personas", &b.admin, person.clone()).await;
    assert_eq!((v["person"]["code"].as_str(), &v["key"]), (Some("C2-R1"), &Value::Null));
    let s = b.sync(&r1, Some(&s), json!([])).await;
    assert_eq!((s["reset"].as_bool(), names(&s)), (Some(true), vec!["A", "Achibueno", "Z2"]));
    assert_eq!(s["me"]["code"], "C2-R1");
    assert_eq!(b.sync(&r1, Some(&s), json!([])).await["reset"], false);

    // Administración le quita la lectura al rol: tampoco ve operaciones.
    let roles = json!({"rescatista": {"read": "nada", "write": "nada"}});
    assert_eq!(b.post("/api/equipo/roles", &b.admin, roles).await.0, 204);
    let s = b.sync(&r1, Some(&s), json!([wpt(&id(), &o, "X", 1, None)])).await;
    assert_eq!((s["reset"].as_bool(), names(&s), errors(&s)), (Some(true), vec![], vec!["Tu rol solo permite leer"]));
    // Y le permite todo.
    b.post("/api/equipo/roles", &b.admin, json!({"rescatista": {"read": "todo", "write": "nada"}})).await;
    let s = b.sync(&r1, Some(&s), json!([wpt(&a, &o, "X", 99, None)])).await;
    assert_eq!((names(&s), errors(&s)), (vec!["A", "Achibueno", "Z2"], vec!["Tu rol solo permite leer"]));
}

#[tokio::test]
async fn solo_administracion_cambia_el_equipo() {
    let b = Bench::new().await;
    let c1 = b.cordada().await;
    let c2 = b.cordada().await;
    let (lead, lp, _) = b.person("Laura", "planificacion", None).await;
    let (r1, rp, key) = b.person("Rosa", "rescatista", Some(&c1)).await;
    b.person("Raúl", "rescatista", Some(&c2)).await;
    let new = json!({"name": "Colado", "role": "lider"});
    for t in [&lead, &r1, &"falsa".to_string()] {
        let want = if t == "falsa" { 401 } else { 403 };
        for (u, v) in [("/api/equipo/personas", &new), ("/api/equipo/cordadas", &json!({})), ("/api/equipo/roles", &json!({"rescatista": {"read": "todo", "write": "todo"}})), (format!("/api/equipo/personas/{}/clave", lp["id"].as_str().unwrap()).as_str(), &json!({}))] {
            assert_eq!(b.post(u, t, v.clone()).await.0, want, "{u}");
        }
        assert_eq!(b.raw("GET", "/api/registro", t, "").await.0, want);
    }
    assert_eq!(b.raw("POST", "/api/mapas?name=x", &r1, "x").await.0, 403);
    // Quien solo lee su cordada ve solo a su gente, y las claves no salen nunca.
    let get = async |t: &str| String::from_utf8(b.raw("GET", "/api/equipo", t, "").await.1).unwrap();
    let mine = get(&r1).await;
    assert!(mine.contains("Rosa") && !mine.contains("Laura") && !mine.contains("Raúl"), "{mine}");
    let full = get(&lead).await;
    assert!(full.contains("Laura") && full.contains("Raúl") && !full.contains("key") && !full.contains(&key));

    // Quien lidera administra por su cargo.
    let (boss, ..) = b.person("Lidia", "lider", None).await;
    assert_eq!(b.post("/api/equipo/personas", &boss, json!({"name": "Óscar", "role": "operaciones"})).await.0, 200);
    assert_eq!(b.post("/api/equipo/cordadas", &boss, json!({"name": "Apoyo", "code": "C8"})).await.0, 200);
    // Con la marca de administración una persona sí puede.
    let mut lp = lp;
    lp["admin"] = true.into();
    assert_eq!(b.post("/api/equipo/personas", &b.admin, lp).await.0, 200);
    assert_eq!(b.post("/api/equipo/cordadas", &lead, json!({"name": "Andinistas", "code": "C9"})).await.0, 200);
    // Datos que no cuadran.
    for (v, e) in [
        (json!({"name": " ", "role": "lider"}), "Escribe el nombre"), (json!({"name": "X", "role": "jefe"}), "Elige la cordada de esta persona"),
        (json!({"name": "X", "role": "lider", "code": "c1-r1"}), "Ya hay una persona con ese código"), (json!({"id": id(), "name": "X", "role": "lider"}), "Esa persona ya no existe"),
    ] {
        let (s, r) = b.post("/api/equipo/personas", &b.admin, v).await;
        assert_eq!((s, r["error"].as_str()), (400, Some(e)));
    }
    assert_eq!(b.post("/api/equipo/roles", &b.admin, json!({"jefe": {"read": "mucho", "write": "todo"}})).await.0, 422);
    assert_eq!(b.post("/api/equipo/cordadas", &b.admin, json!({"id": c1, "code": "C1", "name": "Uno", "active": false})).await.0, 400, "tiene integrantes");

    // Entrar: con código o nombre, sin importar mayúsculas ni guiones; nunca con la clave de otra persona.
    let messy = key.replace('-', " ").to_lowercase();
    assert!(b.enter("rosa", &messy).await.is_some() && b.enter("c1-r1", &key).await.is_some());
    assert!(b.enter("Laura", &key).await.is_none() && b.enter("Rosa", "0000-0000-0000").await.is_none());
    // Clave nueva: la sesión del teléfono perdido se cierra.
    let (_, v) = b.post(&format!("/api/equipo/personas/{}/clave", rp["id"].as_str().unwrap()), &b.admin, json!({})).await;
    assert_eq!(b.raw("GET", "/api/yo", &r1, "").await.0, 401);
    assert!(b.enter("Rosa", &key).await.is_none());
    let (r1, _) = b.enter("Rosa", v["key"].as_str().unwrap()).await.unwrap();
    // Sin acceso: tampoco.
    let mut rp = rp;
    rp["active"] = false.into();
    b.post("/api/equipo/personas", &b.admin, rp).await;
    assert_eq!(b.raw("GET", "/api/yo", &r1, "").await.0, 401);
    assert!(b.enter("Rosa", v["key"].as_str().unwrap()).await.is_none());
}

#[tokio::test]
async fn las_fotos_siguen_a_su_cordada() {
    let b = Bench::new().await;
    let (c1, c2) = (b.cordada().await, b.cordada().await);
    let (r1, _, _) = b.person("Rosa", "rescatista", Some(&c1)).await;
    let (r2, _, _) = b.person("Raúl", "rescatista", Some(&c2)).await;
    let (o, f) = (id(), id());
    let photo = |at: i64, c: &str| json!({"id": f, "op_id": o, "updated_at": at, "cordada": c, "data": {"kind": "photo", "name": "Huella", "pos": null, "mime": "image/jpeg", "created_at": 1}});
    b.sync(&b.admin, None, json!([op(&o)])).await;
    b.sync(&r1, None, json!([photo(1, "")])).await;
    let uri = format!("/api/archivos/{f}");
    let jpg = vec![0xFF, 0xD8, 0xFF, 7];
    assert_eq!(b.raw("PUT", &uri, &r2, jpg.clone()).await.0, 404, "otra cordada no puede suplantar la imagen");
    // El mando la pasa a C2 antes de que llegue la imagen: Rosa, que la tomó, todavía puede enviarla.
    b.sync(&b.admin, None, json!([photo(2, &c2)])).await;
    assert_eq!(b.raw("PUT", &uri, &r1, jpg.clone()).await.0, 204);
    assert_eq!(b.raw("GET", &uri, &r2, "").await, (200, jpg));
    b.sync(&b.admin, None, json!([photo(3, "")])).await;
    assert_eq!(b.raw("GET", &uri, &r2, "").await.0, 404, "pasó al mando");
}

#[tokio::test]
async fn una_base_anterior_se_conserva() {
    let dir = std::env::temp_dir().join(format!("ranav-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let (o, w) = (id(), id());
    // Esquema de la 0.7.0, con datos.
    let c = rusqlite::Connection::open(dir.join("ranav.db")).unwrap();
    c.execute_batch(&format!("
        CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE entities (id TEXT PRIMARY KEY, op_id TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL, deleted INTEGER NOT NULL, rev INTEGER NOT NULL UNIQUE);
        CREATE TABLE history (id TEXT NOT NULL, op_id TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL, deleted INTEGER NOT NULL, rev INTEGER NOT NULL, applied INTEGER NOT NULL);
        CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, name TEXT NOT NULL, key_hash TEXT NOT NULL, created_at INTEGER NOT NULL);
        INSERT INTO meta VALUES ('server_id','antiguo');
        INSERT INTO entities VALUES ('{o}','{o}','operation','{{\"kind\":\"operation\",\"name\":\"Vieja\",\"created_at\":1}}',5,'Ana',0,1);
        INSERT INTO entities VALUES ('{w}','{o}','waypoint','{{\"kind\":\"waypoint\",\"name\":\"Puente\",\"pos\":{{\"lat\":-35.9,\"lon\":-71.3}},\"created_at\":1}}',5,'Ana',0,2);")).unwrap();
    drop(c);
    let mut b = Bench { app: router(&dir), dir, admin: String::new() };
    b.admin = b.enter("Oficina", KEY).await.unwrap().0;
    let c1 = b.cordada().await;
    let (r1, _, _) = b.person("Rosa", "rescatista", Some(&c1)).await;
    // Un teléfono de la 0.7.0 no informa su alcance y sigue donde iba.
    let (_, r) = b.post("/api/sync", &b.admin, json!({"server_id": "antiguo", "cursor": 2, "changes": [wpt(&w, &o, "Puente roto", 9, None)]})).await;
    assert_eq!((r["reset"].as_bool(), names(&r)), (Some(false), vec!["Puente roto"]));
    assert_eq!(names(&b.sync(&r1, None, json!([])).await), ["Vieja"], "lo anterior queda para el mando");
    drop(router(&b.dir)); // abrirla otra vez no falla
}

#[tokio::test]
async fn otro_sitio_puede_conectarse_solo_con_su_token() {
    let b = Bench::new().await;
    let r = Request::builder().method("OPTIONS").uri("/api/sync").header("origin", "https://ejemplo.github.io").header("access-control-request-method", "POST")
        .header("access-control-request-headers", "authorization,content-type,content-encoding").body(Body::empty()).unwrap();
    let r = b.app.clone().oneshot(r).await.unwrap();
    assert_eq!((r.status().as_u16(), r.headers()["access-control-allow-origin"].to_str().unwrap()), (200, "*"));
    assert!(r.headers().get("access-control-allow-credentials").is_none(), "las cookies no cruzan de sitio");
    // Con token no se entrega cookie, y sin pedirlo no se muestra.
    let login = async |token: bool| {
        let r = Request::builder().method("POST").uri("/api/entrar").header(header::CONTENT_TYPE, "application/json").body(Body::from(json!({"name": "Ana", "key": KEY, "token": token}).to_string())).unwrap();
        let r = b.app.clone().oneshot(r).await.unwrap();
        let cookie = r.headers().contains_key(header::SET_COOKIE);
        (cookie, serde_json::from_slice::<Value>(&r.into_body().collect().await.unwrap().to_bytes()).unwrap()["token"].is_string())
    };
    assert_eq!((login(true).await, login(false).await), ((false, true), (true, false)));
}

/// Lo que hace el teléfono al preparar un archivo: guarda la ficha en un sobre firmado con su llave.
fn seal(me: &Value, e: &Value) -> Value {
    let text = e.to_string();
    let firma = ranav_core::paquete::sign(me["sign"].as_str().unwrap(), &text);
    json!({"id": e["id"], "updated_by": format!("{} {}", me["code"].as_str().unwrap(), me["name"].as_str().unwrap()).trim(), "sobre": {"de": me["id"], "texto": text, "firma": firma}})
}

#[tokio::test]
async fn lo_entregado_en_archivos_vale_por_su_autor() {
    let b = Bench::new().await;
    let (n, s) = (b.cordada().await, b.cordada().await);
    let (rosa, _, rosa_key) = b.person("Rosa", "rescatista", Some(&n)).await;
    let (raul, raul_p, _) = b.person("Raúl", "rescatista", Some(&s)).await;
    let mut yo = vec![];
    for t in [&rosa, &raul, &b.admin] {
        yo.push(serde_json::from_slice::<Value>(&b.raw("GET", "/api/yo", t, "").await.1).unwrap());
    }
    let [rosa_me, raul_me, admin_me] = yo.try_into().unwrap();
    let llaves = [&rosa_me["sign"], &raul_me["sign"], &admin_me["sign"]];
    assert!(llaves.iter().all(|k| k.as_str().unwrap().len() == 64) && llaves[0] != llaves[1] && llaves[1] != llaves[2]);

    let o = id();
    b.sync(&b.admin, None, json!([op(&o)])).await;
    let ficha = |name: &str, cordada: &str| json!({"id": id(), "op_id": o, "updated_at": 10, "deleted": false, "cordada": cordada, "data": {"kind": "waypoint", "name": name, "pos": {"lat": -36.0, "lon": -71.2}, "created_at": 1}});

    // El puesto junta lo de ambos: conserva autoría y cordada, y aplica los permisos de cada autor.
    let (huella, ajena, mando) = (ficha("Huella", &n), ficha("De la otra", &s), ficha("Del mando", ""));
    let r = b.sync(&b.admin, None, json!([seal(&rosa_me, &huella), seal(&rosa_me, &ajena), seal(&rosa_me, &mando), seal(&raul_me, &ficha("Bota", &s))])).await;
    let rechazos: Vec<_> = r["rejected"].as_array().unwrap().iter().map(|x| (&x["id"], x["error"].as_str().unwrap())).collect();
    assert_eq!(rechazos, [(&ajena["id"], "Solo puedes escribir en lo de tu cordada")]);
    let by = |r: &Value, name: &str| r["changes"].as_array().unwrap().iter().find(|e| e["data"]["name"] == name).map(|e| (e["updated_by"].as_str().unwrap().to_string(), e["cordada"].clone()));
    assert_eq!(by(&r, "Huella"), Some(("C1-R1 Rosa".into(), json!(n))));
    assert_eq!(by(&r, "Del mando").unwrap().1, json!(n), "lo que crea un rescatista es siempre de su cordada");
    assert_eq!(by(&r, "Bota"), Some(("C2-R1 Raúl".into(), json!(s))));

    // Repetir el mismo archivo no cambia nada.
    let again = b.sync(&b.admin, Some(&r), json!([seal(&rosa_me, &huella)])).await;
    assert_eq!((again["changes"].as_array().unwrap().len(), again["rejected"].as_array().unwrap().len()), (0, 0));

    // Alterada en el camino, deja de valer por Rosa: responde quien la trae.
    let mut falsa = seal(&rosa_me, &ficha("Alterada", &n));
    falsa["sobre"]["texto"] = falsa["sobre"]["texto"].as_str().unwrap().replace("Alterada", "Cambiada").into();
    let r = b.sync(&b.admin, None, json!([falsa.clone()])).await;
    assert_eq!(by(&r, "Cambiada").unwrap().0, "C1-R1 Rosa (entregó Oficina)");
    falsa["id"] = id().into();
    assert_eq!(b.sync(&b.admin, None, json!([falsa])).await["rejected"][0]["error"], "El sobre no corresponde a la ficha");

    // Raúl transporta algo de Rosa: llega a nombre de ella y él no ve lo que no le toca.
    let camino = ficha("Por el camino", &n);
    let r = b.sync(&raul, None, json!([seal(&rosa_me, &camino)])).await;
    assert_eq!((r["rejected"].as_array().unwrap().len(), by(&r, "Por el camino")), (0, None));
    let mut vieja = camino.clone();
    vieja["updated_at"] = 9.into();
    vieja["data"]["name"] = "Versión anterior".into();
    let r = b.sync(&raul, Some(&r), json!([seal(&rosa_me, &vieja)])).await;
    assert!(by(&r, "Por el camino").is_none() && r["gone"] == json!([camino["id"]]), "{r}");
    assert_eq!(by(&b.sync(&b.admin, None, json!([])).await, "Por el camino").unwrap().0, "C1-R1 Rosa");
    // Sin firma, Raúl no puede escribir en la Norte aunque diga que es de Rosa.
    let mut suelta = ficha("Sin firma", &n);
    suelta["updated_by"] = "C1-R1 Rosa".into();
    suelta["ajeno"] = true.into();
    assert_eq!(b.sync(&raul, None, json!([suelta])).await["rejected"][0]["error"], "Solo puedes escribir en lo de tu cordada");

    // Quien perdió el acceso ya no firma por sí mismo.
    let mut fuera = raul_p.clone();
    fuera["active"] = false.into();
    b.post("/api/equipo/personas", &b.admin, fuera).await;
    let r = b.sync(&b.admin, None, json!([seal(&raul_me, &ficha("Después", &s))])).await;
    assert_eq!(by(&r, "Después").unwrap().0, "C2-R1 Raúl (entregó Oficina)");

    // Clave nueva: el acceso preparado para el teléfono firma igual que la sesión, y la llave vieja no vale.
    let (_, v) = b.post(&format!("/api/equipo/personas/{}/clave", rosa_me["id"].as_str().unwrap()), &b.admin, json!({})).await;
    assert!(b.enter("C1-R1", &rosa_key).await.is_none());
    let nueva = b.enter("C1-R1", v["key"].as_str().unwrap()).await.unwrap().1;
    assert!(nueva["sign"] == v["me"]["sign"] && nueva["sign"] != rosa_me["sign"], "{v}");
    let r = b.sync(&b.admin, None, json!([seal(&rosa_me, &ficha("Llave vieja", &n))])).await;
    assert_eq!(by(&r, "Llave vieja").unwrap().0, "C1-R1 Rosa (entregó Oficina)");
}

#[tokio::test]
async fn a_igual_hora_no_se_pisa_y_nada_cambia_de_operacion() {
    let b = Bench::new().await;
    let o = id();
    let r = b.sync(&b.admin, None, json!([op(&o)])).await;
    // Un archivo para una cordada lleva la operación sin las notas del mando.
    let mut sin_notas = op(&o);
    sin_notas["data"]["notes"] = "".into();
    let r2 = b.sync(&b.admin, Some(&r), json!([sin_notas])).await;
    assert_eq!(r2["changes"][0]["data"]["notes"], "antecedentes reservados");
    let mut w = json!({"id": id(), "op_id": o, "updated_at": 10, "data": {"kind": "waypoint", "name": "P", "pos": {"lat": -36.0, "lon": -71.2}, "created_at": 1}});
    b.sync(&b.admin, None, json!([w])).await;
    w["op_id"] = id().into();
    w["updated_at"] = 20.into();
    w["data"]["name"] = "P2".into();
    let all = b.sync(&b.admin, None, json!([w])).await;
    let e = all["changes"].as_array().unwrap().iter().find(|e| e["id"] == w["id"]).unwrap().clone();
    assert_eq!((&e["data"]["name"], &e["op_id"]), (&json!("P2"), &json!(o)));
}

/// Cada permiso rige por su cuenta: cambiar uno no mueve el otro, y se puede escribir sin leer.
#[tokio::test]
async fn leer_y_escribir_son_independientes() {
    let b = Bench::new().await;
    let (c1, c2) = (b.cordada().await, b.cordada().await);
    let (r1, ..) = b.person("Rosa", "rescatista", Some(&c1)).await;
    let (o, w1, w2) = (id(), id(), id());
    b.sync(&b.admin, None, json!([op(&o), wpt(&w1, &o, "De C1", 1, Some(&c1)), wpt(&w2, &o, "De C2", 1, Some(&c2))])).await;
    let level = async |read: &str, write: &str| assert_eq!(b.post("/api/equipo/roles", &b.admin, json!({"rescatista": {"read": read, "write": write}})).await.0, 204);
    for read in ["nada", "cordada", "todo"] {
        for write in ["nada", "cordada", "todo"] {
            level(read, write).await;
            let v: Value = serde_json::from_slice(&b.raw("GET", "/api/equipo", &b.admin, "").await.1).unwrap();
            assert_eq!(v["roles"]["rescatista"], json!({"read": read, "write": write}));
            assert_eq!(v["roles"]["jefe"], json!({"read": "todo", "write": "todo"}), "cambió otro rol");
        }
    }
    // Lee su cordada y escribe en todas: envía a C2 y sigue viendo lo suyo, pero no lo ajeno.
    level("cordada", "todo").await;
    let mine = id();
    let s = b.sync(&r1, None, json!([wpt(&mine, &o, "Para C2", 5, Some(&c2))])).await;
    assert_eq!((names(&s), errors(&s)), (vec!["Achibueno", "De C1", "Para C2"], vec![]));
    let v: Value = serde_json::from_slice(&b.raw("GET", "/api/equipo", &r1, "").await.1).unwrap();
    assert_eq!((v["cordadas"].as_array().unwrap().len(), v["people"].as_array().unwrap().len()), (2, 1), "elige entre todas, pero ve solo a su gente");
    // Solo escribe: ve las operaciones, para elegir dónde, y lo suyo. Nada más, ni las notas del mando.
    level("nada", "cordada").await;
    let own = id();
    let s = b.sync(&r1, Some(&s), json!([wpt(&own, &o, "Mío", 6, None)])).await;
    assert_eq!((s["reset"].as_bool(), names(&s), errors(&s)), (Some(true), vec!["Achibueno", "Mío", "Para C2"], vec![]));
    assert_eq!(s["changes"].as_array().unwrap().iter().find(|e| e["id"] == o.as_str()).unwrap()["data"]["notes"], "");
    // Solo lee: su cordada completa, sin poder cambiarla.
    level("cordada", "nada").await;
    let s = b.sync(&r1, Some(&s), json!([wpt(&own, &o, "Otro", 9, None)])).await;
    assert_eq!((names(&s), errors(&s)), (vec!["Achibueno", "De C1", "Mío"], vec!["Tu rol solo permite leer"]));
}
