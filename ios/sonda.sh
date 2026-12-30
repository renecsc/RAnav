#!/bin/bash
# Temporal: compara qué posiciones entrega el simulador según la configuración y la forma de simular.
set -uo pipefail
cd "$(dirname "$0")"
mkdir -p /tmp/ranav-ios; cp Pruebas/sin_bloques.js /tmp/ranav-ios/guion.js; : > /tmp/ranav-ios/entregadas.txt
RT=$(xcrun simctl list runtimes -j | python3 -c 'import json,sys;print([r for r in json.load(sys.stdin)["runtimes"] if r["platform"]=="iOS" and r["isAvailable"] and r["version"].startswith(sys.argv[1])][-1]["identifier"])' "$IOS")
D=$(xcrun simctl create Sonda "$1" "$RT"); xcrun simctl bootstatus "$D" -b >/dev/null
xcrun simctl install "$D" /tmp/dd/Build/Products/Debug-iphonesimulator/RAnav.app
xcrun simctl privacy "$D" grant location io.github.renecsc.ranav
ver() { echo "=== $1"; xcrun simctl spawn "$D" log show --last "$2" --style compact --predicate 'category == "sonda"' 2>/dev/null | grep SONDA | sed 's/.*SONDA/SONDA/' | tail -"$3"; }
xcrun simctl location "$D" set -36.02,-71.2
xcrun simctl launch "$D" io.github.renecsc.ranav; sleep 25
for i in 1 2 3 4 5 6 7 8; do xcrun simctl location "$D" set "$(python3 -c "print(-36.02+$i*0.00018)"),-71.2"; sleep 2; done
ver "simctl set, 8 pasos" 90s 60
xcrun simctl location "$D" start --speed=13 --interval=1 -36.02,-71.2 -36.01,-71.2; sleep 15
ver "simctl start, 15 s" 18s 90 | awk '{print $1,$2}' | sort | uniq -c
xcrun simctl location "$D" clear; xcrun simctl terminate "$D" io.github.renecsc.ranav
xcodebuild test-without-building -project RAnav.xcodeproj -scheme RAnav -destination "id=$D" -derivedDataPath /tmp/dd -parallel-testing-enabled NO -only-testing:Pruebas/Pruebas/testSonda > /tmp/sonda.log 2>&1
grep "SONDA pantalla\|la página tardó\|error:" /tmp/sonda.log
ver "XCUIDevice.location, 8 pasos y 8 grabando" 90s 140
xcrun simctl delete "$D"
