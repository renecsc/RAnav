//! Inventario, bitácoras y hojas de cargo, contra el servidor real por HTTP.

mod banco;

use banco::{id, Bench, P};
use serde_json::{json, Value};

const MATERIAL: &str = "/api/gestion/material";
const ARTICULOS: &str = "/api/gestion/articulos";
const PLANILLA: &[u8] = include_bytes!("inventario-inventado.xlsx");

fn articulo(codigo: &str, categoria: &str) -> Value {
    json!({"codigo": codigo, "nombre": format!("Artículo {codigo}"), "categoria": categoria, "cantidad": 2, "peso": 1.5, "ubicacion": "CAJA"})
}
fn uso(articulo: &str, at: i64, horas: f64, incidente: bool) -> Value {
    json!({"id": id(), "articulo": articulo, "tipo": "uso", "fecha": "2026-03-01", "at": at, "motivo": "entrenamiento", "horas": horas, "incidente": incidente, "detalle": if incidente { "Roce en un filo" } else { "" }})
}
fn revision(articulo: &str, at: i64, queda: &str, proximo: &str) -> Value {
    let u = |n: u32, bueno: bool| json!({"n": n, "marca": "Inventada", "modelo": "M1", "serie": format!("S-{n}"), "bueno": bueno});
    json!({"id": id(), "articulo": articulo, "tipo": "revision", "fecha": "2026-03-02", "at": at, "motivo": "trimestral", "proximo": proximo, "queda": queda, "unidades": [u(1, true), u(2, queda == "servicio")]})
}

trait Bodega {
    async fn item(&self, codigo: &str, categoria: &str) -> String;
    async fn write(&self, t: &str, entradas: &[&Value]) -> Vec<String>;
    async fn see(&self, t: &str, articulo: &str) -> Value;
}
impl Bodega for Bench {
    async fn item(&self, codigo: &str, categoria: &str) -> String {
        let (s, v) = self.post(ARTICULOS, &self.admin, json!([articulo(codigo, categoria)])).await;
        assert_eq!(s, 200, "{v}");
        v["ids"][0].as_str().unwrap().into()
    }
    /// Envía y devuelve los motivos de rechazo.
    async fn write(&self, t: &str, entradas: &[&Value]) -> Vec<String> {
        let (s, v) = self.post(MATERIAL, t, json!({"entradas": entradas})).await;
        assert_eq!(s, 200, "{v}");
        v["rechazos"].as_array().unwrap().iter().map(|r| r["error"].as_str().unwrap().into()).collect()
    }
    /// El artículo como lo ve esta persona, o nada.
    async fn see(&self, t: &str, articulo: &str) -> Value {
        self.get(MATERIAL, t).await.1["articulos"].as_array().unwrap().iter().find(|a| a["id"] == articulo).cloned().unwrap_or(Value::Null)
    }
}

/// Un cargo creado por el grupo, con estos permisos, para una persona.
async fn encargar(b: &Bench, p: &P, permisos: Value) -> String {
    let (s, k) = b.post("/api/gestion/cargos", &b.admin, json!({"nombre": format!("Encargo {}", id()), "depende": "lider", "permisos": permisos})).await;
    assert_eq!(s, 200, "{k}");
    let k = k["id"].as_str().unwrap().to_string();
    b.give(p, &[&k]).await;
    k
}

