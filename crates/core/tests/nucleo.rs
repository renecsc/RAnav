use ranav_core::{
    calibrate, coords::{self, ParseOptions}, datum::{Datum, WGS84}, export, geodesy, geomag, grid, import, model::*, navigation, patterns, utm,
};
use serde_json::{json, Value};

fn vectors() -> Vec<Value> {
    serde_json::from_str(include_str!("data/vectores.json")).unwrap()
}
fn f(v: &Value) -> f64 {
    v.as_f64().unwrap()
}
const LINARES: Pos = Pos { lat: -35.8467, lon: -71.5936, ele: None, acc: None, t: None };

#[test]
fn utm_coincide_con_proj() {
    for v in vectors() {
        let (lat, lon) = (f(&v["lat"]), f(&v["lon"]));
        let u = utm::forward(&WGS84, lat, lon, utm::zone_for(lon), lat < 0.0);
        let n = &v["nombre"];
        assert_eq!(u64::from(u.zone), v["zona"].as_u64().unwrap(), "{n}");
        assert!((u.easting - f(&v["utm"][0])).abs() < 0.001, "{n} E {}", u.easting);
        assert!((u.northing - f(&v["utm"][1])).abs() < 0.001, "{n} N {}", u.northing);
        assert!((u.convergence - f(&v["convergencia"])).abs() < 1e-5, "{n} conv {}", u.convergence);
        assert!((u.scale - f(&v["escala"])).abs() < 1e-7, "{n} k {}", u.scale);
        let (la, lo) = utm::inverse(&WGS84, u.zone, u.south, u.easting, u.northing);
        assert!((la - lat).abs() < 1e-9 && (lo - lon).abs() < 1e-9, "{n} inversa");
    }
}

#[test]
fn datums_chilenos_coinciden_con_epsg() {
    for v in vectors() {
        for (k, d) in [("psad56", Datum::Psad56), ("sad69", Datum::Sad69)] {
            let Some(r) = v[k].as_array() else { continue };
            let (lat, lon) = (f(&v["lat"]), f(&v["lon"]));
            let u = coords::utm_of(lat, lon, d, None);
            assert!((u.easting - f(&r[0])).abs() < 0.01 && (u.northing - f(&r[1])).abs() < 0.01, "{} {k}: {} {}", v["nombre"], u.easting, u.northing);
            let (a, b) = d.from_wgs84(lat, lon);
            let (la, lo) = d.to_wgs84(a, b);
            // La altura elipsoidal se ignora: la ida y vuelta admite centímetros.
            assert!(geodesy::inverse(&Pos::new(lat, lon), &Pos::new(la, lo)).0 < 0.05, "{} {k} vuelta", v["nombre"]);
        }
    }
}

#[test]
fn mgrs_ida_y_vuelta() {
    for v in vectors() {
        let (lat, lon) = (f(&v["lat"]), f(&v["lon"]));
        let m = utm::to_mgrs(lat, &coords::utm_of(lat, lon, Datum::Wgs84, None), 5).unwrap();
        assert_eq!(m.replace(' ', ""), v["mgrs"].as_str().unwrap());
        let p = coords::parse(&m, ParseOptions::default()).unwrap();
        assert!(geodesy::inverse(&Pos::new(lat, lon), &Pos::new(p.lat, p.lon)).0 < 1.5, "{m}");
    }
}

#[test]
fn declinacion_coincide_con_wmm() {
    for v in vectors() {
        for d in v["declinacion"].as_array().unwrap() {
            let x = geomag::declination(f(&v["lat"]), f(&v["lon"]), f(&d[1]), f(&d[0]));
            assert!((x - f(&d[2])).abs() < 0.01, "{} {d}: {x}", v["nombre"]);
        }
    }
    assert!((geomag::decimal_year(1_798_243_200_000.0) - 2026.98).abs() < 0.01);
}

