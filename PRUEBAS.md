# Resultados de las pruebas

Última revisión: 2 de enero de 2027, versión 0.13.0. Las corridas automáticas usan teléfonos **emulados**; lo comprobado a mano en equipos reales está en la sección siguiente.

## Comprobado en equipos reales

Lo informó quien administra el servidor del grupo, sin mediciones ni registros adjuntos:

- Servidor y ventana en un computador con Arch Linux, publicado con Tailscale.
- Alertas del puesto en el teléfono, también con la pantalla apagada.
- Caminata grabada con la pantalla apagada.

No se anotó la marca de los teléfonos, la duración exacta ni el gasto de batería.

## Corridas automáticas

| Conjunto | Resultado |
|---|---|
| Núcleo: coordenadas, datums, declinación, patrones, archivos | 43 de 43 |
| Servidor: claves, sincronización, fotos, mapas, registros, personas, permisos, archivos firmados, avisos, fichas, asistencia, material, movilizaciones, cuenta de administrador y ubicación | 73 de 73 |
| Jornada completa en teléfonos emulados | 19 de 19 escenarios |
| Gestión del grupo, con un computador y varios teléfonos emulados | 5 de 5 escenarios |
| Archivos exportados, revisados con otros programas | 26 de 26 |
| Arch Linux: paquete, servidor y ventana de escritorio en un sistema recién instalado | Pasa |
| Windows Server 2022 y 2025: instalador, servidor y ventana | Pasa |
| App de Android, en Android 14 y 16 emulados | Todas las corridas, tres de ellas repetidas sin cambios |
| App de iPhone, iPhone 17 simulado con iOS 26 | **Pendiente.** Pasan la grabación (80 de 80 posiciones, también bloqueado), guardar, compartir y la zona sin red. Un `.ranav` se abre desde Archivos y se junta, pero faltan los últimos pasos de esa prueba y una corrida completa sin fallas |
| App de iPhone, iPhone 16 simulado con iOS 18, sin la grabación | **Pendiente.** Abre, pide la ubicación y dibuja el mapa; falta el resto. El simulador entrega una sola posición a cualquier app, así que ahí no se puede probar la grabación |

**Android 0.11.0** (GitHub Actions 53193774911): pasaron 25 de 26 a la primera. En la otra, Android 14 cerró la app porque su tarjeta gráfica simulada dejó de dibujar («stuck fence»). Se congeló el teléfono emulado completo: también la pantalla de inicio y los procesos del sistema perdieron unos 5 segundos. Pasó al repetirla sin cambios.

En la corrida anterior, con la misma app salvo el APK firmado (53191997620), fallaron dos más en Android 14 que después pasaron: un toque en Archivos que no abrió el `.ranav`, y la espera de 23 s a que Google Play Services suelte el pedido de letras, que ya se explica más abajo.

**Android 0.11.0, ya en `main`** (53197787664): pasaron 24 de 26 a la primera. Las dos fallas fueron en Android 14, por el pedido de letras a Google Play Services al abrir la app. La de independencia pasó al repetirla. **La del grupo no pasó en esa corrida**, aunque se repitió dos veces; con la misma app sí había pasado completa en la corrida anterior. Cada vez se detuvo en un punto distinto, por una de estas dos causas:

- **Google Play Services se reinició** 7 y 28 s después de abrir la app, y Android la cerró. En el segundo caso, una respuesta dada sin señal quedó guardada en el teléfono sin enviarse; RAnav la envía al abrirse otra vez.
- **Queda sin explicar:** en 2 de 7 corridas del grupo en Android 14, el emulador avisó que su tarjeta gráfica dejó de responder («stuck fence») al volver del grupo al mapa, y cerró la app. En Android 16 no pasó en ninguna de 4. Ninguna otra prueba lo muestra.
- **Lo que se midió:** en un navegador que también dibuja con el procesador, el cuadro más lento al volver al mapa toma 0,38 a 0,48 s; al mover el mapa, 0,52 s, y al abrirlo, 0,58 s. Volver no exige más que usar el mapa. Apunta al emulador, pero no lo prueba: hay que cambiar de vista varias veces en teléfonos reales.

**Versiones anteriores.** Las corridas de Android son de GitHub Actions (52782212842). Se repitieron con la versión final (52785171987): los 16 guiones pasaron completos, pero GitHub marca uno como cancelado porque el emulador no se apagó al terminar. Pasaron 15 a la primera. La de actualización en Android 14 falló porque el propio sistema del emulador dejó de responder al verificar la instalación, y pasó al repetirla sin cambios. Una prueba se repite dentro de la misma corrida una sola vez, y únicamente si el emulador ya no responde.

**La app no respondía al abrirse, corregido en parte en la 0.8.0:** dos veces Android 16 cerró la app recién instalada por no responder durante 5 s. El hilo principal esperaba el primer dibujo de la pantalla. Se midió en emuladores saturados, que dibujan con el procesador:

| Mayor espera por apertura | Mediana | Máximo |
|---|---|---|
| Con sombras difuminadas (antes) | 5,1 s, 10 aperturas | 8,3 s |
| Con bordes finos (0.8.0) | 3,2 s, 10 aperturas | 5,2 s |
| Sin sombras, redondeos ni animaciones | 3,2 s, 11 aperturas | 4,3 s |

No influyen el mapa ni su resolución: sin mapa, la espera era igual. Como el máximo aún supera los 5 s, en un emulador saturado puede repetirse. En un teléfono con tarjeta gráfica debería ser mucho menor, pero **no se ha medido**.

