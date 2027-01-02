# RAnav

Navegación en terreno para equipos de búsqueda y rescate en áreas agrestes. Hecha para el equipo de navegación del grupo de rescate **Bomba Linares**.

Es una aplicación web instalable: se abre en el teléfono, se agrega a la pantalla de inicio y **sigue funcionando sin señal**. Lo que cada patrulla registra queda en su teléfono y se comparte con el resto cuando vuelve la conexión.

## Qué hace

| Necesidad | En la app |
|---|---|
| Mapa topográfico | Curvas de nivel calculadas en el teléfono, que se detallan al acercarse (de 200 m hasta 10 m), con ríos, senderos, caminos, cumbres y nombres de OpenStreetMap. También OpenTopoMap, OpenStreetMap, mapas MBTiles propios y cartas escaneadas que se calibran |
| Satélite de fondo | Sentinel-2 de 2025, 10 m por píxel, detrás de las curvas y las leyendas, con intensidad regulable |
| Mapas sin señal | Se elige un área en el mapa y se guarda en todos los acercamientos, con curvas, senderos y nombres. La app avisa si falta una parte o si estás fuera de lo guardado |
| Colores y letra | Siete temas: día, noche, sol fuerte, cordillera, visión nocturna en rojo y dos para daltonismo. Cinco tipos de letra |
| Avisos del puesto | El mando envía **alertas urgentes, instrucciones o información** a una cordada o a todas, con posición si hace falta, y ve a quién le llegó y quién confirmó. En Android llegan con la pantalla apagada. Además, el puesto recibe un aviso cada vez que alguien registra algo. Requiere el servidor del equipo |
| Trabajo entre cordadas | Personas con rol, código y clave propios. Cada cordada ve y escribe lo suyo; el mando, todo. Administración ajusta los permisos. Requiere el servidor del equipo |
| Clima | Pronóstico hora a hora a 5 días: viento, ráfagas, lluvia, nieve, tormentas, visibilidad e isoterma 0 °C, con avisos para terreno. La lluvia compara cinco modelos y muestra el rango entre el más seco y el más lluvioso |
| Mapa del tiempo | Lluvia y viento animados (pronóstico a 48 h) y nubes reales del satélite GOES de las últimas 3 h. Se conserva lo último consultado para verlo sin señal |
| Horas de luz y luna | Primera y última luz, salida y puesta del sol y fase lunar, calculadas en el teléfono sin señal |
| Coordenadas | UTM, MGRS, grados decimales, minutos y segundos. Lee y muestra WGS84, PSAD56 y SAD69 |
| Brújula | Rumbos con norte magnético, verdadero o de cuadrícula, en grados o milésimas. Declinación según WMM2025. El mapa gira con el teléfono, queda con el norte fijo arriba o se mueve libre |
| Escalas | Barra y escala aproximada en pantalla, calculadora de distancias en la carta, cuadrícula UTM |
| Puntos y fotos | Cámara o galería. La foto se ubica con el GPS, con los datos de la imagen, con un punto existente o a mano |
| Rutas y recorridos | Dibujo, perfil de elevación, rumbos por tramo, seguimiento de la ruta y grabación del recorrido |
| Áreas de trabajo | Sectores con equipo, prioridad, estado y superficie |
| Tipos de búsqueda | **Rastrillo** (líneas paralelas), **espiral**, **abanico** (con el ángulo recorrido), cuadrado expansivo y corredor. Lo hecho se pinta en verde |
| Triangulación | Ubicar un objeto lejano o la propia posición con dos rumbos |
| Exportar | GPX, KML, KMZ con fotos, GeoJSON y CSV, también sin señal. Importa GPX, KML, KMZ, GeoJSON y CSV con columnas de latitud y longitud |

## Ponerla en marcha

| | Sitio de GitHub | En un computador | Servidor del equipo |
|---|---|---|---|
| Qué se necesita | El repositorio | Docker | Un computador con Windows o Arch Linux, una cuenta en Fly.io o un servidor con dominio |
| Teléfonos | Sí | No, solo ese computador | Sí |
| Mapas, brújula, búsquedas, fotos, registros y exportación | Sí | Sí | Sí |
| Funciona sin señal | Sí | Sí | Sí |
| Trabajo entre cordadas y sincronización | Solo si se conecta a un servidor del equipo | No | Sí |
| Mapas MBTiles propios | No | Sí | Sí |

