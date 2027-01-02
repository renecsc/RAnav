//! Cargos, perfiles y asistencia, contra el servidor real por HTTP.

mod banco;

use banco::{id, router, Bench, KEY, P};
use serde_json::{json, Value};
use std::path::Path;

fn ficha(p: &P) -> String {
    format!("/api/gestion/personas/{}/ficha", p.id)
}
fn salud(p: &P) -> String {
    format!("/api/gestion/personas/{}/salud", p.id)
}
/// 1 de marzo de 2026 y horas después.
const DIA: i64 = 1_772_366_400_000;
fn acto(i: &str, cordada: &str, estado: &str, at: i64) -> Value {
    json!({"id": i, "titulo": "Academia de cuerdas", "tipo": "academia", "inicio": DIA, "duracion": 120, "lugar": "Cuartel", "objeto": "Anclajes", "equipo": "Arnés y casco",
        "cordada": cordada, "obliga": true, "estado": estado, "actualizado": at})
}
fn marca(i: &str, p: &P, estado: &str, at: i64) -> Value {
    json!({"acto": i, "persona": p.id, "estado": estado, "at": at})
}
/// Estado con que figura una persona.
fn figura<'a>(libro: &'a Value, i: &str, p: &P) -> Option<&'a str> {
    libro["marcas"].as_array().unwrap().iter().find(|m| m["acto"] == i && m["persona"] == p.id.as_str()).and_then(|m| m["estado"].as_str())
}
fn grep(dir: &Path, text: &[u8]) -> Vec<String> {
    let mut found = vec![];
    for e in std::fs::read_dir(dir).unwrap().flatten() {
        if e.path().is_dir() {
            found.extend(grep(&e.path(), text));
        } else if std::fs::read(e.path()).unwrap().windows(text.len()).any(|w| w == text) {
            found.push(e.file_name().to_string_lossy().into_owned());
        }
    }
    found
}

/// Cargo creado por el grupo con las listas limitadas a la cordada de quien lo cumple.
async fn listas_de_su_cordada(b: &Bench, quienes: &[&P]) {
    let (s, k) = b.post("/api/gestion/cargos", &b.admin, json!({"nombre": "Ayudantía de listas", "depende": "planificacion", "permisos": {"asistencia": {"read": "cordada", "write": "cordada"}}})).await;
    assert_eq!(s, 200);
    for p in quienes {
        b.give(p, &[k["id"].as_str().unwrap()]).await;
    }
}

#[tokio::test]
async fn la_ficha_medica_nace_vacia_y_solo_la_registran_el_mando_o_salud() {
    let b = Bench::new().await;
    let c1 = b.cordada().await;
    let rosa = b.person("Rosa", "rescatista", Some(&c1)).await;
    let raul = b.person("Raúl", "rescatista", Some(&c1)).await;
    let jefa = b.person("Juana", "jefe", Some(&c1)).await;
    let salu = b.person("Sonia", "rescatista", Some(&c1)).await;
    b.give(&salu, &["salud"]).await;
    let datos = |x: &str| json!({"grupo_sanguineo": "O-", "alergias": x, "aptitud": "apto", "evaluacion": "2026-03-01", "vence": "2027-03-01"});

    let (s, v) = b.get(&salud(&rosa), &rosa.t).await;
    assert_eq!((s, &v["datos"], &v["edita"]), (200, &Value::Null, &json!(false)));
    // Ni ella misma, ni su cordada, ni su jefatura. Con la clave de administración no se sabe quién es.
    for t in [&rosa.t, &raul.t, &jefa.t, &b.admin] {
        assert_eq!(b.post(&salud(&rosa), t, datos("x")).await.0, 403);
    }
    for t in [&raul.t, &jefa.t, &b.admin] {
        let (s, v) = b.get(&salud(&rosa), t).await;
        assert_eq!((s, v.get("datos")), (403, None));
    }
    // Salud y cada jefatura del mando la registran y la leen.
    for (i, p) in [salu, b.person("Laura", "lider", None).await, b.person("Pía", "planificacion", None).await, b.person("Óscar", "operaciones", None).await].iter().enumerate() {
        let alergia = format!("Penicilina-{i}");
        assert_eq!(b.post(&salud(&rosa), &p.t, datos(&alergia)).await.0, 204);
        assert_eq!(b.get(&salud(&rosa), &p.t).await.1["datos"]["alergias"], alergia);
        // La dueña la lee, sin poder cambiarla.
        let v = b.get(&salud(&rosa), &rosa.t).await.1;
        assert_eq!((&v["datos"]["alergias"], &v["edita"]), (&json!(alergia), &json!(false)));
    }
    let log = b.log(&rosa).await;
    let of = |q: &str| log.iter().filter(|l| l.1 == q).map(|l| l.0.as_str()).collect::<Vec<_>>();
    // Queda quién la abrió y qué campos cambió, nunca el contenido. Leer la propia no se anota.
    assert_eq!(of("vio_salud"), ["O1 Óscar", "P1 Pía", "L1 Laura", "C1-R3 Sonia"]);
    assert_eq!(of("ficha_medica"), ["O1 Óscar", "P1 Pía", "L1 Laura", "C1-R3 Sonia"]);
    assert!(log.iter().all(|l| !l.2.contains("Penicilina")), "{log:?}");
    assert_eq!(log.iter().find(|l| l.1 == "ficha_medica").unwrap().2, "alergias");
}

