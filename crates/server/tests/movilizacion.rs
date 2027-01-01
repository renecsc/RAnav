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
async fn solo_el_mando_activa_y_el_grupo_entra_en_la_fase_de_alerta() {
    let b = Bench::new().await;
    let c1 = b.cordada().await;
    let (lider, plan, ops) = (b.person("Laura", "lider", None).await, b.person("Pablo", "planificacion", None).await, b.person("Olga", "operaciones", None).await);
    let (jefe, nav, rosa) = (b.person("Javier", "jefe", Some(&c1)).await, b.person("Nora", "navegacion", Some(&c1)).await, b.person("Rosa", "rescatista", Some(&c1)).await);
    for p in [&jefe, &nav, &rosa] {
        assert_eq!(b.post(URL, &p.t, json!({"id": id(), "nombre": "Falsa"})).await.0, 403);
    }
    let a = b.activate(&lider.t, "Persona extraviada").await;
    // En monitoreo la ve el mando, y a nadie más le suena.
    assert_eq!(b.step(&lider.t, &a, "monitoreo", "monitoreo", None).await.0, 400);
    for p in [&lider, &plan, &ops] {
        assert_eq!(b.one(&p.t, &a).await["fase"], "monitoreo");
    }
    for p in [&jefe, &nav, &rosa] {
        assert!(b.list(&p.t).await.is_empty());
        assert_eq!(b.step(&p.t, &a, "monitoreo", "alerta", None).await.0, 403);
        assert_eq!(b.post(&format!("{URL}/{a}/nomina"), &p.t, json!({"personas": [p.id], "va": true})).await.0, 403);
        assert_eq!(b.say(&p.t, json!([{"activacion": a, "disponible": true, "at": 1}])).await.len(), 1, "no responde a lo que no ve");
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
async fn lo_que_se_cierra_en_monitoreo_nunca_llega_al_grupo() {
    let b = Bench::new().await;
    let c1 = b.cordada().await;
    let (lider, ops, rosa) = (b.person("Laura", "lider", None).await, b.person("Olga", "operaciones", None).await, b.person("Rosa", "rescatista", Some(&c1)).await);
    let a = b.activate(&lider.t, "Sin despliegue").await;
    assert_eq!(b.step(&lider.t, &a, "monitoreo", "cerrada", Some("informacion")).await.0, 204);
    assert!(b.list(&rosa.t).await.is_empty());
    assert!(b.alerts(&rosa.t).await.is_empty());
    assert_eq!(b.alerts(&ops.t).await[0]["text"], "Sin despliegue, Cajón inventado: activación cerrada. Presentarse en el cuartel");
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
