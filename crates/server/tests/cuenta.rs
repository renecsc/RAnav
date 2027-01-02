//! La cuenta de administración: cómo se crea, cómo se entra y qué deja de valer.
mod banco;
use axum::{body::Body, http::Request};
use banco::{router, Bench, KEY};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;

const PASS: &str = "Quillay-de-prueba-77";

async fn create(b: &Bench, pass: &str) -> (u16, Value) {
    b.post("/api/admin", "", json!({"clave": KEY, "nombre": "Ana Soto", "password": pass, "token": true})).await
}
async fn enter(b: &Bench, who: &str, key: &str) -> (u16, Value) {
    b.post("/api/entrar", "", json!({"name": who, "key": key, "token": true})).await
}
fn token(v: &Value) -> String {
    v["token"].as_str().unwrap().into()
}
/// Como si llegara por internet, o pidiendo a un nombre de equipo.
async fn from(b: &Bench, uri: &str, headers: &[(&str, &str)], body: Option<Value>) -> (u16, Value) {
    let mut r = Request::builder().method(if body.is_some() { "POST" } else { "GET" }).uri(uri).header("content-type", "application/json");
    for (k, v) in headers {
        r = r.header(*k, *v);
    }
    let r = b.app.clone().oneshot(r.body(body.map_or_else(Body::empty, |v| Body::from(v.to_string()))).unwrap()).await.unwrap();
    let s = r.status().as_u16();
    (s, serde_json::from_slice(&r.into_body().collect().await.unwrap().to_bytes()).unwrap_or(Value::Null))
}

#[tokio::test]
async fn se_crea_solo_con_la_clave_del_servidor_y_la_reemplaza() {
    let b = Bench::new().await;
    assert_eq!(b.get("/api/salud", "").await.1, json!({"ok": true, "cuenta": false}));
    for clave in ["", "otra-clave-larga-123"] {
        assert_eq!(b.post("/api/admin", "", json!({"clave": clave, "nombre": "X", "password": PASS})).await.0, 401);
    }
    assert_eq!(b.get("/api/salud", "").await.1["cuenta"], false);
    for (pass, why) in [("corta", "10 caracteres"), ("aaaaaaaaaaaa", "fácil"), ("abababababab", "fácil")] {
        let (s, v) = create(&b, pass).await;
        assert!(s == 400 && v["error"].as_str().unwrap().contains(why), "{s} {v}");
    }
    assert_eq!(b.get("/api/yo", &b.admin).await.0, 200, "un intento fallido no cierra la sesión anterior");

    let (s, v) = create(&b, PASS).await;
    assert_eq!((s, &v["name"], &v["code"], &v["id"], &v["admin"], &v["gestion"]), (200, &json!("Ana Soto"), &json!("Admin"), &json!(""), &json!(true), &json!(true)));
    assert_eq!(b.get("/api/salud", "").await.1["cuenta"], true);
    assert_eq!(b.get("/api/yo", &b.admin).await.0, 401, "lo abierto con la clave del servidor se cierra");
    assert_eq!(enter(&b, "Oficina", KEY).await.0, 401, "la clave del servidor ya no abre sesiones");
    assert_eq!(enter(&b, "admin", KEY).await.0, 401);
    assert_eq!(enter(&b, "Ana Soto", PASS).await.0, 401, "se entra como admin, no con el nombre");
    for who in ["admin", " Admin "] {
        let (s, v) = enter(&b, who, PASS).await;
        assert_eq!(s, 200);
        assert_eq!(b.get("/api/yo", &token(&v)).await.0, 200);
    }
    // Sigue igual al reiniciar el servidor, y la contraseña no queda escrita en la carpeta de datos.
    let again = Bench { app: router(&b.dir), dir: b.dir.join("nada"), admin: String::new() };
    assert_eq!(enter(&again, "admin", PASS).await.0, 200);
    for f in std::fs::read_dir(&b.dir).unwrap().map(|f| f.unwrap().path()).filter(|p| p.is_file()) {
        let d = std::fs::read(&f).unwrap();
        assert!(!d.windows(PASS.len()).any(|w| w == PASS.as_bytes()), "la contraseña aparece en {}", f.display());
    }
}