#[tokio::test]
async fn la_salud_queda_cifrada_y_atada_a_su_duena() {
    let b = Bench::new().await;
    let c1 = b.cordada().await;
    let lead = b.person("Laura", "lider", None).await;
    let (rosa, raul) = (b.person("Rosa", "rescatista", Some(&c1)).await, b.person("Raúl", "rescatista", Some(&c1)).await);
    assert_eq!(b.post(&salud(&rosa), &lead.t, json!({"alergias": "PENICILINA-SECRETA"})).await.0, 204);
    assert_eq!(b.post(&ficha(&rosa), &lead.t, json!({"direccion": "CALLE-VISIBLE"})).await.0, 204);
    // El control confirma que la búsqueda en el disco sirve: la dirección no va cifrada y sí aparece.
    assert!(!grep(&b.dir, b"CALLE-VISIBLE").is_empty());
    assert_eq!(grep(&b.dir, b"PENICILINA-SECRETA"), Vec::<String>::new());
    // Pasar la ficha a otra persona directamente en la base la vuelve ilegible.
    let db = rusqlite::Connection::open(b.dir.join("ranav.db")).unwrap();
    db.execute("INSERT INTO ficha_medica SELECT ?1, cifrado, actualizado, por FROM ficha_medica WHERE persona = ?2", [&raul.id, &rosa.id]).unwrap();
    assert_eq!(b.get(&salud(&raul), &raul.t).await.0, 500);
    db.execute("DELETE FROM ficha_medica WHERE persona = ?1", [&raul.id]).unwrap();

    // Sin la llave no se abre ni se inventa otra; con ella de vuelta, todo sigue ahí. Lo demás funciona igual.
    let key = b.dir.join("salud.clave");
    let saved = std::fs::read(&key).unwrap();
    std::fs::remove_file(&key).unwrap();
    for other in [None, Some("ab".repeat(32))] {
        if let Some(o) = other { std::fs::write(&key, o).unwrap(); }
        let lost = Bench { app: router(&b.dir), dir: b.dir.join("nada"), admin: String::new() };
        assert_eq!(lost.get(&salud(&rosa), &rosa.t).await.0, 503);
        assert_eq!(lost.post(&salud(&rosa), &lead.t, json!({"alergias": "otra"})).await.0, 503);
        assert_eq!(lost.get(&ficha(&rosa), &rosa.t).await.0, 200);
        assert_eq!(lost.get("/api/gestion/personas", &lead.t).await.0, 200);
    }
    std::fs::write(&key, saved).unwrap();
    let back = Bench { app: router(&b.dir), dir: b.dir.join("nada"), admin: String::new() };
    assert_eq!(back.get(&salud(&rosa), &rosa.t).await.1["datos"]["alergias"], "PENICILINA-SECRETA");
}

