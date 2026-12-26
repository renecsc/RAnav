# RAnav

Navegación en terreno para equipos de búsqueda y rescate en áreas agrestes. Hecha para el equipo de navegación del grupo de rescate **Bomba Linares**.

Es una aplicación web instalable: se abre en el teléfono, se agrega a la pantalla de inicio y **sigue funcionando sin señal**. Lo que cada patrulla registra queda en su teléfono y se comparte con el resto cuando vuelve la conexión.

## Qué hace

| Necesidad | En la app |
|---|---|
| Mapa topográfico | Relieve y curvas de nivel calculados en el teléfono, OpenTopoMap, OpenStreetMap, mapas MBTiles propios y cartas escaneadas que se calibran con puntos de control |
| Coordenadas | UTM, MGRS, grados decimales, minutos y segundos. Lee y muestra WGS84, PSAD56 y SAD69 |
| Brújula | Rumbos con norte magnético, verdadero o de cuadrícula, en grados o milésimas. Declinación según WMM2025 |
| Escalas | Barra y escala aproximada en pantalla, calculadora de distancias en la carta, cuadrícula UTM |
| Puntos y fotos | Cámara o galería. La foto se ubica con el GPS, con los datos de la imagen, con un punto existente o a mano |
| Rutas y recorridos | Dibujo, perfil de elevación, rumbos por tramo, seguimiento de la ruta y grabación del recorrido |
| Áreas de trabajo | Sectores con equipo, prioridad, estado y superficie |
| Tipos de búsqueda | **Rastrillo** (líneas paralelas), **espiral**, **abanico** (con el ángulo recorrido), cuadrado expansivo y corredor. Lo hecho se pinta en verde |
| Triangulación | Ubicar un objeto lejano o la propia posición con dos rumbos |
| Exportar | GPX, KML, KMZ con fotos, GeoJSON y CSV, también sin señal. Importa GPX, KML, KMZ y GeoJSON |

## Ponerla en marcha

Se necesita un servidor pequeño con Docker y un dominio que apunte a él. **HTTPS es obligatorio**: sin él los teléfonos no entregan GPS, brújula ni funcionamiento sin señal. Caddy obtiene el certificado solo.

```sh
cp .env.example .env      # escribe tu dominio y la clave del equipo
docker compose up -d --build
```

Los datos quedan en el volumen `datos`. Respáldalo con `docker compose cp ranav:/data ./respaldo`.

Luego, en cada teléfono: abrir `https://tu-dominio`, ingresar con el nombre y la clave, y usar «Agregar a pantalla de inicio».

### Antes de cada salida

1. Crear o elegir la operación.
2. Encuadrar la zona y descargarla en **Más → Mapas sin señal**.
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

`npm run dev` levanta la interfaz con recarga y envía las llamadas al servidor. `localhost` cuenta como seguro, así que GPS y cámara funcionan ahí sin certificado.

```sh
cargo test                        # núcleo y servidor
cd web && npm run check           # tipos
npm run build && npm run test:e2e # jornada completa en teléfonos emulados
```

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
- `web`: Preact y MapLibre.
- `tools`: valores de referencia y revisión independiente de los archivos exportados.

### Variables del servidor

| Variable | Por defecto | |
|---|---|---|
| `RANAV_CLAVE` | se genera en `data/clave.txt` | Clave del equipo, 12 caracteres o más. Cambiarla cierra todas las sesiones |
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

- **La grabación exige la pantalla encendida.** Los navegadores detienen el GPS con el teléfono bloqueado o la app en segundo plano. RAnav mantiene la pantalla activa y corta el tramo si hubo una pausa, sin inventar una recta. Lleva batería externa.
- **La brújula del teléfono es referencial.** Contrástala con una de mano. Algunos equipos no tienen magnetómetro.
- **Las curvas son indicativas.** Vienen de un modelo de elevación de unos 30 m: no muestran quebradas angostas ni farellones chicos.
- **PSAD56 y SAD69** se convierten con los parámetros publicados para Chile, con exactitud declarada de 17 m y de 4 a 7 m.
- **La detección teórica** es una estimación (1 − e^(−W/S)) que depende del ancho de detección que se ingrese. No reemplaza el criterio del jefe de búsqueda.
- **Hay una sola clave de equipo**, sin permisos por persona. Si dos personas editan el mismo elemento, queda la última versión; las anteriores se conservan en la base de datos.
- Las fotos y posiciones de una búsqueda son datos sensibles. Cambia la clave si se pierde un teléfono.

RAnav apoya la navegación; no reemplaza carta, brújula ni procedimientos del grupo.

## Datos de terceros

Elevación: Mapzen Terrain Tiles en AWS Open Data. OpenTopoMap (CC-BY-SA) y OpenStreetMap (ODbL). Declinación: World Magnetic Model 2025, NOAA/BGS. Tipografía B612, SIL OFL.
