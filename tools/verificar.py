"""Revisa con programas ajenos a RAnav los archivos que la app exportó en la prueba de terreno.

GDAL y gpxpy abren los archivos, el esquema oficial de OGC valida el KML, y PROJ
y Shapely vuelven a medir las figuras. Nada se compara con el propio RAnav.

  cd web && EVIDENCIA=/tmp/evidencia npm run test:e2e
  pip install pyproj mgrs shapely lxml pyogrio fastkml gpxpy pillow
  python tools/verificar.py /tmp/evidencia [informe.md]
"""
import csv
import io
import json
import math
import subprocess
import sys
import zipfile
from datetime import datetime, timezone
from pathlib import Path

import fastkml
import gpxpy
import mgrs
import pyogrio.raw
import shapely
from lxml import etree
from PIL import Image
from pyproj import Geod, Proj
from shapely import LineString, MultiLineString, Point, Polygon
from shapely.ops import unary_union

G = Geod(ellps="WGS84")
KML = {"k": "http://www.opengis.net/kml/2.2"}
filas = []


def revisa(tema, que, ok, medido):
    filas.append((tema, que, bool(ok), medido))


def capas(ruta):
    """(capa, campos, geometrías) leídos con GDAL."""
    for nombre, _ in pyogrio.raw.list_layers(ruta) if hasattr(pyogrio.raw, "list_layers") else pyogrio.list_layers(ruta):
        meta, _, geom, campos = pyogrio.raw.read(ruta, layer=nombre)
        yield nombre, dict(zip(meta["fields"], campos)), shapely.from_wkb(geom)


def plano(centro):
    p = Proj(proj="aeqd", lat_0=centro[0], lon_0=centro[1], ellps="WGS84")
    return lambda g: shapely.transform(g, lambda c: list(zip(*p(c[:, 0], c[:, 1]))))


def metros(a, b):
    return G.inv(a[1], a[0], b[1], b[0])[2]


def lineas_kml(doc, nombre):
    """{subelemento: [líneas]} de una búsqueda dentro del KML."""
    carpeta = doc.xpath("//k:Folder[k:name=$n]", n=nombre, namespaces=KML)[0]
    out = {}
    for pm in carpeta.xpath("k:Placemark", namespaces=KML):
        out[pm.findtext("k:name", namespaces=KML)] = [
            [tuple(map(float, t.split(",")[:2])) for t in c.text.split()] for c in pm.iter("{%s}coordinates" % KML["k"])]
    return out


def archivos(d, tema):
    """Todos los formatos se abren, cumplen su norma y dicen lo mismo."""
    xsd = etree.XMLSchema(etree.parse(str(next(Path(fastkml.__file__).parent.rglob("ogckml22.xsd")))))
    raiz = etree.parse(str(d / "datos.kml"))
    revisa(tema, "KML cumple el esquema oficial OGC 2.2", xsd.validate(raiz), str(xsd.error_log.last_error or "sin errores"))
    with zipfile.ZipFile(d / "datos.kmz") as z:
        revisa(tema, "KMZ íntegro y su KML cumple el esquema", z.testzip() is None and xsd.validate(etree.fromstring(z.read("doc.kml"))), f"{len(z.namelist())} archivos")
        doc = etree.fromstring(z.read("doc.kml")).xpath("string(//k:description[contains(., '<img')])", namespaces=KML)
        fotos = [n for n in z.namelist() if n.startswith("fotos/")]
        for n in fotos:
            im = Image.open(io.BytesIO(z.read(n)))
            im.load()
            revisa(tema, "La foto del KMZ se abre y está enlazada", n in doc and min(im.size) > 50, f"{im.format} {im.size[0]}×{im.size[1]}")
    gpx = gpxpy.parse((d / "datos.gpx").read_text())
    leidas = {n: len(g) for n, _, g in capas(d / "datos.gpx") if len(g)}
    esperadas = {k: v for k, v in dict(waypoints=len(gpx.waypoints), routes=len(gpx.routes), tracks=len(gpx.tracks)).items() if v}
    revisa(tema, "GDAL y gpxpy leen lo mismo en el GPX", all(leidas[k] == v for k, v in esperadas.items()) and esperadas, str(esperadas))
    geo = [g for _, _, gs in capas(d / "datos.geojson") for g in gs]
    kml = [g for _, _, gs in capas(d / "datos.kml") for g in gs]
    revisa(tema, "GDAL lee GeoJSON y KML con geometrías válidas", geo and kml and all(g.is_valid for g in geo + kml), f"{len(geo)} y {len(kml)} geometrías")
    pts = lambda gs: sorted((round(x, 6), round(y, 6)) for g in gs if g.geom_type == "Point" for x, y in [(g.x, g.y)])
    w = sorted((round(p.longitude, 6), round(p.latitude, 6)) for p in gpx.waypoints)
    revisa(tema, "Los puntos coinciden en GPX, KML y GeoJSON", pts(geo) == pts(kml) == w, f"{len(w)} puntos")
    peor = 0.0
    filas_csv = list(csv.DictReader(io.StringIO((d / "datos.csv").read_text("utf-8-sig")), delimiter=";"))
    ok = True
    for r in filas_csv:
        la, lo = float(r["latitud"]), float(r["longitud"])
        e, n = Proj(proj="utm", zone=int(r["huso"][:-1]), south=r["huso"][-1] == "S", ellps="WGS84")(lo, la)
        peor = max(peor, math.dist((e, n), (float(r["este"]), float(r["norte"]))))
        # La celda se calcula con la posición completa y la tabla la redondea a 0,1 m: en el límite puede variar 1 m.
        la2, lo2 = mgrs.MGRS().toLatLon(r["mgrs"].replace(" ", ""))
        ok &= metros((la, lo), (la2, lo2)) < 1.6
    if filas_csv:
        revisa(tema, "UTM y MGRS del CSV iguales a PROJ y a la biblioteca mgrs", ok and peor < 0.85, f"{len(filas_csv)} filas, diferencia máxima {peor:.2f} m (la tabla redondea a 1 m)")
    return gpx, raiz