#[test]
fn geodesicas_coinciden_con_proj() {
    for v in vectors().iter().skip(1) {
        let (d, az) = geodesy::inverse(&LINARES, &Pos::new(f(&v["lat"]), f(&v["lon"])));
        assert!((d - f(&v["desde_linares"][1])).abs() < 0.01);
        assert!((az - f(&v["desde_linares"][0])).abs() < 1e-6);
    }
}

#[test]
fn lee_coordenadas_como_se_escriben_en_terreno() {
    let linares = [
        "-35.8467, -71.5936", "-35.8467 -71.5936", "-35,8467 -71,5936", "-35,8467; -71,5936", "35.8467 S 71.5936 O",
        "35.8467S, 71.5936W", "S 35.8467 W 71.5936", "S35.8467 O71.5936", "35.8467 71.5936", "Lat -35.8467 Lon -71.5936",
        "Lon -71.5936 Lat -35.8467", "71.5936 O 35.8467 S", "35° 50.802' S 71° 35.616' O", "35°50.802'S 71°35.616'W",
        "S35 50.802 W71 35.616", "35 50 48.12 S 71 35 36.96 O", "35º 50' 48.12\" S, 71º 35' 36.96\" O",
        "35° 50’ 48,12’’ S 71° 35’ 36,96’’ O", "35°50′48.12″S 71°35′36.96″W", "35° 50.802' S 71° 35' 36.96\" O",
        "-35° 50' 48.12\" -71° 35' 36.96\"", "35-50-48.12 S 71-35-36.96 W",
        "19H 265768 6029949", "19 H 265768 6029949", "19S 265768 6029949", "19H 265768 E 6029949 N", "265768 6029949",
        "265768 E 6029949 N 19S", "E 265768 N 6029949", "19S E 265768 N 6029949", "N 6029949 E 265768", "6029949 265768",
        "Huso 19 Sur 265.768 6.029.949", "UTM 19H E:265768 N:6029949", "19 N 6029949 E 265768", "265768mE 6029949mN 19H",
        "19H BA 65768 29948", "19HBA6576829948", "PSAD56 19H 265950 6030320", "19S 265950 6030320 PSAD-56", "SAD69 265827 6029974",
    ];
    for t in linares {
        let p = coords::parse(t, ParseOptions::default()).unwrap_or_else(|e| panic!("{t}: {e}"));
        let d = geodesy::inverse(&LINARES, &Pos::new(p.lat, p.lon)).0;
        assert!(d < 12.0, "{t} → {:?} a {d:.0} m", p);
    }
}

#[test]
fn rechaza_coordenadas_dudosas() {
    for t in [
        "", "hola", "-35.8467", "35° 75' S 71° 10' O", "95.1, -71", "-35.8, -235.8", "35.846.700 -71", "35.84 S 71.59", "35.8 S 71.5 S",
        "61H 265768 6029949", "19H 65768 6029949", "19HZZ1234512345", "19H BA 123 4567", "PSAD56 40.4 -3.7", "35.5 50.2 S 71 35 O",
        "1 2 3 4 5 6 7 8", "19H 265768", "99999999999 9999999999",
    ] {
        assert!(coords::parse(t, ParseOptions::default()).is_err(), "aceptó «{t}»: {:?}", coords::parse(t, ParseOptions::default()));
    }
    // Lo que se asume, se avisa.
    for t in ["35.8467 71.5936", "265768 6029949", "19H BA 657 299"] {
        assert!(!coords::parse(t, ParseOptions::default()).unwrap().warnings.is_empty(), "{t}");
    }
}

