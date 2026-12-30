"""Resume los informes de caída de los últimos minutos: qué proceso, por qué y dónde. Uso: python3 -I caidas.py [minutos]"""
import json, pathlib, sys, time

desde = time.time() - 60 * float(sys.argv[1] if len(sys.argv) > 1 else 20)
vistos = {}
for f in sorted(pathlib.Path.home().glob("Library/Logs/DiagnosticReports/**/*.ips"), key=lambda f: f.stat().st_mtime):
    if f.stat().st_mtime < desde:
        continue
    try:
        cab, cuerpo = f.read_text(errors="replace").split("\n", 1)
        d = json.loads(cuerpo)
    except ValueError:
        print("  informe que no se entiende:", f.name)
        continue
    nombre = d.get("procName") or json.loads(cab).get("app_name")
    clave = (nombre, json.dumps(d.get("exception")), json.dumps(d.get("termination")))
    vistos[clave] = vistos.get(clave, 0) + 1
    if vistos[clave] > 1:
        continue
    print(f"  CAÍDA {nombre} {d.get('captureTime')} · {d.get('exception')} · {d.get('termination')} · {d.get('asi')}"[:700])
    libs = [i.get("name", "?") for i in d.get("usedImages", [])]
    for h in d.get("threads", []):
        if h.get("triggered"):
            for c in h.get("frames", [])[:14]:
                print("     ", libs[c["imageIndex"]] if c["imageIndex"] < len(libs) else "?", c.get("symbol", hex(c.get("imageOffset", 0)))[:150])
for (n, *_), k in vistos.items():
    print(f"  {n}: {k} caídas iguales")