**Por qué moría el emulador:** a menudo desaparecía segundos después de abrir la app, con cualquier versión: 9 de 47 aperturas con la 0.6.0 y 7 de 43 con la 0.7.0. Era su modo de dibujo. Con el de fábrica (`swiftshader_indirect`) murieron 6 de 6 emuladores con Android 16; con `swangle_indirect` y `guest`, ninguno de 6 en 60 aperturas. Las pruebas usan ahora `swangle_indirect`: `guest` dibuja tan lento que ni las pantallas del propio Android respondían a tiempo. La pantalla emulada pasó a 720 × 1600 puntos, con el mismo tamaño aparente, para que alcance a dibujarse sin tarjeta gráfica.

**Defecto encontrado al investigarlo:** mientras se grababa, el punto rojo parpadeante obligaba a redibujar la pantalla 60 veces por segundo con el mapa quieto; ahora son 0. El escenario `sin_senal` comprueba que no vuelva: falla con el código anterior.

**Vuelta a la pantalla de inicio, causa probable:** dos veces, al importar en Android 14, el teléfono emulado volvió a su pantalla de inicio antes del último archivo. En otra prueba quedó registrado cómo ocurre: si una pantalla de Android abierta desde RAnav (el instalador, el selector de archivos) no responde durante 5 s, el emulador la cierra junto con RAnav, que está debajo. En un teléfono normal Android pregunta antes de cerrarla.

**Corrección en la prueba de importar:** buscaba el CSV por el final de su nombre y a veces tocaba el botón «Preview the file …» de Android, que lo contiene, en vez del archivo. Ahora exige el nombre desde el principio.

**Nubes en blanco:** el índice de la NASA anuncia a veces imágenes que todavía responden 404, y la app mostraba una capa vacía. Ahora retrocede hasta la última que sí se puede bajar. El escenario `clima` lo comprueba con un servicio simulado y falla con el código anterior.

**Sin resolver:** una vez la prueba de importar en Android 14 se colgó 10 minutos sin decir dónde; no se ha repetido, y desde entonces una prueba colgada falla a los 8 minutos y anota en qué estaba la app.

Cómo repetirlas: sección «Cómo se comprueba» del [README](README.md).

## Archivos exportados, medidos por programas ajenos

Revisión 3ad981a · 2026-12-26 04:03 UTC · GDAL 3.12.4

| Prueba | Qué se comprobó | Resultado | Medido |
|---|---|---|---|
| Trabajo sin señal | KML cumple el esquema oficial OGC 2.2 | Pasa | sin errores |
| Trabajo sin señal | KMZ íntegro y su KML cumple el esquema | Pasa | 2 archivos |
| Trabajo sin señal | La foto del KMZ se abre y está enlazada | Pasa | JPEG 400×300 |
| Trabajo sin señal | GDAL y gpxpy leen lo mismo en el GPX | Pasa | {'waypoints': 2, 'routes': 1, 'tracks': 1} |
| Trabajo sin señal | GDAL lee GeoJSON y KML con geometrías válidas | Pasa | 4 y 4 geometrías |
| Trabajo sin señal | Los puntos coinciden en GPX, KML y GeoJSON | Pasa | 2 puntos |
| Trabajo sin señal | UTM y MGRS del CSV iguales a PROJ y a la biblioteca mgrs | Pasa | 6 filas, diferencia máxima 0.53 m (la tabla redondea a 1 m) |
| Trabajo sin señal | El punto quedó donde estaba el GPS | Pasa | a 0.000 m |
| Trabajo sin señal | Cada punto grabado es una posición que entregó el GPS | Pasa | 9 puntos, error máximo 0.000 m |
| Trabajo sin señal | Recorrido completo y en orden pese al cierre | Pasa | posiciones [0, 1, 2, 3, 4, 5, 6, 7, 8] |
| Trabajo sin señal | Las horas avanzan | Pasa | 9 s |
| Trabajo sin señal | El largo en pantalla es el que mide PROJ | Pasa | 191.6 m, la app muestra 192 m |
| Búsquedas | KML cumple el esquema oficial OGC 2.2 | Pasa | sin errores |
| Búsquedas | KMZ íntegro y su KML cumple el esquema | Pasa | 1 archivos |
| Búsquedas | GDAL y gpxpy leen lo mismo en el GPX | Pasa | {'tracks': 4} |
| Búsquedas | GDAL lee GeoJSON y KML con geometrías válidas | Pasa | 4 y 10 geometrías |
| Búsquedas | Los puntos coinciden en GPX, KML y GeoJSON | Pasa | 0 puntos |
| Búsquedas | Rastrillo: líneas paralelas | Pasa | 53 tramos, desvío máximo 0.0060° |
| Búsquedas | Rastrillo: separación de 20 m | Pasa | 47 carriles, entre 19.9 y 20.1 m |
| Búsquedas | Rastrillo: ninguna línea sale del área | Pasa | 0.00 m fuera |
| Búsquedas | Rastrillo: los carriles cubren el área | Pasa | 99.3% de 73.3 ha (faltan los bordes oblicuos) |
| Búsquedas | Rastrillo: parte recorrida cercana al avance | Pasa | 38.5% del largo, avance 40% del tiempo del equipo |
| Búsquedas | Abanico: ángulo total de 120° | Pasa | 120.00° con radio 199.99–200.00 m |
| Búsquedas | Abanico: ángulo recorrido de 72° | Pasa | 72.00° con radio 199.99–200.00 m |
| Búsquedas | Espiral: se abre 15 m por vuelta | Pasa | 10.0 vueltas, error máximo 0.014 m |
| Búsquedas | Las tres búsquedas van también en el GPX | Pasa | Espiral 1, Abanico 1, Rastrillo 1, Sector A |