#[test]
fn formatos_no_muestran_sesenta() {
    let v = coords::format_all(-35.999_999_99, -70.999_999_99, None);
    let get = |id: &str| v.iter().find(|x| x.id == id).unwrap().text.clone();
    assert_eq!(get("dms"), "36° 00' 00.0\" S  071° 00' 00.0\" W");
    assert_eq!(get("dm"), "36° 00.000' S  071° 00.000' W");
    for x in coords::format_all(-35.8467, -71.5936, None) {
        let t = if x.id.starts_with("utm_") { format!("{} {}", x.id[4..].to_uppercase(), x.text) } else { x.text.clone() };
        let p = coords::parse(&t, ParseOptions::default()).unwrap();
        assert!(geodesy::inverse(&LINARES, &Pos::new(p.lat, p.lon)).0 < 2.0, "{t}");
    }
}

fn square(side: f64) -> Vec<Pos> {
    let l = geodesy::Local(LINARES);
    let h = side / 2.0;
    [(-h, -h), (h, -h), (h, h), (-h, h)].iter().map(|(x, y)| l.to_pos(*x, *y)).collect()
}

#[test]
fn rastrillo_cubre_con_carriles_paralelos() {
    let p = Pattern::Rastrillo { polygon: square(1000.0), bearing: 0.0, spacing_m: 20.0, searchers: 10 };
    let g = patterns::generate(&p, 0.0).unwrap();
    assert_eq!((g.lines.len(), g.phases), (50, 5));
    assert!((g.length_m - 50_000.0).abs() < 60.0, "{}", g.length_m);
    assert!((g.area_m2 - 1e6).abs() < 500.0);
    for l in &g.lines {
        let (d, b) = geodesy::inverse(&l.points[0], &l.points[1]);
        let want = if l.phase % 2 == 0 { 0.0 } else { 180.0 };
        let diff = (b - want + 540.0).rem_euclid(360.0) - 180.0;
        assert!((d - 1000.0).abs() < 1.0 && diff.abs() < 0.05, "{d} {b}");
    }
    let gap = geodesy::inverse(&g.lines[0].points[0], &g.lines[1].points[0]).0;
    assert!((gap - 20.0).abs() < 0.01, "{gap}");
    let half = patterns::generate(&p, 50.0).unwrap();
    let done: f64 = half.lines.iter().filter(|l| l.done).map(|l| geodesy::length(&l.points)).sum();
    assert!((done - 25_000.0).abs() < 60.0, "{done}");
    // Dos pasadas y media de cinco: la tercera queda partida.
    assert_eq!(half.lines.iter().filter(|l| l.phase == 2).count(), 20);
}

#[test]
fn rastrillo_respeta_areas_concavas() {
    let l = geodesy::Local(LINARES);
    let u: Vec<Pos> = [(0., 0.), (300., 0.), (300., 300.), (200., 300.), (200., 100.), (100., 100.), (100., 300.), (0., 300.)]
        .iter().map(|(x, y)| l.to_pos(*x, *y)).collect();
    let g = patterns::generate(&Pattern::Rastrillo { polygon: u, bearing: 90.0, spacing_m: 20.0, searchers: 5 }, 0.0).unwrap();
    assert!((g.length_m - 70_000.0 / 20.0).abs() < 25.0, "{}", g.length_m);
}

#[test]
fn espiral_y_cuadrado() {
    let g = patterns::generate(&Pattern::Espiral { center: LINARES, spacing_m: 10.0, radius_m: 100.0, start_bearing: 0.0, clockwise: true }, 0.0).unwrap();
    let pts = &g.lines[0].points;
    let r = |i: usize| geodesy::inverse(&LINARES, &pts[i]);
    assert!((r(72).0 - 10.0).abs() < 0.01 && (r(144).0 - 20.0).abs() < 0.01);
    assert!((r(90).1 - 90.0).abs() < 0.1, "horario: {}", r(90).1);
    assert!((g.length_m - std::f64::consts::PI * 100.0 * 100.0 / 10.0).abs() < 15.0, "{}", g.length_m);
    let c = patterns::generate(&Pattern::Cuadrado { center: LINARES, spacing_m: 50.0, legs: 8, start_bearing: 0.0, clockwise: true }, 0.0).unwrap();
    assert!((c.length_m - 50.0 * (1 + 1 + 2 + 2 + 3 + 3 + 4 + 4) as f64).abs() < 0.1);
}

