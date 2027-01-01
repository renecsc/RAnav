//! RAnav en su propia ventana, para el computador del Puesto de Comando (Arch Linux o Windows).
//!
//! La interfaz la entrega el servidor de este mismo equipo, así que funciona sin internet. Aquí está lo
//! que un navegador no hace: abrir los archivos `.ranav`, guardar en Descargas y encender el servidor.
//! Lo propio de cada sistema está en linux.rs y windows.rs.
#![cfg_attr(windows, windows_subsystem = "windows")]

use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    net::TcpStream,
    path::{Path, PathBuf},
    thread,
    time::Duration,
};
use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy},
    window::{UserAttentionType, WindowBuilder},
};
use wry::{NewWindowResponse, WebContext, WebViewBuilder};

#[cfg_attr(windows, path = "windows.rs")]
#[cfg_attr(not(windows), path = "linux.rs")]
mod sistema;
use sistema::{as_root, data_dir, downloads, external_dir, hand_over, listen, open_url};

enum Msg {
    /// Lo que pide la interfaz.
    Asks(String),
    Open(Vec<PathBuf>),
    ServerUp,
    /// Evento para la interfaz.
    Tell(&'static str, Value),
    Saved(Option<PathBuf>, bool),
}
type Bus = EventLoopProxy<Msg>;

/// Con `--gestion` abre la gestión del grupo en vez del mapa. Son dos ventanas independientes y pueden estar abiertas a la vez.
fn gestion() -> bool {
    std::env::args_os().nth(1).is_some_and(|a| a == "--gestion")
}
/// Cómo se llama esta ventana en los archivos del sistema.
fn id() -> &'static str {
    if gestion() { "ranav-gestion" } else { "ranav" }
}

fn base() -> String {
    std::env::var("RANAV_URL").unwrap_or_else(|_| "http://127.0.0.1:8080".into())
}

/// La dirección es de este servidor y no de otra que solo empieza igual.
fn own(url: &str, base: &str) -> bool {
    url.strip_prefix(base).is_some_and(|r| r.is_empty() || r.starts_with(['/', '#', '?']))
}

fn healthy(url: &str) -> bool {
    let host = url.trim_start_matches("http://");
    let ask = || -> std::io::Result<bool> {
        let mut s = TcpStream::connect(host)?;
        s.set_read_timeout(Some(Duration::from_secs(3)))?;
        write!(s, "GET /api/salud HTTP/1.0\r\nHost: {host}\r\n\r\n")?;
        let mut t = String::new();
        s.take(4096).read_to_string(&mut t)?;
        Ok(t.contains("\"ok\":true"))
    };
    ask().unwrap_or(false)
}

/// Nombre libre en la carpeta: nunca pisa un archivo anterior.
fn free(dir: &Path, name: &str) -> PathBuf {
    let name = name.replace(['/', '\\', ':', '*', '?', '"', '<', '>', '|', '\0'], "-");
    let (stem, ext) = name.rsplit_once('.').map_or((name.as_str(), String::new()), |(a, b)| (a, format!(".{b}")));
    (1..).map(|n| dir.join(if n == 1 { name.clone() } else { format!("{stem} ({n}){ext}") })).find(|p| !p.exists()).unwrap_or_else(|| dir.join(&name))
}

fn external(url: &str) {
    if url.starts_with("https://") {
        open_url(url);
    }
}

fn main() -> std::process::ExitCode {
    match run() {
        Ok(()) => 0.into(),
        Err(e) => {
            sistema::fail(&format!("RAnav no pudo abrir su ventana: {e:#}"));
            1.into()
        }
    }
}

