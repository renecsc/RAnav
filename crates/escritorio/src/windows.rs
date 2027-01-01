//! Lo propio de Windows: WebView2, el permiso de administración y una sola ventana por persona.

use crate::{Bus, Msg};
use rand::RngExt;
use serde_json::json;
use std::{io::{BufRead, BufReader, Read, Write}, net::{TcpListener, TcpStream}, os::windows::process::CommandExt, path::{Path, PathBuf}, process::Command, thread, time::Duration};
use tao::{platform::windows::IconExtWindows, window::{Icon, Window}};
use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR};
use wry::{WebView, WebViewBuilder, WebViewBuilderExtWindows};

const NO_WINDOW: u32 = 0x0800_0000;

pub fn prepare() {}

/// Sin terminal a la vista, una falla tiene que verse en un aviso.
pub fn fail(why: &str) {
    let _ = std::fs::write(data_dir().join("falla.txt"), why);
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
    let (text, title) = (wide(why), wide("RAnav"));
    // SAFETY: ambos textos terminan en cero y viven hasta que la llamada vuelve.
    unsafe { MessageBoxW(std::ptr::null_mut(), text.as_ptr(), title.as_ptr(), MB_ICONERROR) };
}

pub fn attach(view: WebViewBuilder<'_>, window: &Window) -> wry::Result<WebView> {
    // El ícono número 1 es el que build.rs pone en el programa.
    window.set_window_icon(Icon::from_resource(1, None).ok());
    // Solo para las pruebas: WebView2 abre un puerto local por donde manejar la ventana.
    let view = if std::env::var_os("RANAV_AUTOMATIZAR").is_some() {
        view.with_additional_browser_args("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port=0 --enable-unsafe-swiftshader")
    } else {
        view
    };
    view.build(window)
}

/// `ranav.exe` está en la misma carpeta y pide por su cuenta el permiso de administración.
pub fn as_root(order: &str) -> Option<String> {
    let exe = std::env::current_exe().ok()?.with_file_name("ranav.exe");
    let o = Command::new(exe).arg(order).creation_flags(NO_WINDOW).output().ok()?;
    o.status.success().then(|| String::from_utf8_lossy(&o.stdout).into_owned())
}

/// Puerto y código de la ventana abierta. Está en la carpeta de la persona: otras cuentas no lo leen.
fn door() -> PathBuf {
    data_dir().join("ventana.txt")
}

/// Una sola ventana por persona: dos a la vez estropearían los datos guardados. La segunda le pasa sus archivos.
pub fn hand_over(files: &[PathBuf]) -> bool {
    let list: Vec<_> = files.iter().map(|f| f.to_string_lossy()).collect();
    let send = || -> Option<()> {
        let t = std::fs::read_to_string(door()).ok()?;
        let (port, code) = t.split_once(' ')?;
        let mut s = TcpStream::connect(("127.0.0.1", port.parse().ok()?)).ok()?;
        s.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
        write!(s, "{code}\n{}\n", json!(list)).ok()?;
        // Tras un cierre brusco, otro programa podría tener ese puerto: solo RAnav responde así.
        let mut r = String::new();
        s.take(64).read_to_string(&mut r).ok()?;
        (r == format!("ranav {code}")).then_some(())
    };
    send().is_some()
}

/// Atiende a las ventanas que se abran después.
pub fn listen(bus: Bus) {
    let Ok(l) = TcpListener::bind(("127.0.0.1", 0)) else { return };
    let code: String = rand::rng().random::<[u8; 16]>().iter().map(|b| format!("{b:02x}")).collect();
    let Ok(a) = l.local_addr() else { return };
    if std::fs::write(door(), format!("{} {code}", a.port())).is_err() { return; }
    thread::spawn(move || {
        for s in l.incoming().flatten() {
            let _ = s.set_read_timeout(Some(Duration::from_secs(5)));
            let mut r = BufReader::new(s.take(1 << 20));
            let (mut who, mut list) = (String::new(), String::new());
            if r.read_line(&mut who).is_err() || who.trim() != code || r.read_line(&mut list).is_err() { continue; }
            let _ = write!(r.get_mut().get_mut(), "ranav {code}");
            let _ = bus.send_event(Msg::Open(serde_json::from_str(&list).unwrap_or_default()));
        }
    });
}

pub fn data_dir() -> PathBuf {
    let d = dirs::data_local_dir().unwrap_or_else(std::env::temp_dir).join(if crate::gestion() { r"RAnav\gestion" } else { "RAnav" });
    let _ = std::fs::create_dir_all(&d);
    d
}

pub fn downloads() -> PathBuf {
    let d = dirs::download_dir().or_else(dirs::home_dir).unwrap_or_else(std::env::temp_dir);
    let _ = std::fs::create_dir_all(&d);
    d
}

pub fn open_url(url: &str) {
    let _ = open::that_detached(url);
}

pub fn external_dir(d: &Path) {
    let _ = open::that_detached(d);
}

/// En Windows avisan el sonido y el botón de la barra de tareas, que parpadea hasta abrir la ventana.
pub fn notify(_: &str, _: &str, _: bool) {}