#[test]
fn abanico_muestra_angulo_recorrido() {
    let fan = |style, clockwise| Pattern::Abanico { center: LINARES, radius_m: 200.0, start_bearing: 340.0, angle: 90.0, clockwise, spacing_m: 20.0, style };
    let g = patterns::generate(&fan(FanStyle::Arcos, true), 50.0).unwrap();
    assert_eq!(g.lines.iter().filter(|l| l.done).count(), 10);
    assert_eq!(g.labels[0].text, "45° de 90°");
    let end = geodesy::inverse(&LINARES, g.covered.last().unwrap()).1;
    assert!((end - 25.0).abs() < 0.01, "{end}");
    let g = patterns::generate(&fan(FanStyle::Arcos, false), 100.0).unwrap();
    assert!((geodesy::inverse(&LINARES, g.outline.last().unwrap()).1 - 250.0).abs() < 0.01);
    let g = patterns::generate(&fan(FanStyle::Radiales, true), 0.0).unwrap();
    for p in g.lines.iter().flat_map(|l| &l.points) {
        let (d, b) = geodesy::inverse(&LINARES, p);
        assert!(d < 200.1 && (d < 0.1 || (b - 340.0).rem_euclid(360.0) < 90.01 || (b - 340.0).rem_euclid(360.0) > 359.99));
    }
}

#[test]
fn corredor_paralelo_a_la_senda() {
    let l = geodesy::Local(LINARES);
    let path = [(0., 0.), (0., 500.), (500., 500.)].iter().map(|(x, y)| l.to_pos(*x, *y)).collect();
    let g = patterns::generate(&Pattern::Corredor { path, spacing_m: 10.0, searchers: 3 }, 0.0).unwrap();
    assert_eq!(g.lines.len(), 3);
    let left = l.to_xy(&g.lines[0].points[0]);
    assert!((left.0 + 10.0).abs() < 0.1, "{left:?}");
    let corner = l.to_xy(&g.lines[2].points[1]);
    assert!((corner.0 - 10.0).abs() < 0.1 && (corner.1 - 490.0).abs() < 0.1, "{corner:?}");
}

#[test]
fn patrones_rechazan_parametros_absurdos() {
    for p in [
        Pattern::Rastrillo { polygon: square(50_000.0), bearing: 0.0, spacing_m: 1.0, searchers: 5 },
        Pattern::Rastrillo { polygon: square(100.0), bearing: 0.0, spacing_m: 0.0, searchers: 5 },
        Pattern::Rastrillo { polygon: square(100.0), bearing: 0.0, spacing_m: f64::NAN, searchers: 5 },
        Pattern::Rastrillo { polygon: square(100.0), bearing: 0.0, spacing_m: 10.0, searchers: 0 },
        Pattern::Espiral { center: LINARES, spacing_m: 1.0, radius_m: 10_000.0, start_bearing: 0.0, clockwise: true },
        Pattern::Abanico { center: LINARES, radius_m: 100.0, start_bearing: 0.0, angle: 400.0, clockwise: true, spacing_m: 10.0, style: FanStyle::Arcos },
        Pattern::Corredor { path: vec![LINARES, LINARES], spacing_m: 5.0, searchers: 2 },
    ] {
        assert!(patterns::generate(&p, 0.0).is_err(), "{p:?}");
    }
    assert!((patterns::pod(20.0, 20.0) - 0.632).abs() < 0.001);
}

