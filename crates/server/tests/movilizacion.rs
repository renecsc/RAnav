//! Activaciones por fase: quién las ve, quién las mueve, a quién avisan y qué queda anotado, contra el servidor real por HTTP.

mod banco;
use banco::{id, Bench, P};
use serde_json::{json, Value};

const URL: &str = "/api/gestion/movilizaciones";

impl Bench {
    async fn activate(&self, t: &str, nombre: &str) -> String {
        let a = id();
        assert_eq!(self.post(URL, t, json!({"id": a, "nombre": nombre, "lugar": "Cajón inventado", "detalle": "Dos personas", "coordenadas": "-36.0, -71.2"})).await.0, 204);
        a
    }
    async fn step(&self, t: &str, a: &str, base: &str, fase: &str, avisar: Option<&str>) -> (u16, Value) {
        self.post(&format!("{URL}/{a}/fase"), t, json!({"id": id(), "base": base, "fase": fase, "mensaje": "Presentarse en el cuartel", "avisar": avisar})).await
    }
    async fn list(&self, t: &str) -> Vec<Value> {
        self.get(URL, t).await.1.as_array().unwrap().clone()
    }
    async fn one(&self, t: &str, a: &str) -> Value {
        self.list(t).await.into_iter().find(|x| x["id"] == a).unwrap_or(Value::Null)
    }
    async fn say(&self, t: &str, l: Value) -> Vec<Value> {
        let (s, v) = self.post(&format!("{URL}/respuestas"), t, l).await;
        assert_eq!(s, 200, "{v}");
        v["rechazos"].as_array().unwrap().clone()
    }
    async fn alerts(&self, t: &str) -> Vec<Value> {
        self.get("/api/avisos?desde=0&espera=0", t).await.1["alerts"].as_array().unwrap().clone()
    }
}
fn of<'a>(a: &'a Value, p: &P) -> &'a Value {
    a["personas"].as_array().unwrap().iter().find(|x| x["persona"] == p.id.as_str()).unwrap_or(&Value::Null)
}

#[tokio::test]
async fn solo_el_mando_activa_y_el_grupo_la_sigue_desde_el_monitoreo() {
    let b = Bench::new().await;
    let c1 = b.cordada().await;
    let (lider, plan, ops) = (b.person("Laura", "lider", None).await, b.person("Pablo", "planificacion", None).await, b.person("Olga", "operaciones", None).await);
    let (jefe, nav, rosa) = (b.person("Javier", "jefe", Some(&c1)).await, b.person("Nora", "navegacion", Some(&c1)).await, b.person("Rosa", "rescatista", Some(&c1)).await);
    for p in [&jefe, &nav, &rosa] {
        assert_eq!(b.post(URL, &p.t, json!({"id": id(), "nombre": "Falsa"})).await.0, 403);
    }
    let a = b.activate(&lider.t, "Persona extraviada").await;
    // En monitoreo la ve todo el grupo, pero solo el mando la mueve.
    assert_eq!(b.step(&lider.t, &a, "monitoreo", "monitoreo", None).await.0, 400);
    for p in [&lider, &plan, &ops, &jefe, &nav, &rosa] {
        assert_eq!(b.one(&p.t, &a).await["fase"], "monitoreo");
    }
    for p in [&jefe, &nav, &rosa] {
        assert_eq!(b.step(&p.t, &a, "monitoreo", "alerta", None).await.0, 403);
        assert_eq!(b.post(&format!("{URL}/{a}/nomina"), &p.t, json!({"personas": [p.id], "va": true})).await.0, 403);
        assert_eq!(b.say(&p.t, json!([{"activacion": a, "disponible": true, "at": 1}])).await[0]["error"], "En monitoreo todavía no se pregunta quién puede ir");
        assert!(b.say(&p.t, json!([{"activacion": a, "estado": "enterado", "at": 1}])).await.is_empty(), "pero sí da el enterado");
    }
    // Planificación sigue todo, pero no mueve las fases ni la nómina.
    assert_eq!(b.step(&plan.t, &a, "monitoreo", "alerta", None).await.0, 403);
    assert_eq!(b.post(URL, &plan.t, json!({"id": id(), "nombre": "Otra"})).await.0, 403);
    assert_eq!(b.post(&format!("{URL}/{a}/nomina"), &plan.t, json!({"personas": [rosa.id], "va": true})).await.0, 403);
    assert_eq!(b.step(&ops.t, &a, "monitoreo", "alerta", Some("urgente")).await.0, 204);
    for p in [&jefe, &nav, &rosa] {
        let v = b.one(&p.t, &a).await;
        assert_eq!((v["fase"].as_str(), v["nombre"].as_str(), v["detalle"].as_str()), (Some("alerta"), Some("Persona extraviada"), Some("Dos personas")));
        let l = b.alerts(&p.t).await;
        assert_eq!(l.len(), 1);
        assert_eq!((l[0]["text"].as_str(), l[0]["level"].as_str(), l[0]["activacion"].as_str(), l[0]["mine"].as_bool(), l[0]["pos"]["lat"].as_f64()),
            (Some("Persona extraviada, Cajón inventado: fase de alerta. Presentarse en el cuartel"), Some("urgente"), Some(a.as_str()), Some(true), Some(-36.0)));
    }
    // La cronología guarda cada paso con quien lo confirmó.
    let v = b.one(&rosa.t, &a).await;
    let steps: Vec<_> = v["fases"].as_array().unwrap().iter().map(|f| (f["fase"].as_str().unwrap(), f["por"].as_str().unwrap())).collect();
    assert_eq!(steps, [("monitoreo", "L1 Laura"), ("alerta", "O1 Olga")]);
}

