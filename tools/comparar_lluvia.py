#!/usr/bin/env python3
"""Compara la lluvia diaria de cinco modelos con la medida en estaciones chilenas, marzo a septiembre de 2025.

Modelos: archivo de Open-Meteo en AWS (las primeras horas de cada corrida). Mediciones: GHCN-Daily de NOAA.
Uso: pip install omfiles s3fs numpy; python tools/comparar_lluvia.py   (unos 3 minutos)
"""
import csv, datetime as D, io, math, urllib.request
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import s3fs
from omfiles import OmFileReader

UTC = D.timezone.utc
INICIO, DIAS = D.datetime(2025, 3, 1, tzinfo=UTC), 214
H0, H1 = int(INICIO.timestamp()) // 3600, int(INICIO.timestamp()) // 3600 + (DIAS + 2) * 24
ESTACIONES = {"CI000085629": ("Curicó", -34.967, -71.233), "CIM00085672": ("Chillán", -36.582, -72.031), "CIM00085682": ("Talcahuano", -36.773, -73.063),
              "CI000085743": ("Temuco", -38.75, -72.633), "CIM00085577": ("Santiago", -33.433, -70.683), "CIM00085766": ("Valdivia", -39.65, -73.086)}


def o1280(la, lo):
    """Índice en la cuadrícula gaussiana reducida de ECMWF: filas de norte a sur, con 20 + 4·fila puntos."""
    n = lambda r: 20 + 4 * min(r, 2559 - r)
    i = round((90 - la) / 180 * 2560.5 - 0.5)
    return (0, sum(map(n, range(i))) + round((lo % 360) / 360 * n(i)) % n(i))


regular = lambda la0, dla, dlo: lambda la, lo: (round((la - la0) / dla), round((lo + 180) / dlo))
# horas por archivo, paso en horas, posición de un punto
MODELOS = {"ecmwf_ifs": (504, 1, o1280), "ncep_gfs013": (481, 1, regular(-89.912125, 0.11714935, 0.1171875)), "dwd_icon": (253, 1, regular(-90, 0.125, 0.125)),
           "cmc_gem_gdps": (110, 3, regular(-90, 0.15, 0.15)), "ukmo_global_deterministic_10km": (193, 1, regular(-90, 0.09375, 0.140625))}
fs = s3fs.S3FileSystem(anon=True, client_kwargs={"region_name": "us-west-2"})


def serie(modelo, puntos):
    largo, paso, donde = MODELOS[modelo]
    out = [np.full(H1 - H0, np.nan) for _ in puntos]

    def uno(k):
        r = OmFileReader.from_fsspec(fs, f"openmeteo/data/{modelo}/precipitation/chunk_{k}.om")
        plano = lambda i: i if len(i) == len(r.shape) - 1 else (i[0] * 2400 + i[1],)  # algunos archivos de GEM vienen sin filas
        return k, [np.asarray(r[(*plano(donde(*p)), slice(None))]).ravel() for p in puntos]

    with ThreadPoolExecutor(8) as ex:
        for k, filas in ex.map(uno, range(H0 // paso // largo, H1 // paso // largo + 1)):
            for o, fila in zip(out, filas):
                for j, v in enumerate(fila):
                    h = (k * largo + j) * paso - H0
                    if 0 <= h < H1 - H0:
                        o[h] = v
    return out


def cuadricula(puntos, paso=0.5):
    """Lo que mostraba RAnav 0.5.0 a la escala inicial: valores cada 0,5°, interpolados (aquí, del modelo europeo)."""
    f = lambda v: math.floor(v / paso) * paso
    esquinas = [(f(la) + a, f(lo) + o) for la, lo in puntos for a in (0, paso) for o in (0, paso)]
    s = serie("ecmwf_ifs", esquinas)
    out = []
    for i, (la, lo) in enumerate(puntos):
        y, x = (la - f(la)) / paso, (lo - f(lo)) / paso
        a, b, c, d = s[4 * i:4 * i + 4]
        out.append((a * (1 - x) + b * x) * (1 - y) + (c * (1 - x) + d * x) * y)
    return out


def medido(est):
    o = np.full(DIAS, np.nan)
    with urllib.request.urlopen(f"https://noaa-ghcn-pds.s3.amazonaws.com/csv/by_station/{est}.csv") as r:
        for f in csv.reader(io.TextIOWrapper(r)):
            if f[2] == "PRCP" and not f[5]:  # sin marca de control de calidad
                d = (D.datetime.strptime(f[1], "%Y%m%d").replace(tzinfo=UTC) - INICIO).days
                if 0 <= d < DIAS:
                    o[d] = int(f[3]) / 10
    return o


def dias(x, corte):
    out = np.full(DIAS, np.nan)
    for d in range(1, DIAS):
        t = x[d * 24 + corte + 1:d * 24 + corte + 25]
        if np.isfinite(t).any():
            out[d] = np.nansum(t)
    return out


def main():
    puntos = [e[1:] for e in ESTACIONES.values()]
    crudo = {m: serie(m, puntos) for m in MODELOS} | {"cuadrícula de 0,5°": cuadricula(puntos)}
    obs = np.concatenate([medido(e) for e in ESTACIONES])
    junta = lambda m, c: np.concatenate([dias(s, c) for s in crudo[m]])

    def corr(c):
        v = []
        for m in crudo:
            p = junta(m, c)
            ok = np.isfinite(p) & np.isfinite(obs)
            v.append(np.corrcoef(p[ok], obs[ok])[0, 1])
        return np.mean(v)

    # Cada país cierra el día pluviométrico a otra hora: se usa la que mejor calza para el promedio de todos.
    corte = max(range(-24, 13, 6), key=corr)
    p = {m: junta(m, corte) for m in crudo}
    todos = np.array([p[m] for m in MODELOS])
    p["mediana de los 5"] = np.median(todos, 0)
    ok = np.isfinite(obs) & np.isfinite(todos).all(0)
    o = obs[ok]
    print(f"{len(o)} días-estación, {(o >= 1).sum()} con 1 mm o más. El día cierra {24 + corte:02d}:00 UTC")
    print(f"{'':32s} error medio  correlación  acierto ≥1 mm  ≥10 mm")
    for m, v in p.items():
        v = v[ok]
        hit = lambda u: ((v >= u) & (o >= u)).sum() / ((v >= u) | (o >= u)).sum()
        print(f"{m:32s} {abs(v - o).mean():8.2f} mm {np.corrcoef(v, o)[0, 1]:11.3f} {hit(1):13.2f} {hit(10):8.2f}")
    n = (todos[:, ok] >= 1).sum(0)
    for i in range(6):
        print(f"{i} de 5 modelos dan lluvia: llovió en {((o >= 1) & (n == i)).sum()} de {(n == i).sum()} días")


if __name__ == "__main__":
    main()