#[test]
fn navegacion() {
    let t = geodesy::direct(&LINARES, 60.0, 3000.0);
    let l = navigation::leg(&LINARES, &t, 1_798_243_200_000.0);
    assert!((l.distance_m - 3000.0).abs() < 0.001 && (l.true_bearing - 60.0).abs() < 1e-6);
    // Declinación ≈ +2,4° E y convergencia +1,52°: ambos rumbos son menores que el verdadero.
    assert!((l.magnetic_bearing - 57.6).abs() < 0.05, "{}", l.magnetic_bearing);
    assert!((l.grid_bearing - 58.48).abs() < 0.01, "{}", l.grid_bearing);
    let p2 = geodesy::direct(&LINARES, 90.0, 4000.0);
    let b2 = geodesy::inverse(&p2, &t).1;
    let x = navigation::intersect(&LINARES, 60.0, &p2, b2).unwrap();
    assert!(geodesy::inverse(&x.pos, &t).0 < 0.5);
    assert!(navigation::intersect(&LINARES, 240.0, &p2, b2).is_err());
    assert!(navigation::intersect(&LINARES, 60.0, &p2, 60.0).is_err());
}

#[test]
fn desnivel_ignora_ruido() {
    let e = |i: usize, ele: f64| Pos { ele: Some(ele), ..geodesy::direct(&LINARES, 0.0, i as f64 * 100.0) };
    let seg: Vec<Pos> = [500., 502., 499., 501., 600., 598., 550.].iter().enumerate().map(|(i, h)| e(i, *h)).collect();
    let s = navigation::stats(&[seg], navigation::Pace::default());
    assert!((s.ascent_m - 100.0).abs() < 1e-9 && (s.descent_m - 50.0).abs() < 1e-9, "{} {}", s.ascent_m, s.descent_m);
    assert!((s.distance_m - 600.0).abs() < 0.01);
}

#[test]
fn cuadricula_utm() {
    let g = grid::utm_grid(-71.62, -35.87, -71.57, -35.82, 1000.0, 19, Datum::Wgs84).unwrap();
    let l = g.iter().find(|l| l.axis == "E" && l.label == "265").unwrap();
    for p in &l.points {
        assert!((coords::utm_of(p.lat, p.lon, Datum::Wgs84, Some(19)).easting - 265_000.0).abs() < 0.01);
    }
    let p = grid::utm_grid(-71.62, -35.87, -71.57, -35.82, 1000.0, 19, Datum::Psad56).unwrap();
    let q = p.iter().find(|l| l.axis == "E" && l.label == "265").unwrap();
    let off = geodesy::inverse(&l.points[4], &q.points[4]).0;
    assert!(off > 150.0, "la cuadrícula PSAD56 debe quedar corrida: {off}");
}

#[test]
fn calibracion_de_carta() {
    // Hoja girada 2° con 2,5 m por píxel.
    let at = |x: f64, y: f64| {
        let (s, c) = 2.0_f64.to_radians().sin_cos();
        let (e, n) = (265_000.0 + 2.5 * (x * c - y * s), 6_035_000.0 - 2.5 * (y * c + x * s));
        let (lat, lon) = utm::inverse(&WGS84, 19, true, e, n);
        ControlPoint { x, y, lat, lon }
    };
    let c = [at(100.0, 150.0), at(3800.0, 200.0), at(3700.0, 2900.0), at(150.0, 2800.0)];
    let r = calibrate::affine(&c, 4000.0, 3000.0).unwrap();
    assert!(r.rms_m < 0.01 && (r.meters_per_px - 2.5).abs() < 0.001 && r.warnings.is_empty(), "{:?}", r.warnings);
    let nw = at(0.0, 0.0);
    assert!(geodesy::inverse(&r.corners[0], &Pos::new(nw.lat, nw.lon)).0 < 0.05);
    let mut bad = c.clone();
    bad[1].lat += 0.01;
    assert!(!calibrate::affine(&bad, 4000.0, 3000.0).unwrap().warnings.is_empty());
    assert!(calibrate::affine(&[at(0., 0.), at(100., 100.), at(200., 200.)], 4000.0, 3000.0).is_err());
    assert!(calibrate::affine(&c[..2], 4000.0, 3000.0).is_err());
}

