//! Contraste con figuras y archivos construidos fuera del programa
//! (Shapely, PROJ y Pillow, ver tools/generar_patrones.py) y con fórmulas cerradas.

use ranav_core::{
    calibrate, coords::{self, ParseOptions}, datum::{Datum, WGS84}, dem, export, geodesy, geomag, grid, import, model::*, navigation, patterns, photo, sky, utm,
};
use serde_json::{json, Value};
use std::f64::consts::PI;

fn data() -> Value {
    serde_json::from_str(include_str!("data/patrones.json")).unwrap()
}
fn f(v: &Value) -> f64 {
    v.as_f64().unwrap()
}
fn list<'a>(v: &'a Value, k: &str) -> &'a Vec<Value> {
    v[k].as_array().unwrap()
}
fn pos(v: &Value) -> Pos {
    Pos::new(f(&v[0]), f(&v[1]))
}
fn line(v: &Value) -> Vec<Pos> {
    v.as_array().unwrap().iter().map(pos).collect()
}
fn gap(a: &Pos, b: &Pos) -> f64 {
    geodesy::inverse(a, b).0
}
/// Diferencia de rumbos con signo, en −180..180.
fn turn(a: f64, b: f64) -> f64 {
    (b - a + 540.0).rem_euclid(360.0) - 180.0
}
fn unhex(v: &Value) -> Vec<u8> {
    v.as_str().unwrap().as_bytes().as_chunks::<2>().0.iter().map(|c| u8::from_str_radix(std::str::from_utf8(c).unwrap(), 16).unwrap()).collect()
}
#[track_caller]
fn same(got: &[Pos], want: &[Pos], tol: f64, what: &str) {
    assert_eq!(got.len(), want.len(), "{what}: cantidad de vértices");
    for (i, (a, b)) in got.iter().zip(want).enumerate() {
        assert!(gap(a, b) < tol, "{what}, vértice {i}: a {:.2} m", gap(a, b));
    }
}
const C: Pos = Pos { lat: -36.05, lon: -71.15, ele: None, acc: None, t: None };

#[test]
fn rastrillo_igual_al_calculado_con_shapely() {
    for r in list(&data(), "rastrillo") {
        let p = |n| Pattern::Rastrillo { polygon: line(&r["poligono"]), bearing: f(&r["rumbo"]), spacing_m: f(&r["separacion"]), searchers: n };
        let n = r["rescatistas"].as_u64().unwrap() as u32;
        let g = patterns::generate(&p(n), 0.0).unwrap();
        let want = list(r, "lineas");
        assert_eq!(g.lines.len(), want.len());
        for (i, (l, w)) in g.lines.iter().zip(want).enumerate() {
            assert_eq!((l.phase as u64, l.searcher as u64, l.done), (w["pasada"].as_u64().unwrap(), w["rescatista"].as_u64().unwrap(), false), "carril {i}");
            same(&l.points, &line(&w["puntos"]), 0.05, &format!("carril {i}"));
        }
        assert!((g.area_m2 - f(&r["area"])).abs() < 0.5, "{}", g.area_m2);
        let total: f64 = want.iter().map(|w| f(&w["largo"])).sum();
        assert!((g.length_m - total).abs() < 0.5, "{} {total}", g.length_m);
        // El equipo avanza al paso del carril más largo de cada pasada.
        let team: f64 = (0..g.phases as u64).map(|k| want.iter().filter(|w| w["pasada"] == k).map(|w| f(&w["largo"])).fold(0.0, f64::max)).sum();
        assert!((g.team_length_m - team).abs() < 0.5, "{} {team}", g.team_length_m);
        // Una sola persona recorre lo mismo en total, carril por carril.
        let solo = patterns::generate(&p(1), 0.0).unwrap();
        assert!((solo.length_m - total).abs() < 0.5 && solo.phases >= g.phases);
    }
}

#[test]
fn el_avance_reparte_lo_hecho_y_lo_pendiente() {
    let d = data();
    let r = &d["rastrillo"][0];
    let p = Pattern::Rastrillo { polygon: line(&r["poligono"]), bearing: 37.0, spacing_m: 25.0, searchers: 4 };
    let want = list(r, "lineas");
    let longest = |k: u64| want.iter().filter(|w| w["pasada"] == k).map(|w| f(&w["largo"])).fold(0.0, f64::max);
    let team: f64 = (0..6).map(longest).sum();
    for progress in [1.0, 33.0, 62.5, 99.0] {
        let g = patterns::generate(&p, progress).unwrap();
        for (i, w) in want.iter().enumerate() {
            let k = w["pasada"].as_u64().unwrap();
            let before: f64 = (0..k).map(longest).sum();
            let share = ((team * progress / 100.0 - before) / longest(k)).clamp(0.0, 1.0);
            let pts = line(&w["puntos"]);
            // Punto donde va cada rescatista, según la definición.
            let at = geodesy::direct(&pts[0], geodesy::inverse(&pts[0], &pts[1]).1, share * gap(&pts[0], &pts[1]));
            let mine: Vec<_> = g.lines.iter().filter(|l| l.phase as u64 == k && l.searcher as u64 == w["rescatista"].as_u64().unwrap()).collect();
            let expected: Vec<(bool, Vec<Pos>)> = match share {
                0.0 => vec![(false, pts)],
                1.0 => vec![(true, pts)],
                _ => vec![(true, vec![pts[0], at]), (false, vec![at, pts[1]])],
            };
            assert_eq!(mine.len(), expected.len(), "{progress}% carril {i}");
            for (l, (done, pts)) in mine.iter().zip(&expected) {
                assert_eq!(l.done, *done);
                same(&l.points, pts, 0.1, &format!("{progress}% carril {i}"));
            }
        }
    }
    let all = patterns::generate(&p, 100.0).unwrap();
    assert!(all.lines.len() == want.len() && all.lines.iter().all(|l| l.done));
}