### App de Android

Es la misma interfaz, instalada como app, y **graba el recorrido con la pantalla apagada o con otra app abierta**. Un servicio del sistema guarda cada lectura del GPS en el teléfono y muestra una notificación mientras trabaja. Requiere Android 8 o posterior. Trabaja sin servidor o conectada al del equipo, igual que el sitio.

- Permite la ubicación **precisa** y las notificaciones cuando las pida.
- En **Más → Ajustes** toca «Quitar la restricción de batería». Algunas marcas (Xiaomi, Huawei, Samsung) tienen además su propio ahorro de batería, que hay que desactivar para RAnav.
- Si se reinicia el teléfono o se fuerza el cierre, la grabación sigue recién al volver a abrir la app. Si pasó más de un minuto, continúa en un tramo nuevo.
- Los datos no se comparten con los del navegador: pásalos con **Exportar e importar**.

Se descarga desde el sitio, en **Más → App de Android**, o en `https://renecsc.github.io/RAnav/RAnav.apk`.

**Actualizaciones.** Al abrirla con señal, la app consulta `version.json` en el sitio, como máximo cada 6 horas, y avisa si hay una versión nueva. También se puede revisar en **Más → Ajustes → Buscar actualizaciones**. Descarga el archivo, comprueba su SHA-256 y abre el instalador de Android, que exige la misma firma. No actualiza durante una grabación. La consulta no envía datos de la búsqueda.

Para publicar una versión (`JDK 17+`, SDK de Android 36 y las herramientas de «Desarrollo»): sube `versionCode` y `versionName` en `android/app/build.gradle.kts`, ejecuta esto y sube los cambios.

```sh
RANAV_FIRMA=ranav.jks RANAV_FIRMA_CLAVE=… ANDROID_HOME=… tools/publicar_android.py "Qué cambia"
```

Las actualizaciones tienen que llevar siempre la misma firma y un `versionCode` mayor. Si se pierde la firma, hay que desinstalar la app, y con ella se borran los datos. La firma nunca va en el repositorio.

### App de iPhone

**Pendiente:** compila y funciona en simulador, pero no se distribuye todavía. Falta la cuenta de desarrollador de Apple y probarla en un iPhone real.

Es la misma interfaz dentro de una app nativa (`ios/`, Swift), con GPS, **grabación con la pantalla apagada**, brújula, cámara y archivos a cargo de iOS. Requiere iOS 17 o posterior. **Todavía no está publicada**: Apple no permite instalar una app desde una página web, como sí hace Android. Hay dos caminos:

- **TestFlight o App Store:** el equipo la instala con un enlace. Exige una cuenta del Apple Developer Program, de 99 dólares al año.
- **Con una cuenta de Apple gratuita:** desde un Mac con Xcode, conectando cada iPhone. Apple la hace vencer a los 7 días y hay que instalarla otra vez.

Para compilarla en un Mac con Xcode 26: abre `ios/RAnav.xcodeproj`, elige tu equipo en **Signing & Capabilities** y ejecuta. Mientras tanto, en iPhone funciona el sitio, que no graba con la pantalla apagada.

### Trabajar sin red

Sin Starlink, sin computador y sin red móvil, todo se sigue registrando en cada teléfono. Para juntarlo:

1. **Antes de salir**, en el puesto, al crear a cada persona puedes guardar su **archivo de acceso** y pasárselo por cable o Bluetooth. Al abrirlo, el teléfono queda con su nombre, rol, cordada y la operación, aunque nunca haya tenido señal.
2. **En terreno**, **Más → Exportar e importar → Compartir operación** crea un archivo `.ranav` con puntos, rutas, recorridos, búsquedas y fotos. Se pasa por Bluetooth, Quick Share, AirDrop o cable.
3. **Al recibirlo**, se abre con RAnav y se toca **Juntar**. Sirve de teléfono a teléfono y también en el computador del puesto, con varios archivos a la vez.