fn operation() -> Vec<Entity> {
    let ent = |id: &str, data: Value| Entity {
        id: id.into(), op_id: "op".into(), updated_at: 1, updated_by: "x".into(), deleted: false, rev: 0, data: serde_json::from_value(data).unwrap(),
    };
    let t = 1_798_243_200_000_i64;
    let p = |x: f64| json!({"lat": -35.9 + x, "lon": -71.3 + x, "ele": 900.0, "t": t});
    vec![
        ent("op", json!({"kind":"operation","name":"Búsqueda <Ancoa> & río","created_at":t})),
        ent("w1", json!({"kind":"waypoint","name":"=Mochila \"roja\"","pos":p(0.0),"category":"indicio","notes":"a < b","created_at":t})),
        ent("r1", json!({"kind":"route","name":"Acceso","points":[p(0.0),p(0.01),p(0.02)],"created_at":t})),
        ent("t1", json!({"kind":"track","name":"Equipo 1","segments":[[p(0.0),p(0.01)],[p(0.02),p(0.03)]],"created_at":t})),
        ent("a1", json!({"kind":"area","name":"Sector A","ring":[{"lat":-35.9,"lon":-71.3},{"lat":-35.9,"lon":-71.29},{"lat":-35.91,"lon":-71.29}],"priority":"alta","created_at":t})),
        ent("s1", json!({"kind":"search","name":"Abanico 1","pattern":{"type":"abanico","center":{"lat":-35.9,"lon":-71.3},"radius_m":200.0,"start_bearing":0.0,"angle":120.0,"clockwise":true,"spacing_m":20.0},"progress":50.0,"status":"en_curso","sweep_width_m":15.0,"created_at":t})),
        ent("f1", json!({"kind":"photo","name":"Huella","pos":p(0.005),"created_at":t})),
    ]
}

#[test]
fn exporta_e_importa() {
    let ents = operation();
    for e in &ents {
        e.data.validate().unwrap();
    }
    let photos = vec![("f1".to_string(), vec![0xFF, 0xD8, 1, 2, 3])];
    let kinds = |v: &[Payload]| {
        let mut k: Vec<&str> = v.iter().map(Payload::kind).collect();
        k.sort_unstable();
        k.dedup();
        k.join(",")
    };
    for (fmt, want) in [("gpx", "area,route,track,waypoint"), ("kml", "area,route,track,waypoint"), ("kmz", "area,route,track,waypoint"), ("geojson", "area,route,track,waypoint")] {
        let (bytes, _) = export::export(fmt, &ents, &photos).unwrap();
        let back = import::import(&format!("x.{fmt}"), &bytes, 5).unwrap_or_else(|e| panic!("{fmt}: {e}"));
        assert_eq!(kinds(&back), want, "{fmt}");
        let w = back.iter().find(|p| p.name() == "=Mochila \"roja\"").unwrap();
        let Payload::Waypoint { pos, .. } = w else { panic!() };
        assert!((pos.lat + 35.9).abs() < 1e-6 && pos.ele == Some(900.0), "{fmt}");
        let Payload::Area { ring, .. } = back.iter().find(|p| p.name() == "Sector A").unwrap() else { panic!("{fmt}") };
        assert_eq!(ring.len(), 3, "{fmt}");
    }
    let csv = export::csv(&ents).unwrap();
    assert!(csv.contains("\"'=Mochila \"\"roja\"\"\""), "{csv}");
    let mut del = ents.clone();
    del[1].deleted = true;
    assert!(!export::gpx(&del).unwrap().contains("Mochila"));
}