#[tokio::test]
async fn lo_que_se_cierra_en_monitoreo_tambien_se_avisa_al_grupo() {
    let b = Bench::new().await;
    let c1 = b.cordada().await;
    let (lider, ops, rosa) = (b.person("Laura", "lider", None).await, b.person("Olga", "operaciones", None).await, b.person("Rosa", "rescatista", Some(&c1)).await);
    let a = b.activate(&lider.t, "Sin despliegue").await;
    assert_eq!(b.step(&lider.t, &a, "monitoreo", "cerrada", Some("informacion")).await.0, 204);
    for p in [&ops, &rosa] {
        assert_eq!(b.one(&p.t, &a).await["fase"], "cerrada");
        assert_eq!(b.alerts(&p.t).await[0]["text"], "Sin despliegue, Cajón inventado: activación cerrada. Presentarse en el cuartel");
    }
    // Cerrada no se cambia la nómina ni se responde, pero se puede reabrir.
    assert_eq!(b.post(&format!("{URL}/{a}/nomina"), &lider.t, json!({"personas": [rosa.id], "va": true})).await.0, 409);
    assert_eq!(b.say(&ops.t, json!([{"activacion": a, "disponible": true, "at": 1}])).await[0]["error"], "La activación ya está cerrada");
    assert_eq!(b.step(&lider.t, &a, "cerrada", "alerta", None).await.0, 204);
    assert_eq!(b.one(&rosa.t, &a).await["fase"], "alerta");
}

