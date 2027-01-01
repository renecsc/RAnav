//! El servidor real con una carpeta temporal, y personas con su sesión abierta.
#![allow(dead_code)]

use axum::{body::Body, http::{header, Request}, Router};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tower::ServiceExt;

pub const KEY: &str = "clave-de-prueba-123";

pub struct Bench {
    pub dir: PathBuf,
    pub app: Router,
    pub admin: String,
}
impl Drop for Bench {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

pub fn router(dir: &Path) -> Router {
    ranav_server::router(ranav_server::Config { data: dir.into(), web: dir.join("web"), team_key: KEY.into(), user_agent: "t".into() }).unwrap()
}

/// Persona con su sesión abierta.
pub struct P {
    pub t: String,
    pub id: String,
}

impl Bench {
    pub async fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("ranav-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut b = Self { app: router(&dir), dir, admin: String::new() };
        b.admin = b.enter("Oficina", KEY).await;
        b
    }
    pub async fn raw(&self, method: &str, uri: &str, token: &str, body: impl Into<Body>) -> (u16, Vec<u8>) {
        let r = Request::builder().method(method).uri(uri).header(header::AUTHORIZATION, format!("Bearer {token}")).header(header::CONTENT_TYPE, "application/json");
        let r = self.app.clone().oneshot(r.body(body.into()).unwrap()).await.unwrap();
        let s = r.status().as_u16();
        (s, r.into_body().collect().await.unwrap().to_bytes().to_vec())
    }
    pub async fn post(&self, uri: &str, t: &str, body: Value) -> (u16, Value) {
        let (s, b) = self.raw("POST", uri, t, body.to_string()).await;
        (s, serde_json::from_slice(&b).unwrap_or(Value::Null))
    }
    pub async fn get(&self, uri: &str, t: &str) -> (u16, Value) {
        let (s, b) = self.raw("GET", uri, t, "").await;
        (s, serde_json::from_slice(&b).unwrap_or(Value::Null))
    }
    pub async fn enter(&self, who: &str, key: &str) -> String {
        let (s, v) = self.post("/api/entrar", "", json!({"name": who, "key": key, "token": true})).await;
        assert_eq!(s, 200, "{v}");
        v["token"].as_str().unwrap().into()
    }
    pub async fn cordada(&self) -> String {
        self.post("/api/equipo/cordadas", &self.admin, json!({})).await.1["id"].as_str().unwrap().into()
    }
    pub async fn person(&self, name: &str, role: &str, cordada: Option<&str>) -> P {
        let (s, v) = self.post("/api/equipo/personas", &self.admin, json!({"name": name, "role": role, "cordada": cordada})).await;
        assert_eq!(s, 200, "{v}");
        P { t: self.enter(v["person"]["code"].as_str().unwrap(), v["key"].as_str().unwrap()).await, id: v["person"]["id"].as_str().unwrap().into() }
    }
    pub async fn me(&self, t: &str) -> Value {
        self.get("/api/yo", t).await.1
    }
    pub async fn give(&self, p: &P, cargos: &[&str]) {
        let l: Vec<_> = cargos.iter().map(|c| json!({"cargo": c})).collect();
        assert_eq!(self.post(&format!("/api/gestion/personas/{}/cargos", p.id), &self.admin, json!(l)).await.0, 204);
    }
    pub async fn attend(&self, t: &str, body: Value) -> Value {
        let (s, v) = self.post("/api/gestion/asistencia", t, body).await;
        assert_eq!(s, 200, "{v}");
        v
    }
    pub async fn log(&self, p: &P) -> Vec<(String, String, String)> {
        let v = self.get(&format!("/api/gestion/personas/{}/historial", p.id), &self.admin).await.1;
        v.as_array().unwrap().iter().map(|x| (x["quien"].as_str().unwrap().into(), x["que"].as_str().unwrap().into(), x["detalle"].as_str().unwrap().into())).collect()
    }
}

pub fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}