#[test]
fn espiral_cumple_la_ecuacion_de_arquimedes() {
    for (clockwise, start, sep, radius) in [(true, 0.0, 10.0, 100.0), (false, 215.0, 23.0, 410.0)] {
        let p = |progress| patterns::generate(&Pattern::Espiral { center: C, spacing_m: sep, radius_m: radius, start_bearing: start, clockwise }, progress).unwrap();
        let g = p(0.0);
        let pts = &g.lines[0].points;
        assert!(gap(&pts[0], &C) < 1e-6 && (gap(pts.last().unwrap(), &C) - radius).abs() < 1e-3);
        for (i, w) in pts.windows(2).enumerate() {
            let (r, b) = geodesy::inverse(&C, &w[1]);
            let theta = 360.0 * r / sep * if clockwise { 1.0 } else { -1.0 };
            assert!(turn(start + theta, b).abs() < 0.01, "vértice {i}: {r} m, {b}°");
            // Tramos cortos: el dibujo no se aparta de la curva.
            let mid = Pos::new((w[0].lat + w[1].lat) / 2.0, (w[0].lon + w[1].lon) / 2.0);
            let half = (geodesy::inverse(&C, &w[0]).0 + r) / 2.0;
            assert!((gap(&C, &mid) - half).abs() < 0.0011 * radius, "vértice {i}");
        }
        let (a, t) = (sep / (2.0 * PI), 2.0 * PI * radius / sep);
        let exact = a / 2.0 * (t * t.hypot(1.0) + t.asinh());
        assert!((g.length_m / exact - 1.0).abs() < 0.001, "{} {exact}", g.length_m);
        assert!((g.area_m2 - PI * radius * radius).abs() < 1.0);
        assert!(g.outline.iter().all(|q| (gap(&C, q) - radius).abs() < 1e-3));
        let half = p(50.0);
        let done = half.lines.iter().find(|l| l.done).unwrap();
        assert!((geodesy::length(&done.points) / g.length_m - 0.5).abs() < 1e-4);
        assert!(gap(done.points.last().unwrap(), &half.lines.iter().find(|l| !l.done).unwrap().points[0]) < 1e-6);
    }
}

#[test]
fn abanico_cumple_radio_angulo_y_superficie() {
    let fan = |style, clockwise, angle, progress| {
        patterns::generate(&Pattern::Abanico { center: C, radius_m: 210.0, start_bearing: 340.0, angle, clockwise, spacing_m: 20.0, style }, progress).unwrap()
    };
    for (clockwise, sign) in [(true, 1.0), (false, -1.0)] {
        let g = fan(FanStyle::Arcos, clockwise, 110.0, 30.0);
        assert!((g.area_m2 - PI * 210.0 * 210.0 * 110.0 / 360.0).abs() < 1.0);
        // 10 arcos: 20, 40 … 200 m.
        assert!((g.length_m - 110_f64.to_radians() * 1100.0).abs() < 1.0, "{}", g.length_m);
        for i in 0..10 {
            for (l, (from, to)) in g.lines.iter().filter(|l| l.searcher == i).zip([(0.0, 33.0), (33.0, 110.0)]) {
                assert_eq!(l.done, from == 0.0);
                assert!(l.points.iter().all(|q| (gap(&C, q) - 20.0 * (i as f64 + 1.0)).abs() < 0.13), "arco {i}");
                for (q, at) in [(&l.points[0], from), (l.points.last().unwrap(), to)] {
                    assert!(turn(340.0 + sign * at, geodesy::inverse(&C, q).1).abs() < 0.05, "arco {i}");
                }
            }
        }
        // Lo cubierto es el 30% del sector y nace en el centro.
        assert!(gap(&g.covered[0], &C) < 1e-6);
        assert!((geodesy::area(&g.covered).0 / geodesy::area(&g.outline).0 - 0.3).abs() < 0.001);
        assert_eq!(g.labels[0].text, "33° de 110°");
        for (l, at) in g.labels.iter().zip([55.0, 0.0, 110.0]) {
            let (r, b) = geodesy::inverse(&C, &l.pos);
            assert!((r - 222.6).abs() < 0.01 && turn(340.0 + sign * at, b).abs() < 0.01, "{} {b}", l.text);
        }
        let ends: Vec<f64> = g.labels[1..].iter().map(|l| l.bearing.unwrap()).collect();
        assert_eq!(ends, [340.0, if clockwise { 90.0 } else { 230.0 }]);

        let r = fan(FanStyle::Radiales, clockwise, 110.0, 0.0);
        let pts = &r.lines[0].points;
        // La separación en el borde no supera la pedida: 110° de arco son 403 m → 21 pasos.
        let rim: Vec<f64> = pts.iter().filter(|q| gap(&C, q) > 1.0).map(|q| geodesy::inverse(&C, q).1).collect();
        assert!(pts.iter().all(|q| gap(&C, q) < 1e-6 || (gap(&C, q) - 210.0).abs() < 1e-3));
        for k in 0..=21 {
            let b = 340.0 + sign * 110.0 / 21.0 * f64::from(k);
            assert!(rim.iter().any(|x| turn(*x, b).abs() < 1e-6), "radio {k}");
        }
        assert!((r.length_m - (22.0 * 210.0 + 11.0 * 110_f64.to_radians() * 210.0 / 21.0)).abs() < 1.0, "{}", r.length_m);
    }
    let full = fan(FanStyle::Arcos, true, 360.0, 0.0);
    assert!(full.covered.is_empty() && full.labels.len() == 1 && full.labels[0].text == "360°");
    assert!((geodesy::area(&full.outline).0 / (PI * 210.0 * 210.0) - 1.0).abs() < 0.002, "el círculo completo no lleva muesca al centro");
}

