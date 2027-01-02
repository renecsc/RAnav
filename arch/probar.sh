#!/bin/bash
# Prueba el paquete en un Arch Linux recién instalado, con systemd de verdad. Se ejecuta dentro de él, como root.
# Tailscale exige una cuenta: aquí lo reemplaza un doble que anota lo que se le pide. Lo demás es real.
# Uso: probar.sh carpeta-con-los-paquetes      y tras reiniciar:  probar.sh --tras-reinicio
set -euo pipefail
A=http://127.0.0.1:8080
ok() { echo "✓ $*"; }
no() { echo "✗ $*"; journalctl -u ranav -u ranav-respaldo -u ranav-despierto -n 40 --no-pager || true; exit 1; }
listo() { for _ in {1..30}; do curl -fsS -m 5 $A/api/salud >/dev/null 2>&1 && return; sleep 1; done; no "el servidor no responde"; }
# Con la cuenta que creó la prueba de la ventana o, si todavía no hay, con la clave del servidor.
CONTRASENA=Quillay-de-prueba-77
con_cuenta() { [ "$(curl -fsS -m 10 $A/api/salud | jq -r .cuenta)" = true ]; }
entrar() {
  local n=Prueba k=$1; if con_cuenta; then n=admin k=$CONTRASENA; fi
  curl -fsS -m 10 $A/api/entrar -H 'content-type: application/json' -d "{\"name\":\"$n\",\"key\":\"$k\",\"token\":true}" | jq -r .token
}
equipo() { curl -fsS -m 10 $A/api/equipo -H "authorization: Bearer $1"; }

if [ "$1" = --tras-reinicio ]; then
  listo
  t=$(entrar "$(cat /var/lib/ranav/clave.txt)")
  equipo "$t" | jq -e '.cordadas[] | select(.name == "Norte")' >/dev/null || no "se perdió la cordada"
  systemctl is-active -q ranav-respaldo.timer || no "sin copias automáticas"
  ok "tras reiniciar el computador parte solo, con la misma clave y los datos"
  exit 0
fi

instalar() { pacman -U --noconfirm "$1"/ranav-{servidor,escritorio}-*.pkg.tar.zst >/dev/null; }
instalar "$1"
systemctl is-enabled -q ranav 2>/dev/null && no "instalar no debe encenderlo sin pedirlo"
ranav publicar >/dev/null 2>&1 && no "publicó un servidor detenido"

# La ventana enciende el servidor con el botón y pkexec de verdad, y toma de ahí la clave.
pacman -S --noconfirm --needed nodejs xorg-server-xvfb xorg-xauth webkitgtk-6.0 desktop-file-utils xdg-utils ttf-dejavu >/dev/null
command -v WebKitWebDriver >/dev/null || no "falta WebKitWebDriver para la prueba"
desktop-file-validate /usr/share/applications/ranav.desktop || no "el acceso del menú no es válido"
PKEXEC=real VENTANA=/usr/bin/ranav-escritorio xvfb-run -a -s "-screen 0 1280x800x24" node /pruebas/escritorio.mjs || no "la ventana de escritorio no funciona"
printf 'PK' > /tmp/op.ranav
# Como los administradores de archivos (GIO) y como xdg-open dentro de una sesión: Arch deja «mimetype» en una ruta que solo agrega /etc/profile.
tipo=$(gio info -a standard::content-type /tmp/op.ranav | sed -n 's/.*content-type: //p')
[ "$tipo" = application/vnd.ranav+zip ] || no "los administradores de archivos no reconocen los .ranav: $tipo"
tipo=$(bash -lc 'xdg-mime query filetype /tmp/op.ranav')
[ "$tipo" = application/vnd.ranav+zip ] || no "xdg-open no reconoce los .ranav: $tipo ($(bash -lc 'command -v mimetype' || echo 'sin mimetype'))"
gio mime application/vnd.ranav+zip | grep -q ranav.desktop || no "los administradores de archivos no abren los .ranav con RAnav: $(gio mime application/vnd.ranav+zip)"
[ "$(xdg-mime query default application/vnd.ranav+zip)" = ranav.desktop ] || no "los .ranav no se abren con RAnav"
systemctl is-enabled -q ranav || no "encender desde la ventana no lo deja para el próximo arranque"
ok "la ventana de escritorio enciende el servidor, crea una operación y abre los archivos .ranav"

