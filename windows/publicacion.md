Instalador de RAnav para un computador del puesto de mando con **Windows 10 (versión 1809 o posterior) u 11, de 64 bits**: servidor del equipo y aplicación de escritorio.

> **Falta probarlo en un computador real.** Pasó las pruebas automáticas en Windows Server 2022 y 2025. Ensáyalo antes de usarlo en una búsqueda.

1. Descarga y ejecuta `RAnav-Windows.exe`. No lleva una firma digital pagada: si Windows dice que protegió el equipo, toca **Más información → Ejecutar de todas formas**.
2. Abre **RAnav** y toca **Administrar desde este computador**.
3. Para que lleguen los teléfonos, instala [Tailscale](https://tailscale.com/download/windows) y elige **Publicar para los teléfonos** en el menú Inicio.

Usa un solo computador como servidor. La app de Android y la web están en https://renecsc.github.io/RAnav/ y el paquete para Arch Linux, en la carpeta `arch`.