#[tokio::test]
async fn el_inventario_las_bitacoras_y_las_hojas_son_solo_del_mando() {
    let b = Bench::new().await;
    let c1 = b.cordada().await;
    let cuerda = b.item("MAT-1", "cuerdas").await;
    let duena = b.person("Rosa", "rescatista", Some(&c1)).await;
    let hojas = format!("/api/gestion/personas/{}/hojas", duena.id);
    b.write(&b.admin, &[&uso(&cuerda, 500, 1.0, false)]).await;
    // Cargo principal, otro cargo y si es del mando.
    let mesa = [("lider", None, true), ("planificacion", None, true), ("operaciones", None, true), ("jefe", None, false), ("navegacion", None, false), ("rescatista", None, false)];
    let otros = ["logistica", "seguridad", "salud", "rescate_tecnico", "telecomunicaciones"].map(|k| ("rescatista", Some(k), false));
    for (i, (role, cargo, mando)) in mesa.into_iter().chain(otros).enumerate() {
        let p = b.person(&format!("Persona {i}"), role, (!mando).then_some(c1.as_str())).await;
        if let Some(k) = cargo {
            b.give(&p, &[k]).await;
        }
        let who = format!("{role} {cargo:?}");
        // Quien no es del mando no recibe ni un artículo: tampoco quedan en su teléfono.
        let v = b.get(MATERIAL, &p.t).await.1;
        assert_eq!((v["articulos"].as_array().unwrap().len(), v["anota"].as_array().unwrap().is_empty()), (mando as usize, !mando), "{who}: inventario a la vista");
        assert_eq!(b.get("/api/gestion/bitacora", &p.t).await.1.as_array().unwrap().is_empty(), !mando, "{who}: bitácoras a la vista");
        assert_eq!(b.get(&format!("{ARTICULOS}/{cuerda}/bitacora"), &p.t).await.1.as_array().unwrap().is_empty(), !mando, "{who}: bitácora del artículo");
        let no = if mando { 200 } else { 403 };
        let (s, made) = b.post(ARTICULOS, &p.t, json!([articulo(&format!("NUEVO-{i}"), "campamento")])).await;
        assert_eq!(s, no, "{who}: agregar artículos");
        let target = made["ids"][0].as_str().unwrap_or(&cuerda).to_string();
        assert_eq!(b.post(&format!("{ARTICULOS}/{target}/quitar"), &p.t, json!({})).await.0, if mando { 204 } else { 403 }, "{who}: eliminar");
        assert_eq!(b.post("/api/gestion/categorias", &p.t, json!({"nombre": format!("Nueva {i}")})).await.0, no, "{who}: categorías");
        assert_eq!(b.raw("POST", "/api/gestion/inventario/leer", &p.t, PLANILLA.to_vec()).await.0, no, "{who}: planilla");
        let mine = [uso(&cuerda, 1000, 1.0, false), revision(&cuerda, 1000, "servicio", "")];
        assert_eq!(b.write(&p.t, &[&mine[0], &mine[1]]).await.len(), if mando { 0 } else { 2 }, "{who}: anotar");
        assert_eq!(b.get(&hojas, &p.t).await.0, no, "{who}: ver hojas de cargo");
        assert_eq!(b.get("/api/gestion/hojas", &p.t).await.1.as_array().unwrap().is_empty(), !mando || i == 0, "{who}: lista de hojas");
        assert_eq!(b.post(&hojas, &p.t, json!({"items": [{"grupo": "Uniforme", "especie": "Polera", "tiene": true}], "base": i})).await.0, no, "{who}: entregar hojas");
    }
    // Lo anotado es solo lo del mando, y cada persona sí ve su propia hoja.
    assert_eq!(b.see(&b.admin, &cuerda).await["usos"], 4);
    assert_eq!(b.get(MATERIAL, &duena.t).await.1["hoja"]["version"], 3);
    assert_eq!(b.get(&hojas, &duena.t).await.1.as_array().unwrap().len(), 3);
}

#[tokio::test]
async fn el_estado_es_el_mismo_en_cualquier_orden_de_llegada() {
    let b = Bench::new().await;
    let juana = b.person("Juana", "operaciones", None).await;
    // Un roce a las 2, una revisión que lo deja fuera a las 3 y otra que lo devuelve a servicio a las 4.
    let orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
    for (k, order) in orders.into_iter().enumerate() {
        let a = b.item(&format!("MAT-{k}"), "cuerdas").await;
        assert_eq!(b.see(&juana.t, &a).await["estado"], "servicio");
        let all = [uso(&a, 2000, 3.0, true), revision(&a, 3000, "revision", ""), revision(&a, 4000, "servicio", "2026-06-01")];
        for i in order {
            // Cada una llega dos veces, como cuando se corta la señal antes de la respuesta.
            for _ in 0..2 {
                assert!(b.write(&juana.t, &[&all[i]]).await.is_empty());
            }
        }
        let v = b.see(&juana.t, &a).await;
        assert_eq!((&v["estado"], &v["proximo"], &v["usos"], &v["horas"], v["ultimas"].as_array().unwrap().len()), (&json!("servicio"), &json!("2026-06-01"), &json!(1), &json!(3.0), 3), "{order:?}");
        // Sin la última, vale la anterior; sin ella, el roce; sin ninguna, lo que decía el inventario.
        for (e, estado, proximo) in [(&all[2], "revision", ""), (&all[1], "revision", ""), (&all[0], "servicio", "")] {
            assert_eq!(b.post(&format!("/api/gestion/bitacora/{}/anular", e["id"].as_str().unwrap()), &juana.t, json!({"motivo": "Me equivoqué"})).await.0, 204);
            let v = b.see(&juana.t, &a).await;
            assert_eq!((&v["estado"], &v["proximo"]), (&json!(estado), &json!(proximo)));
        }
        let v = b.see(&juana.t, &a).await;
        assert_eq!((&v["usos"], &v["horas"], &v["revision"]), (&json!(0), &json!(0.0), &Value::Null), "lo anulado no suma");
        assert!(v["ultimas"].as_array().unwrap().iter().all(|e| e["anulada"] == "O1 Juana: Me equivoqué"), "pero sigue a la vista: {v}");
    }
}