#[tokio::test]
async fn dos_mandos_a_la_vez_no_se_pisan_y_repetir_el_envio_no_avisa_dos_veces() {
    let b = Bench::new().await;
    let c1 = b.cordada().await;
    let (lider, ops, rosa) = (b.person("Laura", "lider", None).await, b.person("Olga", "operaciones", None).await, b.person("Rosa", "rescatista", Some(&c1)).await);
    let a = b.activate(&lider.t, "Carrera").await;
    let url = format!("{URL}/{a}/fase");
    let first = json!({"id": id(), "base": "monitoreo", "fase": "alerta", "avisar": "urgente"});
    for _ in 0..3 {
        assert_eq!(b.post(&url, &lider.t, first.clone()).await.0, 204);
    }
    assert_eq!(b.step(&ops.t, &a, "monitoreo", "movilizacion", Some("urgente")).await.0, 409);
    assert_eq!(b.step(&ops.t, &a, "alerta", "inventada", None).await.0, 400);
    assert_eq!(b.step(&ops.t, &id(), "alerta", "movilizacion", None).await.0, 404);
    let v = b.one(&lider.t, &a).await;
    assert_eq!((v["fase"].as_str(), v["fases"].as_array().unwrap().len()), (Some("alerta"), 2));
    assert_eq!(b.alerts(&rosa.t).await.len(), 1);
    // Un cambio sin aviso no suena en ningún teléfono.
    assert_eq!(b.step(&ops.t, &a, "alerta", "monitoreo", None).await.0, 204);
    assert_eq!(b.alerts(&rosa.t).await.len(), 1);
    assert_eq!(b.one(&rosa.t, &a).await["fase"], "monitoreo", "el grupo ya la conocía");
}

#[tokio::test]
async fn cada_persona_responde_por_si_misma_y_el_mando_ve_todo() {
    let b = Bench::new().await;
    let c1 = b.cordada().await;
    let (lider, rosa, raul, jefe) = (b.person("Laura", "lider", None).await, b.person("Rosa", "rescatista", Some(&c1)).await, b.person("Raúl", "rescatista", Some(&c1)).await, b.person("Javier", "jefe", Some(&c1)).await);
    let a = b.activate(&lider.t, "Disponibilidad").await;
    b.step(&lider.t, &a, "monitoreo", "alerta", None).await;
    // Sin señal se cambió de idea: llega en desorden y vale la última.
    let (yes, no) = (json!({"activacion": a, "disponible": true, "nota": "Salgo a las 18", "at": 1000}), json!({"activacion": a, "disponible": false, "nota": "Turno", "at": 2000}));
    assert!(b.say(&rosa.t, json!([no, yes])).await.is_empty());
    assert!(b.say(&rosa.t, json!([yes])).await.is_empty());
    assert!(b.say(&raul.t, json!([yes])).await.is_empty());
    let v = b.one(&lider.t, &a).await;
    assert_eq!((of(&v, &rosa)["disponible"].as_bool(), of(&v, &rosa)["nota"].as_str()), (Some(false), Some("Turno")));
    assert_eq!((of(&v, &raul)["disponible"].as_bool(), of(&v, &raul)["nota"].as_str()), (Some(true), Some("Salgo a las 18")));
    // Nadie responde por otra persona, salvo el mando, y eso queda anotado.
    let other = json!([{"activacion": a, "persona": rosa.id, "disponible": true, "at": 3000}]);
    assert_eq!(b.say(&jefe.t, other.clone()).await.len(), 1);
    assert!(b.say(&lider.t, other).await.is_empty());
    assert_eq!(of(&b.one(&rosa.t, &a).await, &rosa)["disponible"], true);
    assert!(b.log(&rosa).await.contains(&("L1 Laura".into(), "disponibilidad".into(), "Disponible".into())));
    assert_eq!(b.say(&b.admin, json!([{"activacion": a, "disponible": true, "at": 3000}])).await.len(), 1, "la clave de administración no es una persona");
    // La nómina la ve el grupo, sin las respuestas ni los motivos ajenos.
    let nomina = format!("{URL}/{a}/nomina");
    assert_eq!(b.post(&nomina, &lider.t, json!({"personas": [raul.id, jefe.id], "va": true})).await.0, 204);
    assert_eq!(b.post(&nomina, &lider.t, json!({"personas": [raul.id, id()], "va": true})).await.0, 404);
    let seen = b.one(&rosa.t, &a).await;
    assert_eq!(seen["personas"].as_array().unwrap().len(), 3);
    assert_eq!(*of(&seen, &raul), json!({"persona": raul.id, "disponible": null, "nota": "", "respondido": 0, "va": true}));
    assert_eq!(of(&b.one(&raul.t, &a).await, &raul)["nota"], "Salgo a las 18");
    assert!(!serde_json::to_string(&seen).unwrap().contains("Salgo a las 18"));
    // Salir de la nómina no borra la respuesta, y su historial lo cuenta.
    assert_eq!(b.post(&nomina, &lider.t, json!({"personas": [raul.id], "va": false})).await.0, 204);
    let v = b.one(&lider.t, &a).await;
    assert_eq!((of(&v, &raul)["va"].as_bool(), of(&v, &raul)["disponible"].as_bool()), (Some(false), Some(true)));
    let log: Vec<_> = b.log(&raul).await.into_iter().map(|x| x.1).collect();
    assert_eq!(log, ["sale_nomina", "nomina"]);
}