#[test]
fn cuadrado_y_corredor_iguales_a_shapely() {
    let d = data();
    for r in list(&d, "cuadrado") {
        let g = patterns::generate(&Pattern::Cuadrado {
            center: C, spacing_m: f(&r["separacion"]), legs: r["tramos"].as_u64().unwrap() as u32, start_bearing: f(&r["rumbo"]), clockwise: r["horario"] == true,
        }, 0.0).unwrap();
        same(&g.lines[0].points, &line(&r["puntos"]), 0.02, "cuadrado");
        assert!((g.length_m - f(&r["largo"])).abs() < 0.01 && (g.area_m2 - f(&r["area"])).abs() < 0.5);
        assert!((geodesy::area(&g.outline).0 - f(&r["area"])).abs() < 1.0, "el contorno encierra la superficie informada");
    }
    for r in list(&d, "corredor") {
        let g = patterns::generate(&Pattern::Corredor {
            path: line(&r["senda"]), spacing_m: f(&r["separacion"]), searchers: r["rescatistas"].as_u64().unwrap() as u32,
        }, 0.0).unwrap();
        for (i, (l, w)) in g.lines.iter().zip(list(r, "lineas")).enumerate() {
            assert_eq!(l.searcher, i);
            same(&l.points, &line(w), 0.05, &format!("corredor, rescatista {i}"));
        }
        assert_eq!(g.lines.len(), list(r, "lineas").len());
        assert!((g.area_m2 - f(&r["area"])).abs() < 1.0);
    }
    // Senda recta: la faja dibujada mide exactamente largo × ancho.
    let g = patterns::generate(&Pattern::Corredor { path: vec![C, geodesy::direct(&C, 70.0, 1500.0)], spacing_m: 12.0, searchers: 5 }, 0.0).unwrap();
    assert!((geodesy::area(&g.outline).0 - 1500.0 * 60.0).abs() < 1.0, "{}", geodesy::area(&g.outline).0);
    assert_eq!(g.summary, "5 en línea, faja de 60 m");
}

#[test]
fn cuadricula_igual_a_proj() {
    for r in list(&data(), "cuadricula") {
        let b: Vec<f64> = list(r, "caja").iter().map(f).collect();
        let step = f(&r["paso"]);
        let g = grid::utm_grid(b[0], b[1], b[2], b[3], step, 19, Datum::Wgs84).unwrap();
        let want: Vec<(&str, &Value)> = list(r, "este").iter().map(|v| ("E", v)).chain(list(r, "norte").iter().map(|v| ("N", v))).collect();
        assert_eq!(g.len(), want.len());
        for (l, (axis, w)) in g.iter().zip(want) {
            assert_eq!((l.axis, l.value), (axis, f(&w["valor"])));
            assert_eq!(l.label, if step == 1000.0 { format!("{}", l.value / 1000.0) } else { format!("{}", l.value) });
            assert!(gap(&l.points[0], &pos(&w["desde"])) < 0.001 && gap(l.points.last().unwrap(), &pos(&w["hasta"])) < 0.001, "{axis} {}", l.label);
        }
    }
    for (w, s, e, n, step) in [(-71.0, -36.0, -71.1, -35.9, 1000.0), (-71.1, -35.9, -71.0, -36.0, 1000.0), (-71.1, -36.0, -71.0, -35.9, 1.0), (-71.1, -36.0, -71.0, -35.9, 10.0)] {
        assert!(grid::utm_grid(w, s, e, n, step, 19, Datum::Wgs84).is_err());
    }
}