## Mapas sin señal

Dos teléfonos miran los mismos seis lugares, a escalas de 1:140.000 a 1:1.800 aproximadamente. Uno tiene conexión; el otro guardó antes la zona y trabaja sin ella. Se comparan las imágenes del mapa punto por punto y difieren en menos de 1%. Las curvas pasan de 100 a 50, 20 y 10 m en ambos.

También se comprueba que fuera de la zona la app lo avisa, que nota y repone las partes borradas por el sistema, que respeta el límite de 4 consultas simultáneas de OpenFreeMap y que al eliminar la zona se libera el espacio.

## Colores

El contraste de textos y rótulos se calcula en los siete temas, y se lee en pantalla el de los créditos del mapa. En los dos temas para daltonismo, los colores de pendiente, hecho, ruta y recorrido se comparan de a pares con protanopia, deuteranopia y tritanopia completas (modelo de Machado y otros, 2009). En el tema rojo se mide la pantalla: no queda verde ni azul que encandile. Ninguna persona con daltonismo lo ha revisado.

## Cordadas y permisos

En el servidor se intenta saltar cada permiso por HTTP: leer, cambiar, regalar o borrar lo de otra cordada, bajar sus fotos, exportarlas, administrar sin permiso y entrar con la clave de otra persona. Luego lo usan seis teléfonos emulados a la vez, con invitaciones, un corte de señal, un traspaso entre cordadas, un cambio de permisos y un teléfono dado de baja. Se revisa la base de datos de cada teléfono, no solo lo que muestra.

## Ingreso, invitado y una sola app en el computador

`node e2e/gestion.mjs ingreso` recorre la cuenta de administrador (crearla, equivocarse, olvidarla), lo que ve cada cargo, el modo invitado sin señal y el archivo que se junta después. `crates/server/tests/cuenta.rs` prueba lo mismo contra el servidor, sin la interfaz. La actualización se probó con la 0.11.0 de verdad, con sesiones abiertas y datos, a la que se le cambió el servidor y la interfaz: se conservan operación, personas y claves.

Pruebas anteriores que cambiaron porque cambió la regla, no para que pasaran:

- **Primera pantalla:** antes se abría el mapa sin ingresar; ahora aparece el ingreso, y las pruebas entran con una cuenta o como invitado.
- **Gestión en otra ventana:** ahora se exige que mapa y Gestión compartan ventana y que volver no borre lo que se estaba escribiendo.
- **Sesión terminada:** antes lo del grupo seguía a la vista; ahora lleva al ingreso y debe volver completo al ingresar.
- **Clave del servidor:** ya no abre sesiones cuando existe la cuenta. Firma «Admin» y el nombre, en vez de «PC».

## Gestión del grupo

Las personas y los datos médicos de las pruebas son inventados.

- **Servidor** (`cargo test -p ranav-server --test gestion`): la ficha médica nace vacía y solo la registran el mando o salud; queda cifrada, y una copia puesta a nombre de otra persona no se abre; los permisos de varios cargos se suman; nadie puede darse más de los que tiene; las alertas salen solo de las tres jefaturas; una lista marcada sin señal vale aunque llegue tarde o repetida; una base de la versión publicada recibe los cargos sin perder nada.
- **Material** (`--test material`): la planilla se importa sin duplicar, una anotación repetida cuenta una vez, un incidente saca el artículo de servicio, y solo el mando recibe inventario, bitácoras y hojas.
- **Movilizaciones** (`--test movilizacion`): solo el líder y operaciones cambian la fase o la nómina; un cargo que lleva las fases sin permiso de alertas no puede avisar; en monitoreo el grupo recibe el aviso y solo puede dar el enterado; dos personas que cambian la fase a la vez no se pisan; reintentar no avisa dos veces; cada quien responde solo por sí; una respuesta vieja no reemplaza a una nueva; nadie fuera del mando ve las respuestas ajenas; y la operación del mapa se crea una sola vez.
- **Uso completo** (`node e2e/gestion.mjs`): un computador y varios teléfonos emulados, en tres escenarios.
  - `personas`: fichas, documentos, una lista pasada sin señal, un cargo nuevo y el libro de asistencia comparado con las marcas. Se revisa qué queda guardado en cada equipo, y que lo propio se borre al cerrar sesión.
  - `material`: importación, usos e incidentes anotados sin señal, revisión por unidad, visto bueno y hoja de cargo confirmada.
  - `movilizacion`: las dos vistas del teléfono conservan lo que estaba a medias y la grabación sigue; el botón Atrás; una activación de monitoreo a cierre; respuestas desde el aviso, sin señal y por teléfono; nómina, y la operación abierta en el mapa.