#[tokio::test]
async fn cada_persona_completa_su_ficha_y_el_mando_la_institucional() {
    let b = Bench::new().await;
    let (c1, c2) = (b.cordada().await, b.cordada().await);
    let (rosa, otra) = (b.person("Rosa", "rescatista", Some(&c1)).await, b.person("Olga", "rescatista", Some(&c2)).await);
    let (j1, j2) = (b.person("Juana", "jefe", Some(&c1)).await, b.person("Jaime", "jefe", Some(&c2)).await);
    let oper = b.person("Óscar", "operaciones", None).await;
    let plan = b.person("Pía", "planificacion", None).await;
    let mut d = json!({"rut": "12.345.678-5", "telefono": " +56 9  1234 5678 ", "correo": "rosa@ejemplo.cl", "emergencia_nombre": "Luis", "nacimiento": "1990-02-28"});
    assert_eq!(b.post(&ficha(&rosa), &rosa.t, d.clone()).await.0, 204);
    let v = b.get(&ficha(&rosa), &rosa.t).await.1;
    assert_eq!((&v["datos"]["rut"], &v["datos"]["telefono"], &v["edita"]), (&json!("12345678-5"), &json!("+56 9 1234 5678"), &json!(true)));
    // El cuerpo, la compañía y el ingreso los registra el mando.
    for k in ["cuerpo", "compania"] {
        let mut x = d.clone();
        x[k] = "Inventada".into();
        assert_eq!(b.post(&ficha(&rosa), &rosa.t, x).await.0, 403, "{k}");
    }
    // Lo demás del formulario del grupo lo llena ella y vuelve igual.
    let resto = json!({"nacionalidad": "Chilena", "lugar_nacimiento": "Ciudad Inventada", "comuna": "Comuna Inventada", "emergencia_correo": "luis@ejemplo.cl", "emergencia_direccion": "Calle 1", "emergencia_comuna": "Otra",
        "cargos_cuerpo": "Ayudante, 2020-2021\nTeniente, 2022", "ocupacion": "Enfermera", "empresa": "Hospital Inventado", "empresa_representante": "Ana", "empresa_telefono": "+56 9 0000 0000",
        "empresa_correo": "contacto@ejemplo.cl", "empresa_direccion": "Calle 2", "empresa_comuna": "Comuna Inventada"});
    for (k, x) in resto.as_object().unwrap() {
        d[k] = x.clone();
    }
    assert_eq!(b.post(&ficha(&rosa), &rosa.t, d.clone()).await.0, 204);
    let v = b.get(&ficha(&rosa), &rosa.t).await.1;
    for (k, x) in resto.as_object().unwrap() {
        assert_eq!(&v["datos"][k], x, "{k}");
    }
    d["ingreso"] = "2020-01-01".into();
    assert_eq!(b.post(&ficha(&rosa), &rosa.t, d.clone()).await.0, 403);
    assert_eq!(b.post(&ficha(&rosa), &plan.t, d.clone()).await.0, 204);
    // Con lo institucional ya puesto, ella sigue corrigiendo lo suyo.
    d["telefono"] = "+56 9 8765 4321".into();
    assert_eq!(b.post(&ficha(&rosa), &rosa.t, d.clone()).await.0, 204);
    for (bad, e) in [(json!({"rut": "12.345.678-4"}), "RUT"), (json!({"nacimiento": "1990-02-30"}), "fecha"), (json!({"correo": "rosa"}), "correo"), (json!({"emergencia_correo": "luis@"}), "correo"), (json!({"empresa_correo": "a b@c.cl"}), "correo")] {
        let (s, v) = b.post(&ficha(&rosa), &rosa.t, bad).await;
        assert!(s == 400 && v["error"].as_str().unwrap().contains(e), "{s} {v}");
    }
    // Su jefatura y operaciones la ven sin cambiarla; otra cordada, nada.
    for (p, read) in [(&j1, 200), (&oper, 200), (&j2, 403), (&otra, 403)] {
        assert_eq!(b.get(&ficha(&rosa), &p.t).await.0, read);
        assert_eq!(b.post(&ficha(&rosa), &p.t, d.clone()).await.0, 403);
    }
    let listed = |v: Value| { let mut l: Vec<String> = v.as_array().unwrap().iter().map(|x| x["id"].as_str().unwrap().into()).collect(); l.sort(); l };
    let sorted = |l: &[&P]| { let mut l: Vec<String> = l.iter().map(|p| p.id.clone()).collect(); l.sort(); l };
    assert_eq!(listed(b.get("/api/gestion/personas", &j1.t).await.1), sorted(&[&rosa, &j1]));
    assert_eq!(listed(b.get("/api/gestion/personas", &rosa.t).await.1), Vec::<String>::new());
    let all = b.get("/api/gestion/personas", &j1.t).await.1;
    assert!(all.as_array().unwrap().iter().all(|x| x.get("salud").is_none()), "la jefatura de cordada no sabe nada de salud: {all}");
}

#[tokio::test]
async fn los_permisos_de_los_cargos_se_suman_y_se_pueden_cambiar() {
    let b = Bench::new().await;
    let c1 = b.cordada().await;
    let rosa = b.person("Rosa", "rescatista", Some(&c1)).await;
    assert_eq!(b.me(&rosa.t).await["permisos"], json!({}));
    b.give(&rosa, &["salud", "logistica"]).await;
    assert_eq!(b.me(&rosa.t).await["permisos"], json!({"salud": {"read": "todo", "write": "todo"}}));
    // Un cargo nuevo, con un permiso más.
    let (s, k) = b.post("/api/gestion/cargos", &b.admin, json!({"nombre": "Secretaría", "depende": "planificacion", "permisos": {"asistencia": {"read": "nada", "write": "todo"}}})).await;
    assert_eq!(s, 200);
    b.give(&rosa, &["salud", k["id"].as_str().unwrap()]).await;
    // Quien registra, ve.
    assert_eq!(b.me(&rosa.t).await["permisos"], json!({"salud": {"read": "todo", "write": "todo"}, "asistencia": {"read": "todo", "write": "todo"}}));
    // Quitar un permiso no vuelve solo al reiniciar el servidor.
    let (s, _) = b.post("/api/gestion/cargos", &b.admin, json!({"id": "salud", "nombre": "Encargado de salud", "depende": "lider", "permisos": {"salud": {"read": "todo", "write": "nada"}}})).await;
    assert_eq!(s, 200);
    let again = Bench { app: router(&b.dir), dir: b.dir.join("nada"), admin: b.admin.clone() };
    assert_eq!(again.me(&rosa.t).await["permisos"]["salud"], json!({"read": "todo", "write": "nada"}));
    // Al dejar los cargos se acaban los permisos, y el organigrama lo refleja.
    let chart = b.get("/api/gestion/cargos", &rosa.t).await.1;
    let holds = |v: &Value| v["titulares"].as_array().unwrap().iter().filter(|x| x["persona"] == rosa.id.as_str()).map(|x| x["cargo"].as_str().unwrap().to_string()).collect::<Vec<_>>();
    assert_eq!(holds(&chart), ["rescatista", "salud", k["id"].as_str().unwrap()].map(String::from).to_vec());
    b.give(&rosa, &[]).await;
    assert_eq!(b.me(&rosa.t).await["permisos"], json!({}));
    assert_eq!(holds(&b.get("/api/gestion/cargos", &rosa.t).await.1), ["rescatista"]);

    for (v, e) in [
        (json!({"nombre": "SECRETARÍA"}), "Ya hay un cargo con ese nombre"),
        (json!({"id": "lider", "nombre": "Líder del grupo", "depende": "rescatista"}), "Un cargo no puede depender de sí mismo"),
        (json!({"id": "jefe", "nombre": "Jefatura de cordada", "activo": false}), "Este cargo es también un rol del mapa: no se puede cerrar"),
        (json!({"nombre": "X", "permisos": {"alertas": {"read": "nada", "write": "cordada"}}}), "Ese permiso no se puede limitar a una cordada"),
    ] {
        let (s, r) = b.post("/api/gestion/cargos", &b.admin, v).await;
        assert_eq!((s, r["error"].as_str()), (400, Some(e)));
    }
}

