//! El servicio: parte con el computador, corre con su propia cuenta y vuelve solo si falla.

use anyhow::{ensure, Context, Result};
use std::{collections::HashMap, ffi::{OsStr, OsString}, path::{Path, PathBuf}, process::Command, time::Duration};
use windows_service::{
    define_windows_service,
    service::*,
    service_control_handler::{self, ServiceControlHandlerResult},
    service_dispatcher,
    service_manager::{ServiceManager, ServiceManagerAccess},
};
use windows_sys::Win32::System::Power::{SetThreadExecutionState, ES_CONTINUOUS, ES_SYSTEM_REQUIRED};

pub const NAME: &str = "RAnav";
/// Cuenta virtual: Windows la crea con el servicio, sin contraseña y sin permisos sobre lo demás.
const ACCOUNT: &str = r"NT SERVICE\RAnav";

/// `C:\ProgramData\RAnav`: la configuración la lee cualquiera; los datos y las copias, solo el servicio y quien administra.
pub fn home() -> PathBuf {
    PathBuf::from(std::env::var_os("ProgramData").unwrap_or_else(|| r"C:\ProgramData".into())).join("RAnav")
}
pub fn data() -> PathBuf { home().join("datos") }
pub fn copies() -> PathBuf { home().join("respaldos") }
pub fn conf() -> PathBuf { home().join("ranav.conf") }

/// Líneas NOMBRE=valor; las que empiezan con # no cuentan.
pub fn settings() -> HashMap<String, String> {
    std::fs::read_to_string(conf())
        .unwrap_or_default()
        .lines()
        .filter(|l| !l.trim_start().starts_with('#'))
        .filter_map(|l| l.split_once('='))
        .map(|(k, v)| (k.trim().into(), v.trim().into()))
        .collect()
}

define_windows_service!(entry, service_main);

/// Lo llama Windows, no las personas.
pub fn dispatch() -> Result<()> {
    service_dispatcher::start(NAME, entry).context("esta orden la usa Windows; para encenderlo: ranav iniciar")
}

fn service_main(_: Vec<OsString>) {
    let (tx, rx) = tokio::sync::watch::channel(false);
    let Ok(h) = service_control_handler::register(NAME, move |c| match c {
        ServiceControl::Stop | ServiceControl::Shutdown => { let _ = tx.send(true); ServiceControlHandlerResult::NoError }
        ServiceControl::Interrogate => ServiceControlHandlerResult::NoError,
        _ => ServiceControlHandlerResult::NotImplemented,
    }) else { return };
    let tell = |state, exit| {
        let _ = h.set_service_status(ServiceStatus {
            service_type: ServiceType::OWN_PROCESS,
            current_state: state,
            controls_accepted: if state == ServiceState::Running { ServiceControlAccept::STOP | ServiceControlAccept::SHUTDOWN } else { ServiceControlAccept::empty() },
            exit_code: ServiceExitCode::Win32(exit),
            checkpoint: 0,
            wait_hint: Duration::ZERO,
            process_id: None,
        });
    };
    tell(ServiceState::Running, 0);
    let r = run(rx);
    if let Err(e) = &r {
        // Puede fallar antes de abrir su registro: se deja dicho donde lo encuentre quien administra.
        let _ = std::fs::write(data().join("falla.txt"), format!("{e:#}"));
    }
    // Un código distinto de cero hace que Windows lo vuelva a encender.
    tell(ServiceState::Stopped, r.is_err() as u32);
}

fn run(mut stop: tokio::sync::watch::Receiver<bool>) -> Result<()> {
    let _ = std::fs::remove_file(data().join("falla.txt"));
    let web = std::env::current_exe()?.with_file_name("web");
    for (k, v) in settings() { std::env::set_var(k, v); }
    std::env::set_var("RANAV_DATOS", data());
    std::env::set_var("RANAV_WEB", web);
    std::env::set_var("RANAV_DIRECCION", "127.0.0.1:8080");
    std::thread::spawn(|| {
        // SAFETY: solo cambia el estado de energía de este hilo, que vive tanto como el servicio.
        unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) };
        loop {
            // Al partir espera un momento, por si la base recién se está creando.
            std::thread::sleep(Duration::from_secs(60));
            match ranav_server::respaldo::copy(&data().join("ranav.db"), &copies()) {
                Ok(_) => {}
                Err(e) => eprintln!("respaldo: {e:#}"),
            }
            std::thread::sleep(Duration::from_secs(3540));
        }
    });
    tokio::runtime::Runtime::new()?.block_on(ranav_server::arranque::serve(async move { let _ = stop.wait_for(|s| *s).await; }))
}