- **Ventanas de Linux y Windows** (`node e2e/escritorio.mjs`, `node e2e/windows.mjs`): mapa y Gestión en la misma ventana, sin perder lo abierto; guarda el libro en Descargas.
- **Parches del grupo** (`node e2e/gestion.mjs parches`): un curso sin vencimiento; el organigrama cambiado con la lista, con los botones y arrastrando, recibido por el teléfono; la gerencia citada y nadie más; las columnas del libro; un documento anexo que el grupo recibe idéntico y nadie de afuera abre; los nueve formularios abiertos e impresos, sin copiar datos de las fichas y sin pisar lo que otra persona guardó. De las hojas impresas se revisa el texto y se arma el PDF en Chromium. **El cuadro de impresión de la ventana de Arch y de Windows no se ha probado.**
- **Android** (`node e2e/android-grupo.mjs`): con el servidor real, la alerta de una activación llega con la pantalla apagada y se responde desde el aviso; una respuesta dada sin conexión sobrevive a que Android cierre la app y se envía sola; el botón Atrás del teléfono vuelve del grupo al mapa; y la grabación avanza mientras se mira el grupo.
- **Ubicación de los rescatistas** (`cargo test -p ranav-server --test ubicaciones`, `node e2e/campo.mjs ubicacion`, `node e2e/android-ubicacion.mjs`): viene apagada; solo el mando ve dónde está cada persona; se guarda una sola posición, que no retrocede ni depende de la hora del teléfono; se borra al apagarla, aunque haya sido sin señal y con la app cerrada entremedio, y al cerrar sesión. En Android, además, con la pantalla apagada y en reposo, tras un corte y con la app quitada de recientes.
- **Cambio en una prueba:** `campo.mjs puesto` fallaba desde que la ventana del computador pide crear la cuenta de administrador. Ahora exige que aparezca esa pantalla y sigue con «Volver al mapa»; lo demás comprueba lo mismo.
- **Versiones mezcladas:** la app 0.11.0 con el servidor 0.10.1 sigue sincronizando y recibiendo avisos, y sus pantallas del grupo dicen que falta actualizar el servidor; al actualizarlo aparecen sin volver a ingresar. La web 0.10.1 con el servidor 0.11.0 pasó sus escenarios de equipo, avisos, sin red, mando y puesto.
- **Arch** (`arch/probar.sh`): se borra la carpeta de datos, y desde los respaldos vuelven la base, una ficha médica y un documento.

## Avisos del puesto y novedades del equipo

- **Servidor** (`cargo test -p ranav-server --test avisos`): quién puede enviar, a quién le llega aunque su rol no lea nada, acuses con la hora del teléfono, repetición sin duplicar, anulación, espera abierta que despierta y base restaurada.
- **Web** (`node e2e/campo.mjs avisos`): una alerta aparece, suena, insiste y tapa la pantalla; un teléfono sin señal la recibe al volver; confirmar sin señal llega después; el puesto se entera de lo que registra el equipo y no de lo propio.
- **Android** (`node e2e/android-avisos.mjs`): con el servidor real, llega con la app abierta, con la pantalla apagada en reposo profundo, después de un corte y con la app quitada de recientes.
- **Ventana de Linux** (`node e2e/escritorio.mjs`): lo que registra el equipo sale como notificación, y lo escrito por otra persona nunca se toma como opción ni formato.
- **Tarjeta de coordenadas** (`node e2e/campo.mjs puesto`): 6 tamaños de ventana por 5 formatos, y todas las letras, sin tapar ni cortar nada.

## Trabajar sin red y juntar archivos

- **Escenario `sin_red`:** cinco equipos emulados. Tres teléfonos se preparan con su archivo de acceso y nunca tienen señal; un cuarto pertenece a alguien que nadie registró. Se pasan archivos entre ellos, el puesto los junta todos y se comprueba en el servidor quién hizo cada cosa, de qué cordada es, los parámetros de la búsqueda y la foto. Repetir los archivos no cambia nada, y uno cortado o con un bit alterado se avisa. Al volver la señal, los mismos registros llegan por el otro camino sin duplicarse.
- **Permisos:** en el servidor, un archivo firmado por una persona no puede cambiar lo que su rol no permite, lo entregue quien lo entregue. Un rescatista que abre un archivo de otra cordada no recibe nada: se revisa la base de datos de su teléfono.
- **Android:** `web/e2e/android-operacion.mjs` abre desde la app Archivos un `.ranav` de 5 MB hecho por otro programa, lo junta, lo vuelve a guardar y comprueba que la foto sea idéntica byte a byte.
- **Arch Linux:** `web/e2e/escritorio.mjs` maneja la ventana verdadera: enciende el servidor, crea una operación, la guarda sin pisar la anterior, recibe un doble clic con la ventana abierta y junta el archivo en un computador vacío.

## App de iPhone

`ios/probar.sh` maneja la app en un iPhone simulado: permiso de ubicación, grabación con el teléfono bloqueado y con otra app abierta, archivos y zonas sin señal. En los Mac virtuales de GitHub la página quedaba en blanco, con iOS 18 y 26 y con procesadores Apple e Intel. Los informes de caída muestran la causa: el simulador de Metal de Apple aborta cuando WebGL usa bloques de uniformes, y MapLibre los usa siempre. Un iPhone real no pasa por ese simulador, pero **falta comprobar el mapa en uno**.

Solo para esta prueba, `ios/Pruebas/sin_bloques.js` reemplaza esos bloques por uniformes sueltos; la app instalable no lo lleva. En Chromium se comparó el mapa con y sin ese reemplazo, en dos acercamientos: 0 píxeles distintos.

La brújula no se puede probar en un simulador.

## Clima