#[tokio::test]
async fn nadie_se_da_mas_permisos_de_los_que_tiene() {
    let b = Bench::new().await;
    let c1 = b.cordada().await;
    let lead = b.person("Laura", "lider", None).await;
    let plan = b.person("Pía", "planificacion", None).await;
    let jefa = b.person("Juana", "jefe", Some(&c1)).await;
    let rosa = b.person("Rosa", "rescatista", Some(&c1)).await;
    assert!(b.me(&lead.t).await["admin"] == true && b.me(&plan.t).await["admin"] == false);
    let person = |p: &P, name: &str, role: &str, admin: bool, active: bool| json!({"id": p.id, "name": name, "role": role, "cordada": c1, "admin": admin, "active": active});
    for t in [&plan.t, &jefa.t, &rosa.t] {
        assert_eq!(b.post(&format!("/api/gestion/personas/{}/cargos", rosa.id), t, json!([{"cargo": "salud"}])).await.0, 403);
        assert_eq!(b.post("/api/gestion/cargos", t, json!({"nombre": "Mío"})).await.0, 403);
        assert_eq!(b.post(&format!("/api/equipo/personas/{}/clave", lead.id), t, json!({})).await.0, 403);
    }
    // Planificación lleva las fichas: agrega rescatistas y corrige nombres, sin repartir mando ni accesos.
    let (s, v) = b.post("/api/equipo/personas", &plan.t, json!({"name": "Nueva", "role": "rescatista", "cordada": c1})).await;
    assert!(s == 200 && v["key"].is_string(), "{v}");
    assert_eq!(b.post("/api/equipo/personas", &plan.t, person(&rosa, "Rosa Soto", "rescatista", false, true)).await.0, 200);
    for v in [
        json!({"name": "Falsa", "role": "lider"}), json!({"name": "Falsa", "role": "rescatista", "cordada": c1, "admin": true}), person(&rosa, "Rosa", "lider", false, true),
        person(&rosa, "Rosa", "rescatista", true, true), person(&rosa, "Rosa", "rescatista", false, false), person(&plan, "Pía", "lider", false, true),
    ] {
        assert_eq!(b.post("/api/equipo/personas", &plan.t, v).await.0, 403);
    }
    for t in [&jefa.t, &rosa.t] {
        assert_eq!(b.post("/api/equipo/personas", t, json!({"name": "Falsa", "role": "rescatista", "cordada": c1})).await.0, 403);
    }
    // Quien lidera administra, pero no puede dejarse afuera por error.
    let (s, v) = b.post("/api/gestion/cargos", &lead.t, json!({"id": "lider", "nombre": "Líder del grupo", "permisos": {"cargos": {"read": "nada", "write": "nada"}}})).await;
    assert!(s == 400 && v["error"].as_str().unwrap().contains("dejarías de administrar"), "{v}");
    assert!(b.me(&lead.t).await["admin"] == true);
}

#[tokio::test]
async fn las_alertas_las_envian_solo_las_tres_jefaturas() {
    let b = Bench::new().await;
    let c1 = b.cordada().await;
    let alert = || json!({"id": id(), "level": "urgente", "text": "Alto", "cordada": ""});
    let (lead, plan, oper) = (b.person("Laura", "lider", None).await, b.person("Pía", "planificacion", None).await, b.person("Óscar", "operaciones", None).await);
    for p in [&lead, &plan, &oper] {
        assert_eq!(b.post("/api/avisos", &p.t, alert()).await.0, 204);
    }
    let jefa = b.person("Juana", "jefe", Some(&c1)).await;
    let rosa = b.person("Rosa", "rescatista", Some(&c1)).await;
    b.give(&rosa, &["logistica", "salud", "seguridad", "rescate_tecnico", "telecomunicaciones"]).await;
    // Administrar el acceso de las personas no da voz de mando.
    let (_, v) = b.post("/api/equipo/personas", &b.admin, json!({"name": "Ada", "role": "navegacion", "cordada": c1, "admin": true})).await;
    let ada = b.enter("Ada", v["key"].as_str().unwrap()).await;
    for t in [&jefa.t, &rosa.t, &ada] {
        assert_eq!(b.post("/api/avisos", t, alert()).await.0, 403);
    }
    // Lo dirigido al mando les llega a las tres, y el acuse las nombra a ellas.
    let a = id();
    b.post("/api/avisos", &b.admin, json!({"id": a, "level": "urgente", "text": "Reunión", "cordada": ""})).await;
    let l = b.get(&format!("/api/avisos/{a}/acuses"), &b.admin).await.1;
    assert_eq!(l.as_array().unwrap().iter().map(|x| x["name"].as_str().unwrap()).collect::<Vec<_>>(), ["Laura", "Óscar", "Pía"]);
    assert_eq!(b.get("/api/avisos", &rosa.t).await.1["alerts"], json!([]));
}