#[tokio::test]
async fn al_movilizar_nace_una_sola_operacion_en_el_mapa() {
    let b = Bench::new().await;
    let c1 = b.cordada().await;
    let (lider, rosa) = (b.person("Laura", "lider", None).await, b.person("Rosa", "rescatista", Some(&c1)).await);
    let a = b.activate(&lider.t, "Cerro inventado").await;
    b.step(&lider.t, &a, "monitoreo", "alerta", None).await;
    assert!(b.one(&lider.t, &a).await["operacion"].is_null());
    for (base, fase) in [("alerta", "movilizacion"), ("movilizacion", "operaciones"), ("operaciones", "desmovilizacion"), ("desmovilizacion", "post_mision"), ("post_mision", "cerrada")] {
        assert_eq!(b.step(&lider.t, &a, base, fase, None).await.0, 204);
    }
    let op = b.one(&rosa.t, &a).await["operacion"].as_str().unwrap().to_string();
    // Quien ya sincronizaba la recibe, y puede registrar en ella.
    let point = json!({"id": id(), "op_id": op, "data": {"kind": "waypoint", "name": "Indicio", "pos": {"lat": -36.0, "lon": -71.0}, "category": "indicio", "created_at": 5}, "updated_at": 5, "updated_by": ""});
    let (s, v) = b.post("/api/sync", &rosa.t, json!({"cursor": 0, "changes": [point]})).await;
    assert_eq!((s, v["rejected"].as_array().unwrap().len()), (200, 0), "{v}");
    let ops: Vec<_> = v["changes"].as_array().unwrap().iter().filter(|e| e["data"]["kind"] == "operation").collect();
    assert_eq!((ops.len(), ops[0]["id"].as_str(), ops[0]["data"]["name"].as_str(), ops[0]["updated_by"].as_str()), (1, Some(op.as_str()), Some("Cerro inventado"), Some("L1 Laura")));
}

#[tokio::test]
async fn lo_mal_escrito_se_rechaza_y_corregir_los_datos_no_mueve_la_fase() {
    let b = Bench::new().await;
    for bad in [json!({"id": "x", "nombre": "A"}), json!({"id": id(), "nombre": "  "}), json!({"id": id(), "nombre": "A", "coordenadas": "por el estero"})] {
        assert_eq!(b.post(URL, &b.admin, bad).await.0, 400);
    }
    let a = b.activate(&b.admin, "Nombre viejo").await;
    b.step(&b.admin, &a, "monitoreo", "alerta", None).await;
    assert_eq!(b.post(URL, &b.admin, json!({"id": a, "nombre": "Nombre nuevo", "lugar": "Otro"})).await.0, 204);
    let v = b.one(&b.admin, &a).await;
    assert_eq!((v["nombre"].as_str(), v["fase"].as_str(), v["fases"].as_array().unwrap().len(), v["pos"].is_null()), (Some("Nombre nuevo"), Some("alerta"), 2, true));
    // Quien envía un aviso suelto no puede hacerlo pasar por una activación.
    assert_eq!(b.post("/api/avisos", &b.admin, json!({"id": id(), "level": "informacion", "text": "Suelto", "cordada": "*", "activacion": a})).await.0, 204);
    assert!(b.alerts(&b.admin).await.iter().all(|x| x["activacion"].is_null()));
}

