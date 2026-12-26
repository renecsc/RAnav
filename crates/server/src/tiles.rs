//! Fuentes de mapa: teselas remotas con caché en disco y archivos MBTiles.
//!
//! Pasar por el servidor deja una copia para todo el equipo: si el puesto de
//! mando pierde internet, los teléfonos siguen recibiendo lo ya visto.

use anyhow::{bail, Context, Result};
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, RwLock},
    time::{Duration, Instant, SystemTime},
};
use tokio::sync::Semaphore;

const MAX_AGE: Duration = Duration::from_secs(90 * 86_400);
const OFFLINE_PAUSE: Duration = Duration::from_secs(30);
const MAX_TILE: usize = 4 << 20;

#[derive(Clone, Serialize, Deserialize)]
pub struct Source {
    pub id: String,
    pub name: String,
    /// dem | raster
    #[serde(default = "raster")]
    pub kind: String,
    #[serde(skip_serializing, default)]
    pub url: String,
    #[serde(default)]
    pub minzoom: u8,
    pub maxzoom: u8,
    #[serde(default)]
    pub attribution: String,
    /// Si la licencia de la fuente permite descargar zonas completas.
    #[serde(default)]
    pub bulk: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bounds: Option<[f64; 4]>,
}

fn raster() -> String {
    "raster".into()
}

fn builtin() -> Vec<Source> {
    let s = |id: &str, name: &str, kind: &str, url: &str, maxzoom, attribution: &str, bulk| Source {
        id: id.into(), name: name.into(), kind: kind.into(), url: url.into(), minzoom: 0, maxzoom,
        attribution: attribution.into(), bulk, bounds: None,
    };
    vec![
        s("dem", "Relieve", "dem", "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png", 13,
          "Relieve: Mapzen/AWS Terrain Tiles, SRTM", true),
        // Las políticas de uso de ambos prohíben la descarga masiva.
        s("otm", "OpenTopoMap", "raster", "https://tile.opentopomap.org/{z}/{x}/{y}.png", 17,
          "© OpenStreetMap, SRTM · © OpenTopoMap (CC-BY-SA)", false),
        s("osm", "OpenStreetMap", "raster", "https://tile.openstreetmap.org/{z}/{x}/{y}.png", 19,
          "© colaboradores de OpenStreetMap", false),
    ]
}

struct Mb {
    source: Source,
    conn: Arc<Mutex<Connection>>,
}

pub struct Tiles {
    dir: PathBuf,
    remote: Vec<Source>,
    mb: RwLock<HashMap<String, Mb>>,
    http: reqwest::Client,
    slots: Semaphore,
    offline_until: Mutex<HashMap<String, Instant>>,
}

pub enum Tile {
    Found(Vec<u8>, &'static str),
    Missing,
    Unavailable,
}

fn mime(b: &[u8]) -> Option<&'static str> {
    match b {
        [0x89, b'P', b'N', b'G', ..] => Some("image/png"),
        [0xFF, 0xD8, ..] => Some("image/jpeg"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("image/webp"),
        _ => None,
    }
}

impl Tiles {
    /// `data/capas.json` puede agregar o reemplazar fuentes XYZ.
    pub fn new(data: &Path, user_agent: &str) -> Result<Self> {
        let mut remote = builtin();
        let extra = data.join("capas.json");
        if extra.exists() {
            let list: Vec<Source> = serde_json::from_str(&std::fs::read_to_string(&extra)?).context("capas.json no es válido")?;
            for s in list {
                if s.id.is_empty() || !s.id.bytes().all(|b| b.is_ascii_alphanumeric()) || !s.url.starts_with("http") {
                    bail!("capas.json: la capa «{}» necesita id alfanumérico y url http(s)", s.name);
                }
                remote.retain(|r| r.id != s.id);
                remote.push(s);
            }
        }
        std::fs::create_dir_all(data.join("mapas"))?;
        let t = Self {
            dir: data.to_path_buf(),
            remote,
            mb: RwLock::default(),
            http: reqwest::Client::builder()
                .user_agent(user_agent)
                .connect_timeout(Duration::from_secs(6))
                .timeout(Duration::from_secs(20))
                .build()?,
            slots: Semaphore::new(8),
            offline_until: Mutex::default(),
        };
        t.scan();
        Ok(t)
    }

