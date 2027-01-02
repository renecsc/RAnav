# Instala RAnav en un Windows de verdad y prueba el servidor. Ejecutar como administrador, con PowerShell 7.
# Tailscale exige una cuenta: aquí lo reemplaza un doble que anota lo que se le pide. Lo demás es real.
# Uso: pwsh windows/probar.ps1 RAnav-Windows.exe
param([Parameter(Mandatory)][string]$Instalador)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
[Console]::OutputEncoding = [Text.UTF8Encoding]::new()
$A = 'http://127.0.0.1:8080'
$D = "$env:ProgramData\RAnav"
$R = "$env:ProgramFiles\RAnav\ranav.exe"
$Tailscale = "$env:ProgramFiles\Tailscale"
function ok($t) { Write-Host "✓ $t" }
function no($t) {
  Write-Host "✗ $t"
  sc.exe queryex RAnav; Get-ChildItem $D -Recurse -ErrorAction Ignore | Select-Object FullName, Length | Format-Table -AutoSize | Out-String -Width 200 | Write-Host
  Get-ChildItem $D\datos\registros, $D\datos\falla.txt -ErrorAction Ignore | Get-Content -Tail 20 | Write-Host
  Get-WinEvent -FilterHashtable @{LogName = 'System'; ProviderName = 'Service Control Manager'} -MaxEvents 8 -ErrorAction Ignore | Format-List TimeCreated, Message | Out-String | Write-Host
  exit 1
}
function instalar { $p = Start-Process $Instalador '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /LOG=instalar.log' -Wait -PassThru; if ($p.ExitCode) { Get-Content instalar.log -Tail 40; no "el instalador terminó con $($p.ExitCode)" } }
function listo { foreach ($i in 1..30) { try { if ((Invoke-RestMethod "$A/api/salud" -TimeoutSec 5).ok) { return } } catch {}; Start-Sleep 1 }; no 'el servidor no responde' }
# Con la cuenta que creó la prueba de la ventana o, si todavía no hay, con la clave del servidor.
function entrar($clave) {
    $n = 'Prueba'
    if ((Invoke-RestMethod "$A/api/salud").cuenta) { $n = 'admin'; $clave = 'Quillay-de-prueba-77' }
    (Invoke-RestMethod "$A/api/entrar" -Method Post -ContentType application/json -Body (@{name = $n; key = $clave; token = $true } | ConvertTo-Json)).token
}
function equipo($t) { Invoke-RestMethod "$A/api/equipo" -Headers @{authorization = "Bearer $t" } }
function norte($t) { @((equipo $t).cordadas | Where-Object name -EQ 'Norte').Count -eq 1 }

instalar; listo
$s = Get-CimInstance Win32_Service -Filter "Name='RAnav'"
if ($s.StartName -ne 'NT SERVICE\RAnav') { no "corre con otra cuenta: $($s.StartName)" }
if ($s.StartMode -ne 'Auto') { no "no parte con el computador: $($s.StartMode)" }
$clave = (& $R clave)[-1]
if ($clave -ne (Get-Content $D\datos\clave.txt -Raw).Trim() -or $clave.Length -lt 12) { no 'ranav clave muestra otra cosa' }
ok 'el instalador deja el servidor encendido, con su propia cuenta y partida automática'

# Una persona sin permisos de administración, de verdad: otra cuenta del computador.
$pw = ConvertTo-SecureString "Aa1!$([guid]::NewGuid())" -AsPlainText -Force
New-LocalUser visita -Password $pw | Out-Null
Add-LocalGroupMember -SID S-1-5-32-545 -Member visita
$cred = [pscredential]::new("$env:COMPUTERNAME\visita", $pw)
$pub = "$env:PUBLIC\visita"; New-Item $pub -ItemType Directory -Force | Out-Null; icacls $pub /grant 'visita:(OI)(CI)F' /Q | Out-Null
Set-Content "$pub\ver.cmd" "@echo off`r`ntype `"$D\datos\clave.txt`" > `"$pub\clave.txt`" 2>&1`r`ndir `"$D\respaldos`" > `"$pub\copias.txt`" 2>&1`r`necho x > `"$D\ranav.conf`" 2> `"$pub\conf.txt`"`r`necho x > `"$D\intruso.txt`" 2>> `"$pub\conf.txt`"`r`nwhoami > `"$pub\quien.txt`""
Start-Process cmd.exe "/c $pub\ver.cmd" -Credential $cred -WorkingDirectory $pub -Wait
if ((Get-Content "$pub\quien.txt" -Raw) -notmatch 'visita') { no 'la prueba no corrió con la otra cuenta' }
if ((Get-Content "$pub\clave.txt" -Raw) -match [regex]::Escape($clave)) { no 'cualquiera ve la clave' }
if ((Test-Path $D\intruso.txt) -or (Test-Path $D\ranav.conf)) { no 'cualquiera cambia la configuración' }
Remove-LocalUser visita
ok 'otra cuenta del computador no ve la clave ni cambia la configuración'