#[tokio::test]
async fn lo_fijado_a_mano_manda_hasta_la_proxima_anotacion() {
    let b = Bench::new().await;
    let (plan, juana) = (b.person("Pía", "planificacion", None).await, b.person("Juana", "operaciones", None).await);
    let a = b.item("MAT-1", "cuerdas").await;
    assert!(b.write(&juana.t, &[&uso(&a, 1000, 1.0, true)]).await.is_empty());
    assert_eq!(b.see(&plan.t, &a).await["estado"], "revision");
    // Corregir el nombre no lo devuelve a servicio sin querer.
    let mut x = articulo("MAT-1", "cuerdas");
    (x["id"], x["nombre"]) = (json!(a), json!("Cuerda nueva"));
    assert_eq!(b.post(ARTICULOS, &plan.t, json!([x])).await.0, 200);
    let v = b.see(&plan.t, &a).await;
    assert_eq!((&v["estado"], &v["nombre"]), (&json!("revision"), &json!("Cuerda nueva")));
    (x["estado"], x["proximo"]) = (json!("baja"), json!("2026-12-01"));
    assert_eq!(b.post(ARTICULOS, &plan.t, json!([x])).await.0, 200);
    // Algo anotado antes, que llega después, ya no lo cambia; una revisión posterior sí.
    assert!(b.write(&juana.t, &[&revision(&a, 2000, "servicio", "2026-06-01")]).await.is_empty());
    let v = b.see(&plan.t, &a).await;
    assert_eq!((&v["estado"], &v["proximo"]), (&json!("baja"), &json!("2026-12-01")));
    let after = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64 + 1000;
    assert!(b.write(&juana.t, &[&revision(&a, after, "servicio", "2027-01-01")]).await.is_empty());
    let v = b.see(&plan.t, &a).await;
    assert_eq!((&v["estado"], &v["proximo"]), (&json!("servicio"), &json!("2027-01-01")));
    // Un teléfono con la hora adelantada un año no congela el estado.
    assert!(b.write(&juana.t, &[&uso(&a, after + 31_536_000_000, 1.0, true)]).await.is_empty());
    let at = b.see(&plan.t, &a).await["ultimas"].as_array().unwrap().iter().map(|e| e["at"].as_i64().unwrap()).max().unwrap();
    assert!(at < after + 120_000, "{at}");
}

