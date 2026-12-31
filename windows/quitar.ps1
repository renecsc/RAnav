# Desinstala y comprueba que los datos queden. Va al final, después de la ventana.
$ErrorActionPreference = 'Stop'
$D = "$env:ProgramData\RAnav"
$p = Start-Process "$env:ProgramFiles\RAnav\unins000.exe" '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART' -Wait -PassThru
Start-Sleep 5
if ($p.ExitCode) { throw "desinstalar terminó con $($p.ExitCode)" }
if (Get-Service RAnav -ErrorAction Ignore) { throw 'quedó el servicio' }
if (Test-Path "$env:ProgramFiles\RAnav\ranav.exe") { throw 'quedó el programa' }
if (!(Test-Path $D\datos\ranav.db) -or !(Test-Path $D\datos\clave.txt)) { throw 'desinstalar borró los datos' }
Write-Host '✓ desinstalar quita el servicio y conserva los datos'
