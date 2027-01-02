package io.github.renecsc.ranav

import android.util.Base64
import android.webkit.JavascriptInterface
import org.json.JSONObject

/** Lo que la interfaz puede pedirle al teléfono. Su par en TypeScript es web/src/nativo.ts. */
class Puente(private val a: MainActivity) {
    /** Responde con el evento `ranav-grabacion`, porque puede tener que pedir permisos. */
    @JavascriptInterface fun grabar(id: String) = a.runOnUiThread { a.grabar(id) }
    @JavascriptInterface fun detener() = GrabadorService.detener(a)
    @JavascriptInterface fun activo(): String = Registro.activo(a) ?: ""
    @JavascriptInterface fun puntos(id: String, desde: Int): String = Registro.leer(a, id, desde, 2000)
    @JavascriptInterface fun olvidar(id: String) = Registro.olvidar(a, id)

    @JavascriptInterface fun guardar(nombre: String, tipo: String, base64: String) = entregar(nombre, tipo, base64, false)
    @JavascriptInterface fun compartir(nombre: String, tipo: String, base64: String) = entregar(nombre, tipo, base64, true)
    /** Un archivo grande llega por trozos, y después `guardar` o `compartir` sin contenido. */
    @JavascriptInterface fun parte(base64: String, primera: Boolean) = a.parte(Base64.decode(base64, 0), primera)
    private fun entregar(nombre: String, tipo: String, base64: String, compartir: Boolean) {
        if (base64.isNotEmpty()) a.parte(Base64.decode(base64, 0), true)
        a.archivo(nombre, tipo, compartir)
    }
    /** Archivos con que se abrió la app; se entregan una sola vez. */
    @JavascriptInterface fun recibidos(): String = a.recibidos()
    @JavascriptInterface fun compartirTexto(texto: String) = a.runOnUiThread { a.compartirTexto(texto) }

    @JavascriptInterface fun pantalla(encendida: Boolean) = a.runOnUiThread { a.pantalla(encendida) }
    /** Falso si el teléfono no tiene los sensores. Entrega el evento `ranav-rumbo` varias veces por segundo. */
    @JavascriptInterface fun brujula(): Boolean = a.brujula()
    @JavascriptInterface fun avisosActivos(): Boolean = AvisosService.activos(a)
    @JavascriptInterface fun recibirAvisos(si: Boolean) = a.runOnUiThread { AvisosService.activar(a, si); a.permisoAvisos() }
    @JavascriptInterface fun sesionAvisos(servidor: String, clave: String) = a.runOnUiThread { AvisosService.sesion(a, servidor, clave); a.permisoAvisos() }
    @JavascriptInterface fun avisoVisto(id: String) = AvisosService.visto(a, id)
    /** Cada cuántos segundos; 0 la apaga. Responde con el evento `ranav-ubicacion`, porque puede tener que pedir permisos. */
    @JavascriptInterface fun compartirUbicacion(cada: Int) = a.runOnUiThread { a.compartirUbicacion(cada) }
    @JavascriptInterface fun estadoUbicacion(): String = UbicacionService.estado(a)
    @JavascriptInterface fun minimizar() = a.runOnUiThread { a.moveTaskToBack(true) }
    @JavascriptInterface fun sinRestriccion(): Boolean = a.sinRestriccion()
    @JavascriptInterface fun pedirSinRestriccion() = a.runOnUiThread { a.pedirSinRestriccion() }
    /** Ambas responden con eventos `ranav-actualizacion`. */
    @JavascriptInterface fun buscarActualizacion() = a.buscarActualizacion()
    @JavascriptInterface fun actualizar() = a.actualizar()
    @JavascriptInterface fun version(): String = JSONObject().put("app", BuildConfig.VERSION_NAME).put("android", android.os.Build.VERSION.RELEASE)
        .put("modelo", "${android.os.Build.MANUFACTURER} ${android.os.Build.MODEL}").toString()
}