#[tokio::test]
async fn una_base_publicada_conserva_sus_avisos_y_recibe_las_activaciones() {
    let dir = std::env::temp_dir().join(format!("ranav-{}", id()));
    std::fs::create_dir_all(&dir).unwrap();
    let c = rusqlite::Connection::open(dir.join("ranav.db")).unwrap();
    c.execute_batch(include_str!("base-0.10.1.sql")).unwrap();
    c.execute("INSERT INTO alerts (id, level, text, cordada, at, sender, sender_id) VALUES (?1, 'urgente', 'De antes', '*', 1, 'L1 Laura', '')", [id()]).unwrap();
    drop(c);
    let mut b = Bench { app: banco::router(&dir), dir, admin: String::new() };
    b.admin = b.enter("Oficina", banco::KEY).await;
    let a = b.activate(&b.admin, "Después de actualizar").await;
    assert_eq!(b.step(&b.admin, &a, "monitoreo", "alerta", Some("urgente")).await.0, 204);
    let l = b.alerts(&b.admin).await;
    let l: Vec<_> = l.iter().map(|x| (x["text"].as_str().unwrap(), x["activacion"].as_str())).collect();
    assert_eq!(l, [("De antes", None), ("Después de actualizar, Cajón inventado: fase de alerta. Presentarse en el cuartel", Some(a.as_str()))]);
}

#[tokio::test]
async fn llevar_las_fases_y_enviar_alertas_son_permisos_distintos() {
    let b = Bench::new().await;
    let c1 = b.cordada().await;
    let (ana, rosa) = (b.person("Ana", "navegacion", Some(&c1)).await, b.person("Rosa", "rescatista", Some(&c1)).await);
    let (s, k) = b.post("/api/gestion/cargos", &b.admin, json!({"nombre": "Oficial de guardia", "depende": "operaciones", "permisos": {"activaciones": {"read": "todo", "write": "todo"}}})).await;
    assert_eq!(s, 200, "{k}");
    b.give(&ana, &[k["id"].as_str().unwrap()]).await;
    let a = b.activate(&ana.t, "Simulacro").await;
    let (s, v) = b.step(&ana.t, &a, "monitoreo", "alerta", Some("urgente")).await;
    assert_eq!((s, v["error"].as_str()), (403, Some("Tu cargo no permite enviar alertas: elige «No avisar»")));
    assert_eq!(b.one(&ana.t, &a).await["fase"], "monitoreo", "lo rechazado no deja la fase a medias");
    assert_eq!(b.step(&ana.t, &a, "monitoreo", "alerta", None).await.0, 204);
    assert_eq!(b.one(&rosa.t, &a).await["fase"], "alerta");
    assert!(b.alerts(&rosa.t).await.is_empty());
}

#[tokio::test]
async fn abrir_en_monitoreo_avisa_a_todo_el_grupo_menos_a_quien_la_abre() {
    let b = Bench::new().await;
    let c1 = b.cordada().await;
    let (lider, plan, ops, salud, rosa) = (b.person("Laura", "lider", None).await, b.person("Pablo", "planificacion", None).await, b.person("Olga", "operaciones", None).await,
        b.person("Sara", "rescatista", Some(&c1)).await, b.person("Rosa", "rescatista", Some(&c1)).await);
    b.give(&salud, &["salud"]).await;
    let a = id();
    let open = json!({"id": a, "nombre": "Excursionista", "lugar": "Cajón inventado", "avisar": "instruccion"});
    for _ in 0..2 {
        assert_eq!(b.post(URL, &lider.t, open.clone()).await.0, 204);
    }
    for p in [&plan, &ops, &salud, &rosa] {
        let l = b.alerts(&p.t).await;
        assert_eq!(l.len(), 1, "repetir el envío no avisa dos veces");
        assert_eq!((l[0]["text"].as_str(), l[0]["mine"].as_bool(), l[0]["activacion"].as_str()), (Some("Excursionista, Cajón inventado: fase de monitoreo."), Some(true), Some(a.as_str())));
    }
    assert!(b.alerts(&lider.t).await.iter().all(|x| x["mine"] != true), "a quien la abre no le suena");
    // Sin aviso no suena, pero el grupo la ve.
    let quiet = b.activate(&lider.t, "En silencio").await;
    assert_eq!(b.alerts(&rosa.t).await.len(), 1);
    assert_eq!(b.one(&rosa.t, &quiet).await["fase"], "monitoreo");
    // Corregir los datos no vuelve a sonar.
    assert_eq!(b.post(URL, &lider.t, json!({"id": a, "nombre": "Otro nombre", "avisar": "urgente"})).await.0, 204);
    assert_eq!(b.alerts(&ops.t).await.len(), 1);
}

