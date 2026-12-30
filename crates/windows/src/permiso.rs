//! Permiso de administración, como `sudo`: Windows pregunta, y lo que diga el comando vuelve a la misma terminal.
//!
//! Un proceso elevado no comparte la terminal de quien lo pide. Este se conecta de vuelta por el propio
//! computador, con un código de un solo uso, y entrega ahí lo que escribe. Así la clave no pasa por un archivo.

use anyhow::{bail, Context, Result};
use rand::RngExt;
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    os::windows::ffi::OsStrExt,
    sync::Mutex,
    time::Duration,
};
use windows_sys::Win32::{
    Foundation::CloseHandle,
    System::Threading::{GetExitCodeProcess, WaitForSingleObject, INFINITE},
    UI::{Shell::{IsUserAnAdmin, ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW}, WindowsAndMessaging::SW_HIDE},
};

static BACK: Mutex<Option<TcpStream>> = Mutex::new(None);

/// Escribe en la terminal, o en la de quien pidió el permiso.
pub fn say(text: &str) {
    match BACK.lock().unwrap().as_mut() {
        Some(s) => { let _ = writeln!(s, "{text}"); }
        None => println!("{text}"),
    }
}

pub fn admin() -> bool {
    // SAFETY: no recibe argumentos.
    unsafe { IsUserAnAdmin() != 0 }
}

/// Lado elevado: desde aquí todo lo que se diga vuelve a quien lo pidió.
pub fn connect_back(port: &str, code: &str) -> Result<()> {
    let mut s = TcpStream::connect(("127.0.0.1", port.parse()?))?;
    writeln!(s, "{code}")?;
    *BACK.lock().unwrap() = Some(s);
    Ok(())
}

/// Repite la orden con permiso de administración y devuelve su código de salida.
pub fn elevate(order: &str) -> Result<u32> {
    let l = TcpListener::bind(("127.0.0.1", 0))?;
    let code: String = rand::rng().random::<[u8; 16]>().iter().map(|b| format!("{b:02x}")).collect();
    let wide = |s: &std::ffi::OsStr| s.encode_wide().chain([0]).collect::<Vec<u16>>();
    let (verb, exe, args) = (wide("runas".as_ref()), wide(std::env::current_exe()?.as_os_str()), wide(format!("{order} --volver {} {code}", l.local_addr()?.port()).as_ref()));
    // SAFETY: la estructura parte en cero, y los textos terminan en cero y viven hasta que la llamada vuelve.
    let process = unsafe {
        let mut i: SHELLEXECUTEINFOW = std::mem::zeroed();
        i.cbSize = size_of::<SHELLEXECUTEINFOW>() as u32;
        i.fMask = SEE_MASK_NOCLOSEPROCESS;
        (i.lpVerb, i.lpFile, i.lpParameters, i.nShow) = (verb.as_ptr(), exe.as_ptr(), args.as_ptr(), SW_HIDE);
        if ShellExecuteExW(&mut i) == 0 || i.hProcess.is_null() {
            bail!("Windows no dio permiso de administración");
        }
        i.hProcess
    };
    std::thread::spawn(move || {
        for s in l.incoming().flatten() {
            let _ = s.set_read_timeout(Some(Duration::from_secs(5)));
            let mut r = BufReader::new(s);
            let mut first = String::new();
            // Otro programa puede conectarse, pero no conoce el código.
            if (&mut r).take(64).read_line(&mut first).is_err() || first.trim() != code { continue; }
            let _ = r.get_ref().set_read_timeout(None);
            for line in r.lines().map_while(Result::ok) { say(&line); }
            return;
        }
    });
    let mut exit = 1;
    // SAFETY: `process` es el identificador que entregó ShellExecuteExW, y se cierra una sola vez.
    unsafe {
        WaitForSingleObject(process, INFINITE);
        GetExitCodeProcess(process, &mut exit);
        CloseHandle(process);
    }
    // Las últimas líneas pueden venir en camino.
    std::thread::sleep(Duration::from_millis(300));
    Ok(exit)
}

/// Ejecuta un programa y muestra lo que diga, línea a línea: algunos entregan enlaces y se quedan esperando.
pub fn show(c: &mut std::process::Command) -> Result<bool> {
    use std::process::Stdio;
    let mut p = c.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().with_context(|| format!("{:?}", c.get_program()))?;
    let relay = |r: Box<dyn Read + Send>| std::thread::spawn(move || for l in BufReader::new(r).lines().map_while(Result::ok) { say(&l) });
    let (a, b) = (relay(Box::new(p.stdout.take().unwrap())), relay(Box::new(p.stderr.take().unwrap())));
    let ok = p.wait()?.success();
    let _ = (a.join(), b.join());
    Ok(ok)
}