#[tokio::test]
async fn lee_y_escribe_todo_y_queda_anotado_quien_abrio_la_ficha_medica() {
    let b = Bench::new().await;
    let c = b.cordada().await;
    let rosa = b.person("Rosa", "rescatista", Some(&c)).await;
    let uri = format!("/api/gestion/personas/{}/salud", rosa.id);
    assert_eq!(b.get(&uri, &b.admin).await.0, 403, "la clave del servidor no dice quién la usa");
    let admin = token(&create(&b, PASS).await.1);
    assert_eq!(b.post(&uri, &admin, json!({"alergias": "ALERGIA-INVENTADA"})).await.0, 204);
    let (s, v) = b.get(&uri, &admin).await;
    assert_eq!((s, &v["datos"]["alergias"], &v["edita"]), (200, &json!("ALERGIA-INVENTADA"), &json!(true)));
    let log = b.get(&format!("/api/gestion/personas/{}/historial", rosa.id), &admin).await.1;
    assert!(log.as_array().unwrap().iter().any(|x| x["que"] == "vio_salud" && x["quien"].as_str().unwrap().contains("Ana Soto")), "{log}");
    let p = b.me(&admin).await["permisos"].clone();
    assert!(p.as_object().unwrap().len() == 9 && p.as_object().unwrap().values().all(|x| x == &json!({"read": "todo", "write": "todo"})), "{p}");
    // Los cambios de administración no alcanzan a las sesiones de las personas.
    assert_eq!(b.get("/api/yo", &rosa.t).await.0, 200);
}

#[tokio::test]
async fn es_independiente_de_las_personas() {
    let b = Bench::new().await;
    let admin = token(&create(&b, PASS).await.1);
    let b = Bench { app: b.app.clone(), dir: b.dir.clone(), admin };
    assert_eq!(b.get("/api/equipo", &b.admin).await.1["people"], json!([]), "no agrega a nadie al grupo");
    // La misma persona puede ser además rescatista, con su propio código, y entonces solo ve lo suyo.
    let c = b.cordada().await;
    let ana = b.person("Ana Soto", "rescatista", Some(&c)).await;
    let me = b.me(&ana.t).await;
    assert_eq!((&me["admin"], &me["gestion"]), (&json!(false), &json!(false)));
    for who in [json!({"name": "ADMIN", "role": "lider"}), json!({"name": "Luis", "code": "admin", "role": "lider"})] {
        assert_eq!(b.post("/api/equipo/personas", &b.admin, who).await.0, 400);
    }
}

#[tokio::test]
async fn cambiar_la_contrasena_cierra_las_demas_sesiones() {
    let b = Bench::new().await;
    let one = token(&create(&b, PASS).await.1);
    let two = token(&enter(&b, "admin", PASS).await.1);
    let change = |t: String, old: &'static str| { let b = &b; async move { b.post("/api/admin/contrasena", &t, json!({"actual": old, "nueva": "Peumo-de-prueba-88", "token": true})).await } };
    assert_eq!(change(one.clone(), "no-es-la-actual").await.0, 401);
    assert_eq!(change(String::new(), PASS).await.0, 401, "sin sesión no se cambia");
    let (s, v) = change(one.clone(), PASS).await;
    assert_eq!(s, 200);
    for t in [&one, &two] {
        assert_eq!(b.get("/api/yo", t).await.0, 401);
    }
    assert_eq!(b.get("/api/yo", &token(&v)).await.1["name"], "Ana Soto");
    assert_eq!(enter(&b, "admin", PASS).await.0, 401);
    // Olvidada: con la clave del servidor se pone otra.
    assert_eq!(create(&b, "Boldo-de-prueba-99").await.0, 200);
    assert_eq!(enter(&b, "admin", "Boldo-de-prueba-99").await.0, 200);
}

#[tokio::test]
async fn una_persona_no_puede_cambiarla() {
    let b = Bench::new().await;
    let lider = b.person("Líder", "lider", None).await;
    create(&b, PASS).await;
    assert_eq!(b.post("/api/admin/contrasena", &lider.t, json!({"actual": PASS, "nueva": "Peumo-de-prueba-88"})).await.0, 403);
}