ranav iniciar
listo
[ "$(ps -o user= -p "$(systemctl show -P MainPID ranav)")" = ranav ] || no "corre con otra cuenta"
[ "$(stat -c '%a %U' /var/lib/ranav/clave.txt)" = "600 ranav" ] || no "la clave es legible por otros: $(stat -c '%a %U' /var/lib/ranav/clave.txt)"
clave=$(cat /var/lib/ranav/clave.txt)
journalctl -u ranav --no-pager | grep -qF "$clave" && no "la clave quedó en el diario"
[ "$(ranav clave | tail -1)" = "$clave" ] || no "ranav clave muestra otra cosa"
runuser -u nobody -- ranav clave >/dev/null 2>&1 && no "cualquiera ve la clave"
ok "corre con su propia cuenta y la clave solo la ve root"

curl -fsS $A/ | grep -q '<div id="app"' || curl -fsS $A/ | grep -qi '<title>RAnav' || no "no entrega la interfaz"
[ "$(curl -s -o /dev/null -w '%{http_code}' $A/api/entrar -H 'content-type: application/json' -d '{"name":"X","key":"clave-equivocada-1"}')" = 401 ] || no "acepta otra clave"
con_cuenta || no "la ventana no dejó creada la cuenta de administrador"
[ "$(curl -s -o /dev/null -w '%{http_code}' $A/api/entrar -H 'content-type: application/json' -d "{\"name\":\"X\",\"key\":\"$clave\"}")" = 401 ] || no "la clave del servidor sigue abriendo sesiones"
t=$(entrar "$clave")
curl -fsS $A/api/equipo/cordadas -H "authorization: Bearer $t" -H 'content-type: application/json' -d '{"name":"Norte"}' >/dev/null
[ "$(curl -s -o /dev/null -w '%{http_code}' -H "authorization: Bearer $t" $A/teselas/leyendas/14/4951/9953)" = 200 ] || no "no trae mapas"
ok "entrega la interfaz y mapas, y rechaza una clave equivocada"

for _ in {1..10}; do systemd-inhibit --list 2>/dev/null | grep -q RAnav && break; sleep 1; done
systemd-inhibit --list | grep RAnav | grep -q sleep || no "el computador podría suspenderse"
ok "impide que el computador se suspenda"

kill -9 "$(systemctl show -P MainPID ranav)"; sleep 3; listo
equipo "$t" | jq -e '.cordadas[] | select(.name == "Norte")' >/dev/null || no "se perdieron datos al morir el servidor"
ok "si el servidor muere, vuelve solo con los datos"

ranav respaldar
copia=$(ls /var/backups/ranav/*.db | tail -1)
[ "$(sqlite3 "$copia" "SELECT count(*) FROM cordadas WHERE name = 'Norte'")" = 1 ] || no "la copia no trae los datos"
[ "$(stat -c '%a %U' "$copia")" = "600 root" ] || no "la copia es legible por otros"
for i in $(seq 80); do touch "/var/backups/ranav/ranav-2020-01-01_0000$i.db"; done
systemctl start ranav-respaldo.service
[ "$(ls /var/backups/ranav | wc -l)" = 72 ] && [ -f "$copia" ] || no "no conserva las 72 copias más recientes"
ok "copia los datos en uso, la copia está íntegra y borra solo las más viejas"

# Fichas: la médica solo la registra una persona con ese permiso, aquí, quien lidera.
pide() { curl -fsS -H "authorization: Bearer $1" -H 'content-type: application/json' "${@:3}" "$A$2"; }
lider=$(pide "$t" /api/equipo/personas -d '{"name":"Laura","role":"lider"}')
quien=$(jq -r .person.id <<<"$lider")
tl=$(curl -fsS $A/api/entrar -H 'content-type: application/json' -d "$(jq '{name: .person.code, key, token: true}' <<<"$lider")" | jq -r .token)
pide "$tl" /api/gestion/personas/$quien/salud -d '{"alergias":"ALERGIA-INVENTADA"}'
doc=$(pide "$tl" /api/gestion/personas/$quien/documentos -d '{"tipo":"curso","nombre":"Curso"}' | jq -r .id)
printf '%%PDF-1.4 INVENTADO' > /tmp/curso.pdf
pide "$tl" /api/gestion/documentos/$doc -X PUT --data-binary @/tmp/curso.pdf >/dev/null
ranav respaldar; ranav respaldar
F=/var/backups/ranav-fichas
igual() { [ -s "$1" ] && [ "$(sha256sum < "$1")" = "$(sha256sum < "$2")" ]; }
igual /var/lib/ranav/salud.clave $F/salud.clave && igual /var/lib/ranav/documentos/$doc $F/documentos/$doc || no "no copia la llave o los documentos de las fichas"
[ "$(stat -c '%a %U' $F)" = "700 root" ] && [ "$(stat -c %U $F/salud.clave)" = root ] || no "otra persona podría leer la llave de las fichas"
[ -z "$(find $F -type f -perm /077)" ] || no "los respaldos de las fichas quedaron legibles por otros"
[ "$(ls -A $F)" = "$(printf 'documentos\nsalud.clave')" ] || no "el respaldo de las fichas dejó archivos a medias, o tomó la misma llave por otra"
[ "$(stat -c '%a %U' /var/lib/ranav/salud.clave)" = "600 ranav" ] || no "la llave de las fichas es legible por otros"
grep -rqa ALERGIA-INVENTADA /var/lib/ranav /var/backups && no "la ficha médica quedó sin cifrar en el disco"
# Se pierde la carpeta de datos: con los dos respaldos vuelve todo.
systemctl stop ranav; mv /var/lib/ranav/clave.txt /tmp/clave.txt
find /var/lib/ranav -mindepth 1 -delete
install -o ranav -g ranav -m 600 "$(ls /var/backups/ranav/*.db | tail -1)" /var/lib/ranav/ranav.db
install -o ranav -g ranav -m 600 $F/salud.clave /tmp/clave.txt -t /var/lib/ranav
cp -r $F/documentos /var/lib/ranav/ && chown -R ranav:ranav /var/lib/ranav/documentos
systemctl start ranav; listo
[ "$(pide "$tl" /api/gestion/personas/$quien/salud | jq -r .datos.alergias)" = ALERGIA-INVENTADA ] || no "no recupera la ficha médica desde los respaldos"
pide "$tl" /api/gestion/documentos/$doc > /tmp/vuelta.pdf; igual /tmp/curso.pdf /tmp/vuelta.pdf || no "no recupera un documento desde los respaldos"
pide "$tl" /api/gestion/documentos/$doc/quitar -d '{}'
ranav respaldar; [ -f $F/documentos/$doc ] || no "borra del respaldo un documento que una copia todavía nombra"
ok "respalda fichas médicas cifradas y documentos, y todo se recupera desde los respaldos"

cat > /usr/local/bin/tailscale <<'D'
#!/bin/bash
echo "$*" >> /tmp/tailscale.txt
[ "$1" = status ] && echo '{"BackendState":"Running","Self":{"DNSName":"puesto.prueba.ts.net."}}'
exit 0
D
chmod +x /usr/local/bin/tailscale
RANAV_ESPERA=1 PATH=/usr/local/bin:$PATH ranav publicar && no "dio por publicada una dirección que no existe"
RANAV_ESPERA=1 PATH=/usr/local/bin:$PATH ranav publicar >/dev/null 2>&1 || true
grep -qx 'funnel --bg --yes 8080' /tmp/tailscale.txt || no "no pidió publicar el puerto"
[ "$(grep -c RANAV_PUBLICA= /etc/ranav.conf)" = 1 ] || no "repite la dirección en /etc/ranav.conf"
listo
[ "$(equipo "$t" | jq -r .public)" = https://puesto.prueba.ts.net ] || no "las invitaciones no usan la dirección pública"
rm /usr/local/bin/tailscale
/usr/bin/tailscale funnel --help 2>&1 | grep -q -- '--bg' || no "el Tailscale de Arch no tiene --bg"
/usr/bin/tailscale funnel --help 2>&1 | grep -q -- '--yes' || no "el Tailscale de Arch no tiene --yes"
ok "publica con Tailscale, no da por bueno lo que no responde, y las invitaciones llevan la dirección pública"

# La comprobación desde internet, contra un sitio real que no es RAnav y contra uno que no existe.
sed -i 's|^RANAV_PUBLICA=.*|RANAV_PUBLICA=https://example.com|' /etc/ranav.conf
[[ "$(curl -fsS -H 'accept: application/dns-json' 'https://cloudflare-dns.com/dns-query?name=example.com&type=A' | jq -r '.Answer[0].data')" =~ ^[0-9.]+$ ]] || no "el DNS de internet no entregó una dirección"
dice=$(ranav estado) || no "ranav estado terminó con error: $dice"
[[ $dice == *'✗ https://example.com'* ]] || no "confunde otro sitio con RAnav: $dice"
sed -i 's|^RANAV_PUBLICA=.*|RANAV_PUBLICA=https://puesto.prueba.ts.net|' /etc/ranav.conf
ok "«ranav estado» distingue un sitio que no es RAnav"

# El caso bueno: HTTPS verdadero con Caddy. Solo se simula lo que respondería el DNS de internet.
pacman -S --noconfirm caddy >/dev/null
# Sin skip_install_trust, Caddy se declara de confianza en todo el sistema al partir, y no se probaría el rechazo.
printf '{\n skip_install_trust\n}\npuesto.prueba.ts.net {\n tls internal\n reverse_proxy 127.0.0.1:8080\n}\n' > /tmp/Caddyfile
caddy run --config /tmp/Caddyfile --adapter caddyfile >/tmp/caddy.txt 2>&1 &
raiz=/root/.local/share/caddy/pki/authorities/local/root.crt
for _ in {1..20}; do [ -s $raiz ] && break; sleep 1; done
cat > /usr/local/bin/curl <<'D'
#!/bin/bash
case "$*" in *cloudflare-dns.com*) echo '{"Answer":[{"type":5,"data":"alias.ts.net."},{"type":1,"data":"127.0.0.1"}]}' ;; *) exec /usr/bin/curl "$@" ;; esac
D
chmod +x /usr/local/bin/curl
for _ in {1..20}; do /usr/bin/curl -fsS --cacert $raiz --resolve puesto.prueba.ts.net:443:127.0.0.1 https://puesto.prueba.ts.net/api/salud >/dev/null 2>&1 && break; sleep 1; done
trust list | grep -qi caddy && no "el certificado de prueba ya era de confianza: no se probaría el rechazo"
dice=$(PATH=/usr/local/bin:$PATH ranav estado)
[[ $dice == *'✗ https://puesto.prueba.ts.net'* ]] || no "aceptó un certificado que no es de confianza: $dice"
trust anchor --store $raiz
dice=$(PATH=/usr/local/bin:$PATH ranav estado)
[[ $dice == *'✓ Los teléfonos llegan por https://puesto.prueba.ts.net'* ]] || no "no reconoce una dirección que sí responde: $dice $(tail -3 /tmp/caddy.txt)"
rm /usr/local/bin/curl; kill %1
ok "«ranav estado» reconoce una dirección que responde, y exige un certificado válido"

instalar "$1"; systemctl restart ranav
grep -q '✓ Servidor funcionando' <<<"$(ranav estado)" || no "«ranav estado» da por detenido un servidor recién reiniciado"
listo
equipo "$t" | jq -e '.cordadas[] | select(.name == "Norte")' >/dev/null || no "actualizar borró datos"
grep -q puesto.prueba /etc/ranav.conf || no "actualizar borró la configuración"
ok "actualizar conserva los datos y la configuración"