    /// Relee la carpeta `mapas`: se pueden copiar archivos con el servidor andando.
    pub fn scan(&self) {
        let mut found = HashMap::new();
        let mut old = self.mb.write().unwrap();
        for e in std::fs::read_dir(self.dir.join("mapas")).into_iter().flatten().flatten() {
            let p = e.path();
            if p.extension().is_none_or(|x| x != "mbtiles") {
                continue;
            }
            let id = mb_id(&p);
            if let Some(m) = old.remove(&id) {
                found.insert(id, m);
                continue;
            }
            match open_mbtiles(&p, &id) {
                Ok(m) => {
                    found.insert(id, m);
                }
                Err(err) => tracing::warn!("mapa {} ignorado: {err:#}", p.display()),
            }
        }
        *old = found;
    }

    pub fn list(&self) -> Vec<Source> {
        let mut v = self.remote.clone();
        let mut m: Vec<Source> = self.mb.read().unwrap().values().map(|m| m.source.clone()).collect();
        m.sort_by(|a, b| a.name.cmp(&b.name));
        v.extend(m);
        v
    }

    pub async fn get(&self, id: &str, z: u8, x: u32, y: u32) -> Result<Tile> {
        if z > 22 || x >= 1 << z || y >= 1 << z {
            return Ok(Tile::Missing);
        }
        let mb = self.mb.read().unwrap().get(id).map(|m| m.conn.clone());
        if let Some(conn) = mb {
            return tokio::task::spawn_blocking(move || {
                let row = (1_u32 << z) - 1 - y; // MBTiles cuenta las filas desde el sur
                let c = conn.lock().unwrap();
                let mut st = c.prepare_cached("SELECT tile_data FROM tiles WHERE zoom_level=?1 AND tile_column=?2 AND tile_row=?3")?;
                let b: Option<Vec<u8>> = st.query_row([u32::from(z), x, row], |r| r.get(0)).optional()?;
                Ok(match b.and_then(|b| mime(&b).map(|m| (b, m))) {
                    Some((b, m)) => Tile::Found(b, m),
                    None => Tile::Missing,
                })
            })
            .await?;
        }
        let Some(src) = self.remote.iter().find(|s| s.id == id) else { return Ok(Tile::Missing) };
        if z > src.maxzoom || z < src.minzoom {
            return Ok(Tile::Missing);
        }
        let path = self.dir.join("teselas").join(&src.id).join(z.to_string()).join(x.to_string()).join(y.to_string());
        let cached = tokio::fs::read(&path).await.ok().and_then(|b| mime(&b).map(|m| (b, m)));
        let fresh = std::fs::metadata(&path).and_then(|m| m.modified()).is_ok_and(|t| SystemTime::now().duration_since(t).is_ok_and(|a| a < MAX_AGE));
        if let (Some((b, m)), true) = (&cached, fresh) {
            return Ok(Tile::Found(b.clone(), m));
        }
        let stale = |r: Tile| cached.map_or(r, |(b, m)| Tile::Found(b, m));
        if self.offline_until.lock().unwrap().get(id).is_some_and(|t| *t > Instant::now()) {
            return Ok(stale(Tile::Unavailable));
        }
        match self.fetch(src, z, x, y).await {
            Ok(Some((b, m))) => {
                if let Err(e) = save(&path, &b).await {
                    tracing::warn!("no se pudo guardar tesela: {e:#}");
                }
                Ok(Tile::Found(b, m))
            }
            Ok(None) => Ok(stale(Tile::Missing)),
            Err(e) => {
                tracing::debug!("{id} {z}/{x}/{y}: {e:#}");
                Ok(stale(Tile::Unavailable))
            }
        }
    }