def sin_senal(d):
    tema, x = "Trabajo sin señal", json.loads((d / "esperado.json").read_text())
    gpx, _ = archivos(d, tema)
    nombre, la, lo = x["punto"]
    p = next(w for w in gpx.waypoints if w.name == nombre)
    revisa(tema, "El punto quedó donde estaba el GPS", metros((la, lo), (p.latitude, p.longitude)) < 0.05, f"a {metros((la, lo), (p.latitude, p.longitude)):.3f} m")
    t = next(t for t in gpx.tracks if t.type == "Recorrido")
    grabado = [(q.latitude, q.longitude) for s in t.segments for q in s.points]
    lista = [min(range(len(x["posiciones"])), key=lambda i: metros(x["posiciones"][i], q)) for q in grabado]
    error = max(metros(x["posiciones"][i], q) for i, q in zip(lista, grabado))
    revisa(tema, "Cada punto grabado es una posición que entregó el GPS", error < 0.05, f"{len(grabado)} puntos, error máximo {error:.3f} m")
    faltan = sorted(set(range(len(x["posiciones"]))) - set(lista))
    revisa(tema, "Recorrido completo y en orden pese al cierre", lista == sorted(lista) and not faltan, f"posiciones {lista}" + (f", faltan {faltan}" if faltan else ""))
    horas = [q.time for s in t.segments for q in s.points]
    revisa(tema, "Las horas avanzan", all(a <= b for a, b in zip(horas, horas[1:])), f"{(horas[-1] - horas[0]).total_seconds():.0f} s")
    largo = sum(metros((a.latitude, a.longitude), (b.latitude, b.longitude)) for s in t.segments for a, b in zip(s.points, s.points[1:]))
    revisa(tema, "El largo en pantalla es el que mide PROJ", abs(largo - x["largo_mostrado"]) <= 1, f"{largo:.1f} m, la app muestra {x['largo_mostrado']} m")


