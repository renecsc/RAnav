//! Lee la planilla de inventario del grupo (formulario A-AC-5, «Manifiesto de carga»).
//!
//! Cada sección tiene su título en una fila y debajo una cabecera con «NRO. INVENTARIO» y «DESCRIPCIÓN». Se avisa de todo lo
//! que no se entiende: ninguna fila se pierde en silencio.

use anyhow::{bail, Context, Result};
use calamine::{DataRef, Reader, Xlsx};
use serde::Serialize;
use std::{collections::BTreeMap, io::Cursor};

/// Más allá de esto no es una planilla de inventario: evita leer archivos hechos para agotar la memoria.
const MAX_ROWS: u32 = 5000;
const MAX_COLS: u32 = 60;
const MAX_CELLS: usize = 200_000;

#[derive(Debug, Serialize, PartialEq)]
pub struct Fila {
    /// Número de fila en la planilla.
    pub fila: u32,
    /// Título de la sección, como viene escrito.
    pub seccion: String,
    pub codigo: String,
    pub nombre: String,
    pub accesorios: String,
    pub cantidad: Option<i64>,
    pub peso: Option<f64>,
    pub ubicacion: String,
}

#[derive(Debug, Serialize)]
pub struct Lectura {
    pub hoja: String,
    pub filas: Vec<Fila>,
    pub avisos: Vec<String>,
}

