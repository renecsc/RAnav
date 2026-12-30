//! Núcleo geográfico de RAnav.
//!
//! Es código puro, sin E/S: el servidor lo usa de forma nativa y el teléfono lo
//! ejecuta como WebAssembly. Así una coordenada, un patrón o un GPX se calculan
//! exactamente igual con y sin señal.

pub mod calibrate;
pub mod coords;
pub mod datum;
pub mod dem;
pub mod export;
pub mod geodesy;
pub mod geomag;
pub mod grid;
pub mod import;
pub mod model;
pub mod navigation;
pub mod paquete;
pub mod patterns;
pub mod photo;
pub mod sky;
pub mod utm;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0}")]
    Invalid(String),
}

impl Error {
    pub fn new(msg: impl Into<String>) -> Self {
        Error::Invalid(msg.into())
    }
}

pub type Result<T> = std::result::Result<T, Error>;
