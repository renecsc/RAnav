"""Valores de referencia para patrones, cuadrícula, elevación, fotos y textos.

Cada figura se construye aquí desde su definición con Shapely y PROJ, sin mirar
el resultado del programa: si difieren, falla la prueba y se revisa el programa.
Uso: pip install pyproj shapely pillow && python tools/generar_patrones.py > crates/core/tests/data/patrones.json
"""
import io
import json
import math
from PIL import Image
from PIL.TiffImagePlugin import IFDRational as R
from pyproj import Geod, Proj
from shapely import LineString, Polygon

LAT, LON = -36.05, -71.15
G = Geod(ellps="WGS84")
# Plano local en metros centrado en la zona de búsqueda.
L = Proj(proj="aeqd", lat_0=LAT, lon_0=LON, ellps="WGS84")


def ll(p):
    lon, lat = L(p[0], p[1], inverse=True)
    return [lat, lon]


def rumbo(b, r=1.0):
    return r * math.sin(math.radians(b)), r * math.cos(math.radians(b))


def rastrillo(poligono, b, sep, n):
    """Carriles centrados en el ancho del área, cortados con Shapely; ida y vuelta por pasada."""
    area = Polygon(poligono)
    a, t = rumbo(b), rumbo(b + 90)
    us = [x * t[0] + y * t[1] for x, y in poligono]
    ancho = max(us) - min(us)
    carriles = math.ceil(ancho / sep - 1e-6)
    u0 = min(us) + (ancho - (carriles - 1) * sep) / 2
    out = []
    for k in range(carriles):
        u = u0 + k * sep
        recta = LineString([(u * t[0] + v * a[0], u * t[1] + v * a[1]) for v in (-5000, 5000)])
        corte = recta.intersection(area)
        partes = sorted(getattr(corte, "geoms", [corte]), key=lambda s: s.coords[0][0] * a[0] + s.coords[0][1] * a[1])
        for s in partes:
            q = list(s.coords)
            if (k // n) % 2:
                q.reverse()
            out.append(dict(pasada=k // n, rescatista=k % n, puntos=[ll(p) for p in q], largo=s.length))
    return dict(poligono=[ll(p) for p in poligono], rumbo=b, separacion=sep, rescatistas=n, lineas=out,
                area=abs(G.polygon_area_perimeter(*zip(*[ll(p)[::-1] for p in poligono]))[0]))


def cuadrado(sep, tramos, b, horario):
    p, pts = (0.0, 0.0), [(0.0, 0.0)]
    for i in range(tramos):
        d = rumbo(b + (90 if horario else -90) * i, sep * (1 + i // 2))
        p = (p[0] + d[0], p[1] + d[1])
        pts.append(p)
    caja = LineString(pts).minimum_rotated_rectangle if tramos > 1 else None
    # La superficie suma media separación por lado.
    x = caja.exterior.coords
    la, lb = math.dist(x[0], x[1]), math.dist(x[1], x[2])
    return dict(separacion=sep, tramos=tramos, rumbo=b, horario=horario, puntos=[ll(q) for q in pts],
                largo=LineString(pts).length, area=(la + sep) * (lb + sep))


def corredor(senda, sep, n):
    s = LineString(senda)
    lineas = []
    for i in range(n):
        d = (i - (n - 1) / 2) * sep  # positivo a la derecha; Shapely usa la izquierda
        q = s if abs(d) < 1e-9 else s.offset_curve(-d, join_style="mitre", mitre_limit=10)
        lineas.append([ll(p) for p in q.coords])
    return dict(senda=[ll(p) for p in senda], separacion=sep, rescatistas=n, lineas=lineas, area=s.length * n * sep)


def cuadricula(oeste, sur, este, norte, paso):
    p = Proj(proj="utm", zone=19, south=True, ellps="WGS84")
    e, n = zip(*[p(oeste + (este - oeste) * i / 50, sur + (norte - sur) * j / 50) for i in range(51) for j in range(51)])
    es = [k * paso for k in range(math.floor(min(e) / paso), math.ceil(max(e) / paso) + 1)]
    ns = [k * paso for k in range(math.floor(min(n) / paso), math.ceil(max(n) / paso) + 1)]
    inv = lambda x, y: list(reversed(p(x, y, inverse=True)))
    return dict(caja=[oeste, sur, este, norte], paso=paso,
                este=[dict(valor=x, desde=inv(x, ns[0]), hasta=inv(x, ns[-1])) for x in es],
                norte=[dict(valor=y, desde=inv(es[0], y), hasta=inv(es[-1], y)) for y in ns])


def terrarium(alturas, modo):
    im = Image.new(modo, (2, 2))
    for i, h in enumerate(alturas):
        v = round((h + 32768) * 256)
        im.putpixel((i % 2, i // 2), (v >> 16, v >> 8 & 255, v & 255) + ((255,) if modo == "RGBA" else ()))
    b = io.BytesIO()
    im.save(b, "PNG")
    return dict(png=b.getvalue().hex(), alturas=alturas)


def gms(v):
    v = abs(v)
    m = (v % 1) * 60
    return (R(int(v)), R(int(m)), R(round(m % 1 * 60 * 10000), 10000))


def foto(gps, fecha="2026:12:20 16:05:09"):
    ex = Image.Exif()
    ex.get_ifd(0x8769)[0x9003] = fecha
    ex.get_ifd(0x8825).update(gps)
    b = io.BytesIO()
    Image.new("RGB", (8, 8), "green").save(b, "JPEG", exif=ex)
    return b.getvalue().hex()


pos = {1: "S", 2: gms(LAT), 3: "W", 4: gms(LON)}
fotos = [
    dict(caso="completa", jpg=foto({**pos, 5: b"\0", 6: R(12345, 10), 16: "T", 17: R(2705, 10)}),
         lat=LAT, lon=LON, alt=1234.5, rumbo=270.5, hora="2026-12-20T16:05:09"),
    dict(caso="rumbo magnético, bajo el mar", jpg=foto({**pos, 5: b"\1", 6: R(30), 16: "M", 17: R(90)}),
         lat=LAT, lon=LON, alt=-30.0, rumbo=None, hora="2026-12-20T16:05:09"),
    dict(caso="norte y este", jpg=foto({1: "N", 2: gms(40.4168), 3: "E", 4: gms(3.7038)}),
         lat=40.4168, lon=3.7038, alt=None, rumbo=None, hora="2026-12-20T16:05:09"),
    dict(caso="sin hemisferio", jpg=foto({2: gms(LAT), 4: gms(LON)}), lat=None, lon=None, alt=None, rumbo=None, hora="2026-12-20T16:05:09"),
    dict(caso="cámara sin señal", jpg=foto({1: "N", 2: gms(0), 3: "E", 4: gms(0)}), lat=None, lon=None, alt=None, rumbo=None, hora="2026-12-20T16:05:09"),
    dict(caso="latitud imposible", jpg=foto({1: "S", 2: gms(95.5), 3: "W", 4: gms(LON)}), lat=None, lon=None, alt=None, rumbo=None, hora="2026-12-20T16:05:09"),
    dict(caso="fecha ilegible", jpg=foto(pos, "2026"), lat=LAT, lon=LON, alt=None, rumbo=None, hora=None),
]

U = [(0, 0), (310, 20), (300, 330), (205, 300), (190, 110), (95, 100), (110, 290), (-10, 310)]
print(json.dumps(dict(
    centro=[LAT, LON],
    rastrillo=[rastrillo([(-250, -130), (240, -170), (300, 160), (-190, 210)], 37, 25, 4), rastrillo(U, 90, 18, 3), rastrillo(U, 215, 40, 5)],
    cuadrado=[cuadrado(40, 9, 30, True), cuadrado(25, 6, 200, False)],
    corredor=[corredor([(0, 0), (80, 300), (330, 420), (500, 200)], 12, 4), corredor([(0, 0), (-200, 150), (-260, 500)], 15, 3)],
    cuadricula=[cuadricula(-71.23, -36.09, -71.17, -36.04, 1000), cuadricula(-71.206, -36.062, -71.19, -36.05, 100)],
    terrarium=[terrarium([0.0, 1234.5, -12.25, 6893.99609375], m) for m in ("RGB", "RGBA")],
    fotos=fotos,
), ensure_ascii=False))
