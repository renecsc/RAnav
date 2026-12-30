//! Firmas y revisión del archivo de operación.

use ranav_core::paquete::{check, sign, verify};
use serde_json::json;

const ID: &str = "7b1f8f0e-2f4d-4a53-9f0e-0d5a3c1b2a01";
const OP: &str = "7b1f8f0e-2f4d-4a53-9f0e-0d5a3c1b2a02";

/// Vectores publicados en el RFC 4231 (casos 2 y 6).
#[test]
fn la_firma_es_hmac_sha256() {
    assert_eq!(sign("Jefe", "what do ya want for nothing?"), "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
    let s = sign("llave", "texto");
    assert!(verify("llave", "texto", &s) && verify("llave", "texto", &s.to_uppercase()));
    assert!(!verify("otra", "texto", &s) && !verify("llave", "texto.", &s));
    for bad in ["", "zz", &s[..62], &format!("{s}00"), &"ñ".repeat(32)] {
        assert!(!verify("llave", "texto", bad), "{bad}");
    }
}

#[test]
fn un_archivo_ajeno_no_trae_fichas_invalidas() {
    let wp = json!({"kind": "waypoint", "name": "Huella", "pos": {"lat": -36.0, "lon": -71.2}, "created_at": 1, "campo_nuevo": 7});
    let good = json!({"id": ID, "op_id": OP, "updated_at": 5, "updated_by": "C1-R1\u{0} Rosa", "cordada": "*", "data": wp, "extra": 1});
    let with = |k: &str, v: serde_json::Value| { let mut e = good.clone(); e[k] = v; e };
    let r = check(vec![
        good.clone(),
        with("id", "../../etc/passwd".into()),
        with("cordada", "<b>".into()),
        with("updated_at", (-1).into()),
        with("data", json!({"kind": "waypoint", "name": "x", "pos": {"lat": 95.0, "lon": 0}, "created_at": 1})),
        with("data", json!({"kind": "de_una_version_futura"})),
        with("data", json!({"kind": "operation", "name": "Id distinto de op_id", "created_at": 1})),
        json!(3),
        json!(null),
    ]);
    assert_eq!((r.entities.len(), r.invalid), (1, 8));
    assert_eq!(r.entities[0], json!({"id": ID, "op_id": OP, "updated_at": 5, "updated_by": "C1-R1 Rosa", "deleted": false, "rev": 0, "cordada": "*", "data": wp}));

    // La ficha sale del sobre; lo que alguien escriba afuera no la cambia.
    let text = good.to_string();
    let sealed = json!({"id": ID, "updated_by": "Rosa", "data": {"kind": "photo"}, "deleted": true, "sobre": {"de": "x", "texto": text, "firma": "y"}});
    let e = &check(vec![sealed]).entities[0];
    assert_eq!((&e["data"], &e["deleted"], &e["sobre"]["texto"]), (&wp, &json!(false), &json!(text)));
    let other = json!({"id": OP, "sobre": {"de": "x", "texto": text, "firma": "y"}});
    assert_eq!(check(vec![other]).invalid, 1, "el sobre es de otra ficha");
}
