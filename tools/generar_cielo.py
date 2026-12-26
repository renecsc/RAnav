"""Horas de luz y fase lunar según PyEphem, para contrastar crates/core/src/sky.rs.

Uso: pip install ephem && python3 tools/generar_cielo.py > crates/core/tests/data/cielo.json
"""
import json
from datetime import datetime, timedelta, timezone

import ephem

LUGARES = {"Linares": (-35.85, -71.6, -4), "Arica": (-18.48, -70.32, -4), "Punta Arenas": (-53.16, -70.91, -3), "Madrid": (40.42, -3.7, 1), "Base Escudero": (-62.2, -58.96, -3), "Tromso": (69.65, 18.96, 1)}
DIAS = [(2026, 1, 15), (2026, 3, 20), (2026, 6, 21), (2026, 7, 9), (2026, 9, 23), (2026, 12, 21), (2027, 2, 6), (2028, 2, 29), (2030, 10, 5)]


def ms(e):
    return round(e.datetime().replace(tzinfo=timezone.utc).timestamp() * 1000)


casos = []
for nombre, (lat, lon, huso) in LUGARES.items():
    for dia in DIAS:
        medianoche = datetime(*dia, tzinfo=timezone(timedelta(hours=huso)))
        o = ephem.Observer()
        o.lat, o.lon, o.pressure = str(lat), str(lon), 0
        o.date = medianoche.astimezone(timezone.utc).replace(tzinfo=None)
        mediodia = o.next_transit(ephem.Sun())

        def cruce(horizonte, sube):
            o.date, o.horizon = mediodia, horizonte
            try:
                return ms((o.previous_rising if sube else o.next_setting)(ephem.Sun(), use_center=True))
            except (ephem.AlwaysUpError, ephem.NeverUpError):
                return None

        o.date = mediodia
        luna = ephem.Moon(o)
        fase = luna.phase / 100
        creciente = ephem.next_full_moon(mediodia) < ephem.next_new_moon(mediodia)
        casos.append({"lugar": nombre, "lat": lat, "lon": lon, "medianoche": int(medianoche.timestamp() * 1000), "alba": cruce("-6", True), "salida": cruce("-0.833", True), "mediodia": ms(mediodia), "puesta": cruce("-0.833", False), "ocaso": cruce("-6", False), "luna": round(fase, 4), "creciente": creciente})
print(json.dumps(casos, ensure_ascii=False, indent=0))