#[test]
fn elevacion_desde_teselas_png() {
    for t in list(&data(), "terrarium") {
        let (side, h) = dem::decode_terrarium(&unhex(&t["png"])).unwrap();
        assert_eq!(side, 2);
        assert_eq!(h.iter().map(|x| f64::from(*x)).collect::<Vec<_>>(), list(t, "alturas").iter().map(f).collect::<Vec<_>>());
    }
    assert!(dem::decode_terrarium(b"no es un png").is_err());
}

#[test]
fn metadatos_de_fotos() {
    for t in list(&data(), "fotos") {
        let (m, n) = (photo::read_meta(&unhex(&t["jpg"])), &t["caso"]);
        for (got, k) in [(m.lat, "lat"), (m.lon, "lon"), (m.ele, "alt"), (m.heading, "rumbo")] {
            assert_eq!(got.is_some(), !t[k].is_null(), "{n}: {k} = {got:?}");
            assert!(got.is_none_or(|x| (x - f(&t[k])).abs() < 1e-6), "{n}: {k} = {got:?}");
        }
        assert_eq!(m.taken_local.as_deref(), t["hora"].as_str(), "{n}");
    }
}

#[test]
fn calibracion_detecta_puntos_malos() {
    let at = |x: f64, y: f64| {
        let (lat, lon) = utm::inverse(&WGS84, 19, true, 265_000.0 + 2.5 * x, 6_035_000.0 - 2.5 * y);
        ControlPoint { x, y, lat, lon }
    };
    let (w, h) = (4000.0, 3000.0);
    // Casi en línea: 20 px de desvío en una hoja de 4.000 no alcanzan; 400 px sí.
    assert!(calibrate::affine(&[at(100., 100.), at(2000., 1520.), at(3900., 2900.)], w, h).is_err());
    let ok = calibrate::affine(&[at(100., 100.), at(2000., 1900.), at(3900., 2900.)], w, h).unwrap();
    assert!(ok.rms_m < 0.01 && ok.warnings == ["Con 3 puntos no se puede comprobar el error: agrega un cuarto"]);
    // Alineados sobre un borde, en ambas direcciones.
    assert!(calibrate::affine(&[at(100., 500.), at(2000., 510.), at(3900., 495.)], w, h).is_err());
    assert!(calibrate::affine(&[at(500., 100.), at(510., 1500.), at(495., 2900.)], w, h).is_err());
    // Coordenadas de dos puntos cruzadas entre sí: la hoja queda reflejada.
    let mut c = [at(100., 100.), at(3900., 100.), at(3900., 2900.), at(100., 2900.)];
    let (a, b) = (c[0].clone(), c[1].clone());
    (c[0].lat, c[0].lon, c[1].lat, c[1].lon) = (b.lat, b.lon, a.lat, a.lon);
    let (a, b) = (c[2].clone(), c[3].clone());
    (c[2].lat, c[2].lon, c[3].lat, c[3].lon) = (b.lat, b.lon, a.lat, a.lon);
    assert!(calibrate::affine(&c, w, h).unwrap().warnings.iter().any(|x| x.contains("reflejada")));
}

#[test]
fn textos_de_coordenadas_exactos() {
    let get = |lat: f64, lon: f64| coords::format_all(lat, lon, None).into_iter().map(|x| (x.id, x.text)).collect::<Vec<_>>();
    // UTM, MGRS y datums: vectores de PROJ y mgrs. Sexagesimales: 0,8467° = 50,802' = 50' 48,12".
    assert_eq!(get(-35.8467, -71.5936), [
        ("utm", "19H 265768 E 6029949 N".to_string()), ("mgrs", "19H BA 65768 29948".into()), ("dd", "-35.846700, -71.593600".into()),
        ("dm", "35° 50.802' S  071° 35.616' W".into()), ("dms", "35° 50' 48.1\" S  071° 35' 37.0\" W".into()),
        ("utm_psad56", "19H 265950 E 6030320 N".into()), ("utm_sad69", "19H 265827 E 6029974 N".into()),
    ]);
    let madrid = get(40.4168, -3.7038);
    assert_eq!(madrid.len(), 5, "sin datums chilenos fuera de Chile");
    assert_eq!(madrid[3].1, "40° 25.008' N  003° 42.228' W");
    assert_eq!((get(-35.0, 150.0).len(), get(-34.0, 19.0).len(), get(10.0, -71.0).len()), (5, 5, 5), "misma latitud o longitud que Chile no basta");
}