#[tokio::test]
async fn en_alerta_se_dice_disponible_o_enterado_y_en_las_demas_solo_enterado() {
    let b = Bench::new().await;
    let c1 = b.cordada().await;
    let (lider, rosa, raul, ines) = (b.person("Laura", "lider", None).await, b.person("Rosa", "rescatista", Some(&c1)).await, b.person("Raúl", "rescatista", Some(&c1)).await, b.person("Inés", "rescatista", Some(&c1)).await);
    let a = b.activate(&lider.t, "Respuestas").await;
    b.step(&lider.t, &a, "monitoreo", "alerta", Some("urgente")).await;
    let phase = |v: &Value, f: &str| v["fases"].as_array().unwrap().iter().rev().find(|x| x["fase"] == f).unwrap().clone();
    let alerta = phase(&b.one(&lider.t, &a).await, "alerta")["id"].as_str().unwrap().to_string();
    let say = |estado: &str, fase: &str, at: i64| json!([{"activacion": a, "estado": estado, "fase": fase, "nota": "", "at": at}]);
    assert!(b.say(&rosa.t, say("disponible", &alerta, 1000)).await.is_empty());
    assert!(b.say(&raul.t, say("enterado", &alerta, 1000)).await.is_empty());
    // Un teléfono con la 0.11 confirma por la alerta: es el mismo «Enterado».
    let rev = |v: Value| v["rev"].as_i64().unwrap();
    let before = rev(b.get("/api/gestion", &lider.t).await.1);
    assert_eq!(b.post("/api/avisos/acuse", &ines.t, json!([{"id": alerta, "seen": true, "at": 1000}])).await.0, 204);
    // El mando se entera de que cambió; repetirlo no hace ir a buscar nada.
    let after = rev(b.get("/api/gestion", &lider.t).await.1);
    assert!(after > before);
    assert_eq!(b.post("/api/avisos/acuse", &ines.t, json!([{"id": alerta, "seen": true, "at": 2000}])).await.0, 204);
    assert_eq!(rev(b.get("/api/gestion", &lider.t).await.1), after);
    let v = b.one(&lider.t, &a).await;
    assert_eq!((of(&v, &rosa)["disponible"].as_bool(), of(&v, &raul)["disponible"].is_null()), (Some(true), true));
    let mut seen: Vec<String> = serde_json::from_value(phase(&v, "alerta")["enterados"].clone()).unwrap();
    let mut want = vec![raul.id.clone(), ines.id.clone()];
    seen.sort(); want.sort();
    assert_eq!(seen, want);
    // Cada rescatista ve solo su propio «Enterado».
    assert_eq!(phase(&b.one(&raul.t, &a).await, "alerta")["enterados"], json!([raul.id]));
    assert_eq!(phase(&b.one(&rosa.t, &a).await, "alerta")["enterados"], json!([]));
    // Ya no sabe si puede: lo último que dice en alerta reemplaza lo anterior.
    b.say(&rosa.t, say("enterado", &alerta, 2000)).await;
    assert!(of(&b.one(&lider.t, &a).await, &rosa)["disponible"].is_null());
    b.say(&rosa.t, say("no_disponible", &alerta, 3000)).await;
    assert_eq!(of(&b.one(&lider.t, &a).await, &rosa)["disponible"], false);
    // En movilización, «Enterado» no toca la disponibilidad.
    b.step(&lider.t, &a, "alerta", "movilizacion", None).await;
    let mov = phase(&b.one(&lider.t, &a).await, "movilizacion")["id"].as_str().unwrap().to_string();
    b.say(&rosa.t, say("enterado", &mov, 4000)).await;
    let v = b.one(&lider.t, &a).await;
    assert_eq!((of(&v, &rosa)["disponible"].as_bool(), phase(&v, "movilizacion")["enterados"].clone()), (Some(false), json!([rosa.id])));
    // Respuesta a la alerta dada sin señal, que llega ya en movilización: vale, y no cuenta como enterado de la fase nueva.
    b.say(&raul.t, say("disponible", &alerta, 1500)).await;
    let v = b.one(&lider.t, &a).await;
    assert_eq!((of(&v, &raul)["disponible"].as_bool(), phase(&v, "movilizacion")["enterados"].clone()), (Some(true), json!([rosa.id])));
    // El mando anota por radio y también deshace, con su rastro.
    let note = |estado: &str, at: i64| json!([{"activacion": a, "persona": ines.id, "estado": estado, "fase": mov, "at": at}]);
    assert!(b.say(&lider.t, note("enterado", 5000)).await.is_empty());
    assert!(phase(&b.one(&lider.t, &a).await, "movilizacion")["enterados"].as_array().unwrap().contains(&json!(ines.id)));
    b.say(&lider.t, note("sin_respuesta", 6000)).await;
    assert_eq!(phase(&b.one(&lider.t, &a).await, "movilizacion")["enterados"], json!([rosa.id]));
    let log: Vec<_> = b.log(&ines).await.into_iter().filter(|x| x.1 == "disponibilidad").map(|x| x.2).collect();
    assert_eq!(log, ["Sin respuesta", "Enterado"]);
    // Ni una fase ajena ni una respuesta vacía.
    assert_eq!(b.say(&rosa.t, say("enterado", &id(), 7000)).await.len(), 1);
    assert_eq!(b.say(&rosa.t, json!([{"activacion": a, "at": 7000}])).await.len(), 1);
}