#[test]
fn importacion_rechaza_basura() {
    for (n, b) in [("a.gpx", &b"<gpx>"[..]), ("a.gpx", b"<gpx/>"), ("a.kmz", b"PK"), ("a.json", b"{}"), ("a.exe", b""),
        ("a.gpx", b"<!DOCTYPE x [<!ENTITY a \"b\">]><gpx><wpt lat=\"1\" lon=\"1\"/></gpx>"), ("a.gpx", b"<gpx><wpt lat=\"999\" lon=\"1\"/></gpx>")] {
        assert!(import::import(n, b, 0).is_err(), "{n}");
    }
}

#[test]
fn importa_su_propio_csv() {
    let e = |id: &str, data: Payload| Entity { id: id.into(), op_id: "op".into(), data, updated_by: String::new(), updated_at: 0, deleted: false, rev: 0 };
    let p = |lat, lon, ele| Pos { ele: Some(ele), ..Pos::new(lat, lon) };
    let ents = vec![
        e("1", Payload::Waypoint { name: "=Mochila; \"roja\"".into(), pos: p(-36.02, -71.2, 1200.0), category: "hallazgo".into(), notes: "Junto al\nestero".into(), created_at: 1_766_700_000_000 }),
        e("2", Payload::Route { name: "Acceso #2 sur".into(), points: vec![p(-36.0, -71.1, 900.0), p(-36.1, -71.15, 950.0), p(-36.2, -71.2, 990.0)], notes: String::new(), created_at: 1_766_700_000_000 }),
    ];
    let v = import::import("x.csv", export::csv(&ents).unwrap().as_bytes(), 5).unwrap();
    assert_eq!(v.len(), 2, "{v:?}");
    let Payload::Waypoint { name, pos, category, notes, created_at } = &v[0] else { panic!("{v:?}") };
    assert_eq!((name.as_str(), category.as_str(), notes.as_str(), *created_at), ("=Mochila; \"roja\"", "hallazgo", "Junto al\nestero", 1_766_700_000_000));
    assert_eq!((pos.lat, pos.lon, pos.ele), (-36.02, -71.2, Some(1200.0)));
    let Payload::Route { name, points, .. } = &v[1] else { panic!("{v:?}") };
    assert_eq!((name.as_str(), points.len(), points[2].lat), ("Acceso #2 sur", 3, -36.2));
}

