//! Lo propio de Linux: GTK, pkexec y un conector en la carpeta de la sesión.

use crate::{Bus, Msg};
use gtk::{gio, glib, prelude::FileExt};
use serde_json::json;
use std::{io::{Read, Write}, os::unix::net::{UnixListener, UnixStream}, path::{Path, PathBuf}, process::Command, thread};
use tao::{platform::unix::WindowExtUnix, window::Window};
use wry::{WebView, WebViewBuilder, WebViewBuilderExtUnix};

pub fn prepare() {
    // Con el controlador de NVIDIA, WebKitGTK suele mostrar la ventana en blanco si no se le pide otra vía.
    // Va antes de crear hilos: cambiar el entorno después no es seguro.
    if Path::new("/proc/driver/nvidia/version").exists() && std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
    glib::set_prgname(Some(crate::id()));
    glib::set_application_name(if crate::gestion() { "Gestión del grupo" } else { "RAnav" });
}

pub fn fail(why: &str) {
    eprintln!("{why}");
}

pub fn attach(view: WebViewBuilder<'_>, window: &Window) -> wry::Result<WebView> {
    view.build_gtk(window.default_vbox().expect("la ventana tiene contenido"))
}

/// Pide la contraseña de quien administra el computador y ejecuta `ranav`.
pub fn as_root(order: &str) -> Option<String> {
    let o = Command::new("pkexec").args(["/usr/bin/ranav", order]).output().ok()?;
    o.status.success().then(|| String::from_utf8_lossy(&o.stdout).into_owned())
}

fn socket() -> PathBuf {
    std::env::var_os("XDG_RUNTIME_DIR").map_or_else(data_dir, PathBuf::from).join(format!("{}-escritorio.sock", crate::id()))
}

/// Una sola ventana por persona: dos a la vez estropearían los datos guardados. La segunda le pasa sus archivos.
/// Se llama antes de iniciar GTK: salir con sus hilos recién partidos puede terminar en una caída.
pub fn hand_over(files: &[PathBuf]) -> bool {
    let list: Vec<_> = files.iter().map(|f| f.to_string_lossy()).collect();
    UnixStream::connect(socket()).is_ok_and(|mut s| s.write_all(json!(list).to_string().as_bytes()).is_ok())
}

/// Atiende a las ventanas que se abran después.
pub fn listen(bus: Bus) {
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

pub fn data_dir() -> PathBuf {
    let d = glib::user_data_dir().join(crate::id());
    let _ = std::fs::create_dir_all(&d);
    d
}

pub fn downloads() -> PathBuf {
    let d = glib::user_special_dir(glib::UserDirectory::Downloads).unwrap_or_else(glib::home_dir);
    let _ = std::fs::create_dir_all(&d);
    d
}

pub fn open_url(url: &str) {
    let _ = gio::AppInfo::launch_default_for_uri(url, gio::AppLaunchContext::NONE);
}

/// Notificación del escritorio. Lo escrito por otra persona nunca se toma como opción ni como formato.
pub fn notify(title: &str, body: &str, urgent: bool) {
    let body = glib::markup_escape_text(body);
    let r = Command::new("notify-send").args(["--app-name=RAnav", "--icon=ranav", if urgent { "--urgency=critical" } else { "--urgency=normal" }, "--", title, body.as_str()]).spawn();
    if let Ok(mut p) = r {
        thread::spawn(move || p.wait());
    }
}

pub fn external_dir(d: &Path) {
    open_url(&gio::File::for_path(d).uri());
}
