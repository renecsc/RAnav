; Instalador de RAnav para Windows: ventana, servidor y archivos .ranav.
; ISCC /DVersion=0.0.0 /DOrigen=carpeta-con-los-archivos windows\ranav.iss
[Setup]
AppId={{6E0D5B0B-5C5B-4F0E-9C39-5B1F2C7A9E41}
AppName=RAnav
AppVersion={#Version}
AppPublisher=RAnav
AppPublisherURL=https://renecsc.github.io/RAnav/
DefaultDirName={autopf}\RAnav
DisableDirPage=yes
DisableProgramGroupPage=yes
DefaultGroupName=RAnav
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
ChangesAssociations=yes
CloseApplications=yes
RestartApplications=no
SetupIconFile=ranav.ico
UninstallDisplayIcon={app}\ranav-escritorio.exe
OutputBaseFilename=RAnav-Windows
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern

[Languages]
Name: "es"; MessagesFile: "compiler:Languages\Spanish.isl"

[Tasks]
Name: "escritorio"; Description: "Crear un acceso en el escritorio"

[Files]
Source: "{#Origen}\ranav.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Origen}\ranav-escritorio.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Origen}\web\*"; DestDir: "{app}\web"; Flags: ignoreversion recursesubdirs
Source: "{#Origen}\LICENSE"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Origen}\MicrosoftEdgeWebview2Setup.exe"; DestDir: "{tmp}"; Flags: deleteafterinstall; Check: FaltaWebView2

[InstallDelete]
; Los nombres de la interfaz cambian con cada versión.
Type: filesandordirs; Name: "{app}\web"
; Desde la 0.13.0 Gestión está dentro de la misma ventana.
Type: files; Name: "{group}\Gestión del grupo.lnk"

[Icons]
Name: "{group}\RAnav"; Filename: "{app}\ranav-escritorio.exe"
Name: "{group}\Publicar para los teléfonos"; Filename: "{app}\ranav.exe"; Parameters: "publicar --pausa"; IconFilename: "{app}\ranav-escritorio.exe"
Name: "{group}\Estado del servidor"; Filename: "{app}\ranav.exe"; Parameters: "estado --pausa"; IconFilename: "{app}\ranav-escritorio.exe"
Name: "{autodesktop}\RAnav"; Filename: "{app}\ranav-escritorio.exe"; Tasks: escritorio

[Registry]
Root: HKLM; Subkey: "Software\Classes\.ranav"; ValueType: string; ValueData: "RAnav.Operacion"; Flags: uninsdeletevalue
Root: HKLM; Subkey: "Software\Classes\.ranav"; ValueType: string; ValueName: "Content Type"; ValueData: "application/vnd.ranav+zip"; Flags: uninsdeletevalue
Root: HKLM; Subkey: "Software\Classes\RAnav.Operacion"; ValueType: string; ValueData: "Operación de RAnav"; Flags: uninsdeletekey
Root: HKLM; Subkey: "Software\Classes\RAnav.Operacion\DefaultIcon"; ValueType: string; ValueData: "{app}\ranav-escritorio.exe,0"
Root: HKLM; Subkey: "Software\Classes\RAnav.Operacion\shell\open\command"; ValueType: string; ValueData: """{app}\ranav-escritorio.exe"" ""%1"""

[Run]
Filename: "{tmp}\MicrosoftEdgeWebview2Setup.exe"; Parameters: "/silent /install"; StatusMsg: "Instalando WebView2 de Microsoft…"; Check: FaltaWebView2
Filename: "{app}\ranav.exe"; Parameters: "iniciar"; Flags: runhidden; StatusMsg: "Encendiendo el servidor…"
Filename: "{app}\ranav-escritorio.exe"; Description: "Abrir RAnav"; Flags: postinstall nowait skipifsilent

[UninstallRun]
Filename: "{app}\ranav.exe"; Parameters: "quitar"; Flags: runhidden; RunOnceId: "quitar"

[Code]
function FaltaWebView2: Boolean;
var v: String;
begin
  Result := not ((RegQueryStringValue(HKLM32, 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', v)
    or RegQueryStringValue(HKCU, 'Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', v)) and (v <> '') and (v <> '0.0.0.0'));
end;

{ Al actualizar hay que soltar los archivos en uso. Los datos no se tocan. }
function PrepareToInstall(var NeedsRestart: Boolean): String;
var code: Integer;
begin
  Result := '';
  if FileExists(ExpandConstant('{app}\ranav.exe')) then
    if not Exec(ExpandConstant('{app}\ranav.exe'), 'detener', '', SW_HIDE, ewWaitUntilTerminated, code) or (code <> 0) then
      Result := 'No se pudo detener el servidor de RAnav. Reinicia el computador y prueba otra vez.';
end;