#[tokio::test]
async fn una_anotacion_no_se_cambia_y_el_visto_bueno_lo_da_otra_persona() {
    let b = Bench::new().await;
    let c1 = b.cordada().await;
    let (lead, plan) = (b.person("Laura", "lider", None).await, b.person("Pía", "planificacion", None).await);
    // Dos personas a las que el líder dejó anotar, sin llevar el inventario.
    let (juana, otra) = (b.person("Juana", "rescatista", Some(&c1)).await, b.person("Julia", "rescatista", Some(&c1)).await);
    for p in [&juana, &otra] {
        encargar(&b, p, json!({"bitacoras": {"read": "todo", "write": "todo"}})).await;
    }
    let a = b.item("MAT-1", "cuerdas").await;
    let mut e = revision(&a, 1000, "servicio", "2026-06-01");
    assert!(b.write(&plan.t, &[&e]).await.is_empty());
    // Reenviar la misma con otro contenido, o a nombre de otra persona, no la altera.
    (e["detalle"], e["queda"]) = (json!("cambiada"), json!("baja"));
    b.write(&juana.t, &[&e]).await;
    let v = b.see(&plan.t, &a).await;
    assert_eq!((&v["estado"], &v["ultimas"][0]["detalle"], &v["ultimas"][0]["por"], v["ultimas"].as_array().unwrap().len()), (&json!("servicio"), &json!(""), &json!("P1 Pía"), 1));
    assert_eq!(v["ultimas"][0]["unidades"][1]["serie"], "S-2");
    let on = |what: &str| format!("/api/gestion/bitacora/{}/{what}", e["id"].as_str().unwrap());
    // Ni quien la hizo, ni quien no lleva el inventario, ni la clave de administración, que no dice quién es.
    for t in [&plan.t, &juana.t, &b.admin] {
        assert_eq!(b.post(&on("visto"), t, json!({})).await.0, 403);
    }
    assert_eq!(b.post(&on("visto"), &lead.t, json!({})).await.0, 204);
    assert_eq!(b.see(&plan.t, &a).await["ultimas"][0]["visto"], "L1 Laura");
    // La anula quien la hizo o quien lleva el inventario, siempre con motivo.
    assert_eq!(b.post(&on("anular"), &otra.t, json!({"motivo": "x"})).await.0, 403);
    assert_eq!(b.post(&on("anular"), &plan.t, json!({"motivo": "  "})).await.0, 400);
    let suya = uso(&a, 2000, 4.0, false);
    b.write(&juana.t, &[&suya]).await;
    assert_eq!(b.post(&format!("/api/gestion/bitacora/{}/anular", suya["id"].as_str().unwrap()), &juana.t, json!({"motivo": "Eran 2 horas"})).await.0, 204);
    assert_eq!(b.post(&format!("/api/gestion/bitacora/{}/visto", suya["id"].as_str().unwrap()), &lead.t, json!({})).await.0, 409);

    // Lo que no tiene sentido se rechaza con su motivo y no guarda nada.
    let bad = |k: &str, v: Value, tipo: &str| { let mut x = if tipo == "uso" { uso(&a, 3000, 1.0, false) } else { revision(&a, 3000, "servicio", "") }; x[k] = v; x };
    for (x, e) in [
        (bad("articulo", json!("nada"), "uso"), "inventario"), (bad("id", json!("1"), "uso"), "Identificador"), (bad("fecha", json!("2026-02-30"), "uso"), "fecha"), (bad("fecha", json!(""), "uso"), "fecha"),
        (bad("horas", json!(-1), "uso"), "horas"), (bad("motivo", json!("paseo"), "uso"), "motivo"), (bad("incidente", json!(true), "uso"), "Describe"),
        (bad("unidades", json!([]), "revision"), "unidades"), (bad("queda", json!("perdido"), "revision"), "resultado"), (bad("proximo", json!("mañana"), "revision"), "fecha"),
    ] {
        let r = b.write(&juana.t, &[&x]).await;
        assert!(r.len() == 1 && r[0].contains(e), "{x} {r:?}");
    }
    assert_eq!(b.get(&format!("{ARTICULOS}/{a}/bitacora"), &plan.t).await.1.as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn la_categoria_decide_quien_la_lleva() {
    let b = Bench::new().await;
    let c1 = b.cordada().await;
    let (lead, rosa) = (b.person("Laura", "lider", None).await, b.person("Rosa", "navegacion", Some(&c1)).await);
    let (gps, cuerda) = (b.item("NAV-1", "navegacion").await, b.item("MAT-1", "cuerdas").await);
    b.write(&lead.t, &[&uso(&gps, 500, 1.0, false), &uso(&cuerda, 500, 1.0, false)]).await;
    assert_eq!(b.see(&rosa.t, &gps).await, Value::Null);
    assert_eq!(b.write(&rosa.t, &[&uso(&gps, 1000, 1.0, false)]).await.len(), 1);
    let (s, _) = b.post("/api/gestion/categorias", &lead.t, json!({"id": "navegacion", "nombre": "Equipo de navegación", "encargado": "navegacion"})).await;
    assert_eq!(s, 200);
    assert!(b.write(&rosa.t, &[&uso(&gps, 1000, 1.0, false)]).await.is_empty());
    assert_eq!(b.write(&rosa.t, &[&uso(&cuerda, 1000, 1.0, false)]).await.len(), 1);
    // Ve solo lo de su categoría, también en la bitácora general y en la de un artículo ajeno.
    let v = b.get(MATERIAL, &rosa.t).await.1;
    assert_eq!((v["articulos"].as_array().unwrap().len(), &v["anota"]), (1, &json!(["navegacion"])));
    assert_eq!(b.get("/api/gestion/bitacora", &rosa.t).await.1.as_array().unwrap().len(), 2);
    assert_eq!(b.get(&format!("{ARTICULOS}/{cuerda}/bitacora"), &rosa.t).await.1, json!([]));
    for (t, v, s) in [
        (&rosa.t, json!({"nombre": "Mía"}), 403), (&lead.t, json!({"nombre": "MATERIAL DE  CUERDAS"}), 400), (&lead.t, json!({"nombre": " "}), 400), (&lead.t, json!({"nombre": "X", "encargado": "nadie"}), 400),
        (&lead.t, json!({"id": "no-esta", "nombre": "X"}), 404), (&lead.t, json!({"nombre": "Drones"}), 200),
    ] {
        assert_eq!(b.post("/api/gestion/categorias", t, v.clone()).await.0, s, "{v}");
    }
}

#[tokio::test]
async fn los_codigos_no_se_repiten_y_un_lote_entra_entero_o_no_entra() {
    let b = Bench::new().await;
    let lead = b.person("Laura", "lider", None).await;
    let a = b.item("RA-MAT-01", "cuerdas").await;
    let count = async || b.get(MATERIAL, &lead.t).await.1["articulos"].as_array().unwrap().len();
    // El mismo código escrito de otra forma es el mismo artículo.
    let (_, v) = b.post(ARTICULOS, &lead.t, json!([articulo(" ra-mat 01", "cuerdas")])).await;
    assert_eq!((v["ids"][0].as_str(), count().await), (Some(a.as_str()), 1));
    let other = b.item("RA-MAT-02", "cuerdas").await;
    let mut x = articulo("ra-mat-01", "cuerdas");
    x["id"] = json!(other);
    let (s, v) = b.post(ARTICULOS, &lead.t, json!([x])).await;
    assert!(s == 400 && v["error"].as_str().unwrap().contains("ya lo tiene otro"), "{v}");
    let mut bad = articulo("RA-MAT-04", "cuerdas");
    bad["cantidad"] = json!(-1);
    let (s, v) = b.post(ARTICULOS, &lead.t, json!([articulo("RA-MAT-03", "cuerdas"), bad])).await;
    assert_eq!((s, v["error"].as_str(), count().await), (400, Some("RA-MAT-04: La cantidad no es válida"), 2));
    for (k, v) in [("codigo", json!("--")), ("nombre", json!(" ")), ("categoria", json!("nada")), ("peso", json!(-1)), ("estado", json!("roto")), ("proximo", json!("2026-13-01"))] {
        let mut x = articulo("RA-MAT-05", "cuerdas");
        x[k] = v;
        assert_eq!(b.post(ARTICULOS, &lead.t, json!([x])).await.0, 400, "{k}");
    }
    // Solo se elimina lo que nunca se usó.
    b.write(&lead.t, &[&uso(&a, 1000, 1.0, false)]).await;
    assert_eq!(b.post(&format!("{ARTICULOS}/{a}/quitar"), &lead.t, json!({})).await.0, 409);
    assert_eq!(b.post(&format!("{ARTICULOS}/{other}/quitar"), &lead.t, json!({})).await.0, 204);
    assert_eq!(count().await, 1);
}

#[tokio::test]
async fn la_planilla_del_grupo_se_lee_completa_y_avisa_lo_que_no_entiende() {
    let b = Bench::new().await;
    let lead = b.person("Laura", "lider", None).await;
    let (s, v) = b.raw("POST", "/api/gestion/inventario/leer", &lead.t, PLANILLA.to_vec()).await;
    let v: Value = serde_json::from_slice(&v).unwrap();
    assert_eq!((s, &v["hoja"]), (200, &json!("A-AC-5 INVENTADA")), "{v}");
    let row = |f: &Value| ["seccion", "codigo", "nombre", "accesorios", "cantidad", "peso", "ubicacion"].map(|k| f[k].clone());
    let got: Vec<_> = v["filas"].as_array().unwrap().iter().map(row).collect();
    let cuerdas = "MATERIAL DE CUERDAS";
    assert_eq!(got, [
        [json!(cuerdas), json!("XX-MAT-01"), json!("Arnés inventado"), json!(""), json!(3), json!(1.0), json!("CAJA")],
        [json!(cuerdas), json!("XX-MAT-02"), json!("Cuerda estática inventada 11 mm"), json!("Bolsa"), json!(2), json!(4.5), json!("XX-BOL-01")],
        [json!(cuerdas), json!("XX-MAT-03"), json!("Mosquetón inventado"), json!(""), json!(12), json!(0.08), json!("XX-BOL-01")],
        [json!(cuerdas), json!("XX-MAT-06"), json!("Cinta inventada después de una fila vacía"), json!(""), json!(5), json!(0.1), json!("XX-BOL-01")],
        [json!("EQUIPO DE NAVEGACIONES"), json!("XX-NAV-01"), json!("Brújula inventada"), json!("Cordón"), json!(4), json!(0.05), json!("ESTANTE 1")],
        [json!("EQUIPAMIENTO MEDICO"), json!("XX-MED-01"), json!("Gasas inventadas"), json!(""), Value::Null, json!(0.1), json!("XX-CAJ-01")],
        [json!("DRONES INVENTADOS"), json!("XX-DRO-01"), json!("Dron inventado"), json!("3 baterías"), json!(1), json!(1.2), json!("")],
        [json!("BOLSOS CONTENEDORES, MOCHILAS Y OTROS"), json!("XX-BOL-01"), json!("Bolso inventado"), json!(""), json!(1), json!(2.0), json!("BODEGA")],
    ]);
    assert_eq!(v["avisos"], json!([
        "Fila 12: xx-mat-02 ya aparece en la fila 10 y no se importará.",
        "Fila 13: «Polea sin número» no tiene número de inventario y no se importará.",
        "Fila 17: XX-MAT-07 está después de una fila vacía y sin número de ítem: no se importará.",
        "Fila 25: XX-MED-01 quedará sin cantidad, porque dice «X».",
        "Fila 26: «XX-MED-02» no tiene descripción y no se importará.",
    ]));
    // Cada sección propone la categoría que le corresponde; la que no existe, ninguna.
    let cats: Vec<_> = v["secciones"].as_array().unwrap().iter().map(|s| s["categoria"].as_str()).collect();
    assert_eq!(cats, [Some("cuerdas"), Some("navegacion"), Some("medico"), None, Some("bolsos")]);
    // Leer no guarda nada.
    assert_eq!(b.get(MATERIAL, &lead.t).await.1["articulos"], json!([]));

    // Importarla dos veces no duplica, y lo anotado en la bitácora se conserva.
    let list: Vec<Value> = v["filas"].as_array().unwrap().iter().map(|f| { let mut x = f.clone(); x["categoria"] = json!("bolsos"); x }).collect();
    let (s, first) = b.post(ARTICULOS, &lead.t, json!(list)).await;
    assert_eq!((s, first["ids"].as_array().unwrap().len()), (200, 8));
    let arnes = first["ids"][0].as_str().unwrap();
    b.write(&lead.t, &[&uso(arnes, 1000, 2.0, true)]).await;
    let (_, again) = b.post(ARTICULOS, &lead.t, json!(list)).await;
    assert_eq!(first, again);
    assert_eq!(b.see(&lead.t, arnes).await["estado"], "revision");
    for junk in [b"no es una planilla".to_vec(), b"PK\x03\x04roto".to_vec(), vec![]] {
        assert_eq!(b.raw("POST", "/api/gestion/inventario/leer", &lead.t, junk).await.0, 422);
    }
}

#[tokio::test]
async fn la_hoja_de_cargo_la_confirma_solo_su_duena_y_guarda_la_historia() {
    let b = Bench::new().await;
    let c1 = b.cordada().await;
    let (plan, jefa) = (b.person("Pía", "planificacion", None).await, b.person("Juana", "jefe", Some(&c1)).await);
    let (rosa, raul) = (b.person("Rosa", "rescatista", Some(&c1)).await, b.person("Raúl", "rescatista", Some(&c1)).await);
    let url = |p: &P| format!("/api/gestion/personas/{}/hojas", p.id);
    let items = |casco: bool| json!([{"grupo": "Uniforme", "especie": "Polera", "tiene": true, "talla": "M"}, {"grupo": "Equipamiento", "especie": "Casco", "tiene": casco, "codigo": "RA-CAS-9"}, {"grupo": "", "especie": " ", "tiene": true}]);
    let (s, v) = b.post(&url(&rosa), &plan.t, json!({"items": items(true), "base": 0})).await;
    assert_eq!(s, 200);
    let h1 = v["id"].as_str().unwrap().to_string();
    let mine = async |p: &P| b.get(MATERIAL, &p.t).await.1["hoja"].clone();
    let v = mine(&rosa).await;
    assert_eq!((&v["id"], &v["recibida"], &v["por"], v["items"].as_array().unwrap().len()), (&json!(h1), &Value::Null, &json!("P1 Pía"), 2));
    // Nadie fuera del mando la ve, ni la confirma por ella.
    assert_eq!(mine(&raul).await, Value::Null);
    for p in [&raul, &jefa] {
        assert_eq!(b.get(&url(&rosa), &p.t).await.0, 403);
        assert_eq!(b.post(&url(&rosa), &p.t, json!({"items": items(true), "base": 1})).await.0, 403);
    }
    let got = async |p: &P, h: &str, at: i64| b.post(MATERIAL, &p.t, json!({"recibidas": [{"hoja": h, "at": at}]})).await.1["rechazos"].as_array().unwrap().len();
    assert_eq!((got(&raul, &h1, 1000).await, got(&plan, &h1, 1000).await), (1, 1));
    // Confirmarla dos veces deja la primera hora.
    assert_eq!((got(&rosa, &h1, 1000).await, got(&rosa, &h1, 2000).await), (0, 0));
    assert_eq!(mine(&rosa).await["recibida"], 1000);
    // Devuelve el casco: hoja nueva, otra vez por confirmar. Quien miraba la anterior no la pisa.
    let (s, v) = b.post(&url(&rosa), &plan.t, json!({"items": items(false), "base": 1, "nota": "Devuelve casco"})).await;
    assert_eq!(s, 200);
    assert_eq!(b.post(&url(&rosa), &plan.t, json!({"items": items(true), "base": 1})).await.0, 409);
    assert_eq!(got(&rosa, &h1, 3000).await, 1, "confirmar la vieja no confirma la nueva");
    assert_eq!(got(&rosa, v["id"].as_str().unwrap(), 3000).await, 0);
    let all = b.get(&url(&rosa), &rosa.t).await.1;
    let story: Vec<_> = all.as_array().unwrap().iter().map(|h| (h["version"].as_i64().unwrap(), h["items"][1]["tiene"].as_bool().unwrap(), h["recibida"].as_i64().unwrap())).collect();
    assert_eq!(story, [(2, false, 3000), (1, true, 1000)]);
    assert_eq!(b.get("/api/gestion/hojas", &plan.t).await.1.as_array().unwrap().len(), 1);
    assert_eq!(b.get("/api/gestion/hojas", &raul.t).await.1, json!([]));
    assert_eq!(b.post(&url(&rosa), &plan.t, json!({"items": [], "base": 2})).await.0, 400);
    assert!(b.log(&rosa).await.iter().any(|l| l.0 == "P1 Pía" && l.1 == "hoja_cargo" && l.2 == "1 especies a cargo"));
}

#[tokio::test]
async fn el_puesto_de_comando_cambia_de_nombre_sin_pisar_lo_que_el_grupo_escribio() {
    for (before, after) in [("Equipamiento de puesto de mando", "Equipamiento de Puesto de Comando"), ("Cosas del puesto", "Cosas del puesto")] {
        let dir = std::env::temp_dir().join(format!("ranav-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        drop(banco::router(&dir));
        let name = |c: &rusqlite::Connection| c.query_row("SELECT nombre FROM categorias WHERE id = 'puesto'", [], |r| r.get::<_, String>(0)).unwrap();
        let c = rusqlite::Connection::open(dir.join("ranav.db")).unwrap();
        assert_eq!(name(&c), "Equipamiento de Puesto de Comando", "una base nueva ya lo trae");
        c.execute("UPDATE categorias SET nombre = ?1 WHERE id = 'puesto'", [before]).unwrap();
        drop(banco::router(&dir));
        assert_eq!(name(&c), after);
    }
}