- **Horas de luz y luna:** 54 casos, de Arica a la Antártica, contra PyEphem (`tools/generar_cielo.py`). Diferencia menor a 1 minuto y a 1% de luna iluminada.
- **Servicio verdadero:** `web/e2e/clima-real.mjs` hace las mismas consultas que la app a Open-Meteo y NASA GIBS y revisa unidades, rangos, horas y que cada punto del mapa quede en su lugar. Pasó en GitHub Actions; en el equipo de desarrollo la cuota gratuita estaba agotada.
- **Interfaz:** con un tiempo inventado de valores conocidos se revisan avisos, colores de la lluvia, interpolación bajo la mira, dirección de las partículas, cuota agotada y uso sin señal ocho horas después. Las nubes se prueban con imágenes reales.
- **Mapa de lluvia:** los cinco modelos se consultan de verdad cada 0,1° en Linares y en Aysén. Se exige que llueva en alguna parte y que el valor de cada punto sea igual al pedirlo solo.

### ¿Qué tan bueno es el pronóstico de lluvia?

`tools/comparar_lluvia.py` compara la lluvia diaria de cada modelo con la medida en seis estaciones (Curicó, Chillán, Talcahuano, Temuco, Santiago y Valdivia), de marzo a septiembre de 2025: 998 días-estación, 254 con lluvia.

| | Error medio diario | Acierto con 1 mm o más | Con 10 mm o más |
|---|---|---|---|
| Mapa anterior: un modelo cada 0,5° (aproximado con el europeo) | 1,82 mm | 0,74 | 0,65 |
| Mejor modelo por sí solo (GFS) | 1,42 mm | 0,82 | 0,69 |
| **Mediana de los cinco, la que muestra RAnav** | **1,35 mm** | **0,82** | **0,75** |

El acierto es la parte de los días con lluvia, pronosticada o medida, en que ambos coinciden. Cuando los cinco modelos dieron lluvia, llovió en 198 de 211 días; cuando no la dio ninguno, en 1 de 649.

Límites: son pronósticos de pocas horas, totales diarios y estaciones en valles. No hay datos de cordillera ni de la hora exacta, así que ahí el error puede ser mayor. La mejora viene de comparar modelos; la cuadrícula más fina da más detalle visual, no más acierto comprobado.

## Importar archivos en Android

`web/e2e/android-giro.mjs` cambia el campo magnético de los sensores del emulador y comprueba que el mapa gire al rumbo correspondiente, con la declinación incluida, y que con el norte fijo no se mueva. En la web, el escenario «giro» compara además la dirección entre dos coordenadas leídas en la pantalla con el rumbo esperado, a menos de 1,5°.

`web/e2e/android-importar.mjs` abre el selector verdadero de Android y elige un archivo local, un CSV con el formato de Gaia GPS y tildes en el nombre, uno de otra app que no declara su tamaño y uno vacío. Con la 0.5.0 el segundo fallaba en silencio: así se reprodujo la falla informada desde un teléfono real. El instalador publicado no incluye la app de prueba que entrega esos archivos.

También se importaron cuatro archivos verdaderos de Gaia GPS (dos GPX, un KML y un CSV; de 195 y 422 puntos). Posición, altitud y hora de cada punto se compararon con las leídas por un programa aparte y son idénticas; el KML de Gaia no trae la hora de cada punto. Los archivos no están en el repositorio porque son recorridos reales.

## Grabación en segundo plano (Android)

`web/e2e/android.mjs` instala la app, inyecta posiciones en el GPS del sistema y espera a que Android confirme cada entrega. Recorre 85 posiciones: 75 s con la pantalla apagada, con otra app abierta, en reposo profundo (Doze) y tras un cierre forzado. En la revisión 080fbc3, las 85 quedaron en orden y sin puntos inventados en las cuatro corridas.

La prueba falló antes dos veces, y el margen no se tocó:

- **Android 14:** faltó una posición. No se podía saber si la había entregado el sistema, así que se agregó esa confirmación.
- **Android 16:** faltó otra que el sistema sí había entregado. La app pedía un mínimo de 1 s entre lecturas y Android descartaba las que se adelantaban. Al pedirlas todas, pasaron de unas 147 a unas 233 por corrida.

En un teléfono real ya funcionó una caminata con la pantalla apagada. Falta repetirla en otras marcas con ahorro de batería propio y durante varias horas. Estas corridas usan la compilación de prueba; la versión firmada tiene el mismo código.

## Independencia de Google Play Services

`web/e2e/android-independiente.mjs` mata Google Play Services durante una grabación: RAnav siguió grabando en Android 14 y 16. Hay una excepción que la app no puede evitar: en los primeros segundos tras abrirla, WebView pide tipografías a Google Play, y si justo entonces ese servicio se reinicia Android cierra RAnav. Lo guardado se conserva y basta con abrirla otra vez.

## Actualización de la app

`web/e2e/android-actualizacion.mjs` pasa de una versión a otra con el instalador real de Android y un sitio simulado. En la revisión 080fbc3 avisó sola, se negó a actualizar durante una grabación, rechazó y borró un archivo con un solo bit cambiado, pidió el permiso, instaló y abrió con la operación intacta. En un teléfono real (Xiaomi con Android 17) la actualización desde el sitio público funcionó de la 0.3.0 a la 0.4.0 y a la 0.5.0.

Las corridas anteriores de la 0.5.0 fallaron varias veces. Estas fueron las causas:

- **Defecto de la app, corregido:** si la primera consulta fallaba, no volvía a buscar versiones en 6 horas. Ahora reintenta a los 10 s, a los 60 s y luego cada 10 min. La prueba corta a propósito la primera conexión para comprobarlo.
- **Defecto de la app, corregido:** al grabar, anunciaba «puedes apagar la pantalla» antes de que el servicio estuviera activo.
- **Espera corta de la prueba:** aguardaba 30 s, menos que el segundo reintento de la app. Ahora aguarda 100 s.
- **Google Play Services:** Android cerró la app recién abierta, como se explica arriba. La prueba lo acepta solo si el registro del sistema confirma esa causa; entonces la abre otra vez y exige los mismos datos. Ocurrió en una de las cuatro corridas de la revisión 080fbc3.
- **Falla del emulador, no de la app:** en cuatro corridas con Android 14 la prueba no pudo salir de Ajustes. Al registrar la pantalla se vio la causa: el aviso «Pixel Launcher isn't responding» del propio emulador la tapaba. Ahora esos avisos se desactivan antes de probar y se cierra la pantalla de inicio del emulador si ya estaba colgada.
- **Error de la prueba, visto dos veces:** en Android 16 no aparecía el instalador. La explicación más probable es que la prueba repetía «Atrás» cada 0,7 s y la segunda pulsación cerraba el instalador recién abierto. Ahora espera 8 s antes de repetir.
- **Defecto de la app, corregido en la 0.7.0:** tocar «Actualizar» durante una revisión automática no hacía nada. La prueba lo provoca con una revisión de 4 s.
- **Defecto de la app, corregido en la 0.7.0:** un reintento automático podía borrar el aviso de que la descarga llegó dañada.
- **Visto una vez, causa probable:** en Android 14 la app volvió a empezar a mitad de la descarga. Android reinicia la pantalla al cambiar de red móvil si la app no declara que lo soporta; ahora lo declara.

## Sitio de GitHub y Docker

- **Sitio:** `docs/` se sirvió como lo hace GitHub Pages, bajo `/RAnav/` y sin nada más. Abrió sin clave, recibió relieve y OpenTopoMap reales, guardó la zona y, sin conexión, reabrió, marcó un punto con la misma altitud y exportó en los cinco formatos. También descargó la capa satelital y la mostró sin conexión con una búsqueda encima.
- **Docker:** la imagen se construyó desde cero, inició, generó su clave y siguió operando tras un reinicio. No se probó con Caddy ni un dominio real.
- **Arch Linux:** `arch/probar.sh` instala el paquete en un Arch recién creado, con systemd real, y comprueba:
  - el servidor corre con su propia cuenta y la clave solo la ve root;
  - vuelve solo y con los datos tras matarlo y tras reiniciar el sistema, e impide que el computador se suspenda;
  - las copias se hacen con el servidor en uso, salen íntegras y se borran solo las más viejas;
  - `ranav estado` no confunde otro sitio con RAnav y exige un certificado válido;
  - actualizar el paquete conserva los datos y la configuración.

  Tailscale se reemplaza por un doble, porque el real exige una cuenta. La publicación con una cuenta real de Tailscale ya funcionó en el computador del grupo; **con Starlink falta probarla**.
- **Windows:** `windows/probar.ps1`, `web/e2e/windows.mjs` y `windows/quitar.ps1` usan el instalador real en Windows Server 2022 y 2025 (corrida 52845155330). Comprueban lo mismo que en Arch Linux y además:
  - otra cuenta real del computador no lee la clave ni cambia la configuración;
  - el puerto no queda abierto a la red del lugar;
  - el doble clic en un `.ranav` lo abre Windows, con RAnav abierto y cerrado;
  - el Tailscale verdadero acepta las opciones que se usan;
  - actualizar y desinstalar conservan los datos.

  **No se ha probado:** Windows 10 u 11 en un computador real, el aviso de permiso de administración (en GitHub la cuenta ya lo tiene), reiniciar el equipo (solo se comprobó la partida automática), ni publicar con una cuenta de Tailscale.
- **Preparación para Fly.io:** la imagen de la 0.8.0 se construyó desde cero y se probó como la usa ese servicio: disco a nombre de root, 256 MB de memoria y poco espacio. Arrancó sin privilegios, siguió guardando datos del equipo cuando dejó de guardar mapas y los conservó tras un reinicio. **No se ha instalado todavía en Fly.io.**

## ¿Detectan errores estas pruebas?

`cargo-mutants` cambia el código del núcleo de a un detalle (un signo, un límite, una condición) y ejecuta las pruebas. Si ninguna falla, ese error pasaría inadvertido. Se probaron muestras distintas de un total de 2.311 cambios posibles:

| Muestra | Detectados |
|---|---|
| Antes de reforzar las pruebas (parte 0 de 8) | 204 de 281 (73%) |
| Con las pruebas nuevas (parte 3 de 8) | 254 de 279 (91%) |
| Final, sobre la revisión 3ad981a (parte 6 de 8) | 256 de 280 (91%) |

De los que escapan, varios no alteran el resultado (milésimas de milímetro, o el caso exacto del límite). Los que sí importaban en las dos primeras muestras tienen ahora su prueba. El 9% restante indica que no toda falla posible está cubierta.

## Defectos encontrados y corregidos