#[test]
fn interpreta_hemisferios_signos_y_limites() {
    let p = |t: &str| coords::parse(t, ParseOptions::default()).unwrap_or_else(|e| panic!("{t}: {e}"));
    for (t, lat, lon) in [
        ("40.4168 N 3.7038 E", 40.4168, 3.7038), ("40.4168 NORTE 3.7038 OESTE", 40.4168, -3.7038), ("N 40 25.008 E 3 42.228", 40.4168, 3.7038),
        ("-35.8467, 71.5936", -35.8467, 71.5936), ("90 S 180 W", -90.0, -180.0), ("-35.5\n-71.25", -35.5, -71.25), ("30T 440290.458 4474257.382", 40.4168, -3.7038),
        ("35 S 71 O", -35.0, -71.0), ("-35, -71", -35.0, -71.0), ("-35° 50' 48.12\" -71° 35.616'", -35.8467, -71.5936), ("-35° 50.802' -71° 35' 36.96\"", -35.8467, -71.5936), ("−35.8467 −71.5936", -35.8467, -71.5936), ("Está en -35.8467, -71.5936.", -35.8467, -71.5936),
    ] {
        let r = p(t);
        assert!((r.lat - lat).abs() < 1e-5 && (r.lon - lon).abs() < 1e-5, "{t}: {} {}", r.lat, r.lon);
    }
    for t in ["35.8467 71.5936 10", "90.1 S 71 W", "19H E 265768 N 6029949 N 5", "35.5 30.2 -71.5 10.1"] {
        assert!(coords::parse(t, ParseOptions::default()).is_err(), "aceptó «{t}»");
    }
    // Cerca del ecuador el norte tiene menos de 7 cifras: mandan el orden y las letras.
    for t in ["18N 500000 200000", "18N 500000 E 200000 N", "18N 200000 N 500000 E", "18N E 500000 N 200000", "18N N 200000 E 500000"] {
        let r = p(t);
        let u = coords::utm_of(r.lat, r.lon, Datum::Wgs84, Some(18));
        assert!((u.easting - 500_000.0).abs() < 0.01 && (u.northing - 200_000.0).abs() < 0.01 && !u.south, "{t}: {} {}", u.easting, u.northing);
    }
    // Se informa con qué datum se leyó.
    assert!(p("SAD69 265827 6029974").detected.contains("SAD69") && p("265768 6029949").detected.contains("WGS84"));
    // Datum chileno fuera de Chile: no se inventa una conversión.
    assert!(coords::parse("PSAD56 -16.5 -70", ParseOptions::default()).is_err());
    assert!((p("PSAD56 -53.16 -70.9").lat + 53.16).abs() < 0.01);
    // MGRS de 100 m: se usa el centro del cuadrado y se declara su tamaño.
    let r = p("19H BA 657 299");
    let u = coords::utm_of(r.lat, r.lon, Datum::Wgs84, None);
    assert!((u.easting - 265_750.0).abs() < 0.01 && (u.northing - 6_029_950.0).abs() < 0.01 && r.precision_m == 100.0);
    // Hemisferio norte, valores de la biblioteca mgrs.
    for (t, lat, lon) in [("18N WH 00000 00060", 1.81, -75.0), ("30T VK 40290 74257", 40.4168, -3.7038)] {
        let r = p(t);
        assert!(gap(&Pos::new(r.lat, r.lon), &Pos::new(lat, lon)) < 1.5, "{t}: {} {}", r.lat, r.lon);
    }
    let r = p("19H BA 65768 29948");
    assert!((coords::utm_of(r.lat, r.lon, Datum::Wgs84, None).easting - 265_768.0).abs() < 0.01);
    let u = coords::utm_of(-35.8467, -71.5936, Datum::Wgs84, None);
    assert_eq!(utm::to_mgrs(-35.8467, &u, 3).unwrap(), "19H BA 657 299");
    for t in ["0H BA 657 299", "61H BA 657 299"] {
        assert!(coords::parse(t, ParseOptions::default()).is_err(), "{t}");
    }
}

#[test]
fn corte_de_visuales_avisa_y_rechaza() {
    let base = geodesy::direct(&C, 90.0, 1000.0);
    let sight = |t: &Pos| (geodesy::inverse(&C, t).1, geodesy::inverse(&base, t).1);
    // Objetivo a la distancia que da 25°, 35° y 90° de corte.
    for (dist, bearing, warn) in [(2255.0, 13.0, true), (1586.0, 17.5, false), (707.1, 45.0, false)] {
        let t = geodesy::direct(&C, bearing, dist);
        let (b1, b2) = sight(&t);
        let r = navigation::intersect(&C, b1, &base, b2).unwrap();
        assert!(gap(&r.pos, &t) < 0.5 && (r.cut_angle - turn(b2, b1).abs()).abs() < 0.05, "{} {}", gap(&r.pos, &t), r.cut_angle);
        assert_eq!(!r.warnings.is_empty(), warn, "{}", r.cut_angle);
    }
    // Un corte absurdo por lo lejos se rechaza; a 90 km todavía se acepta.
    for (km, ok) in [(90.0, true), (110.0, false)] {
        let far = geodesy::direct(&C, 45.0, km * 1000.0);
        let other = geodesy::direct(&C, 90.0, 60_000.0);
        assert_eq!(navigation::intersect(&C, geodesy::inverse(&C, &far).1, &other, geodesy::inverse(&other, &far).1).is_ok(), ok, "{km} km");
    }
    // El contrarrumbo devuelve al punto de partida.
    for b in [10.0, 200.0, 355.0] {
        let to = geodesy::direct(&C, b, 5000.0);
        let l = navigation::leg(&C, &to, 1_798_243_200_000.0);
        assert!(turn(l.back_bearing, geodesy::inverse(&to, &C).1).abs() < 0.05 && (0.0..360.0).contains(&l.back_bearing), "{b}: {}", l.back_bearing);
    }
    let t = geodesy::direct(&C, 45.0, 707.1);
    let (b1, b2) = sight(&t);
    // Una visual al revés no se corta por delante, sea la primera o la segunda.
    assert!(navigation::intersect(&C, b1 + 180.0, &base, b2).is_err());
    assert!(navigation::intersect(&C, b1, &base, b2 + 180.0).is_err());
}

