//! Órdenes para las personas. Las mismas de Arch Linux, más las que usa el instalador.

use crate::{permiso::{self, say, show}, servicio};
use anyhow::{bail, ensure, Context, Result};
use serde_json::Value;
use std::{net::{IpAddr, SocketAddr}, os::windows::process::CommandExt, path::PathBuf, process::{Command, ExitCode}, thread::sleep, time::Duration};

const LOCAL: &str = "http://127.0.0.1:8080";
const NO_WINDOW: u32 = 0x0800_0000;
const HELP: &str = "Uso:
  ranav iniciar     enciende el servidor, ahora y cada vez que parta el computador
  ranav publicar    le da una dirección https para los teléfonos
  ranav estado      comprueba el servidor y si se llega desde internet
  ranav clave       muestra la clave del servidor, para crear la cuenta de administrador o cambiar su contraseña
  ranav respaldar   copia la base de datos en C:\\ProgramData\\RAnav\\respaldos (también cada hora)
  ranav detener     apaga el servidor hasta el próximo encendido";

pub fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let order = args.first().copied().unwrap_or("ayuda");
    let r = match &args[..] {
        ["servicio"] => servicio::dispatch().map(|_| 0),
        [_, "--volver", port, code] => permiso::connect_back(port, code).and_then(|_| act(order)),
        _ if ["iniciar", "publicar", "clave", "respaldar", "detener", "quitar"].contains(&order) && !permiso::admin() => permiso::elevate(order),
        _ => act(order),
    };
    let code = r.unwrap_or_else(|e| { say(&format!("✗ {e:#}")); 1 });
    if args.last() == Some(&"--pausa") {
        println!("\nPresiona Entrar para cerrar.");
        let _ = std::io::stdin().read_line(&mut String::new());
    }
    ExitCode::from(code.min(255) as u8)
}

fn act(order: &str) -> Result<u32> {
    match order {
        "iniciar" => {
            servicio::start()?;
            if !wait_local() {
                bail!("No responde. {}", std::fs::read_to_string(servicio::data().join("falla.txt")).unwrap_or_else(|_| format!("Mira los registros en {}", servicio::data().join("registros").display())));
            }
            say(&format!("✓ RAnav funciona en {LOCAL} y partirá solo al encender el computador"));
            if public().is_none() { say("  Falta publicarlo para los teléfonos: ranav publicar"); }
        }
        "publicar" => publish()?,
        "estado" => {
            say(if healthy(LOCAL) { "✓ Servidor funcionando" } else { "✗ Servidor detenido: ranav iniciar" });
            match public() {
                None => say("✗ Sin publicar: ranav publicar"),
                Some(u) => match from_outside(&u) {
                    Ok(()) => say(&format!("✓ Los teléfonos llegan por {u}")),
                    Err(e) => say(&format!("✗ {u} no responde desde internet: revisa la conexión y Tailscale\n  Motivo: {e:#}")),
                },
            }
        }
        "clave" => {
            let k = std::fs::read_to_string(servicio::data().join("clave.txt")).context("Todavía no hay clave. Primero: ranav iniciar")?;
            say("Clave del servidor. Sirve para crear la cuenta de administrador o cambiar su contraseña (no la repartas):");
            say(k.trim());
        }
        "respaldar" => say(&format!("✓ {}", ranav_server::respaldo::copy(&servicio::data().join("ranav.db"), &servicio::copies())?.display())),
        "detener" => { servicio::stop()?; say("✓ Servidor detenido"); }
        "quitar" => { servicio::remove()?; say(&format!("✓ Servicio quitado. Los datos siguen en {}", servicio::home().display())); }
        _ => { say(HELP); return Ok((order != "ayuda") as u32); }
    }
    Ok(0)
}

fn public() -> Option<String> {
    servicio::settings().remove("RANAV_PUBLICA").filter(|u| u.starts_with("https://"))
}

fn ask(url: &str, at: Option<(&str, IpAddr)>) -> Result<String> {
    let mut c = reqwest::Client::builder().timeout(Duration::from_secs(10));
    if let Some((host, ip)) = at { c = c.no_proxy().resolve(host, SocketAddr::new(ip, 0)); }
    let c = c.build()?;
    tokio::runtime::Runtime::new()?.block_on(async { Ok(c.get(url).header("accept", "application/dns-json").send().await?.error_for_status()?.text().await?) })
}