#[tokio::test]
async fn las_citaciones_y_listas_las_lleva_el_mando() {
    let b = Bench::new().await;
    let c1 = b.cordada().await;
    let (jefa, rosa) = (b.person("Juana", "jefe", Some(&c1)).await, b.person("Rosa", "rescatista", Some(&c1)).await);
    let mando = [b.person("Laura", "lider", None).await, b.person("Pía", "planificacion", None).await, b.person("Óscar", "operaciones", None).await];
    for p in &mando {
        let a = id();
        let v = b.attend(&p.t, json!({"actos": [acto(&a, &c1, "citado", 1000)], "marcas": [marca(&a, &rosa, "presente", 1100), marca(&a, &jefa, "ausente", 1100)]})).await;
        assert_eq!((&v["rechazos"], figura(&v["libro"], &a, &rosa), figura(&v["libro"], &a, &jefa)), (&json!([]), Some("presente"), Some("ausente")));
        // La jefatura de cordada no cita, no marca ni cierra, tampoco a los suyos ni a sí misma.
        for e in [json!({"actos": [acto(&id(), &c1, "citado", 2000)]}), json!({"marcas": [marca(&a, &rosa, "ausente", 2000)]}), json!({"marcas": [marca(&a, &jefa, "presente", 2000)]}), json!({"actos": [acto(&a, &c1, "cerrado", 2000)]})] {
            assert_eq!(b.attend(&jefa.t, e).await["rechazos"].as_array().unwrap().len(), 1);
        }
        let v = b.get("/api/gestion/asistencia", &p.t).await.1;
        assert_eq!((figura(&v, &a, &rosa), figura(&v, &a, &jefa)), (Some("presente"), Some("ausente")));
    }
    // Ve sus citaciones y su asistencia, no la de su cordada, y puede avisar si va.
    let v = b.get("/api/gestion/asistencia", &jefa.t).await.1;
    assert!(v["actos"].as_array().unwrap().len() == 3 && v["marcas"].as_array().unwrap().iter().all(|m| m["persona"] == jefa.id.as_str()), "{v}");
    let a = v["actos"][0]["id"].as_str().unwrap();
    assert_eq!(b.attend(&jefa.t, json!({"respuestas": [{"acto": a, "asiste": true, "at": 3000}]})).await["rechazos"], json!([]));
}

#[tokio::test]
async fn un_cargo_puede_llevar_solo_las_listas_de_su_cordada() {
    let b = Bench::new().await;
    let (c1, c2) = (b.cordada().await, b.cordada().await);
    let (j1, r1) = (b.person("Juana", "jefe", Some(&c1)).await, b.person("Rosa", "rescatista", Some(&c1)).await);
    let (j2, r2) = (b.person("Jaime", "jefe", Some(&c2)).await, b.person("Raúl", "rescatista", Some(&c2)).await);
    let plan = b.person("Pía", "planificacion", None).await;
    listas_de_su_cordada(&b, &[&j1, &j2]).await;
    let (a, todos) = (id(), id());
    let v = b.attend(&j1.t, json!({"actos": [acto(&a, &c1, "citado", 1000)], "marcas": [marca(&a, &r1, "presente", 1100)]})).await;
    assert_eq!((&v["rechazos"], figura(&v["libro"], &a, &r1)), (&json!([]), Some("presente")));
    for (t, e) in [
        (&j1.t, json!({"actos": [acto(&id(), "*", "citado", 1)]})), (&j1.t, json!({"actos": [acto(&id(), &c2, "citado", 1)]})), (&r1.t, json!({"actos": [acto(&id(), &c1, "citado", 1)]})),
        (&j2.t, json!({"actos": [acto(&a, &c2, "anulado", 9000)]})), (&j2.t, json!({"marcas": [marca(&a, &r1, "ausente", 9000)]})), (&j2.t, json!({"marcas": [marca(&a, &r2, "presente", 9000)]})),
        (&r1.t, json!({"marcas": [marca(&a, &r1, "presente", 9000)]})), (&j1.t, json!({"marcas": [marca(&a, &r2, "presente", 9000)]})),
    ] {
        assert_eq!(b.attend(t, e).await["rechazos"].as_array().unwrap().len(), 1);
    }
    // Una actividad de todo el grupo: cada quien marca a los suyos.
    b.attend(&plan.t, json!({"actos": [acto(&todos, "*", "citado", 1000)]})).await;
    for (j, r) in [(&j1, &r1), (&j2, &r2)] {
        assert_eq!(b.attend(&j.t, json!({"marcas": [marca(&todos, r, "presente", 2000)]})).await["rechazos"], json!([]));
    }
    // Cada quien ve lo que le toca.
    let seen = |v: &Value| (v["actos"].as_array().unwrap().len(), v["marcas"].as_array().unwrap().len());
    assert_eq!(seen(&b.get("/api/gestion/asistencia", &plan.t).await.1), (2, 3));
    assert_eq!(seen(&b.get("/api/gestion/asistencia", &j1.t).await.1), (2, 2));
    assert_eq!(seen(&b.get("/api/gestion/asistencia", &r2.t).await.1), (1, 1));
}