#[tokio::test]
async fn los_anexos_van_cifrados_y_los_ve_quien_ve_la_activacion() {
    let b = Bench::new().await;
    let c1 = b.cordada().await;
    let (lider, plan, rosa) = (b.person("Laura", "lider", None).await, b.person("Pablo", "planificacion", None).await, b.person("Rosa", "rescatista", Some(&c1)).await);
    let a = b.activate(&lider.t, "Con papeles").await;
    let url = format!("{URL}/{a}/anexos?nombre=Solicitud%20AC-14.pdf");
    let pdf = b"%PDF-1.4 texto reconocible".to_vec();
    assert_eq!(b.raw("POST", &url, &rosa.t, pdf.clone()).await.0, 403);
    assert_eq!(b.raw("POST", &url, &plan.t, pdf.clone()).await.0, 403);
    assert_eq!(b.raw("POST", &url, &lider.t, "<script>").await.0, 415);
    assert_eq!(b.raw("POST", &format!("{URL}/{}/anexos", id()), &lider.t, pdf.clone()).await.0, 404);
    let (s, r) = b.raw("POST", &url, &lider.t, pdf.clone()).await;
    assert_eq!(s, 200);
    let f = serde_json::from_slice::<Value>(&r).unwrap()["id"].as_str().unwrap().to_string();
    let get = format!("/api/gestion/anexos/{f}");
    assert_eq!(b.raw("GET", &get, "", "").await.0, 401, "fuera del grupo no se abre");
    assert_eq!(b.raw("GET", &get, &rosa.t, "").await, (200, pdf.clone()), "lo ve todo el grupo desde el monitoreo");
    assert_eq!(b.raw("GET", &get, &plan.t, "").await, (200, pdf.clone()));
    let files: Vec<_> = std::fs::read_dir(b.dir.join("documentos")).unwrap().flatten().collect();
    assert_eq!(files.len(), 1, "lo rechazado no deja archivos");
    assert!(!std::fs::read(files[0].path()).unwrap().windows(11).any(|w| w == b"reconocible"));
    b.step(&lider.t, &a, "monitoreo", "alerta", None).await;
    assert_eq!(b.raw("GET", &get, &rosa.t, "").await, (200, pdf));
    let v = b.one(&rosa.t, &a).await;
    assert_eq!((v["anexos"][0]["nombre"].as_str(), v["anexos"][0]["mime"].as_str()), (Some("Solicitud AC-14.pdf"), Some("application/pdf")));
    assert_eq!(b.post(&format!("{get}/quitar"), &rosa.t, json!({})).await.0, 403);
    assert_eq!(b.post(&format!("{get}/quitar"), &lider.t, json!({})).await.0, 204);
    assert_eq!(b.raw("GET", &get, &lider.t, "").await.0, 404);
    assert_eq!(std::fs::read_dir(b.dir.join("documentos")).unwrap().count(), 0);
}