def busquedas(d):
    tema, x = "Búsquedas", json.loads((d / "esperado.json").read_text())
    gpx, doc = archivos(d, tema)
    aplana = plano(x["centro"])
    figuras = {t.name: t for t in gpx.tracks}

    # Rastrillo: se vuelve a medir desde el archivo.
    r = lineas_kml(doc, "Rastrillo 1")
    area = aplana(Polygon(r["Rastrillo 1"][0]))
    hechas = [aplana(LineString(c)) for c in r["Recorrido"]]
    todas = hechas + [aplana(LineString(c)) for c in r["Pendiente"]]
    rumbos = [math.degrees(math.atan2(l.coords[-1][0] - l.coords[0][0], l.coords[-1][1] - l.coords[0][1])) % 180 for l in todas if l.length > 1]
    base = rumbos[0]
    desvio = max(abs((b - base + 90) % 180 - 90) for b in rumbos)
    revisa(tema, "Rastrillo: líneas paralelas", desvio < 0.05, f"{len(todas)} tramos, desvío máximo {desvio:.4f}°")
    n = (math.cos(math.radians(base)), -math.sin(math.radians(base)))
    pos = sorted({round(l.coords[0][0] * n[0] + l.coords[0][1] * n[1], 1) for l in todas})
    carriles = [pos[0]] + [b for a, b in zip(pos, pos[1:]) if b - a > 1]
    seps = [b - a for a, b in zip(carriles, carriles[1:])]
    s = x["rastrillo"]["separacion"]
    revisa(tema, f"Rastrillo: separación de {s} m", max(abs(v - s) for v in seps) < 0.25, f"{len(carriles)} carriles, entre {min(seps):.1f} y {max(seps):.1f} m")
    fuera = MultiLineString(todas).difference(area.buffer(0.05)).length
    revisa(tema, "Rastrillo: ninguna línea sale del área", fuera < 0.1, f"{fuera:.2f} m fuera")
    # Cada carril cubre media separación a cada lado.
    faja = unary_union([l.buffer(s / 2 + 0.05, cap_style="flat") for l in todas])
    cubre = faja.intersection(area).area / area.area
    revisa(tema, "Rastrillo: los carriles cubren el área", cubre > 0.97, f"{cubre:.1%} de {area.area / 1e4:.1f} ha (faltan los bordes oblicuos)")
    hecho = sum(l.length for l in hechas) / sum(l.length for l in todas)
    revisa(tema, "Rastrillo: parte recorrida cercana al avance", abs(hecho - x["rastrillo"]["avance"] / 100) < 0.05, f"{hecho:.1%} del largo, avance {x['rastrillo']['avance']}% del tiempo del equipo")

    # Abanico: ángulo, radio y sector cubierto, medidos desde el centro.
    a = lineas_kml(doc, "Abanico 1")
    c = a["Abanico 1"][0][0]
    az = lambda q: G.inv(*c, *q)[0] % 360
    radio = lambda q: G.inv(*c, *q)[2]
    for parte, grados in (("Abanico 1", x["abanico"]["angulo"]), ("Cubierto", x["abanico"]["angulo"] * x["abanico"]["avance"] / 100)):
        arco = a[parte][0][1:-1]
        giro = (az(arco[-1]) - az(arco[0])) % 360
        rs = [radio(q) for q in arco]
        revisa(tema, f"Abanico: {'ángulo total' if parte != 'Cubierto' else 'ángulo recorrido'} de {grados:.0f}°", abs(giro - grados) < 0.05 and max(rs) - min(rs) < 0.05, f"{giro:.2f}° con radio {min(rs):.2f}–{max(rs):.2f} m")

    # Espiral: r = separación × vueltas, desde el centro.
    e = lineas_kml(doc, "Espiral 1")
    c = e["Pendiente"][0][0]
    s = x["espiral"]["separacion"]
    # Se mide a cuántos metros queda cada punto de la espiral ideal, orientada según el último punto.
    # El primero no sirve de referencia: está a 20 cm del centro, y ahí el redondeo del archivo (1 cm) tuerce el ángulo 2°.
    puntos = e["Pendiente"][0][1:]
    vueltas = radio(puntos[-1]) / s
    giro, peor, siguiente = vueltas * 360, 0.0, az(puntos[-1])
    for q in reversed(puntos):
        giro -= (siguiente - az(q)) % 360
        siguiente = az(q)
        hacia_afuera = abs(radio(q) - s * giro / 360)
        de_lado = radio(q) * math.radians(abs(giro - radio(q) / s * 360))
        if hacia_afuera:
            peor = max(peor, hacia_afuera * de_lado / math.hypot(hacia_afuera, de_lado))
    revisa(tema, f"Espiral: se abre {s} m por vuelta", peor < 0.02, f"{vueltas:.1f} vueltas, error máximo {peor:.3f} m")
    revisa(tema, "Las tres búsquedas van también en el GPX", {"Rastrillo 1", "Abanico 1", "Espiral 1"} <= set(figuras), ", ".join(figuras))


def main():
    d = Path(sys.argv[1])
    sin_senal(d / "sin-senal")
    busquedas(d / "busquedas")
    malas = sum(not f[2] for f in filas)
    rev = subprocess.run(["git", "describe", "--always", "--dirty"], capture_output=True, text=True, cwd=Path(__file__).parent).stdout.strip()
    out = [f"Revisión {rev} · {datetime.now(timezone.utc):%Y-%m-%d %H:%M} UTC · GDAL {'.'.join(map(str, pyogrio.__gdal_version__))}", "",
           "| Prueba | Qué se comprobó | Resultado | Medido |", "|---|---|---|---|"]
    out += [f"| {a} | {b} | {'Pasa' if ok else '**FALLA**'} | {m} |" for a, b, ok, m in filas]
    out += ["", f"{len(filas) - malas} de {len(filas)} comprobaciones pasan."]
    print("\n".join(out))
    if len(sys.argv) > 2:
        Path(sys.argv[2]).write_text("\n".join(out) + "\n")
    sys.exit(bool(malas))


main()
