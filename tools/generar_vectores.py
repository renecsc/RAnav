"""Genera vectores de referencia con PROJ/EPSG, mgrs y pygeomag.

Sirven para contrastar el núcleo en Rust contra implementaciones independientes.
Uso: pip install pyproj mgrs pygeomag && python tools/generar_vectores.py > crates/core/tests/data/vectores.json
"""
import json
import mgrs
import pygeomag
from pyproj import Geod, Proj, Transformer

PUNTOS = [
    ("Linares", -35.8467, -71.5936), ("Embalse Ancoa", -35.9100, -71.2900),
    ("Cajon Achibueno", -36.0500, -71.1500), ("Limite 36 norte", -35.9990, -71.0000),
    ("Longavi volcan", -36.1930, -71.1610), ("Constitucion", -35.3333, -72.4167),
    ("Arica", -18.4783, -70.3126), ("Punta Arenas", -53.1638, -70.9171),
    ("Santiago", -33.4489, -70.6693), ("Madrid", 40.4168, -3.7038), ("Ecuador", 0.0005, -69.0),
]
PSAD = [(-26, (-302, 272, -360)), (-36, (-328, 340, -329)), (-90, (-352, 403, -287))]
SAD = [(-32, (-59, -11, -52)), (-36, (-64, 0, -32)), (-44, (-72, 10, -32)), (-90, (-79, 13, -14))]


def par(tabla, lat):
    return next(p for lim, p in tabla if lat >= lim)


def desde_wgs(lat, lon, elipsoide, p, zona):
    t = Transformer.from_pipeline(
        "+proj=pipeline +step +proj=unitconvert +xy_in=deg +xy_out=rad +step +proj=cart +ellps=WGS84 "
        f"+step +inv +proj=helmert +x={p[0]} +y={p[1]} +z={p[2]} +step +inv +proj=cart {elipsoide} "
        f"+step +proj=utm +zone={zona} +south {elipsoide}")
    x, y, *_ = t.transform(lon, lat, 0)
    return [x, y]


geo, g, m = pygeomag.GeoMag(coefficients_file="wmm/WMM_2025.COF"), Geod(ellps="WGS84"), mgrs.MGRS()
out = []
for nombre, lat, lon in PUNTOS:
    zona = int((lon + 180) // 6) + 1
    p = Proj(proj="utm", zone=zona, ellps="WGS84", south=lat < 0)
    e, n = p(lon, lat)
    f = p.get_factors(lon, lat)
    d = dict(nombre=nombre, lat=lat, lon=lon, zona=zona, utm=[e, n], convergencia=f.meridian_convergence,
             escala=f.meridional_scale, mgrs=m.toMGRS(lat, lon, MGRSPrecision=5))
    if lat < -10:
        d["psad56"] = desde_wgs(lat, lon, "+ellps=intl", par(PSAD, lat), zona)
        d["sad69"] = desde_wgs(lat, lon, "+ellps=aust_SA", par(SAD, lat), zona)
    d["declinacion"] = [[t, a, geo.calculate(glat=lat, glon=lon, alt=a / 1000, time=t).d]
                        for t, a in ((2025.0, 0), (2026.98, 1500), (2029.5, 3000))]
    az, _, dist = g.inv(-71.5936, -35.8467, lon, lat)
    d["desde_linares"] = [az % 360, dist]
    out.append(d)
print(json.dumps(out, indent=1, ensure_ascii=False))