fn open(access: ServiceAccess) -> Result<Service> {
    Ok(ServiceManager::local_computer(None::<&str>, ServiceManagerAccess::CONNECT)?.open_service(NAME, access)?)
}

fn wait(s: &Service, state: ServiceState) -> Result<()> {
    for _ in 0..100 {
        if s.query_status()?.current_state == state { return Ok(()); }
        std::thread::sleep(Duration::from_millis(200));
    }
    anyhow::bail!("Windows no terminó de {} el servicio", if state == ServiceState::Stopped { "detener" } else { "encender" })
}

fn acl(dir: &Path, grants: &[&str]) -> Result<()> {
    std::fs::create_dir_all(dir)?;
    // Alguien sin permisos pudo crear la carpeta antes: se le quita la propiedad y todo permiso anterior.
    // *S-1-5-32-544 son los administradores, *S-1-5-18 el sistema y *S-1-5-32-545 los usuarios, en cualquier idioma.
    let icacls = |a: &[&OsStr]| -> Result<()> {
        let o = Command::new(r"C:\Windows\System32\icacls.exe").arg(dir).args(a).output()?;
        ensure!(o.status.success(), "permisos de {}: {}", dir.display(), String::from_utf8_lossy(&o.stderr));
        Ok(())
    };
    icacls(&["/setowner".as_ref(), "*S-1-5-32-544".as_ref(), "/Q".as_ref()])?;
    let mut a: Vec<&OsStr> = vec!["/inheritance:r".as_ref(), "/grant:r".as_ref(), "*S-1-5-18:(OI)(CI)F".as_ref(), "*S-1-5-32-544:(OI)(CI)F".as_ref()];
    a.extend(grants.iter().map(OsStr::new));
    a.push("/Q".as_ref());
    icacls(&a)
}

/// Registra el servicio si falta y lo enciende. Repetirlo no cambia nada.
pub fn start() -> Result<()> {
    let info = ServiceInfo {
        name: NAME.into(),
        display_name: "RAnav, servidor del equipo".into(),
        service_type: ServiceType::OWN_PROCESS,
        start_type: ServiceStartType::AutoStart,
        error_control: ServiceErrorControl::Normal,
        executable_path: std::env::current_exe()?,
        launch_arguments: vec!["servicio".into()],
        dependencies: vec![],
        account_name: Some(ACCOUNT.into()),
        account_password: None,
    };
    let access = ServiceAccess::QUERY_STATUS | ServiceAccess::START | ServiceAccess::CHANGE_CONFIG;
    let s = match open(access) {
        Ok(s) => { s.change_config(&info)?; s }
        Err(_) => ServiceManager::local_computer(None::<&str>, ServiceManagerAccess::CONNECT | ServiceManagerAccess::CREATE_SERVICE)?.create_service(&info, access)?,
    };
    s.set_description("Guarda las operaciones y sincroniza los teléfonos del equipo.")?;
    s.update_failure_actions(ServiceFailureActions {
        reset_period: ServiceFailureResetPeriod::After(Duration::from_secs(3600)),
        reboot_msg: None,
        command: None,
        actions: Some(vec![ServiceAction { action_type: ServiceActionType::Restart, delay: Duration::from_secs(2) }]),
    })?;
    s.set_failure_actions_on_non_crash_failures(true)?;
    let service = format!("{ACCOUNT}:(OI)(CI)M");
    acl(&home(), &["*S-1-5-32-545:(OI)(CI)RX"])?;
    acl(&data(), &[&service])?;
    acl(&copies(), &[&service])?;
    acl(&ranav_server::respaldo::files(&copies()), &[&service])?;
    if s.query_status()?.current_state != ServiceState::Running {
        s.start::<&str>(&[])?;
        wait(&s, ServiceState::Running)?;
    }
    Ok(())
}

pub fn stop() -> Result<()> {
    let Ok(s) = open(ServiceAccess::QUERY_STATUS | ServiceAccess::STOP) else { return Ok(()) };
    if s.query_status()?.current_state != ServiceState::Stopped {
        s.stop()?;
        wait(&s, ServiceState::Stopped)?;
    }
    Ok(())
}

/// Quita el servicio. Los datos se conservan.
pub fn remove() -> Result<()> {
    stop()?;
    if let Ok(s) = open(ServiceAccess::DELETE) { s.delete()?; }
    Ok(())
}