if ((Invoke-WebRequest $A).Content -notmatch 'RAnav') { no 'no entrega la interfaz' }
$c = (Invoke-WebRequest "$A/api/entrar" -Method Post -ContentType application/json -Body '{"name":"X","key":"clave-equivocada-1"}' -SkipHttpErrorCheck).StatusCode
if ($c -ne 401) { no "acepta otra clave: $c" }
$t = entrar $clave
Invoke-RestMethod "$A/api/equipo/cordadas" -Method Post -ContentType application/json -Headers @{authorization = "Bearer $t" } -Body '{"name":"Norte"}' | Out-Null
$c = (Invoke-WebRequest "$A/teselas/leyendas/14/4951/9953" -Headers @{authorization = "Bearer $t" } -SkipHttpErrorCheck).StatusCode
if ($c -ne 200) { no "no trae mapas: $c" }
$e = Get-NetTCPConnection -LocalPort 8080 -State Listen
if (@($e | Where-Object LocalAddress -NE '127.0.0.1').Count) { no 'queda abierto a la red del lugar' }
ok 'entrega la interfaz y mapas, rechaza una clave equivocada y no abre puertos hacia afuera'

if ((powercfg /requests | Out-String) -notmatch '(?s)ranav\.exe|RAnav') { powercfg /requests; no 'el computador podría suspenderse' }
ok 'impide que el computador se suspenda solo'

Stop-Process -Id (Get-CimInstance Win32_Service -Filter "Name='RAnav'").ProcessId -Force; Start-Sleep 4; listo
if (!(norte $t)) { no 'se perdieron datos al morir el servidor' }
Restart-Service RAnav; listo
if (!(norte $t)) { no 'se perdieron datos al reiniciar el servicio' }
ok 'si el servidor muere, vuelve solo con los datos'

& $R respaldar | Write-Host
if ($LASTEXITCODE) { no 'no pudo respaldar' }
$copia = Get-ChildItem $D\respaldos\ranav-*.db | Select-Object -Last 1
python -c "import sqlite3,sys; assert sqlite3.connect(sys.argv[1]).execute('SELECT count(*) FROM cordadas WHERE name = ?', ('Norte',)).fetchone()[0] == 1" $copia.FullName
if ($LASTEXITCODE) { no 'la copia no trae los datos' }
ok 'copia los datos en uso y la copia los trae'

# Fichas: la médica solo la registra una persona con ese permiso, aquí, quien lidera.
function pide($t, $ruta, $datos) { Invoke-RestMethod "$A$ruta" -Method Post -Headers @{ authorization = "Bearer $t" } -ContentType 'application/json' -Body (ConvertTo-Json $datos) }
$lider = pide $t '/api/equipo/personas' @{ name = 'Laura'; role = 'lider' }
$tl = (Invoke-RestMethod "$A/api/entrar" -Method Post -ContentType 'application/json' -Body (ConvertTo-Json @{ name = $lider.person.code; key = $lider.key; token = $true })).token
pide $tl "/api/gestion/personas/$($lider.person.id)/salud" @{ alergias = 'ALERGIA-INVENTADA' } | Out-Null
& $R respaldar | Out-Null
if ($LASTEXITCODE) { no 'no pudo respaldar con fichas médicas' }
if ((Get-FileHash $D\datos\salud.clave).Hash -ne (Get-FileHash $D\respaldos-fichas\salud.clave).Hash) { no 'no copia la llave de las fichas' }
foreach ($c in "$D\respaldos-fichas", "$D\datos") { if ((icacls $c | Out-String) -match 'S-1-5-32-545|BUILTIN\\Users') { no "otra persona podría leer $c" } }
foreach ($f in Get-ChildItem $D -Recurse -File) { $s = [IO.File]::Open($f.FullName, 'Open', 'Read', 'ReadWrite,Delete'); $m = New-Object IO.MemoryStream; $s.CopyTo($m); $s.Close(); if ([Text.Encoding]::UTF8.GetString($m.ToArray()).Contains('ALERGIA-INVENTADA')) { no "la ficha médica quedó sin cifrar en $($f.Name)" } }
ok 'respalda la llave de las fichas médicas aparte, y nada queda sin cifrar'

# La copia automática, un minuto después de partir.
$antes = @(Get-ChildItem $D\respaldos\ranav-*.db).Count
foreach ($i in 1..80) { if (@(Get-ChildItem $D\respaldos\ranav-*.db).Count -gt $antes) { break }; Start-Sleep 1 }
if (@(Get-ChildItem $D\respaldos\ranav-*.db).Count -le $antes) { no 'no hace copias por su cuenta' }
ok 'también las hace por su cuenta'