#[test]
fn tiempo_y_duracion() {
    let at = |m: f64, ele: f64, t: i64| Pos { ele: Some(ele), t: Some(t), ..geodesy::direct(&C, 10.0, m) };
    let s = navigation::stats(&[vec![at(0., 1000., 0), at(3000., 1200., 1_800_000)], vec![at(5000., 1100., 3_000_000), at(6000., 1100., 3_600_000)]], navigation::Pace::default());
    // 4 km a 4 km/h y 200 m a 500 m/h; el salto entre tramos no suma.
    assert!((s.distance_m - 4000.0).abs() < 1e-3 && (s.time_h - 1.4).abs() < 1e-6, "{}", s.time_h);
    assert_eq!((s.ascent_m, s.descent_m, s.min_ele, s.max_ele, s.duration_ms), (200.0, 0.0, Some(1000.0), Some(1200.0), Some(3_600_000)));
    assert!(geomag::model_valid(2025.0) && geomag::model_valid(2029.9) && !geomag::model_valid(2030.1) && !geomag::model_valid(2024.9));
}

fn ent(id: &str, data: Value) -> Entity {
    Entity { id: id.into(), op_id: "op".into(), updated_at: 1, updated_by: String::new(), deleted: false, rev: 0, data: serde_json::from_value(data).unwrap() }
}