#[tokio::test]
async fn lo_marcado_sin_senal_vale_aunque_llegue_tarde_y_repetido() {
    let b = Bench::new().await;
    let c1 = b.cordada().await;
    let j1 = b.person("Juana", "jefe", Some(&c1)).await;
    let (r1, r2, r3) = (b.person("Rosa", "rescatista", Some(&c1)).await, b.person("Raúl", "rescatista", Some(&c1)).await, b.person("Rita", "rescatista", Some(&c1)).await);
    let plan = b.person("Pía", "planificacion", None).await;
    listas_de_su_cordada(&b, &[&j1]).await;
    let a = id();
    b.attend(&plan.t, json!({"actos": [acto(&a, &c1, "citado", 1000)]})).await;
    // Rita avisó que no iría, con su motivo.
    b.attend(&r3.t, json!({"respuestas": [{"acto": a, "asiste": false, "motivo": "Turno", "at": 1500}]})).await;
    // Planificación cierra sin saber que Juana ya pasó lista en el cerro.
    let v = b.attend(&plan.t, json!({"actos": [acto(&a, &c1, "cerrado", 5000)]})).await;
    assert_eq!([&r1, &r2, &r3, &j1].map(|p| figura(&v["libro"], &a, p)), [Some("ausente"), Some("ausente"), Some("justificado"), Some("ausente")]);
    // Su teléfono vuelve a tener señal: vale la hora en que marcó. Enviarlo dos veces no cambia nada.
    let envio = json!({"marcas": [marca(&a, &r1, "presente", 2000), marca(&a, &j1, "presente", 2001)]});
    for _ in 0..2 {
        let v = b.attend(&j1.t, envio.clone()).await;
        assert_eq!((&v["rechazos"], figura(&v["libro"], &a, &r1), figura(&v["libro"], &a, &r2)), (&json!([]), Some("presente"), Some("ausente")));
    }
    // Una marca más vieja no pisa a la nueva.
    let v = b.attend(&j1.t, json!({"marcas": [marca(&a, &r1, "ausente", 1999)]})).await;
    assert_eq!(figura(&v["libro"], &a, &r1), Some("presente"));
    // Cerrada la lista, Juana ya no la cambia; planificación la corrige y queda anotado.
    let v = b.attend(&j1.t, json!({"marcas": [marca(&a, &r2, "presente", 6000)], "actos": [acto(&a, &c1, "citado", 6000)]})).await;
    assert_eq!((v["rechazos"].as_array().unwrap().len(), figura(&v["libro"], &a, &r2)), (2, Some("ausente")));
    let v = b.attend(&plan.t, json!({"marcas": [marca(&a, &r2, "presente", 7000)]})).await;
    assert_eq!(figura(&v["libro"], &a, &r2), Some("presente"));
    assert!(b.log(&r2).await.iter().any(|l| l.0 == "P1 Pía" && l.1 == "marca_tras_cierre" && l.2 == "Academia de cuerdas: presente"));
    // Quien entra después al grupo no aparece ausente en listas viejas.
    let nueva = b.person("Nora", "rescatista", Some(&c1)).await;
    let v = b.attend(&plan.t, json!({"actos": [acto(&a, &c1, "cerrado", 8000)]})).await;
    assert_eq!(figura(&v["libro"], &a, &nueva), None);
    // Al reabrirla se borra lo que puso el sistema y queda lo que marcó una persona.
    let v = b.attend(&plan.t, json!({"actos": [acto(&a, &c1, "citado", 9000)]})).await;
    assert_eq!([&r1, &r2, &r3].map(|p| figura(&v["libro"], &a, p)), [Some("presente"), Some("presente"), None]);
}