#[test]
fn importa_csv_de_otras_apps() {
    // Con líneas de resumen antes del encabezado y sin nombres: es un recorrido.
    let s = "Actividad,Búsqueda y rescate\r\nDistancia,3.2 km\r\n\r\nTimestamp,Latitude,Longitude,Elevation (m)\r\n2026-12-23T18:00:00Z,-35.839,-71.606,155.4\r\n2026-12-23 18:00:10Z,-35.840,-71.607,156\r\n,,,\r\n0,0,0,0\r\n";
    let v = import::import("miércoles Tarde Búsqueda y rescate.csv", s.as_bytes(), 5).unwrap();
    let [Payload::Track { name, segments, created_at, .. }] = &v[..] else { panic!("{v:?}") };
    assert_eq!((name.as_str(), segments[0].len(), *created_at), ("miércoles Tarde Búsqueda y rescate", 2, 1_798_048_800_000));
    assert_eq!((segments[0][1].lat, segments[0][1].lon, segments[0][1].ele, segments[0][1].t), (-35.84, -71.607, Some(156.0), Some(1_798_048_810_000)));
    // Gaia GPS: una fila TRACK con el nombre por recorrido y los tramos numerados.
    let s = r#""TYPE","TIME","LAT","LON","ALT","BEARING","ACCURACY","SPEED","NAME","DESCRIPTION","SEGMENT"
"TRACK",,,,,,,,"Búsqueda, ladera norte","",
"P","2026-03-18T19:25:43Z","-35.5","-71.2","768.5","0","0","0",,,"0"
"P","2026-03-18T19:25:46Z","-35.501","-71.2","768.4","0","0","0",,,"0"
"P","2026-03-18T19:40:00Z","-35.6","-71.2","790","0","0","0",,,"1"
"P","2026-03-18T19:40:05Z","-35.601","-71.2","791","0","0","0",,,"1"
"TRACK",,,,,,,,"Regreso","",
"P","2026-03-18T20:00:00Z","-35.7","-71.2","700","0","0","0",,,"0"
"P","2026-03-18T20:00:05Z","-35.701","-71.2","700","0","0","0",,,"0"
"#;
    let v = import::import("otro nombre.csv", s.as_bytes(), 5).unwrap();
    let got: Vec<_> = v.iter().map(|p| match p { Payload::Track { name, segments, .. } => (name.as_str(), segments.iter().map(Vec::len).collect::<Vec<_>>()), _ => panic!("{p:?}") }).collect();
    assert_eq!(got, [("Búsqueda, ladera norte", vec![2, 2]), ("Regreso", vec![2])]);
    let Payload::Track { segments, created_at, .. } = &v[0] else { unreachable!() };
    assert_eq!((segments[1][0].lat, segments[1][0].ele, *created_at), (-35.6, Some(790.0), 1_773_861_943_000));
    // Coma decimal, punto y coma, y tildes de una planilla antigua (Latin-1).
    let v = import::import("a.csv", b"Nombre;Latitud;Longitud\r\nCa\xF1ada;-35,5;-71,25\r\n", 5).unwrap();
    let [Payload::Waypoint { name, pos, .. }] = &v[..] else { panic!("{v:?}") };
    assert_eq!((name.as_str(), pos.lat, pos.lon), ("Cañada", -35.5, -71.25));
    let e = import::import("resumen.csv", b"Distancia,Tiempo\n3.2,01:00\n", 5).unwrap_err().to_string();
    assert!(e.contains("latitud y longitud"), "{e}");
}

#[test]
fn reconoce_el_archivo_por_su_contenido() {
    let gpx = "<?xml version=\"1.0\"?>\n<gpx version=\"1.1\"><wpt lat=\"-36\" lon=\"-71\"><name>Peña</name></wpt></gpx>";
    let wide: Vec<u8> = [0xFF, 0xFE].into_iter().chain(gpx.encode_utf16().flat_map(u16::to_le_bytes)).collect();
    for (n, b) in [("documento", gpx.as_bytes().to_vec()), ("1234.bin", gpx.as_bytes().to_vec()), ("ruta.xml", gpx.as_bytes().to_vec()), ("a.gpx", wide)] {
        let v = import::import(n, &b, 5).unwrap_or_else(|e| panic!("{n}: {e}"));
        assert!(matches!(&v[..], [Payload::Waypoint { name, .. }] if name == "Peña"), "{n}: {v:?}");
    }
    for (n, b) in [("a.gpx", &b""[..]), ("a.kmz", b""), ("a.csv", b" \r\n"), ("sin nombre", b"\0\0\0")] {
        let e = import::import(n, b, 5).unwrap_err().to_string();
        assert!(e.contains("está vacío"), "{n}: {e}");
    }
}

#[test]
fn el_puesto_de_comando_se_reconoce_con_el_nombre_nuevo_y_el_antiguo() {
    let data = Payload::Waypoint { name: "Base".into(), pos: LINARES, category: "puesto_mando".into(), notes: String::new(), created_at: 1_766_700_000_000 };
    let csv = export::csv(&[Entity { id: "1".into(), op_id: "op".into(), data, updated_by: String::new(), updated_at: 0, deleted: false, rev: 0 }]).unwrap();
    let old = csv.replace("Puesto de Comando (PC)", "Puesto de mando");
    assert_ne!(csv, old);
    for file in [csv, old] {
        let v = import::import("x.csv", file.as_bytes(), 5).unwrap();
        assert!(matches!(&v[0], Payload::Waypoint { category, .. } if category == "puesto_mando"), "{v:?}");
    }
}