#[test]
fn contenido_exacto_de_las_exportaciones() {
    let t = 1_798_243_200_000_i64; // 2026-12-26T00:00:00Z
    let p = |lat: f64, lon: f64, m: i64| json!({"lat": lat, "lon": lon, "ele": 900.0, "t": t + m * 60_000});
    let ents = [
        ent("op", json!({"kind":"operation","name":"Op Uno","created_at":t})),
        ent("w", json!({"kind":"waypoint","name":"Mochila","pos":{"lat":-35.9,"lon":-71.3},"category":"indicio","notes":"","created_at":t})),
        ent("r", json!({"kind":"route","name":"Acceso","points":[{"lat":-35.9,"lon":-71.3},{"lat":-35.91,"lon":-71.31}],"created_at":t})),
        ent("t", json!({"kind":"track","name":"Eq 1","segments":[[p(-35.9,-71.3,0),p(-35.9,-71.31,5)],[p(-35.92,-71.3,9)],[p(-35.92,-71.3,10),p(-35.93,-71.3,12)]],"created_at":t})),
        ent("s", json!({"kind":"search","name":"R1","pattern":{"type":"rastrillo","polygon":[{"lat":-35.9,"lon":-71.3},{"lat":-35.9,"lon":-71.299},{"lat":-35.901,"lon":-71.299}],"bearing":0.0,"spacing_m":20.0,"searchers":2},
            "progress":50.0,"status":"en_curso","sweep_width_m":20.0,"team":"Alfa","notes":"Matorral denso","created_at":t})),
        ent("0a-f1", json!({"kind":"photo","name":"Huella","pos":{"lat":-35.95,"lon":-71.35},"notes":"Bota 42","created_at":t})),
    ];
    let gpx = export::gpx(&ents).unwrap();
    for x in ["<metadata><name>Op Uno</name></metadata>", "<sym>Pin, Yellow</sym>", "<type>Indicio</type>", "<time>2026-12-26T00:05:00Z</time>", "POD teórica: 63%", "Equipo: Alfa", "\nMatorral denso</desc>", "<wpt lat=\"-35.95000000\" lon=\"-71.35000000\"><time>2026-12-26T00:00:00Z</time><name>Huella</name><desc>Bota 42</desc>"] {
        assert!(gpx.contains(x), "falta {x}\n{gpx}");
    }
    assert!(gpx.contains("<wpt lat=\"-35.90000000\" lon=\"-71.30000000\"><time>2026-12-26T00:00:00Z</time>"));
    // La hora de cada punto sobrevive a la vuelta.
    let back = import::import("a.gpx", gpx.as_bytes(), 0).unwrap();
    let Some(Payload::Track { segments, .. }) = back.iter().find(|x| x.name() == "Eq 1") else { panic!() };
    assert_eq!(segments.iter().flatten().map(|q| q.t.unwrap() - t).collect::<Vec<_>>(), [0, 300_000, 540_000, 600_000, 720_000]);
    let Some(Payload::Waypoint { created_at, pos, .. }) = back.iter().find(|x| x.name() == "Mochila") else { panic!() };
    assert_eq!((*created_at, pos.t), (t, None));

    let kml = export::kml(&ents).unwrap();
    assert!(kml.contains("<Folder><name>Recorridos</name>") && kml.contains("-71.30000000,-35.90000000,900.0 -71.31000000,-35.90000000,900.0"));

    // Con 50% de avance: 3 pasadas de 2; la primera hecha, la segunda partida.
    let part = |name: &str| {
        let s = kml.split_once(&format!("<Placemark><name>{name}</name>")).unwrap().1.split_once("</Placemark>").unwrap().0;
        s.split("<coordinates>").skip(1).map(|c| c.split('<').next().unwrap().split([' ', ',']).map(|x| x.parse::<f64>().unwrap()).collect::<Vec<_>>()).collect::<Vec<_>>()
    };
    let (done, left) = (part("Recorrido"), part("Pendiente"));
    let (first, last) = (-71.299_943_1, -71.299_056_9);
    assert!(done.iter().any(|l| (l[0] - first).abs() < 1e-6) && !left.iter().any(|l| (l[0] - first).abs() < 1e-6), "{done:?}");
    assert!(left.iter().any(|l| (l[0] - last).abs() < 1e-6) && !done.iter().any(|l| (l[0] - last).abs() < 1e-6), "{left:?}");
    let area = ent("a", json!({"kind":"area","name":"A","ring":[{"lat":-35.9,"lon":-71.3},{"lat":-35.9,"lon":-71.29},{"lat":-35.91,"lon":-71.29}],"team":"Bravo","priority":"alta","notes":"Quebrada","created_at":t}));
    assert!(export::gpx(&[area]).unwrap().contains("<desc>Estado: Planificada\nEquipo: Bravo\nPrioridad: alta\nQuebrada</desc>"));
    assert!(gpx.contains("Rastrillo · 5 carriles cada 20 m en 3 pasadas\nEstado: En curso · avance 50%\nSuperficie: 0.50 ha"));

    let gj: Value = serde_json::from_str(&export::geojson(&ents).unwrap()).unwrap();
    let get = |id: &str| gj["features"].as_array().unwrap().iter().find(|x| x["id"] == id).unwrap().clone();
    // Un tramo de un solo punto no es una línea válida.
    assert_eq!(get("t")["geometry"]["coordinates"], json!([[[-71.3,-35.9,900.0],[-71.31,-35.9,900.0]],[[-71.3,-35.92,900.0],[-71.3,-35.93,900.0]]]));
    // La búsqueda lleva su contorno y todas sus líneas, con el resumen legible.
    let s = get("s");
    let kinds: Vec<&str> = s["geometry"]["geometries"].as_array().unwrap().iter().map(|g| g["type"].as_str().unwrap()).collect();
    assert_eq!((kinds, s["geometry"]["geometries"][1]["coordinates"].as_array().unwrap().len()), (vec!["Polygon", "MultiLineString"], 7));
    assert!(s["properties"]["resumen"].as_str().unwrap().contains("5 carriles cada 20 m"));
    // RFC 7946: anillo exterior antihorario y cerrado, venga como venga.
    for ring in [json!([[-35.9,-71.3],[-35.9,-71.29],[-35.91,-71.29]]), json!([[-35.91,-71.29],[-35.9,-71.29],[-35.9,-71.3]])] {
        let pts: Vec<Value> = ring.as_array().unwrap().iter().map(|q| json!({"lat": q[0], "lon": q[1]})).collect();
        let g: Value = serde_json::from_str(&export::geojson(&[ent("a", json!({"kind":"area","name":"A","ring":pts,"created_at":t}))]).unwrap()).unwrap();
        let r = line(&g["features"][0]["geometry"]["coordinates"][0]);
        let twice: f64 = r.windows(2).map(|w| w[0].lat * w[1].lon - w[1].lat * w[0].lon).sum();
        assert!(r.len() == 4 && r[0].lat == r[3].lat && r[0].lon == r[3].lon && twice > 0.0, "{r:?}");
    }

    let (kmz, _) = export::export("kmz", &ents, &[("0a-f1".into(), vec![0xFF, 0xD8, 7])]).unwrap();
    let mut z = zip::ZipArchive::new(std::io::Cursor::new(kmz)).unwrap();
    let mut doc = String::new();
    std::io::Read::read_to_string(&mut z.by_name("doc.kml").unwrap(), &mut doc).unwrap();
    assert!(doc.contains("fotos/0a-f1.jpg") && z.by_name("fotos/0a-f1.jpg").unwrap().size() == 3);

    let (csv, mime) = export::export("csv", &ents, &[]).unwrap();
    assert!(mime.starts_with("text/csv") && export::export("xls", &ents, &[]).is_err());
    let csv = String::from_utf8(csv).unwrap();
    let rows: Vec<&str> = csv.trim_start_matches('\u{FEFF}').lines().collect();
    assert_eq!(rows.len(), 5, "{csv}");
    assert!(rows[1].starts_with("punto;\"Mochila\";\"Indicio\";-35.900000;-71.300000;;19S;") && rows[1].contains(";2026-12-26T00:00:00Z;"), "{}", rows[1]);
    assert!(rows[3].starts_with("ruta;\"Acceso #2\";\"\";-35.910000;-71.310000;"), "{}", rows[3]);
}