/// Es un servidor de RAnav y funciona.
fn check(url: &str, host: &str, ip: IpAddr) -> Result<()> {
    ensure!(ask(&format!("{url}/api/salud"), Some((host, ip)))?.contains("\"ok\":true"), "responde otro sitio, no RAnav");
    Ok(())
}
fn healthy(url: &str) -> bool { check(url, "127.0.0.1", [127, 0, 0, 1].into()).is_ok() }
fn wait_local() -> bool { (0..30).any(|i| { if i > 0 { sleep(Duration::from_secs(1)); } healthy(LOCAL) }) }

/// En este computador Tailscale resuelve la dirección por dentro. Para comprobarla de verdad se pregunta
/// la dirección a un DNS de internet y se entra por ahí, igual que un teléfono.
fn from_outside(url: &str) -> Result<()> {
    let host = url.trim_start_matches("https://");
    let dns = std::env::var("RANAV_DNS").unwrap_or_else(|_| "https://cloudflare-dns.com/dns-query".into());
    let v: Value = serde_json::from_str(&ask(&format!("{dns}?name={host}&type=A"), None).context("sin conexión con el DNS de internet")?)?;
    let ip = v["Answer"].as_array().and_then(|l| l.iter().find(|a| a["type"] == 1)).and_then(|a| a["data"].as_str()).context("la dirección todavía no existe en internet")?;
    check(url, host, ip.parse()?)
}

fn publish() -> Result<()> {
    ensure!(healthy(LOCAL), "Primero: ranav iniciar");
    // Ruta fija: con permiso de administración no se ejecuta lo que aparezca primero en el PATH.
    let exe = PathBuf::from(std::env::var_os("ProgramFiles").unwrap_or_else(|| r"C:\Program Files".into())).join(r"Tailscale\tailscale.exe");
    ensure!(exe.exists(), "Falta Tailscale. Instálalo desde https://tailscale.com/download/windows y repite esta orden");
    let cmd = |args: &[&str]| { let mut c = Command::new(&exe); c.args(args).creation_flags(NO_WINDOW); c };
    let status = || -> Value { cmd(&["status", "--json"]).output().ok().and_then(|o| serde_json::from_slice(&o.stdout).ok()).unwrap_or_default() };
    if status()["BackendState"] != "Running" {
        say("Abre este enlace e inicia sesión en Tailscale:");
        ensure!(show(&mut cmd(&["up", "--unattended"]))?, "Tailscale no se conectó");
    }
    // En Windows, sin esto Tailscale se desconecta al cerrar la sesión de la persona.
    ensure!(show(&mut cmd(&["set", "--unattended"]))?, "Tailscale no quedó funcionando sin sesión abierta");
    let st = status();
    let host = st["Self"]["DNSName"].as_str().unwrap_or_default().trim_end_matches('.');
    ensure!(!host.is_empty(), "Tailscale no entregó una dirección. Activa MagicDNS en su panel");
    let url = format!("https://{host}");
    // La primera vez puede mostrar un enlace para autorizarlo en la cuenta.
    ensure!(show(&mut cmd(&["funnel", "--bg", "--yes", "8080"]))?, "Tailscale no publicó la dirección");
    let old = std::fs::read_to_string(servicio::conf()).unwrap_or_default();
    let mut lines: Vec<&str> = old.lines().filter(|l| !l.trim_start_matches('#').starts_with("RANAV_PUBLICA=")).collect();
    let new = format!("RANAV_PUBLICA={url}");
    lines.push(&new);
    std::fs::write(servicio::conf(), lines.join("\r\n") + "\r\n")?;
    servicio::stop()?;
    servicio::start()?;
    say("Comprobando desde internet; la primera vez puede tardar unos 10 minutos…");
    let tries = std::env::var("RANAV_ESPERA").ok().and_then(|n| n.parse().ok()).unwrap_or(60);
    for _ in 0..tries {
        if from_outside(&url).is_ok() { say(&format!("✓ Dirección para el equipo: {url}")); return Ok(()); }
        sleep(Duration::from_secs(10));
    }
    bail!("{url} todavía no responde desde internet. Revisa la conexión y prueba después: ranav estado")
}