- **Se perdían los ajustes tras un apagón.** El norte de referencia, la operación elegida y la sesión tardaban segundos en llegar al disco. Ahora se confirman al escribirlos, igual que puntos, fotos y recorridos.
- **La atribución del mapa** quedaba tapada por la barra inferior.
- **La calibración de cartas las dejaba a otra escala** (todas las versiones hasta la 0.5.0). Preact 11 dejó de completar las medidas numéricas con «px»: la imagen se veía a un tamaño y el cálculo usaba otro. El error medio salía bajo igual, y la prueba solo miraba ese número. Ahora se mide la carta en el terreno, se comprueba dónde quedan las marcas y se agrega un punto con la imagen acercada. La app señala las cartas calibradas antes: hay que borrarlas y repetirlas.
- **La barra de escala medía el largo del texto**, no la distancia escrita, por la misma causa. La escala numérica estaba bien. Ahora se compara con dos coordenadas tomadas del propio mapa.
- **El registro guardaba el nombre de los archivos** con extensión desconocida. Ahora se tacha cualquiera.

- **Quien perdía el acceso a una foto podía seguir bajando la imagen** (encontrado antes de publicar la 0.8.0). Leer y enviar una imagen son ahora permisos separados.
- **La imagen del servidor no se construía** en los primeros cambios de la 0.8.0: faltaba copiar el listado de capas. Se encontró antes de publicarla.
- **La segunda ventana de Arch podía caerse** al entregar un archivo a la que ya estaba abierta (encontrado antes de publicar la 0.9.0). Partía el entorno gráfico y se cerraba enseguida. Ahora entrega el archivo antes de partirlo, y la prueba lo repite 30 veces.
- **Un lector de pantalla no podía leer la coordenada, el rumbo ni la escala:** solo decía para qué servía el botón. Lo mostró la prueba de iPhone (encontrado antes de publicar la 0.9.0). Ahora el escenario `herramientas` lo exige en los cinco formatos de coordenadas.
- **La ventana de Windows quedaba en blanco con el servidor apagado** (encontrado antes de publicarla). RAnav bloqueaba su propia pantalla de inicio.
- **La prueba de certificados de Windows pasaba sin comprobar nada:** el sitio falso no había partido, y cualquier falla contaba como rechazo. Ahora exige que el motivo sea el certificado.
- **Un archivo hecho por otro programa mostraba «undefined»** si no traía el estado de la búsqueda (encontrado antes de publicar la 0.9.0).
- **Los créditos del mapa no se leían en los temas oscuros.** Ahora siguen los colores del tema.

- **Avisos en navegadores internos antiguos:** Android 14 sin actualizar no conoce `AbortSignal.any` y no recibía ninguno. Lo encontró la prueba en el emulador.
- **Conexión de avisos en Android:** cortaba su primera espera y tardaba hasta un minuto en mostrarse conectada.
- **Sonido de los avisos:** quedaba encendido desde el primer toque, aunque no sonara nada, y gastaba batería. Ahora se apaga solo, y la prueba lo exige.
- **Permisos por rol:** cambiar uno movía el otro sin decirlo.
- **Tarjeta de coordenadas en el computador:** la hoja de abajo tapaba el nombre de la operación.
- **La misma tarjeta en la ventana de Arch y Windows (0.10.1):** seguía cortando el nombre. La ventana le ponía la clase `fija`, que otra regla usa con fondo blanco y márgenes. La prueba solo miraba la versión web y el centro de cada texto; ahora revisa también la ventana real, arriba, al medio y abajo. Además, los mensajes ya no tapan la tarjeta.
- **`ranav estado` justo después de reiniciar:** decía «Servidor detenido» porque preguntaba una sola vez, antes de que partiera. Ahora insiste hasta 10 s, y la prueba de Arch lo exige.

- **Gestión, antes de publicarla:** al cerrar sesión, quien entraba después caía en la ficha que la persona anterior dejó abierta; y una falta justificada perdía el motivo que había dado la propia persona si la lista se pasaba sin señal. Las encontró `gestion.mjs`.
- **Movilizaciones, antes de publicarlas:** «Abrir en el mapa» fallaba si la operación aún no llegaba al teléfono; ahora la trae en ese momento. Y si otra persona cambiaba la fase mientras se escribía un aviso, el texto se perdía sin explicación; ahora se conserva y se dice quién la cambió.

## Valores de prueba que cambiaron, y por qué

- **Tarjeta de coordenadas en la ventana (`puesto`):** la prueba esperaba la lista de operaciones al recargar, pero si la sincronización terminaba antes, RAnav abría directo en la operación. Medido: pasa igual en la 0.10.1. Ahora abre la lista desde «Más»; las comprobaciones no cambiaron.
- **Citaciones, listas, inventario y bitácoras:** varias pruebas esperaban que las jefaturas de cordada citaran y pasaran lista, y que logística, seguridad, rescate técnico y telecomunicaciones anotaran en bitácoras. El grupo decidió que todo eso lo lleva el mando. Ahora se exige lo contrario: que el servidor se lo niegue.
- **Fases:** la primera versión dejaba que planificación las cambiara. La tabla de permisos que aprobó el grupo se las da al líder y a operaciones, así que se corrigió el servidor y ahora se exige que a planificación se lo niegue.
- **Parches pedidos por el grupo:** cambiaron rótulos y respuestas («Puedo ir» pasó a «Disponible», «Qué pasó» a «Nombre del incidente», «Puesto de mando» a «Puesto de Comando (PC)»), y las pruebas los siguen. Antes «Enterado, respondo después» dejaba la alerta pendiente; ahora «Enterado» es una respuesta, así que la prueba exige que el mando la vea en vez de exigir el pendiente. El monitoreo ahora le llega a todo el grupo, como pidió: las pruebas que exigían que no lo viera ahora exigen que le suene y que solo pueda dar el enterado.
- **Falla que encontraron:** el «Enterado» dado desde el aviso no actualizaba la lista del mando hasta el cambio siguiente. Se corrigió en el servidor y quedó una prueba.
- **Vista del grupo:** cambiaron los pasos para llegar a cada pantalla en `gestion.mjs`; las comprobaciones son las mismas.
- **Administrar el equipo:** una prueba exigía que el líder no pudiera crear personas ni cordadas. El grupo decidió que el líder administra, así que ese rechazo se comprueba ahora con planificación, y se agregó que el líder sí puede.