/// Sin tildes, en mayúsculas y con un solo espacio entre palabras.
pub fn plain(s: &str) -> String {
    let t: String = s
        .to_uppercase()
        .chars()
        .map(|c| match c {
            'Á' => 'A', 'É' => 'E', 'Í' => 'I', 'Ó' => 'O', 'Ú' | 'Ü' => 'U',
            c => c,
        })
        .collect();
    t.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn tidy(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

enum Cell {
    Text(String),
    Number(f64),
}

impl Cell {
    fn text(&self) -> String {
        match self {
            Cell::Text(t) => tidy(t),
            Cell::Number(n) => n.to_string(),
        }
    }
    /// Un número, también si está escrito como texto con coma decimal.
    fn number(&self) -> Option<f64> {
        match self {
            Cell::Number(n) => Some(*n),
            Cell::Text(t) => t.trim().replace(',', ".").parse().ok(),
        }
        .filter(|n| n.is_finite())
    }
}

type Row = BTreeMap<u32, Cell>;

#[derive(Default)]
struct Columns {
    item: Option<u32>,
    codigo: u32,
    nombre: u32,
    accesorios: Option<u32>,
    cantidad: Option<u32>,
    peso: Option<u32>,
    ubicacion: Option<u32>,
}

/// La cabecera de una sección, si esta fila lo es.
fn header(row: &Row) -> Option<Columns> {
    let mut c = Columns::default();
    let (mut codigo, mut nombre) = (None, None);
    for (i, cell) in row {
        let Cell::Text(t) = cell else { continue };
        let t = plain(t);
        if t.contains("INVENTARIO") {
            codigo = codigo.or(Some(*i));
        } else if t.starts_with("DESCRIPCION") {
            nombre = nombre.or(Some(*i));
        } else if t == "ITEM" {
            c.item = Some(*i);
        } else if t.starts_with("ACCESORIO") {
            c.accesorios = Some(*i);
        } else if t.starts_with("CANTIDAD") {
            c.cantidad = Some(*i);
        } else if t.starts_with("PESO") && !t.contains("TOTAL") {
            c.peso = Some(*i);
        } else if t.starts_with("UBICACION") {
            c.ubicacion = Some(*i);
        }
    }
    (c.codigo, c.nombre) = (codigo?, nombre?);
    Some(c)
}

pub fn read(bytes: &[u8]) -> Result<Lectura> {
    let mut book: Xlsx<_> = Xlsx::new(Cursor::new(bytes)).context("no es una planilla de Excel")?;
    for hoja in book.sheet_names() {
        let (mut rows, mut cells) = (BTreeMap::<u32, Row>::new(), 0);
        let Ok(mut reader) = book.worksheet_cells_reader(&hoja) else { continue };
        while let Some(cell) = reader.next_cell()? {
            let (r, c) = cell.get_position();
            if r >= MAX_ROWS || c >= MAX_COLS {
                continue;
            }
            let v = match cell.get_value() {
                DataRef::String(s) => Cell::Text(s.clone()),
                DataRef::SharedString(s) => Cell::Text((*s).into()),
                DataRef::Int(n) => Cell::Number(*n as f64),
                DataRef::Float(n) => Cell::Number(*n),
                _ => continue,
            };
            if matches!(&v, Cell::Text(t) if t.trim().is_empty()) {
                continue;
            }
            cells += 1;
            if cells > MAX_CELLS {
                bail!("la planilla tiene demasiadas celdas");
            }
            rows.entry(r).or_default().insert(c, v);
        }
        let l = sections(hoja, &rows);
        if !l.filas.is_empty() {
            return Ok(l);
        }
    }
    bail!("no hay una tabla con «NRO. INVENTARIO» y «DESCRIPCIÓN»")
}

fn sections(hoja: String, rows: &BTreeMap<u32, Row>) -> Lectura {
    let mut out = Lectura { hoja, filas: vec![], avisos: vec![] };
    let mut title = String::new();
    let mut section: Option<(String, Columns)> = None;
    let (mut before, mut closed) = (0, false);
    for (&r, row) in rows {
        let gap = r > before + 1;
        before = r;
        if let Some(c) = header(row) {
            section = Some((std::mem::take(&mut title), c));
            closed = false;
            continue;
        }
        if row.len() == 1 {
            if let Some(Cell::Text(t)) = row.values().next() {
                title = tidy(t);
            }
        }
        let Some((name, c)) = &section else { continue };
        let get = |i: Option<u32>| i.and_then(|i| row.get(&i));
        let text = |i: Option<u32>| get(i).map(Cell::text).unwrap_or_default();
        let (codigo, nombre) = (text(Some(c.codigo)), text(Some(c.nombre)));
        // Una tabla termina en la fila vacía. Después de ella solo sigue lo que lleva número de ítem: el resto es el pie del formulario.
        let numbered = matches!(get(c.item), Some(Cell::Number(_)));
        closed = !numbered && (closed || gap);
        if codigo.is_empty() && nombre.is_empty() {
            continue;
        }
        let n = r + 1;
        if closed {
            if !codigo.is_empty() && !nombre.is_empty() && get(c.cantidad).is_some() {
                out.avisos.push(format!("Fila {n}: {codigo} está después de una fila vacía y sin número de ítem: no se importará."));
            }
            continue;
        }
        if codigo.is_empty() || nombre.is_empty() {
            let (what, other) = if codigo.is_empty() { ("número de inventario", nombre) } else { ("descripción", codigo) };
            out.avisos.push(format!("Fila {n}: «{other}» no tiene {what} y no se importará."));
            continue;
        }
        if let Some(twin) = out.filas.iter().find(|f| plain(&f.codigo) == plain(&codigo)) {
            out.avisos.push(format!("Fila {n}: {codigo} ya aparece en la fila {} y no se importará.", twin.fila));
            continue;
        }
        let cantidad = get(c.cantidad).and_then(Cell::number).filter(|q| *q >= 0.0 && q.fract() == 0.0).map(|q| q as i64);
        if let (None, Some(t)) = (cantidad, get(c.cantidad)) {
            out.avisos.push(format!("Fila {n}: {codigo} quedará sin cantidad, porque dice «{}».", t.text()));
        }
        let peso = get(c.peso).and_then(Cell::number).filter(|p| *p >= 0.0);
        if let (None, Some(t)) = (peso, get(c.peso)) {
            out.avisos.push(format!("Fila {n}: {codigo} quedará sin peso, porque dice «{}».", t.text()));
        }
        let accesorios = Some(text(c.accesorios)).filter(|t| !matches!(plain(t).as_str(), "NO" | "-" | "N/A")).unwrap_or_default();
        out.filas.push(Fila { fila: n, seccion: name.clone(), codigo, nombre, accesorios, cantidad, peso, ubicacion: text(c.ubicacion) });
    }
    out
}
