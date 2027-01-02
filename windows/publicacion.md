Instalador de RAnav para un computador del Puesto de Comando (PC) con **Windows 10 (versión 1809 o posterior) u 11, de 64 bits**: servidor del equipo, mapa de la operación y gestión del grupo.

> **Falta probarlo en un computador real.** Pasó las pruebas automáticas en Windows Server 2022 y 2025. Ensáyalo antes de usarlo en una búsqueda.

1. Descarga y ejecuta `RAnav-Windows.exe`. No lleva una firma digital pagada: si Windows dice que protegió el equipo, toca **Más información → Ejecutar de todas formas**.
2. Abre **RAnav** y crea la contraseña de administrador: es lo primero que aparece.
3. Toca **Gestión** para llevar personas, cargos, citaciones, movilizaciones e inventario.
4. Para que lleguen los teléfonos, instala [Tailscale](https://tailscale.com/download/windows) y elige **Publicar para los teléfonos** en el menú Inicio.

Si ya tienes una versión anterior, ejecuta este instalador encima, sin desinstalar: conserva los datos.

Usa un solo computador como servidor. La app de Android y la web están en https://renecsc.github.io/RAnav/ y el paquete para Arch Linux, en la carpeta `arch`.