- **Windows, dirección pública:** una corrida falló porque el DNS simulado de la prueba aún no había partido. Ahora espera a que responda; lo que se exige a RAnav no cambió.
- **Punto PSAD56 de la jornada emulada:** se esperaba 299818 E y era un error de quien escribió la prueba. PROJ da 299815,3 E, 6009623,2 N.
- **Calibración de cartas:** durante el desarrollo el margen se amplió de 6 a 15 m sin necesidad. Volvió a 6 m y pasa.
- **Triangulación:** los rumbos de la primera versión de la prueba no se cortaban, y la app los rechazaba con razón. Se corrigieron los rumbos.
- **Recorrido sin señal:** la simulación mandaba lecturas más rápido de lo que el navegador las entrega. Ahora va una por segundo, como un GPS real, y un segundo receptor confirma cada una. Se siguen exigiendo las 9 posiciones, en orden.

- **Versión 0.8.0:** cambiaron los textos y botones que tocan las pruebas de zonas, satélite, tema e ingreso, porque cambió la función. La medición de la escala espera ahora a que la aguja llegue al norte: con el mapa nuevo alcanzaba a medir a mitad del giro. El margen sigue en 2%.
- **Espiral, en la revisión con otros programas:** falló con 0,088 m y la app estaba bien. La orientación se tomaba del primer punto, a 20 cm del centro, donde el redondeo del archivo tuerce el ángulo 2°. Ahora se toma del último y se mide la distancia a la espiral ideal. El margen bajó de 5 a 2 cm, y se comprobó que detecta una separación alterada en 0,3 % y un punto corrido 5 cm.

- **Versión 0.9.0, coordenadas exportadas:** pasaron de 7 a 8 decimales y por eso cambió el texto exacto que esperaban tres pruebas del núcleo. Con 7, el redondeo solo ya superaba a veces los 2 cm de margen de la espiral. El margen no se tocó.
- **Doble toque en el giro:** falló dos veces en la corrida completa. Medido, entre los dos toques habían pasado 878 ms, y un doble toque admite 500. La prueba repite el gesto hasta lograr uno verdadero y ahí exige que el mapa se acerque.
- **`sin_red` y `cordadas` se pisaban:** comparten servidor, y la segunda cambia por un rato los permisos del rol que la primera revisa. Ahora van por turnos.
- **Compartir en Android:** la prueba apretaba «Atrás» antes de que el menú tuviera el foco. Ahora lo espera.
- **Tipo de archivo en Arch:** se preguntaba fuera de una sesión, donde falta una ruta que Arch agrega al iniciarla. Ahora se pregunta como los administradores de archivos y desde una sesión.

- **Permisos por rol:** una prueba del servidor exigía rechazar que un rol escribiera más de lo que lee. Esa regla se quitó a pedido del grupo; ahora se prueban las 9 combinaciones y qué ve cada una.

- **Compartir un `.ranav` en Android 14:** la prueba fallaba igual con la 0.9.0 (3 de 8) que con la 0.10.0 (1 de 8). El menú sí se abría: el guion leía una copia antigua del informe de ventanas de Android, y tocaba el archivo antes de que la pantalla recibiera toques. También leía los conteos antes de que se dibujaran. Ahora espera cada cosa; lo que exige no cambió.
- **Registros, sin posiciones ni nombres:** la prueba buscaba «36.02» también en la hora de cada línea, y una vez falló, al parecer, por una como «20:10:36.021». Ahora revisa todo menos la hora.
- **Borrar el registro:** exigía una sola línea después de borrar, y falló dos veces con dos. En una se vio la segunda: la app había anotado en ese instante que el teléfono no tiene brújula. Ahora lee la base del teléfono y exige que no quede nada anterior al borrado.
- **Grupo en Android, antes de que pasara por primera vez:** para cortar la conexión se quitaba el túnel de `adb`, pero las conexiones abiertas seguían vivas y la respuesta llegaba. Ahora se apaga el servidor.
- **Alerta insistente:** Android 14 informa las opciones de una notificación como número y Android 16 por su nombre; la prueba ahora lee ambos.

## Lo que no se ha probado

- La app de iPhone en un teléfono real. No se distribuye todavía: falta la cuenta de desarrollador de Apple.

- Gestión del grupo: nada de ella se ha usado todavía en teléfonos ni computadores reales.
- Starlink: un corte largo y varias horas de uso.
- En teléfonos reales, sin mediciones todavía: precisión de la brújula, consumo de batería y GPS bajo bosque o en quebradas.
- Corte de energía real. Se probó matando el navegador completo a la fuerza.
- Varios días de uso seguido con muchos teléfonos a la vez.
