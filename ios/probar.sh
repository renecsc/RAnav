#!/bin/bash
# Prueba la app en un iPhone simulado, de principio a fin. Necesita un Mac con Xcode 26 y permiso de sudo
# (para cortar el acceso a los servidores de mapas). Uso: ios/probar.sh "iPhone 17"
set -euo pipefail
cd "$(dirname "$0")"
R=/tmp/ranav-ios; rm -rf $R; mkdir -p $R; [ ! -d /tmp/dd ] || ln -s /tmp/dd $R/dd
cp Pruebas/sin_bloques.js $R/guion.js # lo lee la app si se compiló con MAC_VIRTUAL
: > $R/entregadas.txt # ahí anota la app cada posición que iOS le entrega
# IOS=18 elige la versión de iOS; si no, la más nueva. GPS=no omite la grabación.
RT=$(xcrun simctl list runtimes -j | python3 -c 'import json,sys;print([r for r in json.load(sys.stdin)["runtimes"] if r["platform"]=="iOS" and r["isAvailable"] and r["version"].startswith(sys.argv[1])][-1]["identifier"])' "${IOS:-}")
D=$(xcrun simctl create RAnav "$1" "$RT")
echo "$1 con $RT"
fin() { sudo sed -i '' '/# ranav$/d' /etc/hosts; xcrun simctl delete "$D" >/dev/null 2>&1 || true; }
trap fin EXIT
xcrun simctl bootstatus "$D" -b >/dev/null
# En español de Chile, como los teléfonos del equipo.
xcrun simctl spawn "$D" defaults write -g AppleLanguages -array es-CL
xcrun simctl spawn "$D" defaults write -g AppleLocale es_CL
xcrun simctl shutdown "$D"; xcrun simctl bootstatus "$D" -b >/dev/null

fallas=0
# Miniatura dentro del registro: permite ver la pantalla sin bajar las capturas.
mini() {
  [ -f "$R/$1.png" ] || return 0
  sips -Z 1000 -s format jpeg -s formatOptions 45 "$R/$1.png" --out "$R/$1.jpg" >/dev/null
  echo "MINI $1 $(base64 -i "$R/$1.jpg" | tr -d '\n')"
}
prueba() {
  local t=$1 ok=0 p
  xcodebuild test-without-building -project RAnav.xcodeproj -scheme RAnav -destination "id=$D" -derivedDataPath $R/dd \
    -parallel-testing-enabled NO -only-testing:"Pruebas/Pruebas/$t" > "$R/$t.log" 2>&1 || ok=1
  grep "✓\|la página tardó\|iOS tardó" "$R/$t.log" || true
  xcrun simctl spawn "$D" log show --last 15m --style compact --predicate 'subsystem == "io.github.renecsc.ranav" OR (process == "ReportCrash" AND eventMessage CONTAINS "RAnav")' 2>/dev/null | tail -n +2 | tail -8 || true
  # Por qué murió la página o el proceso gráfico, según WebKit y los informes del Mac.
  xcrun simctl spawn "$D" log show --last 15m --style compact --predicate 'process == "RAnav" AND subsystem == "com.apple.WebKit" AND (eventMessage CONTAINS "erminat" OR eventMessage CONTAINS "GPUProcess" OR eventMessage CONTAINS "didClose" OR eventMessage CONTAINS "crash" OR eventMessage CONTAINS "nresponsive" OR eventMessage CONTAINS "emory")' 2>/dev/null | grep -v "ProcessThrottler\|Timestamp" | cut -c1-330 | awk '!x[substr($0,60)]++' | tail -30 || true
  python3 -I caidas.py 15 || true
  [ $ok = 0 ] && return 0
  grep -E "error:" "$R/$t.log" | cut -c1-400 | head -8 || true
  # Lo que se alcanzaba a ver en la app al fallar.
  grep -E "label: '" "$R/$t.log" | grep -v "Barra de desplazamiento" | sed 's/^ *//; s/0x[0-9a-f]*, //; s/{{[^}]*}, {[^}]*}}, //' | tail -60 | cut -c1-160 || true
  p=$(ls $R | grep "^final-.*$t.png" | head -1); mini "${p%.png}"
  echo "✗ $t"; fallas=$((fallas + 1)); return 1
}
# Carpeta del Mac donde iOS dejó lo guardado en «En mi iPhone»: es la que contiene la operación recién guardada.
archivos() {
  local f; f=$(find "$HOME/Library/Developer/CoreSimulator/Devices/$D/data" -name 'op-iphone-*.ranav' -path '*File Provider Storage*' 2>/dev/null | head -1)
  [ -n "$f" ] && dirname "$f" || { find "$HOME/Library/Developer/CoreSimulator/Devices/$D/data" \( -name '*.ranav' -o -name 'File Provider Storage' \) 2>/dev/null | head -20 >&2; }
}

# Una falla no detiene las demás: cada corrida en un Mac prestado muestra todo lo que encuentre.
revisa() { "$@" || { echo "✗ revisión: $2 $3"; fallas=$((fallas + 1)); }; }
A=""
if [ "${GPS:-si}" = no ]; then
  echo "— sin comprobar en este simulador: la grabación del recorrido"
  prueba test1Basica || true
elif prueba test1Grabacion; then
  A=$(archivos)
  revisa python3 -I revisar.py recorrido "$A"/op-iphone-*.ranav $R/enviadas.json
fi
for f in permiso mapa tras-bloqueo recorrido selector compartir; do mini $f; done

[ -n "$A" ] || A=$(archivos)
if [ -d "$A" ]; then
  H=$(python3 -I ../web/e2e/operacion_ajena.py "$A/op recibida.ranav")
  if prueba test2Archivo; then revisa python3 -I revisar.py vuelta "$A"/op-recibida-*.ranav "$H"; fi
else echo "✗ test2Archivo: falta la carpeta «En mi iPhone»"; fallas=$((fallas + 1)); fi
for f in archivos juntar lista repetido; do mini $f; done

if prueba test3Zona; then
  for h in s3.amazonaws.com tiles.openfreemap.org tiles.maps.eox.at tile.openstreetmap.org tile.opentopomap.org; do printf '127.0.0.1 %s # ranav\n::1 %s # ranav\n' $h $h; done | sudo tee -a /etc/hosts >/dev/null
  sudo dscacheutil -flushcache; sudo killall -HUP mDNSResponder
  for h in s3.amazonaws.com tiles.openfreemap.org; do ! curl -s -m 5 -o /dev/null "https://$h/" || { echo "✗ $h sigue disponible"; exit 1; }; done
  if prueba test4SinRed; then
    python3 -m venv $R/v && $R/v/bin/pip -q install pillow
    revisa $R/v/bin/python -I revisar.py mapa $R/con-red.png $R/sin-red.png $R/con-red-cerca.png $R/sin-red-cerca.png
  fi
fi
for f in elegir-zona zona con-red sin-red con-red-cerca sin-red-cerca; do mini $f; done
[ $fallas = 0 ] || { echo "$fallas con fallas"; exit 1; }
echo "Todo correcto"