#[tokio::test]
async fn adivinar_obliga_a_esperar_sin_cerrarle_la_puerta_a_otro_lugar() {
    let b = Bench::new().await;
    create(&b, PASS).await;
    let try_from = |ip: &'static str, key: &'static str| { let b = &b; async move { from(b, "/api/entrar", &[("x-forwarded-for", ip)], Some(json!({"name": "admin", "key": key}))).await } };
    // A la vez, que es como se ataca: aun así solo cinco se revisan.
    let all = futures_util::future::join_all((0..20).map(|_| try_from("203.0.113.9", "adivina-adivina"))).await;
    assert_eq!((all.iter().filter(|r| r.0 == 401).count(), all.iter().filter(|r| r.0 == 429).count()), (5, 15));
    assert_eq!(try_from("203.0.113.9", PASS).await.0, 429, "ni con la correcta mientras dura la espera");
    assert_eq!(try_from("10.0.0.1, 203.0.113.9", PASS).await.0, 429, "inventar una procedencia anterior no sirve");
    assert_eq!(try_from("198.51.100.4", PASS).await.0, 200);
    assert_eq!(enter(&b, "admin", PASS).await.0, 200, "en el computador del servidor se entra igual");
    // Equivocarse y después acertar deja el contador en cero.
    for _ in 0..3 {
        for _ in 0..4 {
            assert_eq!(enter(&b, "admin", "me-equivoque-1").await.0, 401);
        }
        assert_eq!(enter(&b, "admin", PASS).await.0, 200);
    }
}

#[tokio::test]
async fn a_gestion_entran_el_mando_y_salud() {
    let b = Bench::new().await;
    let c = b.cordada().await;
    for (role, yes) in [("lider", true), ("planificacion", true), ("operaciones", true), ("jefe", false), ("navegacion", false), ("rescatista", false)] {
        let p = b.person(role, role, ["jefe", "navegacion", "rescatista"].contains(&role).then_some(c.as_str())).await;
        assert_eq!(b.me(&p.t).await["gestion"], yes, "{role}");
    }
    let p = b.person("Salud", "rescatista", Some(&c)).await;
    b.give(&p, &["salud"]).await;
    let me = b.me(&p.t).await;
    assert_eq!((&me["gestion"], &me["permisos"]), (&json!(true), &json!({"salud": {"read": "todo", "write": "todo"}})), "solo las fichas médicas");
    for (cargo, yes) in [("logistica", false), ("seguridad", false), ("telecomunicaciones", false)] {
        let p = b.person(cargo, "rescatista", Some(&c)).await;
        b.give(&p, &[cargo]).await;
        assert_eq!(b.me(&p.t).await["gestion"], yes, "{cargo}");
    }
}

#[tokio::test]
async fn sin_ingresar_solo_este_computador_ve_mapas_y_nada_del_grupo() {
    let b = Bench::new().await;
    let local = [("host", "localhost:8080")];
    let (s, l) = from(&b, "/api/mapas", &local, None).await;
    assert_eq!(s, 200);
    assert!(l.as_array().unwrap().iter().any(|m| m["id"] == "dem"));
    assert_eq!(from(&b, "/teselas/dem/30/0/0", &local, None).await.0, 404, "llega a la fuente");
    assert_eq!(from(&b, "/teselas/cartadelgrupo/1/0/0", &local, None).await.0, 401);
    for h in [vec![("host", "equipo.ejemplo.cl")], vec![("host", "localhost.ejemplo.cl")], vec![("host", "localhost:8080"), ("x-forwarded-for", "203.0.113.9")], vec![("host", "127.0.0.1"), ("x-forwarded-host", "a")]] {
        assert_eq!(from(&b, "/api/mapas", &h, None).await.0, 401, "{h:?}");
        assert_eq!(from(&b, "/teselas/dem/30/0/0", &h, None).await.0, 401, "{h:?}");
    }
    for uri in ["/api/equipo", "/api/yo", "/api/gestion", "/api/avisos", "/api/registro"] {
        assert_eq!(from(&b, uri, &local, None).await.0, 401, "{uri}");
    }
}