#[tokio::test]
async fn documentos_con_archivo_y_sin_mirones() {
    let b = Bench::new().await;
    let c1 = b.cordada().await;
    let (rosa, raul) = (b.person("Rosa", "rescatista", Some(&c1)).await, b.person("Raúl", "rescatista", Some(&c1)).await);
    let (jefa, plan) = (b.person("Juana", "jefe", Some(&c1)).await, b.person("Pía", "planificacion", None).await);
    let docs = format!("/api/gestion/personas/{}/documentos", rosa.id);
    let (s, v) = b.post(&docs, &rosa.t, json!({"tipo": "curso", "nombre": "WFR", "emitido": "2025-01-10", "vence": "2027-01-10"})).await;
    assert_eq!(s, 200);
    let file = format!("/api/gestion/documentos/{}", v["id"].as_str().unwrap());
    let pdf = b"%PDF-1.7 CERTIFICADO-DE-ROSA".to_vec();
    assert_eq!(b.raw("PUT", &file, &rosa.t, "<html>").await.0, 415);
    assert_eq!(b.raw("PUT", &file, &raul.t, pdf.clone()).await.0, 404);
    assert_eq!(b.raw("PUT", &file, &rosa.t, pdf.clone()).await.0, 204);
    assert_eq!(b.raw("PUT", &file, &rosa.t, pdf.clone()).await.0, 409);
    for (p, s) in [(&rosa, 200), (&jefa, 200), (&plan, 200), (&raul, 404)] {
        let (got, body) = b.raw("GET", &file, &p.t, "").await;
        assert_eq!(got, s);
        assert_eq!(body == pdf, s == 200);
    }
    assert_eq!(grep(&b.dir, b"CERTIFICADO-DE-ROSA"), Vec::<String>::new());
    // El vencimiento llega a la lista de quien lleva las fichas.
    let l = b.get("/api/gestion/personas", &plan.t).await.1;
    assert_eq!(l.as_array().unwrap().iter().find(|x| x["id"] == rosa.id.as_str()).unwrap()["vencimientos"], json!([["WFR", "2027-01-10"]]));
    for t in [&raul.t, &jefa.t] {
        assert_eq!(b.post(&docs, t, json!({"tipo": "curso", "nombre": "Falso"})).await.0, 403);
        assert_eq!(b.post(&format!("{file}/quitar"), t, json!({})).await.0, 404);
    }
    assert_eq!(b.post(&format!("{file}/quitar"), &rosa.t, json!({})).await.0, 204);
    assert_eq!(b.raw("GET", &file, &rosa.t, "").await.0, 404);
    assert_eq!(std::fs::read_dir(b.dir.join("documentos")).unwrap().count(), 0);
}

