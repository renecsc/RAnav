#!/usr/bin/env python3
"""Compila la app firmada y la deja en docs/, con el version.json que leen los teléfonos.

Uso: RANAV_FIRMA=ranav.jks RANAV_FIRMA_CLAVE=… ANDROID_HOME=… tools/publicar_android.py "Novedades"
Antes hay que subir versionCode y versionName en android/app/build.gradle.kts.
"""
import hashlib, json, os, re, shutil, subprocess, sys
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
PUB = RAIZ / "android/publicado"
VER, APK = PUB / "version.json", PUB / "RAnav.apk"


def correr(*a, en=RAIZ):
    return subprocess.run(a, cwd=en, check=True, text=True, stdout=subprocess.PIPE).stdout


def herramienta(n):
    return str(max(Path(os.environ["ANDROID_HOME"], "build-tools").glob(f"*/{n}"), key=lambda p: [int(x) for x in re.findall(r"\d+", p.parent.name)]))


def firma(apk):
    return re.search(r"certificate SHA-256 digest: (\w+)", correr(herramienta("apksigner"), "verify", "--print-certs", str(apk))).group(1)


def main():
    novedades = sys.argv[1]
    os.environ["RANAV_FIRMA"] = str(Path(os.environ["RANAV_FIRMA"]).resolve())
    web = lambda: correr("npm", "run", "build:pages", en=RAIZ / "web")
    web()  # la interfaz va dentro del APK
    correr("./gradlew", "assembleRelease", en=RAIZ / "android")
    nuevo = RAIZ / "android/app/build/outputs/apk/release/app-release.apk"
    m = re.search(r"versionCode='(\d+)' versionName='([^']+)'", correr(herramienta("aapt2"), "dump", "badging", str(nuevo)))
    codigo, nombre = int(m[1]), m[2]
    if APK.exists() and firma(APK) != firma(nuevo):
        sys.exit("La firma no es la de la versión publicada: los teléfonos no podrían actualizar.")
    if VER.exists() and codigo <= json.loads(VER.read_text())["codigo"]:
        sys.exit(f"versionCode {codigo} no es mayor que el publicado.")
    shutil.copy(nuevo, APK)
    datos = APK.read_bytes()
    VER.write_text(json.dumps({"codigo": codigo, "nombre": nombre, "novedades": novedades, "bytes": len(datos), "sha256": hashlib.sha256(datos).hexdigest()}, ensure_ascii=False, indent=2) + "\n")
    web()  # ahora con el APK y version.json nuevos
    print(f"Listo {nombre} ({codigo}). Falta subir los cambios.")


main()