- Juntar dos veces el mismo archivo no duplica nada. Si dos personas cambiaron lo mismo, queda lo más reciente y la otra versión se guarda en el historial del servidor.
- Cada registro va firmado por su autor: **aunque lo entregue otra persona, el servidor aplica los permisos de quien lo hizo**.
- El archivo no va cifrado. El de acceso, además, lleva la clave de la persona: es solo para ella.

### Sitio de GitHub

La carpeta `docs/` contiene la app ya compilada. Los cálculos en Rust corren en el teléfono y los mapas se piden directo a sus fuentes. GitHub no puede ejecutar el servidor: cada registro queda solo en el teléfono que lo hizo, salvo que se conecte a un servidor del equipo en **Más → Equipo**.

1. En GitHub: **Settings → Pages → Build and deployment → Deploy from a branch**, elegir la rama y la carpeta `/docs`, y guardar.
2. A los pocos minutos queda en `https://<usuario>.github.io/<repositorio>/`. Abrirla en cada teléfono y usar «Agregar a pantalla de inicio».

Con una cuenta gratuita, GitHub solo publica sitios de repositorios **públicos**: el código y el historial quedan a la vista. Los datos de las búsquedas no, porque nunca salen del teléfono.

Sin servidor, los teléfonos se pasan la **operación completa** en un archivo: está en «Trabajar sin red».

Borrar los datos del navegador borra los registros: exporta al terminar cada jornada.

### En un computador

```sh
docker build -t ranav .
docker run --name ranav -p 127.0.0.1:8080:8080 -v ranav:/data ranav
```

Abre `http://localhost:8080`. La clave aparece al iniciar por primera vez. Los teléfonos no pueden entrar por la red local: sin HTTPS no entregan GPS ni brújula, y la app no queda guardada para usarla sin señal.

### Servidor del equipo

Para trabajar entre cordadas hace falta un servidor encendido, con HTTPS. Hay cuatro formas de tenerlo. Elijan **un solo** computador como servidor: dos no se sincronizan entre sí, solo se pasan archivos `.ranav`.

#### En un computador del Puesto de Comando (PC) (Arch Linux)

