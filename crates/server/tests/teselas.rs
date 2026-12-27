//! Leyendas vectoriales: la dirección cambia cada semana y se obtiene de un TileJSON.

use axum::{body::Body, extract::{Path, State}, http::{header, Request, StatusCode}, routing::get, Router};
use http_body_util::BodyExt;
use serde_json::json;
use std::{sync::{atomic::{AtomicUsize, Ordering::SeqCst}, Arc}, time::Duration};
use tower::ServiceExt;

#[derive(Default)]
struct Source {
    edition: AtomicUsize,
    asked: AtomicUsize,
    now: AtomicUsize,
    most: AtomicUsize,
}

/// Imita a OpenFreeMap: la edición vieja desaparece al publicarse la nueva.
async fn source() -> (String, Arc<Source>) {
    let s = Arc::new(Source::default());
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", l.local_addr().unwrap());
    let b = base.clone();
    let app = Router::new()
        .route("/planet", get(move |State(s): State<Arc<Source>>| async move { json!({"tiles": [format!("{b}/{}/{{z}}/{{x}}/{{y}}", s.edition.load(SeqCst))]}).to_string() }))
        .route("/{edition}/{z}/{x}/{y}", get(|State(s): State<Arc<Source>>, Path((e, z, x, y)): Path<(usize, u8, u32, u32)>| async move {
            s.asked.fetch_add(1, SeqCst);
            s.most.fetch_max(s.now.fetch_add(1, SeqCst) + 1, SeqCst);
            tokio::time::sleep(Duration::from_millis(15)).await;
            s.now.fetch_sub(1, SeqCst);
            match (e == s.edition.load(SeqCst), x) {
                (false, _) => (StatusCode::NOT_FOUND, vec![]),
                (_, 0) => (StatusCode::OK, vec![]),                          // sin nada que dibujar
                (_, 1) => (StatusCode::OK, b"<html>mantencion".to_vec()),    // una página en vez de una tesela
                _ => (StatusCode::OK, vec![0x1A, e as u8, z, x as u8, y as u8]),
            }
        }))
        .with_state(s.clone());
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    (base, s)
}

#[tokio::test]
async fn leyendas_desde_un_tilejson() {
    let (url, src) = source().await;
    let dir = std::env::temp_dir().join(format!("ranav-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("capas.json"), json!([{"id": "leyendas", "name": "L", "kind": "vector", "url": format!("{url}/planet"), "maxzoom": 14}]).to_string()).unwrap();
    let app = ranav_server::router(ranav_server::Config { data: dir.clone(), web: dir.clone(), team_key: "clave-de-prueba-123".into(), user_agent: "t".into() }).unwrap();
    let ask = async |method: &str, uri: String, token: &str, body: String| {
        let r = Request::builder().method(method).uri(uri).header(header::AUTHORIZATION, format!("Bearer {token}")).header(header::CONTENT_TYPE, "application/json");
        let r = app.clone().oneshot(r.body(Body::from(body)).unwrap()).await.unwrap();
        let (s, t) = (r.status().as_u16(), r.headers().get(header::CONTENT_TYPE).map(|h| h.to_str().unwrap().to_string()));
        (s, t, r.into_body().collect().await.unwrap().to_bytes().to_vec())
    };
    let login = ask("POST", "/api/entrar".into(), "", json!({"name": "Ana", "key": "clave-de-prueba-123", "token": true}).to_string()).await.2;
    let token = serde_json::from_slice::<serde_json::Value>(&login).unwrap()["token"].as_str().unwrap().to_string();
    let tile = async |x: u32, y: u32| ask("GET", format!("/teselas/leyendas/8/{x}/{y}"), &token, String::new()).await;

    let mvt = Some("application/vnd.mapbox-vector-tile".to_string());
    assert_eq!(tile(5, 6).await, (200, mvt.clone(), vec![0x1A, 0, 8, 5, 6]));
    assert_eq!(tile(0, 6).await, (200, mvt.clone(), vec![]), "vacía es válida");
    assert_ne!(tile(1, 6).await.0, 200, "una página de error no se guarda como mapa");
    // Repetida: sale del disco.
    let n = src.asked.load(SeqCst);
    assert_eq!(tile(5, 6).await.2, [0x1A, 0, 8, 5, 6]);
    assert_eq!(src.asked.load(SeqCst), n);
    assert!(dir.join("teselas/leyendas/8/5/6").exists());

    // Edición nueva: la dirección anterior da 404 y el servidor busca la vigente. Lo que falló antes puso la fuente en pausa.
    let dir2 = dir.join("otra");
    std::fs::create_dir_all(&dir2).unwrap();
    std::fs::copy(dir.join("capas.json"), dir2.join("capas.json")).unwrap();
    let t = ranav_server::tiles::Tiles::new(&dir2, "t").unwrap();
    assert!(matches!(t.get("leyendas", 8, 7, 7).await.unwrap(), ranav_server::tiles::Tile::Found(b, _) if b[1] == 0));
    src.edition.store(1, SeqCst);
    assert!(matches!(t.get("leyendas", 8, 8, 8).await.unwrap(), ranav_server::tiles::Tile::Found(b, _) if b[1] == 1));

    // Con poco disco los mapas se entregan igual, pero no ocupan lo que queda.
    let dir3 = dir.join("lleno");
    std::fs::create_dir_all(&dir3).unwrap();
    std::fs::copy(dir.join("capas.json"), dir3.join("capas.json")).unwrap();
    let mut full = ranav_server::tiles::Tiles::new(&dir3, "t").unwrap();
    full.reserve = u64::MAX;
    assert!(matches!(full.get("leyendas", 8, 7, 7).await.unwrap(), ranav_server::tiles::Tile::Found(..)));
    assert!(!dir3.join("teselas").exists());

    // Todo el equipo baja una zona a la vez: la fuente permite 4 consultas simultáneas.
    src.most.store(0, SeqCst);
    let t = Arc::new(t);
    let all: Vec<_> = (0..40).map(|y| { let t = t.clone(); tokio::spawn(async move { matches!(t.get("leyendas", 8, 9, y).await, Ok(ranav_server::tiles::Tile::Found(..))) }) }).collect();
    for h in all {
        assert!(h.await.unwrap());
    }
    assert_eq!(src.most.load(SeqCst), 4);
    let _ = std::fs::remove_dir_all(&dir);
}