    async fn fetch(&self, s: &Source, z: u8, x: u32, y: u32) -> Result<Option<(Vec<u8>, &'static str)>> {
        let _slot = self.slots.acquire().await?;
        let url = s.url.replace("{z}", &z.to_string()).replace("{x}", &x.to_string()).replace("{y}", &y.to_string());
        let r = match self.http.get(url).send().await {
            Ok(r) => r,
            Err(e) => {
                // Sin internet cada tesela tardaría segundos en fallar: se deja de
                // insistir un momento para que el mapa responda con lo que hay.
                self.offline_until.lock().unwrap().insert(s.id.clone(), Instant::now() + OFFLINE_PAUSE);
                return Err(e.into());
            }
        };
        if matches!(r.status().as_u16(), 404 | 204) {
            return Ok(None);
        }
        let r = r.error_for_status()?;
        if r.content_length().is_some_and(|n| n > MAX_TILE as u64) {
            bail!("tesela demasiado grande");
        }
        let b = r.bytes().await?;
        let m = mime(&b).context("la fuente no devolvió una imagen")?;
        Ok(Some((b.to_vec(), m)))
    }

    /// Valida un MBTiles recién subido y lo publica.
    pub fn install(&self, tmp: &Path, name: &str) -> Result<Source> {
        let slug: String = name
            .trim_end_matches(".mbtiles")
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '-' })
            .take(40)
            .collect();
        let slug = format!("{}-{}", slug.trim_matches('-'), &uuid::Uuid::new_v4().to_string()[..6]);
        open_mbtiles(tmp, "x")?;
        let dest = self.dir.join("mapas").join(format!("{slug}.mbtiles"));
        std::fs::rename(tmp, &dest)?;
        self.scan();
        self.list().into_iter().find(|s| s.id == mb_id(&dest)).context("no se pudo abrir el mapa instalado")
    }
}

fn mb_id(p: &Path) -> String {
    let stem = p.file_stem().unwrap_or_default().to_string_lossy();
    format!("mb-{}", stem.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '_' }).collect::<String>())
}

fn open_mbtiles(p: &Path, id: &str) -> Result<Mb> {
    let conn = Connection::open_with_flags(p, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    conn.execute_batch("PRAGMA trusted_schema = OFF;")?;
    let sample: Vec<u8> = conn
        .query_row("SELECT tile_data FROM tiles LIMIT 1", [], |r| r.get(0))
        .context("no es un MBTiles válido o está vacío")?;
    if mime(&sample).is_none() {
        bail!("solo se admiten MBTiles de imágenes (PNG, JPG o WebP), no vectoriales");
    }
    let meta = |k: &str| conn.query_row("SELECT value FROM metadata WHERE name = ?1", [k], |r| r.get::<_, String>(0)).optional();
    let (z0, z1): (u8, u8) = conn.query_row("SELECT MIN(zoom_level), MAX(zoom_level) FROM tiles", [], |r| Ok((r.get(0)?, r.get(1)?)))?;
    let bounds = meta("bounds")?.and_then(|b| {
        let v: Vec<f64> = b.split(',').filter_map(|x| x.trim().parse().ok()).collect();
        <[f64; 4]>::try_from(v).ok()
    });
    let name = meta("name")?.filter(|n| !n.trim().is_empty()).unwrap_or_else(|| id.trim_start_matches("mb-").to_string());
    let source = Source {
        id: id.into(), name, kind: raster(), url: String::new(), minzoom: z0, maxzoom: z1,
        attribution: meta("attribution")?.unwrap_or_default(), bulk: true, bounds,
    };
    Ok(Mb { source, conn: Arc::new(Mutex::new(conn)) })
}

/// Escritura atómica: un corte de energía no debe dejar archivos a medias.
pub async fn save(path: &Path, bytes: &[u8]) -> Result<()> {
    let dir = path.parent().context("ruta sin carpeta")?;
    tokio::fs::create_dir_all(dir).await?;
    let tmp = dir.join(format!(".{}", uuid::Uuid::new_v4()));
    tokio::fs::write(&tmp, bytes).await?;
    if let Err(e) = tokio::fs::rename(&tmp, path).await {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(e.into());
    }
    Ok(())
}