Los datos quedan en el computador del grupo. Sirve cualquier conexión, también Starlink: no hay que abrir puertos ni tener dominio, porque [Tailscale](https://tailscale.com/docs/features/tailscale-funnel) entrega una dirección `https://` fija. Los teléfonos no necesitan instalarlo.

1. Instala el paquete:

   ```sh
   git clone https://github.com/renecsc/RAnav.git && cd RAnav/arch
   makepkg -si
   ```
   Instala el servidor y la app de escritorio.
2. Enciéndelo: `sudo ranav iniciar`. Desde ahí parte solo con el computador.
3. Publícalo: `sudo ranav publicar`. La primera vez muestra enlaces para crear o abrir la cuenta de Tailscale y autorizar la publicación. Al final comprueba, desde internet, que la dirección responda.
4. Abre **RAnav** desde el menú de aplicaciones y crea la contraseña de administrador: es lo primero que aparece. El sistema pide una sola vez la contraseña de quien administra el computador. Ahí se crean la operación, las cordadas y cada persona con su rol. Desde otro equipo se entra por la dirección pública, en **Acceso de administrador**.
5. En [el panel de Tailscale](https://login.tailscale.com/admin/machines), abre el menú del computador y elige **Disable key expiry**. Si no, a los 180 días la dirección deja de funcionar hasta volver a iniciar sesión.

`ranav estado` dice si los teléfonos pueden llegar. Cada hora se copia la base de datos en `/var/backups/ranav`. Esa copia está en el mismo disco y no incluye las fotos: respalda `/var/lib/ranav` en otro equipo o en un disco externo. La llave de las fichas médicas y los documentos de cada persona se copian aparte, en `/var/backups/ranav-fichas`: para recuperar todo hacen falta las dos carpetas.

- **Sin Starlink, o con el computador apagado**, los teléfonos siguen registrando y envían todo cuando vuelve la conexión.
- **La app de escritorio** funciona sin internet, porque el servidor está en el mismo equipo. Abre con doble clic los archivos `.ranav`, también varios a la vez, y guarda en Descargas.
- **Una cordada sin señal no sincroniza en terreno.** Lo hace al recuperar señal, al volver al alcance del wifi del puesto o al entregar su archivo `.ranav`.
- El plan Personal de Tailscale es gratuito, para uso no comercial y hasta 6 cuentas. Basta una para el servidor: los rescatistas no necesitan cuenta. Funnel está en fase beta y tiene un límite de velocidad que no se publica.

#### En un computador del Puesto de Comando (PC) (Windows)

Windows 10 (versión 1809 o posterior) u 11, de 64 bits. Hace lo mismo que en Arch Linux: servidor, app de escritorio, archivos `.ranav` y publicación con Tailscale.

1. Descarga `RAnav-Windows.exe` de [Releases](https://github.com/renecsc/RAnav/releases/latest) y ejecútalo. Falta probarlo en un computador real: ensáyalo antes de una búsqueda. No lleva una firma digital pagada, así que Windows puede decir que protegió el equipo: **Más información → Ejecutar de todas formas**. Al terminar, el servidor queda encendido y parte solo con el computador.
2. Abre **RAnav**, escribe tu nombre y crea la contraseña de administrador. Windows pide permiso una sola vez, para comprobar que administras el computador.
3. Para que lleguen los teléfonos, instala [Tailscale](https://tailscale.com/download/windows) y elige **Publicar para los teléfonos** en el menú Inicio. **Estado del servidor** dice si pueden llegar y, si no, por qué.
4. En el panel de Tailscale, elige **Disable key expiry** para el computador, igual que en Arch Linux.

- **Notebook:** RAnav impide que se suspenda solo, pero no al cerrar la tapa. Déjala abierta o cambia esa opción en Windows.
- **Datos:** quedan en `C:\ProgramData\RAnav\datos`, con una copia de la base de datos cada hora en `respaldos`, y la llave de las fichas médicas y los documentos en `respaldos-fichas`. Esa copia está en el mismo disco y no incluye las fotos: respalda la carpeta completa en otro disco.
- **Actualizar:** ejecuta el instalador nuevo encima. Desinstalar conserva los datos.
- La orden `ranav.exe`, en `C:\Program Files\RAnav`, acepta `iniciar`, `publicar`, `estado`, `clave`, `respaldar` y `detener`.

#### En Fly.io, sin computador

Se instala desde GitHub y entrega la dirección `https://NOMBRE.fly.dev`, sin comprar dominio. Con tarjeta registrada, [su plan gratuito](https://fly.io/pricing/) incluye 5 dólares de uso al mes. RAnav ocupa la máquina más chica (2,19) y 1 GB de disco (0,15). **Si un mes pasa de 5, Fly.io cobra el mes completo**: el disco crece solo hasta 5 GB y se detiene ahí, y conviene activar un aviso de gasto. Precios revisados el 27 de diciembre de 2026.

1. En [fly.io](https://fly.io), crea una cuenta y registra una tarjeta.
2. En su panel, abre **Tokens** y crea un token de la organización. Cópialo completo, desde `FlyV1`.
3. En GitHub, abre **Settings → Secrets and variables → Actions → New repository secret** y crea dos:
   - `FLY_API_TOKEN`: el token del paso anterior.
   - `RANAV_CLAVE`: la clave del servidor, de 12 caracteres o más. Guárdala también fuera de GitHub, que no la vuelve a mostrar.
4. Abre **Actions → Servidor del equipo → Run workflow**, escribe un nombre y ejecútalo. Si el nombre está ocupado, prueba con otro.
5. Cuando termine en verde, abre `https://NOMBRE.fly.dev`.

Para actualizar el servidor se ejecuta otra vez con el mismo nombre; los datos se conservan. Fly.io guarda una copia diaria del disco durante 14 días. Exporta además cada operación al cerrarla.

#### En un servidor propio

Se necesita Docker y un dominio que apunte a él. **HTTPS es obligatorio**: sin él los teléfonos no entregan GPS, brújula ni funcionamiento sin señal. Caddy obtiene el certificado solo.

```sh
cp .env.example .env      # escribe tu dominio y la clave del servidor
docker compose up -d --build
```

Los datos quedan en el volumen `datos`. Respáldalo con `docker compose cp ranav:/data ./respaldo`.

Cuando quedan menos de 200 MB libres, el servidor deja de guardar copias de mapas, para que no falte espacio para los datos y fotos del equipo.

### Personas, cordadas y permisos

1. Crea la cuenta de administrador: en la app del computador es lo primero que aparece; en la web, en **Acceso de administrador**, con la clave del servidor (`RANAV_CLAVE`, o `sudo ranav clave` en Arch). Después entras con esa contraseña, y la clave del servidor queda solo para cambiarla si se olvida.
2. En **Más → Equipo**, agrega las cordadas y después a cada persona, con su rol. La app le asigna un código (`L1`, `P1`, `C1-J1`, `C1-N1`, `C1-R1`) y una clave propia, que se muestra una sola vez.
3. Toca **Enviar invitación**. La persona abre el enlace, o pega la invitación en la pantalla de ingreso si usa la app de Android.

| Rol | Lee | Escribe |
|---|---|---|
| Líder, planificación, operaciones | Todo | Todo |
| Jefatura y navegación de cordada | Todo | Todo |
| Navegante o rescatista | Su cordada y lo marcado «Todas las cordadas» | Su cordada |

Leer y escribir se ajustan por separado: quien escribe más de lo que lee sigue viendo lo que registra, pero no lo que registren otros. Administración cambia esta tabla en **Permisos por rol**, y puede dar a otra persona la facultad de administrar.

- Cada ficha es del mando, de una cordada o de todas. Lo que crea alguien de una cordada queda en ella; quien escribe todo puede reasignarlo en **Quién lo ve**.
- El servidor hace cumplir los permisos: lo que alguien no puede leer nunca se envía a su teléfono. Si deja de corresponderle, se borra de él en la siguiente sincronización.
- Todos ven el nombre de las operaciones; sus antecedentes, solo quienes leen todo.
- Teléfono perdido: **Generar clave nueva**, o quitar **Con acceso**. Deja de sincronizar, pero lo que ya tenía guardado sigue en ese teléfono.
- Sin señal se trabaja igual, con los permisos de la última sincronización. Un cambio que el servidor no acepta queda en el teléfono, señalado como rechazado.

### Gestión del grupo

Perfiles, cargos, asistencia, movilizaciones e inventario, para todo el año. Usa el mismo servidor, las mismas personas y la misma clave que el mapa. Desde la versión 0.11.0: primero hay que actualizar el servidor, porque con uno anterior los teléfonos solo muestran que falta actualizarlo.

- **En el computador:** el botón **Gestión** de la misma app (Arch y Windows), o de la web en una pantalla de computador. Entran el administrador, el mando y, solo a las fichas médicas, salud. Ahí se llevan el personal, los cargos, las citaciones, el libro de asistencia, las movilizaciones, el inventario, las bitácoras y las hojas de cargo. El inventario se importa desde una planilla de Excel, y las tablas se descargan en CSV.
- **En el teléfono:** la vista **Grupo**, aparte del mapa. Se entra con el botón de la persona, junto a la campana, y se vuelve con **Mapa**. Cada vista conserva lo que tenía abierto, y la grabación sigue. Tiene tres secciones: **Perfil** (fichas, documentos, asistencia y hoja de cargo), **Citaciones** y **Movilizaciones**. Responder, pasar lista y anotar en bitácoras funciona sin señal y se envía al volver.

Cada cargo tiene sus propios permisos, y los de una persona se suman si cumple varios. Se cambian en **Cargos**.

| Cargo | Fichas personales | Fichas médicas | Citaciones y listas | Alertas y fases | Inventario, bitácoras y hojas de cargo | Cargos y accesos |
|---|---|---|---|---|---|---|
| Líder | Todas | Todas | Sí | Sí | Sí | Sí |
| Planificación | Todas | Todas | Sí | Envía alertas; sigue las fases, sin cambiarlas | Sí | No |
| Operaciones | Las ve | Todas | Sí | Sí | Sí | No |
| Salud | No | Todas | No | No | No | No |
| Jefatura de cordada | Ve las de su cordada | No | No | No | No | No |
| Todos | La propia | Lee la propia | Responde las suyas | Responde si está disponible | Ve y confirma su hoja de cargo | No |

- **Movilizaciones:** el líder u operaciones abren una activación y confirman cada fase: monitoreo, alerta, movilización, operaciones, desmovilización, post misión y cierre. Ninguna avanza sola. Al abrirla en monitoreo le llega a todo el grupo, que solo da el **Enterado**. Cada cambio puede salir como aviso.
- **Disponibilidad y nómina:** en la alerta cada persona responde **Disponible**, **No disponible** o **Enterado**, desde el mismo aviso. En las demás fases basta el **Enterado**. El mando ve las respuestas. El líder y operaciones anotan las que llegan por teléfono o radio y marcan quiénes van. El resto ve la nómina, pero no las respuestas de los demás.
- **Operación en el mapa:** se crea sola al pasar a movilización, con el nombre de la activación.
- **Documentos anexos:** PDF o fotos que acompañan la activación. Los agregan el líder y operaciones; los ve todo el grupo.
- **Actas y formularios:** en la ventana del computador, dentro de cada activación: acta, A-M-1, AC-3, AC-3B, AC-7, O-8, O-9, R-1 y R-2. Parten con lo que ya está en la activación, la nómina y las fichas, se guardan cifrados, solo los ve el mando y se imprimen o guardan como PDF. Los datos de las fichas se leen al abrir el formulario: no se copian en él.
- **Citaciones:** se cita a todo el grupo, a la gerencia, a la mesa técnica o a una cordada. Quiénes forman la gerencia y la mesa técnica se marca en cada cargo. La lista y el libro se imprimen, también en blanco para firmar.
- **Organigrama:** en **Cargos → Modificar organigrama** se arrastran los cargos. Cambiarlo no cambia los permisos.
- **Inventario:** importar la misma planilla otra vez no duplica: muestra qué cambió y pide confirmar. Un incidente anotado en la bitácora deja el artículo en revisión.

- **Ficha médica:** nace vacía. La registran el mando o salud, y cada persona solo lee la suya. Se guarda cifrada en el servidor, y queda anotado quién la abre y quién la cambia. También la cuenta de administrador puede leerla y escribirla.
- **La llave** de esas fichas es el archivo `salud.clave`, en la carpeta de datos. Sin él no se pueden leer: respáldalo.
- **En los teléfonos** solo queda lo propio, y se borra al cerrar sesión. Los contactos de la cordada se piden cada vez y no se guardan.
- **Porcentaje de asistencia:** presentes sobre las listas de obligación cerradas. Las de abono se cuentan aparte. Al cerrar una lista, quien no fue marcado queda ausente, o justificado si había avisado su motivo.
- **Las citaciones** se ven al abrir RAnav. Todavía no avisan con la pantalla apagada.

### Avisos

- **Quién envía:** administración y los cargos con el permiso de alertas (líder, planificación y operaciones), en **Más → Avisos** o en la campana de arriba. Hace falta conexión con el servidor; si no salió, la app lo dice.
- **Quién recibe:** todas las personas a las que va dirigido, aunque su rol no lea nada. Lo urgente suena hasta que se confirma, dos minutos a lo más.
- **Android:** recibe con la pantalla apagada, mientras muestra una notificación fija. Gasta algo más de batería y se apaga en **Avisos**. Después de reiniciar el teléfono hay que abrir RAnav una vez.
- **Web y iPhone:** llegan mientras RAnav está abierto.
- **Sin señal no llegan.** El puesto ve «Aún no le llega» y el aviso aparece al recuperar la conexión. No viajan en los archivos `.ranav`.
- **Novedades en el puesto:** cada punto, foto, búsqueda, ruta o recorrido nuevo del equipo aparece con sonido y queda en la lista. Lo que se junta desde archivos no se avisa.

### Ubicación de los rescatistas

Cada persona decide si comparte su ubicación con el Puesto de Comando, en **Más → Mi ubicación**. Viene apagada. Hay que actualizar primero el servidor.

- **Cada cuánto:** 30 segundos, 1 minuto o 5 minutos. Mientras más seguido, más batería gasta.
- **Quién la ve:** el líder, planificación, operaciones y el administrador, en **Más → Rescatistas en terreno** y en el mapa, con la hora de la última posición. Un punto hueco es de alguien de quien hace rato no llega nada.
- **Android:** sigue con la pantalla apagada y muestra una notificación fija, desde donde también se apaga. Después de reiniciar el teléfono hay que abrir RAnav una vez.
- **Web y iPhone:** solo mientras RAnav está abierto y con la pantalla encendida.
- **Sin señal no llega.** El puesto conserva la última posición, y al volver la conexión llega la actual, no el camino intermedio. Para el camino está la grabación del recorrido.
- **Qué se guarda:** solo la última posición de cada persona. Se borra al dejar de compartir, al cerrar la sesión y a las 24 horas.

### Antes de cada salida

1. Crear o elegir la operación.
2. En **Más → Mapas sin señal**, elegir la zona en el mapa y guardarla.
3. Comprobar en modo avión que el mapa abre.

## Si algo falla

En **Más → Registros** queda lo que hizo la app y lo que falló: GPS, grabación, enlace con el servidor, mapas y errores del programa. Se guarda en el teléfono, funciona sin señal y sobrevive a un cierre. «Compartir» o «Descargar» entrega un archivo de texto para quien da soporte, con el registro del servidor incluido si hay conexión.

El archivo no lleva la clave, posiciones ni nombres de personas, operaciones o elementos.

El servidor guarda además un archivo por día en `registros/`, dentro de su carpeta de datos, durante 14 días.

## Desarrollo

Requiere Rust estable con el destino `wasm32-unknown-unknown`, `wasm-bindgen-cli` (la misma versión que fija `Cargo.lock`) y Node 22.

```sh
cd web && npm ci && npm run build && cd ..
cargo run -p ranav-server         # http://localhost:8080; la clave queda en data/clave.txt
```

`npm run build:pages` vuelve a generar `docs/`. Hay que ejecutarlo y subir el resultado para que el sitio de GitHub reciba los cambios.

`npm run dev` levanta la interfaz con recarga y envía las llamadas al servidor. `localhost` cuenta como seguro, así que GPS y cámara funcionan ahí sin certificado.

```sh
cargo test                        # núcleo y servidor
cd web && npm run check           # tipos
npm run build && npm run test:e2e # jornada completa en teléfonos emulados
node e2e/gestion.mjs              # gestión del grupo: cinco escenarios, con un computador y varios teléfonos
node e2e/android.mjs app-debug.apk # grabación en segundo plano, con un emulador de Android encendido
```

GitHub Actions repite la prueba de Android en cada cambio.

### Cómo se comprueba

Los resultados de la última revisión están en [PRUEBAS.md](PRUEBAS.md). Los valores esperados vienen de fuera del programa, y una prueba que falla se resuelve corrigiendo la causa, no el valor.

1. **Núcleo contra referencias.** `tools/generar_vectores.py` y `tools/generar_patrones.py` calculan los valores con PROJ, Shapely, mgrs, pygeomag y Pillow. `cargo test` los contrasta.
2. **Archivos contra otros programas.** La jornada emulada guarda lo que exporta la app, y GDAL, gpxpy, PROJ, Shapely y el esquema oficial de KML lo vuelven a medir:

   ```sh
   cd web && EVIDENCIA=/tmp/evidencia npm run test:e2e && cd ..
   pip install pyproj mgrs shapely lxml pyogrio fastkml gpxpy pillow
   python tools/verificar.py /tmp/evidencia
   ```
3. **Las pruebas contra fallas inyectadas.** `cargo mutants -p ranav-core --shard 3/8` cambia el código a propósito y cuenta cuántos cambios detectan las pruebas.

### Estructura

- `crates/core`: geodesia, coordenadas, declinación, patrones de búsqueda, importación y exportación. Sin entrada ni salida.
- `crates/wasm`: el mismo núcleo para el teléfono. Así el cálculo es idéntico con y sin señal.
- `crates/server`: axum y SQLite. Sincronización, fotos, exportación y caché de mapas.
- `crates/escritorio`: ventana para Arch Linux (WebKitGTK) y Windows (WebView2). Abre archivos `.ranav`, guarda en Descargas y enciende el servidor.
- `arch`: paquetes de Arch Linux, servicio y orden `ranav`.
- `crates/windows` y `windows`: servicio y orden `ranav` para Windows, instalador y sus pruebas.
- `web`: Preact y MapLibre.
- `android`: app de Android. El servicio de grabación y lo que el navegador no puede hacer.
- `ios`: app de iPhone en Swift. `ios/probar.sh` la prueba en un simulador.
- `docs`: sitio compilado para GitHub Pages. No se edita a mano.
- `tools`: valores de referencia y revisión independiente de los archivos exportados.

### Variables del servidor

| Variable | Por defecto | |
|---|---|---|
| `RANAV_CLAVE` | se genera en `data/clave.txt` | Clave del servidor, 12 caracteres o más. Sirve para crear la cuenta de administrador o cambiar su contraseña |
| `RANAV_DATOS` | `data` | Base de datos, fotos y mapas. **Es la carpeta que hay que respaldar** |
| `RANAV_DIRECCION` | `127.0.0.1:8080` | |
| `RANAV_WEB` | `web/dist` | Interfaz compilada |
| `RANAV_USER_AGENT` | `RAnav/…` | Identificación ante los servidores de mapas. OpenStreetMap pide que incluya un contacto |

### Más mapas

- **MBTiles** de imágenes (por ejemplo exportados desde QGIS): se suben desde la app o se copian en `data/mapas`.
- **Otras capas en línea**: `data/capas.json`, una lista como esta. `bulk` indica si el proveedor permite descargar zonas completas.

```json
[{ "id": "mi-capa", "name": "Mi capa", "url": "https://ejemplo.cl/{z}/{x}/{y}.png", "attribution": "© Proveedor", "minzoom": 0, "maxzoom": 17, "bulk": false }]
```

## Límites que hay que conocer

- **En el navegador, la grabación exige la pantalla encendida.** Las apps de Android y iPhone no tienen este límite. Los navegadores detienen el GPS con el teléfono bloqueado o la app en segundo plano. RAnav mantiene la pantalla activa y corta el tramo si hubo una pausa, sin inventar una recta. Lleva batería externa.
- **La brújula del teléfono es referencial.** Contrástala con una de mano. Algunos equipos no tienen magnetómetro.
- **El satélite muestra bosque, claros, ríos y nieve, no senderos ni personas.** Cada píxel cubre 10 m y es un mosaico de 2025, no una imagen del día.
- **La lluvia del mapa es pronóstico, no radar.** Ningún radar de los que publica RainViewer cubre Chile (revisado el 26 de diciembre de 2026). El modelo promedia varios kilómetros: en filos y quebradas el viento puede ser mucho mayor.
- **Las curvas son indicativas.** Vienen de un modelo de elevación de unos 30 m: no muestran quebradas angostas ni farellones chicos.
- **PSAD56 y SAD69** se convierten con los parámetros publicados para Chile, con exactitud declarada de 17 m y de 4 a 7 m.
- **La detección teórica** es una estimación (1 − e^(−W/S)) que depende del ancho de detección que se ingrese. No reemplaza el criterio del jefe de búsqueda.
- **Si dos personas editan el mismo elemento**, queda la última versión; las anteriores se conservan en la base de datos.
- Las fotos y posiciones de una búsqueda son datos sensibles. Si se pierde un teléfono, quita el acceso a esa persona. Los archivos `.ranav` no van cifrados.

RAnav apoya la navegación; no reemplaza carta, brújula ni procedimientos del grupo.

## Datos de terceros

Elevación: Mapzen Terrain Tiles en AWS Open Data. Ríos, caminos y nombres: [OpenFreeMap](https://openfreemap.org) y OpenMapTiles, con datos de OpenStreetMap (ODbL). OpenTopoMap (CC-BY-SA). Satélite: [EOxCloudless](https://cloudless.eox.at) de EOX IT Services GmbH, con datos Copernicus Sentinel 2025 modificados, CC BY-NC-SA 4.0: **solo uso no comercial**. Pronóstico: [Weather data by Open-Meteo.com](https://open-meteo.com/) (CC BY 4.0, servicio gratuito para uso no comercial, con cuota diaria por conexión; recibe la ubicación redondeada a cerca de 1 km). Nubes: NASA EOSDIS GIBS y NOAA GOES-East. Declinación: World Magnetic Model 2025, NOAA/BGS. Tipografías B612, Atkinson Hyperlegible Next, Lexend, Overpass y Barlow, SIL OFL.
