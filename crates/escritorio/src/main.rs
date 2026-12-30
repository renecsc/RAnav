//! RAnav en su propia ventana, para el computador del puesto de mando (Arch Linux).
//!
//! La interfaz la entrega el servidor de este mismo equipo, así que funciona sin internet. Aquí está lo
//! que un navegador no hace: abrir los archivos `.ranav`, guardar en Descargas y encender el servidor.

use base64::{engine::general_purpose::STANDARD, Engine};
use gtk::{gio, glib, prelude::FileExt};
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    net::TcpStream,
    os::unix::net::{UnixListener, UnixStream},
    path::{Path, PathBuf},
    process::Command,
    thread,
    time::Duration,
};
use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy},
    platform::unix::WindowExtUnix,
    window::WindowBuilder,
};
use wry::{NewWindowResponse, WebContext, WebViewBuilder, WebViewBuilderExtUnix};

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

/// Pide la contraseña de quien administra el computador y ejecuta `ranav`.
fn as_root(order: &str) -> Option<String> {
    let o = Command::new("pkexec").args(["/usr/bin/ranav", order]).output().ok()?;
    o.status.success().then(|| String::from_utf8_lossy(&o.stdout).into_owned())
}

fn socket() -> PathBuf {
    std::env::var_os("XDG_RUNTIME_DIR").map_or_else(data_dir, PathBuf::from).join("ranav-escritorio.sock")
}

/// Una sola ventana por persona: dos a la vez estropearían los datos guardados. La segunda le pasa sus archivos.
/// Se llama antes de iniciar GTK: salir con sus hilos recién partidos puede terminar en una caída.
fn hand_over(files: &[PathBuf]) -> bool {
    let list: Vec<_> = files.iter().map(|f| f.to_string_lossy()).collect();
    UnixStream::connect(socket()).is_ok_and(|mut s| s.write_all(json!(list).to_string().as_bytes()).is_ok())
}

/// Atiende a las ventanas que se abran después.
fn listen(bus: Bus) {
    let path = socket();
    let _ = std::fs::remove_file(&path);
    if let Ok(l) = UnixListener::bind(&path) {
        thread::spawn(move || {
            for mut s in l.incoming().flatten() {
                let mut t = String::new();
                if s.read_to_string(&mut t).is_ok() {
                    let list: Vec<PathBuf> = serde_json::from_str(&t).unwrap_or_default();
                    let _ = bus.send_event(Msg::Open(list));
                }
            }
        });
    }
}

fn data_dir() -> PathBuf {
    let d = glib::user_data_dir().join("ranav");
    let _ = std::fs::create_dir_all(&d);
    d
}

fn downloads() -> PathBuf {
    let d = glib::user_special_dir(glib::UserDirectory::Downloads).unwrap_or_else(glib::home_dir);
    let _ = std::fs::create_dir_all(&d);
    d
}

/// Nombre libre en la carpeta: nunca pisa un archivo anterior.
fn free(dir: &Path, name: &str) -> PathBuf {
    let name = name.replace(['/', '\0'], "-");
    let (stem, ext) = name.rsplit_once('.').map_or((name.as_str(), String::new()), |(a, b)| (a, format!(".{b}")));
    (1..).map(|n| dir.join(if n == 1 { name.clone() } else { format!("{stem} ({n}){ext}") })).find(|p| !p.exists()).unwrap_or_else(|| dir.join(&name))
}

fn external(url: &str) {
    if url.starts_with("https://") {
        let _ = gio::AppInfo::launch_default_for_uri(url, gio::AppLaunchContext::NONE);
    }
}

fn main() -> anyhow::Result<()> {
    // Con el controlador de NVIDIA, WebKitGTK suele mostrar la ventana en blanco si no se le pide otra vía.
    // Va antes de crear hilos: cambiar el entorno después no es seguro.
    if Path::new("/proc/driver/nvidia/version").exists() && std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
    glib::set_prgname(Some("ranav"));
    glib::set_application_name("RAnav");
    let files: Vec<PathBuf> = std::env::args_os().skip(1).map(PathBuf::from).filter_map(|p| p.canonicalize().ok()).collect();
    if hand_over(&files) {
        return Ok(());
    }
    let el = EventLoopBuilder::<Msg>::with_user_event().build();
    let bus = el.create_proxy();
    listen(bus.clone());

    let url = base();
    let window = WindowBuilder::new().with_title("RAnav").with_inner_size(LogicalSize::new(1280.0, 800.0)).with_min_inner_size(LogicalSize::new(400.0, 500.0)).build(&el)?;
    let mut ctx = WebContext::new(Some(data_dir()));
    ctx.set_allows_automation(std::env::var_os("RANAV_AUTOMATIZAR").is_some());
    let (b1, b2, b3, home, home2) = (bus.clone(), bus.clone(), bus.clone(), url.clone(), url.clone());
    let view = WebViewBuilder::new_with_web_context(&mut ctx)
        .with_initialization_script("window.ranavEscritorio = true;")
        .with_ipc_handler(move |r| {
            let from = r.uri().to_string();
            // Solo la interfaz de este servidor y la página de inicio pueden pedir algo.
            if own(&from, &home) || from.starts_with("about:") {
                let _ = b1.send_event(Msg::Asks(r.body().clone()));
            }
        })
        .with_navigation_handler(move |to| {
            let own = own(&to, &home2) || to.starts_with("about:") || to.starts_with("blob:");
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
    let view = if up { view.with_url(&url) } else { view.with_html(include_str!("inicio.html")) }.build_gtk(window.default_vbox().expect("la ventana tiene contenido"))?;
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
                    let _ = view.load_url(&url);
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
                    _ => {}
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

fn external_dir(d: &Path) {
    let _ = gio::AppInfo::launch_default_for_uri(&gio::File::for_path(d).uri(), gio::AppLaunchContext::NONE);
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
