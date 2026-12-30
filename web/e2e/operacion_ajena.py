"""Arma una operación .ranav sin usar la app: un punto, una búsqueda y una foto de 5 MB. Imprime el SHA-256 de la foto."""
import sys, json, zipfile, random, hashlib
u = lambda n: f"00000000-0000-4000-8000-{n:012d}"
e = lambda n, d: {"id": u(n), "op_id": u(1), "updated_at": 1700000000000, "updated_by": "C1-R1 Rosa", "deleted": False, "rev": 0, "data": {**d, "created_at": 1700000000000}}
pos = {"lat": -36.03, "lon": -71.21}
fan = {"type": "abanico", "center": pos, "radius_m": 200, "start_bearing": 10, "angle": 120, "clockwise": True, "spacing_m": 20, "style": "arcos"}
m = {"formato": "ranav", "v": 1, "creado": 1700000000000, "de": "C1-R1 Rosa", "server_id": None, "op": u(1), "nombre": "Op Recibida", "cordadas": [], "enviadas": [], "previas": [], "entities": [
  e(1, {"kind": "operation", "name": "Op Recibida"}), e(2, {"kind": "waypoint", "name": "Refugio Rosa", "pos": pos}),
  e(3, {"kind": "search", "name": "Abanico Rosa", "pattern": fan, "progress": 60}), e(4, {"kind": "photo", "name": "Suela", "pos": pos, "source": "gps", "mime": "image/jpeg"})]}
foto = b"\xff\xd8\xff\xe0" + random.Random(7).randbytes(5_000_000)
with zipfile.ZipFile(sys.argv[1], "w") as z:
    z.writestr("paquete.json", json.dumps(m), zipfile.ZIP_DEFLATED)
    z.writestr("fotos/" + u(4), foto)
print(hashlib.sha256(foto).hexdigest())