#[test]
fn importa_archivos_de_otros_programas() {
    let gpx = r#"<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="otro">
        <trk><name>Con tipo ajeno</name><type>Hiking</type><trkseg><trkpt lat="-35.9" lon="-71.3"/><trkpt lat="-35.91" lon="-71.3"/><trkpt lat="-35.9" lon="-71.3"/></trkseg></trk>
        <trk><name>Vacío</name></trk></gpx>"#;
    let v = import::import("Ruta.GPX", gpx.as_bytes(), 7).unwrap();
    assert!(matches!(&v[..], [Payload::Track { name, segments, created_at: 7, .. }] if name == "Con tipo ajeno" && segments[0].len() == 3), "{v:?}");
    let kml = r#"<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark><name>P</name><description><![CDATA[<b>Agua</b><br>5 > 3]]></description>
        <Point><coordinates>-71.3,-35.9,0</coordinates></Point></Placemark></Document></kml>"#;
    let v = import::import("a.kml", kml.as_bytes(), 7).unwrap();
    assert!(matches!(&v[..], [Payload::Waypoint { pos, notes, .. }] if pos.ele.is_none() && pos.lat == -35.9 && notes == "Agua\n5 > 3"), "{v:?}");
    let gj = r#"{"type":"Feature","properties":{"nombre":"Cuarteles"},"geometry":{"type":"MultiPolygon","coordinates":[[[[-71.3,-35.9],[-71.2,-35.9],[-71.2,-35.8],[-71.3,-35.9]]],[[[-71.1,-35.9],[-71.0,-35.9],[-71.0,-35.8],[-71.1,-35.9]]]]}}"#;
    let v = import::import("a.geojson", gj.as_bytes(), 7).unwrap();
    assert!(matches!(&v[..], [Payload::Area { ring: a, .. }, Payload::Area { ring: b, name, .. }] if a.len() == 3 && b[0].lon == -71.1 && name == "Cuarteles"), "{v:?}");
}

#[test]
fn valida_lo_que_llega_por_la_red() {
    let v = |d: Value| serde_json::from_value::<Payload>(d).unwrap().validate();
    let c = |n: usize| (0..n).map(|i| json!({"lat": -35.0 - i as f64 * 1e-7, "lon": -71.0})).collect::<Vec<_>>();
    assert!(v(json!({"kind":"route","name":"r","points":c(1),"created_at":1})).is_err());
    assert!(v(json!({"kind":"route","name":"r","points":c(2),"created_at":1})).is_ok());
    assert!(v(json!({"kind":"route","name":"r","points":c(200_001),"created_at":1})).is_err());
    assert!(v(json!({"kind":"area","name":"a","ring":c(2),"created_at":1})).is_err());
    assert!(v(json!({"kind":"track","name":"t","segments":[c(150_000), c(60_000)],"created_at":1})).is_err());
    let chart = |n| v(json!({"kind":"overlay","name":"c","mime":"image/png","width":10.0,"height":10.0,"control":[],"corners":c(n),"created_at":1}));
    assert!(chart(3).is_err() && chart(5).is_err() && chart(4).is_ok());
    assert!(v(json!({"kind":"waypoint","name":"x".repeat(201),"pos":{"lat":-35,"lon":-71},"created_at":1})).is_err());
    assert!(v(json!({"kind":"waypoint","name":"x","pos":{"lat":-91,"lon":-71},"created_at":1})).is_err());
}

/// Contra PyEphem (tools/generar_cielo.py): 6 lugares, de Arica a la Antártica, y 9 fechas.
#[test]
fn horas_de_luz_y_luna() {
    let cases: Vec<Value> = serde_json::from_str(include_str!("data/cielo.json")).unwrap();
    assert_eq!(cases.len(), 54);
    for c in &cases {
        let s = sky::sky(f(&c["lat"]), f(&c["lon"]), f(&c["medianoche"]));
        for (name, ours) in [("alba", s.dawn), ("salida", s.sunrise), ("mediodia", Some(s.noon)), ("puesta", s.sunset), ("ocaso", s.dusk)] {
            assert_eq!(ours.is_some(), !c[name].is_null(), "{name} {c}");
            if let Some(t) = ours {
                assert!((t - f(&c[name])).abs() < 60_000.0, "{name}: {} s, {c}", (t - f(&c[name])) / 1000.0);
            }
        }
        assert!((s.moon - f(&c["luna"])).abs() < 0.01, "luna {} {c}", s.moon);
        // A menos de medio día de la luna nueva o llena el sentido no se distingue.
        if (0.01..0.99).contains(&s.moon) {
            assert_eq!(s.waxing, c["creciente"].as_bool().unwrap(), "{c}");
        }
    }
}
