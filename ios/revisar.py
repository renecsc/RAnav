"""Revisa, sin usar la app, lo que las pruebas de iPhone dejaron guardado."""
import hashlib, json, math, sys, zipfile


def abre(f):
    z = zipfile.ZipFile(f)
    assert z.testzip() is None, "el archivo está dañado"
    return z, json.loads(z.read("paquete.json"))


def metros(a, b):
    k = math.pi / 180 * 6371000
    return math.hypot((a[0] - b[0]) * k, (a[1] - b[1]) * k * math.cos(math.radians(a[0])))


def recorrido(f, enviadas):
    _, m = abre(f)
    [t] = [e["data"] for e in m["entities"] if e["data"]["kind"] == "track"]
    pts = [q for s in t["segments"] for q in s]
    env = json.load(open(enviadas))
    llegaron = [float(x.split()[0]) for x in open("/tmp/ranav-ios/entregadas.txt")]
    print(f"  iOS entregó {sum(any(abs(e[0] - y) < 1e-6 for y in llegaron) for e in env)} de {len(env)} posiciones")
    falta = [(i, round(min(metros(e, (q["lat"], q["lon"])) for q in pts), 1)) for i, e in enumerate(env)]
    falta = [x for x in falta if x[1] > 3]
    print(f"  {len(env)} posiciones enviadas, {len(pts)} puntos en {len(t['segments'])} tramos")
    assert not falta, f"posiciones que no quedaron [número, metros]: {falta}"
    assert all(min(metros(e, (q["lat"], q["lon"])) for e in env) <= 3 for q in pts), "hay puntos que el GPS no entregó"
    assert all(b["t"] > a["t"] and b["lat"] >= a["lat"] - 1e-5 for a, b in zip(pts, pts[1:])), "puntos fuera de orden"
    assert m["de"] == "Ana"
    print("✓ todas las posiciones quedaron, en orden, sin puntos inventados")


def vuelta(f, foto):
    z, m = abre(f)
    quien = sorted((e["data"]["name"], e["updated_by"]) for e in m["entities"])
    assert quien == [(n, "C1-R1 Rosa") for n in ("Abanico Rosa", "Op Recibida", "Refugio Rosa", "Suela")], quien
    [s] = [e["data"]["pattern"] for e in m["entities"] if e["data"]["kind"] == "search"]
    assert (s["angle"], s["radius_m"]) == (120, 200)
    assert [hashlib.sha256(z.read(n)).hexdigest() for n in z.namelist() if n.startswith("fotos/")] == [foto], "la foto cambió"
    print("✓ conserva autores, búsqueda y la foto de 5 MB intacta")


def mapa(*fotos):
    from PIL import Image, ImageChops, ImageStat
    # Solo el mapa: arriba y abajo cambian la hora, las tarjetas y los avisos.
    im = [Image.open(f).convert("RGB") for f in fotos]
    corte = [i.crop((0, int(i.height * .28), int(i.width * .8), int(i.height * .8))) for i in im]
    def distinto(a, b):
        h = ImageChops.difference(a, b).convert("L").histogram()
        return sum(h[40:]) / sum(h)
    def cuenta(c):
        b = c.resize((200, 200)).tobytes()
        return len({b[i:i + 3] for i in range(0, len(b), 3)})
    colores = [cuenta(c) for c in corte]
    lejos, cerca, control = distinto(corte[0], corte[1]), distinto(corte[2], corte[3]), distinto(corte[0], corte[2])
    print(f"  píxeles distintos con y sin red: {lejos:.2%} y {cerca:.2%}; entre los dos acercamientos: {control:.2%}; colores: {colores}")
    assert min(colores) > 500, "el mapa está vacío"
    assert control > .05, "el mapa no cambió al acercarse"
    assert max(lejos, cerca) < .01, "sin red el mapa es otro"
    print("✓ sin acceso a los servidores el mapa guardado es el mismo, también al acercarse")


{"recorrido": recorrido, "vuelta": vuelta, "mapa": mapa}[sys.argv[1]](*sys.argv[2:])
