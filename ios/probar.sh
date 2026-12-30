#!/bin/bash
# Prueba la app en un iPhone simulado, de principio a fin. Necesita un Mac con Xcode 26 y permiso de sudo
# (para cortar el acceso a los servidores de mapas). Uso: ios/probar.sh "iPhone 17"
set -euo pipefail
cd "$(dirname "$0")"
R=/tmp/ranav-ios; rm -rf $R; mkdir -p $R; [ ! -d /tmp/dd ] || ln -s /tmp/dd $R/dd
RT=$(xcrun simctl list runtimes -j | python3 -c 'import json,sys;print([r for r in json.load(sys.stdin)["runtimes"] if r["platform"]=="iOS" and r["isAvailable"]][-1]["identifier"])')
D=$(xcrun simctl create RAnav "$1" "$RT")
echo "$1 con $RT"
fin() { sudo sed -i '' '/# ranav$/d' /etc/hosts; xcrun simctl delete "$D" >/dev/null 2>&1 || true; }
trap fin EXIT
xcrun simctl bootstatus "$D" -b >/dev/null
# En español de Chile, como los teléfonos del equipo.
xcrun simctl spawn "$D" defaults write -g AppleLanguages -array es-CL
xcrun simctl spawn "$D" defaults write -g AppleLocale es_CL
xcrun simctl shutdown "$D"; xcrun simctl bootstatus "$D" -b >/dev/null

prueba() {
  local t=$1
  if ! xcodebuild test-without-building -project RAnav.xcodeproj -scheme RAnav -destination "id=$D" -derivedDataPath $R/dd \
      -parallel-testing-enabled NO -only-testing:"Pruebas/Pruebas/$t" > "$R/$t.log" 2>&1; then
    grep -E "✓|error:|failed" "$R/$t.log" | head -20 || true
    # Lo que se alcanzaba a ver en la app al fallar.
    grep -E "label: '" "$R/$t.log" | tail -60 || true
    xcrun simctl spawn "$D" log show --last 3m --style compact --predicate 'process == "RAnav" OR (process CONTAINS "WebKit" AND messageType == error)' 2>/dev/null | tail -30 || true
    echo "✗ $t"; exit 1
  fi
  grep "✓" "$R/$t.log"
}
archivos() { echo "$HOME/Library/Developer/CoreSimulator/Devices/$D/data/Containers/Shared/AppGroup"/*/"File Provider Storage"; }

prueba test1Grabacion
A=$(archivos); [ -d "$A" ] || { echo "✗ no está la carpeta «En mi iPhone»"; exit 1; }
python3 -I revisar.py recorrido "$A"/op-iphone-*.ranav $R/enviadas.json

H=$(python3 -I ../web/e2e/operacion_ajena.py "$A/op recibida.ranav")
prueba test2Archivo
python3 -I revisar.py vuelta "$A"/op-recibida-*.ranav "$H"

prueba test3Zona
for h in s3.amazonaws.com tiles.openfreemap.org tiles.maps.eox.at tile.openstreetmap.org tile.opentopomap.org; do printf '127.0.0.1 %s # ranav\n::1 %s # ranav\n' $h $h; done | sudo tee -a /etc/hosts >/dev/null
sudo dscacheutil -flushcache; sudo killall -HUP mDNSResponder
for h in s3.amazonaws.com tiles.openfreemap.org; do ! curl -s -m 5 -o /dev/null "https://$h/" || { echo "✗ $h sigue disponible"; exit 1; }; done
prueba test4SinRed
python3 -m venv $R/v && $R/v/bin/pip -q install pillow
$R/v/bin/python -I revisar.py mapa $R/con-red.png $R/sin-red.png $R/con-red-cerca.png $R/sin-red-cerca.png
echo "Todo correcto"