& $R publicar; if (!$LASTEXITCODE) { no 'publicó sin Tailscale' }
New-Item $Tailscale -ItemType Directory -Force | Out-Null
Set-Content doble.cs 'class P { static int Main(string[] a) { System.IO.File.AppendAllText(@"C:\Users\Public\tailscale.txt", string.Join(" ", a) + "\n"); if (a[0] == "status") System.Console.WriteLine("{\"BackendState\":\"Running\",\"Self\":{\"DNSName\":\"puesto.prueba.ts.net.\"}}"); return 0; } }'
& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo "/out:$Tailscale\tailscale.exe" doble.cs
$env:RANAV_ESPERA = 1
foreach ($i in 1..2) { & $R publicar | Out-Null; if (!$LASTEXITCODE) { no 'dio por publicada una dirección que no existe' } }
$pedido = Get-Content C:\Users\Public\tailscale.txt
if ($pedido -notcontains 'funnel --bg --yes 8080') { no 'no pidió publicar el puerto' }
if ($pedido -notcontains 'set --unattended') { no 'Tailscale se desconectaría al cerrar la sesión' }
if (@(Select-String RANAV_PUBLICA= $D\ranav.conf).Count -ne 1) { no 'repite la dirección en ranav.conf' }
listo
if ((equipo $t).public -ne 'https://puesto.prueba.ts.net') { no 'las invitaciones no usan la dirección pública' }
ok 'publica con Tailscale, no da por bueno lo que no responde, y las invitaciones llevan la dirección pública'

# La comprobación desde internet: contra un sitio real que no es RAnav, y con HTTPS verdadero de Caddy.
Set-Content $D\ranav.conf 'RANAV_PUBLICA=https://example.com'
if ((& $R estado | Out-String) -notmatch '✗ https://example.com') { no 'confunde otro sitio con RAnav' }
Set-Content $D\ranav.conf 'RANAV_PUBLICA=https://puesto.prueba.ts.net'
choco install caddy -y --no-progress | Out-Null
Set-Content Caddyfile "{`n skip_install_trust`n auto_https disable_redirects`n}`npuesto.prueba.ts.net {`n tls internal`n reverse_proxy 127.0.0.1:8080`n}"
Set-Content dns.mjs "import{createServer}from'http';createServer((q,r)=>r.end(JSON.stringify({Answer:[{type:5,data:'alias.ts.net.'},{type:1,data:'127.0.0.1'}]}))).listen(8053,'127.0.0.1')"
$caddy = Start-Process (Get-Command caddy).Source 'run --config Caddyfile --adapter caddyfile' -PassThru -NoNewWindow -RedirectStandardError caddy.txt
$dns = Start-Process node dns.mjs -PassThru -NoNewWindow
$env:RANAV_DNS = 'http://127.0.0.1:8053/'
$raiz = "$env:APPDATA\Caddy\pki\authorities\local\root.crt"
foreach ($i in 1..30) { if (Test-Path $raiz) { break }; Start-Sleep 1 }; Start-Sleep 3
# El DNS de mentira a veces tarda más que Caddy en partir.
foreach ($i in 1..30) { try { Invoke-RestMethod $env:RANAV_DNS | Out-Null; break } catch { if ($i -eq 30) { no 'el DNS de la prueba no partió' }; Start-Sleep 1 } }
$dice = & $R estado | Out-String
if ($dice -notmatch '✗ https://puesto.prueba.ts.net' -or $dice -notmatch 'certificate') { no "no rechazó por el certificado: $dice" }
Import-Certificate $raiz -CertStoreLocation Cert:\LocalMachine\Root | Out-Null
$dice = & $R estado | Out-String
if ($dice -notmatch '✓ Los teléfonos llegan por https://puesto.prueba.ts.net') { Get-Content caddy.txt -Tail 5; curl.exe -sv --ssl-no-revoke --resolve puesto.prueba.ts.net:443:127.0.0.1 https://puesto.prueba.ts.net/api/salud; no "no reconoce una dirección que sí responde: $dice" }
Stop-Process $caddy, $dns
Remove-Item env:RANAV_DNS, env:RANAV_ESPERA
ok '«ranav estado» distingue lo que responde de lo que no, y exige un certificado válido'

Remove-Item $Tailscale -Recurse
choco install tailscale -y --no-progress | Out-Null
$ayuda = (& "$Tailscale\tailscale.exe" funnel --help 2>&1 | Out-String) + (& "$Tailscale\tailscale.exe" set --help 2>&1 | Out-String) + (& "$Tailscale\tailscale.exe" up --help 2>&1 | Out-String)
foreach ($o in '--bg', '--yes', '--unattended') { if ($ayuda -notmatch $o) { no "el Tailscale de Windows no tiene $o" } }
ok 'el Tailscale verdadero de Windows acepta las opciones que se usan'

instalar; listo
if (!(norte $t)) { no 'actualizar borró datos' }
if (!(Select-String puesto.prueba $D\ranav.conf)) { no 'actualizar borró la configuración' }
ok 'actualizar conserva los datos y la configuración'