#[tokio::test]
async fn una_base_de_la_version_publicada_recibe_los_cargos_sin_perder_nada() {
    let dir = std::env::temp_dir().join(format!("ranav-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    // Creada con el servidor 0.10.1 de verdad: una líder, una jefa de cordada y una rescatista.
    rusqlite::Connection::open(dir.join("ranav.db")).unwrap().execute_batch(include_str!("base-0.10.1.sql")).unwrap();
    let b = Bench { app: router(&dir), dir, admin: String::new() };
    let t = b.enter("Oficina", KEY).await;
    let v = b.get("/api/equipo", &t).await.1;
    let names: Vec<_> = v["people"].as_array().unwrap().iter().map(|p| (p["name"].as_str().unwrap(), p["role"].as_str().unwrap())).collect();
    assert_eq!(names, [("Laura", "lider"), ("Juana", "jefe"), ("Rosa", "rescatista")]);
    // Cambiar lo que lee un rol en el mapa se conserva.
    assert_eq!((&v["roles"]["rescatista"]["write"], &v["roles"]["operaciones"]["read"]), (&json!("nada"), &json!("todo")));
    let chart = b.get("/api/gestion/cargos", &t).await.1;
    let holds: Vec<_> = chart["titulares"].as_array().unwrap().iter().map(|x| (x["name"].as_str().unwrap(), x["cargo"].as_str().unwrap())).collect();
    assert_eq!(holds, [("Laura", "lider"), ("Juana", "jefe"), ("Rosa", "rescatista")]);
}

#[tokio::test]
async fn se_cita_a_la_gerencia_y_a_la_mesa_tecnica_segun_los_cargos() {
    let b = Bench::new().await;
    let c1 = b.cordada().await;
    let (lider, rosa, sara) = (b.person("Laura", "lider", None).await, b.person("Rosa", "rescatista", Some(&c1)).await, b.person("Sara", "rescatista", Some(&c1)).await);
    b.give(&sara, &["salud"]).await;
    let acto = |i: &str, a: &str, estado: &str, at: i64| json!({"actos": [{"id": i, "titulo": "Planificación", "tipo": "reunion", "inicio": 1_800_000_000_000i64, "cordada": a, "obliga": true, "estado": estado, "actualizado": at}]});
    let (g, m) = (id(), id());
    assert!(b.attend(&lider.t, acto(&g, "@gerencia", "citado", 1000)).await["rechazos"].as_array().unwrap().is_empty());
    let r = b.attend(&lider.t, acto(&m, "@mesa_tecnica", "citado", 1000)).await;
    assert_eq!(r["rechazos"][0]["error"], "Todavía nadie forma ese equipo: márcalo en los cargos que lo integran");
    // Rosa pasa a la mesa técnica por un cargo que el grupo marca.
    let (s, k) = b.post("/api/gestion/cargos", &b.admin, json!({"nombre": "Instrucción", "depende": "planificacion", "mesa_tecnica": true})).await;
    assert_eq!(s, 200, "{k}");
    b.give(&rosa, &[k["id"].as_str().unwrap()]).await;
    assert!(b.attend(&lider.t, acto(&m, "@mesa_tecnica", "citado", 2000)).await["rechazos"].as_array().unwrap().is_empty());
    assert_eq!((b.me(&sara.t).await["equipos"].clone(), b.me(&rosa.t).await["equipos"].clone()), (json!(["@gerencia"]), json!(["@mesa_tecnica"])));
    for (p, mine, other) in [(&sara, &g, &m), (&rosa, &m, &g)] {
        let v = b.attend(&p.t, json!({"respuestas": [{"acto": other, "asiste": true, "at": 1}]})).await;
        assert_eq!(v["rechazos"][0]["error"], "Esa citación no es para ti");
        let ids: Vec<_> = v["libro"]["actos"].as_array().unwrap().iter().map(|x| x["id"].as_str().unwrap().to_string()).collect();
        assert_eq!(ids, [mine.to_string()]);
        assert!(b.attend(&p.t, json!({"respuestas": [{"acto": mine, "asiste": true, "at": 1}]})).await["rechazos"].as_array().unwrap().is_empty());
    }
    // Al cerrar quedan en la lista quienes forman el equipo, y nadie más.
    let v = b.attend(&lider.t, acto(&g, "@gerencia", "cerrado", 3000)).await;
    let mut listed: Vec<_> = v["libro"]["marcas"].as_array().unwrap().iter().filter(|x| x["acto"] == g.as_str()).map(|x| x["persona"].as_str().unwrap().to_string()).collect();
    let mut want = vec![lider.id.clone(), sara.id.clone()];
    listed.sort(); want.sort();
    assert_eq!(listed, want);
}

#[tokio::test]
async fn el_organigrama_se_reordena_sin_vueltas_ni_cargos_perdidos() {
    let b = Bench::new().await;
    let c1 = b.cordada().await;
    let rosa = b.person("Rosa", "rescatista", Some(&c1)).await;
    let chart = b.get("/api/gestion/cargos", &b.admin).await.1;
    let mut l: Vec<_> = chart["cargos"].as_array().unwrap().iter().map(|k| json!({"id": k["id"], "depende": k["depende"]})).collect();
    let url = "/api/gestion/cargos/orden";
    assert_eq!(b.post(url, &rosa.t, json!(l)).await.0, 403);
    l.reverse();
    for k in &mut l {
        if k["id"] == "salud" { k["depende"] = json!("operaciones"); }
    }
    assert_eq!(b.post(url, &b.admin, json!(l)).await.0, 204);
    let now = b.get("/api/gestion/cargos", &b.admin).await.1;
    let got: Vec<_> = now["cargos"].as_array().unwrap().iter().map(|k| json!({"id": k["id"], "depende": k["depende"]})).collect();
    assert_eq!(got, l);
    assert_eq!(now["cargos"][10]["permisos"], chart["cargos"][0]["permisos"], "ordenar no cambia los permisos");
    // Una vuelta, un cargo que falta o uno inventado: no cambia nada.
    let mut ring = l.clone();
    for k in &mut ring {
        if k["id"] == "operaciones" { k["depende"] = json!("salud"); }
    }
    assert_eq!(b.post(url, &b.admin, json!(ring)).await.0, 400);
    assert_eq!(b.post(url, &b.admin, json!(l[1..])).await.0, 400);
    let mut odd = l.clone();
    odd[0]["depende"] = json!("nadie");
    assert_eq!(b.post(url, &b.admin, json!(odd)).await.0, 400);
    assert_eq!(b.get("/api/gestion/cargos", &b.admin).await.1, now);
}

#[tokio::test]
async fn un_documento_puede_no_vencer_y_los_tipos_antiguos_siguen_valiendo() {
    let b = Bench::new().await;
    let c1 = b.cordada().await;
    let rosa = b.person("Rosa", "rescatista", Some(&c1)).await;
    let url = format!("/api/gestion/personas/{}/documentos", rosa.id);
    assert_eq!(b.post(&url, &rosa.t, json!({"tipo": "curso", "nombre": "Cuerdas", "vence": "2030-01-01", "sin_vencimiento": true})).await.0, 400);
    assert_eq!(b.post(&url, &rosa.t, json!({"tipo": "curso", "nombre": "Cuerdas", "sin_vencimiento": true})).await.0, 200);
    assert_eq!(b.post(&url, &rosa.t, json!({"tipo": "curso", "nombre": "Radio"})).await.0, 200);
    let l = b.get(&url, &rosa.t).await.1;
    assert_eq!((l[0]["sin_vencimiento"].as_bool(), l[1]["sin_vencimiento"].as_bool()), (Some(true), Some(false)));
    for (tipo, n) in [("movilizacion", 0), ("emergencia", 0), ("entrenamiento", 0), ("fiesta", 1)] {
        let v = b.attend(&b.admin, json!({"actos": [{"id": id(), "titulo": "X", "tipo": tipo, "inicio": 1_800_000_000_000i64, "cordada": "*", "obliga": true, "estado": "citado", "actualizado": 1}]})).await;
        assert_eq!(v["rechazos"].as_array().unwrap().len(), n, "{tipo}");
    }
}