#[tokio::test]
async fn las_actas_son_del_mando_van_cifradas_y_dos_a_la_vez_no_se_pisan() {
    let b = Bench::new().await;
    let c1 = b.cordada().await;
    let (lider, plan, rosa) = (b.person("Laura", "lider", None).await, b.person("Pablo", "planificacion", None).await, b.person("Rosa", "rescatista", Some(&c1)).await);
    let a = b.activate(&lider.t, "Con actas").await;
    b.step(&lider.t, &a, "monitoreo", "alerta", None).await;
    let url = format!("{URL}/{a}/formularios");
    let f = id();
    let form = |text: &str, at: i64| json!({"id": f, "tipo": "acta", "datos": {"acuerdos": text}, "actualizado": at});
    assert_eq!(b.get(&url, &rosa.t).await.0, 403);
    assert_eq!(b.post(&url, &rosa.t, form("x", 0)).await.0, 403);
    let (s, v) = b.post(&url, &plan.t, form("Zarpamos al amanecer", 0)).await;
    assert_eq!(s, 200, "{v}");
    let at = v["actualizado"].as_i64().unwrap();
    assert!(!std::fs::read_dir(&b.dir).unwrap().flatten().filter(|e| e.path().is_file()).any(|e| String::from_utf8_lossy(&std::fs::read(e.path()).unwrap()).contains("Zarpamos al amanecer")));
    let (s, v) = b.post(&url, &lider.t, form("Salimos a las 7", at)).await;
    assert_eq!(s, 200);
    assert!(v["actualizado"].as_i64().unwrap() > at);
    assert_eq!(b.post(&url, &plan.t, form("Lo mío", at)).await.0, 409, "editaba una versión vieja");
    let l = b.get(&url, &plan.t).await.1;
    assert_eq!((l.as_array().unwrap().len(), l[0]["datos"]["acuerdos"].as_str(), l[0]["por"].as_str()), (1, Some("Salimos a las 7"), Some("L1 Laura")));
    assert_eq!(b.post(&url, &plan.t, json!({"id": id(), "tipo": "inventado", "datos": {}})).await.0, 400);
    assert_eq!(b.post(&format!("/api/gestion/formularios/{f}/quitar"), &rosa.t, json!({})).await.0, 403);
    assert_eq!(b.post(&format!("/api/gestion/formularios/{f}/quitar"), &plan.t, json!({})).await.0, 204);
    assert!(b.get(&url, &lider.t).await.1.as_array().unwrap().is_empty());
}