fn run() -> anyhow::Result<()> {
    sistema::prepare();
    let files: Vec<PathBuf> = std::env::args_os().skip(1).map(PathBuf::from).filter(|p| p.exists()).filter_map(|p| std::path::absolute(p).ok()).collect();
    if hand_over(&files) {
        return Ok(());
    }
    let el = EventLoopBuilder::<Msg>::with_user_event().build();
    let bus = el.create_proxy();
    listen(bus.clone());

    let url = base();
    let page = if gestion() { format!("{url}/gestion.html") } else { url.clone() };
    let window = WindowBuilder::new().with_title(if gestion() { "Gestión del grupo" } else { "RAnav" }).with_inner_size(LogicalSize::new(1280.0, 800.0)).with_min_inner_size(LogicalSize::new(400.0, 500.0)).build(&el)?;
    let mut ctx = WebContext::new(Some(data_dir()));
    ctx.set_allows_automation(std::env::var_os("RANAV_AUTOMATIZAR").is_some());
    let (b1, b2, b3, home, home2) = (bus.clone(), bus.clone(), bus.clone(), url.clone(), url.clone());
    let view = WebViewBuilder::new_with_web_context(&mut ctx)
        .with_initialization_script(format!("window.ranavEscritorio = '{}';", std::env::consts::OS))
        .with_ipc_handler(move |r| {
            let from = r.uri().to_string();
            // Solo la interfaz de este servidor y la página de inicio pueden pedir algo.
            if own(&from, &home) || from.starts_with("about:") {
                let _ = b1.send_event(Msg::Asks(r.body().clone()));
            }
        })
        .with_navigation_handler(move |to| {
            // WebView2 presenta la página de inicio como «data:». Una página no puede navegar sola a una dirección así.
            let own = own(&to, &home2) || to.starts_with("about:") || to.starts_with("blob:") || (cfg!(windows) && to.starts_with("data:"));
            if !own {
                external(&to);
            }
            own
        })
        .with_new_window_req_handler(|to, _| {
            external(&to);
            NewWindowResponse::Deny
        })
        .with_download_started_handler(move |_, path| {
            let name = path.file_name().map_or_else(|| "ranav".into(), |n| n.to_string_lossy().into_owned());
            *path = free(&downloads(), &name);
            true
        })
        .with_download_completed_handler(move |_, path, ok| {
            let _ = b2.send_event(Msg::Saved(path, ok));
        });
    let up = healthy(&url);
    let view = sistema::attach(if up { view.with_url(&page) } else { view.with_html(include_str!("inicio.html")) }, &window)?;
    if !up {
        // También sirve si alguien lo enciende desde una terminal.
        let (u, b) = (url.clone(), bus.clone());
        thread::spawn(move || {
            while !healthy(&u) {
                thread::sleep(Duration::from_secs(1));
            }
            let _ = b.send_event(Msg::ServerUp);
        });
    }

    let mut waiting = files;
    let mut ready = false;
    el.run(move |e, _, flow| {
        *flow = ControlFlow::Wait;
        let tell = |name: &str, detail: Value| {
            let _ = view.evaluate_script(&format!("dispatchEvent(new CustomEvent({},{{detail:{detail}}}))", json!(name)));
        };
        match e {
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => *flow = ControlFlow::Exit,
            Event::UserEvent(m) => match m {
                Msg::ServerUp => {
                    ready = false;
                    let _ = view.load_url(&page);
                }
                Msg::Tell(name, detail) => tell(name, detail),
                Msg::Saved(path, ok) => tell("ranav-guardado", json!({ "ruta": path, "ok": ok })),
                Msg::Open(list) => {
                    window.set_minimized(false);
                    window.set_focus();
                    waiting.extend(list);
                }
                Msg::Asks(what) => match what.as_str() {
                    "listo" => ready = true,
                    "encender" => {
                        let b = b3.clone();
                        thread::spawn(move || if as_root("iniciar").is_none() { let _ = b.send_event(Msg::Tell("ranav-falla", Value::Null)); });
                    }
                    "clave" => {
                        let b = b3.clone();
                        thread::spawn(move || {
                            let key = as_root("clave").and_then(|t| t.lines().map(str::trim).rfind(|l| !l.is_empty()).map(str::to_string));
                            let _ = b.send_event(Msg::Tell("ranav-clave", json!(key)));
                        });
                    }
                    "descargas" => external_dir(&downloads()),
                    m => if let Some(v) = m.strip_prefix("aviso:").and_then(|j| serde_json::from_str::<Value>(j).ok()) {
                        window.request_user_attention(Some(if v["urgent"] == true { UserAttentionType::Critical } else { UserAttentionType::Informational }));
                        sistema::notify(v["title"].as_str().unwrap_or("RAnav"), v["body"].as_str().unwrap_or_default(), v["urgent"] == true);
                    }
                },
            },
            _ => {}
        }
        if ready {
            for f in waiting.drain(..) {
                give(&f, |js| { let _ = view.evaluate_script(js); });
            }
        }
    });
}

/// Entrega un archivo a la interfaz por trozos: `ranavRecibe(nombre, base64 | null)`, con null al terminar.
fn give(f: &Path, run: impl Fn(&str)) {
    let name = json!(f.file_name().map(|n| n.to_string_lossy()).unwrap_or_default());
    let send = || -> std::io::Result<()> {
        let mut r = std::fs::File::open(f)?;
        loop {
            let mut part = vec![];
            if (&mut r).take(3 << 20).read_to_end(&mut part)? == 0 {
                return Ok(());
            }
            run(&format!("ranavRecibe({name},'{}')", STANDARD.encode(&part)));
        }
    };
    match send() {
        Ok(()) => run(&format!("ranavRecibe({name},null)")),
        Err(e) => run(&format!("dispatchEvent(new CustomEvent('ranav-guardado',{{detail:{}}}))", json!({ "error": format!("No se pudo abrir {}: {e}", f.display()) }))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn solo_su_servidor() {
        let b = "http://127.0.0.1:8080";
        assert!(own(b, b) && own("http://127.0.0.1:8080/#x", b));
        assert!(!own("http://127.0.0.1:80801/", b) && !own("http://127.0.0.1:8080.otro.cl/", b) && !own("http://127.0.0.1:8080@otro.cl/", b));
    }

    #[test]
    fn guardar_nunca_pisa_un_archivo() {
        let d = std::env::temp_dir().join(format!("ranav-esc-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        assert_eq!(free(&d, "a/b.ranav"), d.join("a-b.ranav"));
        std::fs::write(d.join("op.ranav"), "1").unwrap();
        assert_eq!(free(&d, "op.ranav"), d.join("op (2).ranav"));
        std::fs::write(d.join("op (2).ranav"), "1").unwrap();
        assert_eq!(free(&d, "op.ranav"), d.join("op (3).ranav"));
        std::fs::remove_dir_all(&d).unwrap();
    }
}
