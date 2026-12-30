//! `ranav.exe`: el servidor como servicio de Windows y su administración. Es el par de `arch/ranav`.
#[cfg(windows)]
mod comando;
#[cfg(windows)]
mod permiso;
#[cfg(windows)]
mod servicio;

#[cfg(windows)]
fn main() -> std::process::ExitCode {
    comando::main()
}

#[cfg(not(windows))]
fn main() {
    eprintln!("Este programa es solo para Windows. En Arch Linux: arch/ranav");
}
