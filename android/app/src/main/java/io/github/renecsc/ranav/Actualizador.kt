package io.github.renecsc.ranav

import android.content.Context
import android.content.Intent
import androidx.core.content.pm.PackageInfoCompat
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * Versiones nuevas desde el sitio de GitHub. version.json declara código, tamaño y SHA-256 del APK.
 * Android exige además la misma firma, así que un archivo ajeno no puede reemplazar la app.
 */
object Actualizador {
    private const val MAX_BYTES = 100L shl 20

    private fun <T> abrir(ruta: String, f: (HttpURLConnection) -> T): T {
        val c = URL(BuildConfig.SITIO + ruta).openConnection() as HttpURLConnection
        c.connectTimeout = 15_000
        c.readTimeout = 30_000
        c.useCaches = false
        try {
            check(c.responseCode == 200) { "El sitio respondió ${c.responseCode}" }
            return f(c)
        } finally { c.disconnect() }
    }

    /** Datos de la versión publicada, o null si no es más nueva que esta. */
    fun buscar(): JSONObject? {
        val v = JSONObject(abrir("version.json") { it.inputStream.bufferedReader().readText() })
        return v.takeIf { it.getInt("codigo") > BuildConfig.VERSION_CODE }
    }

    /** Descarga a la carpeta temporal y comprueba el archivo antes de entregarlo. */
    fun descargar(c: Context, carpeta: File, v: JSONObject, avance: (Int) -> Unit): File {
        val codigo = v.getInt("codigo")
        val total = v.getLong("bytes")
        check(total in 1..MAX_BYTES) { "Tamaño no válido" }
        val f = File(carpeta, "RAnav-$codigo.apk")
        val suma = MessageDigest.getInstance("SHA-256")
        try {
            abrir("RAnav.apk?v=$codigo") { con ->
                con.inputStream.use { e -> f.outputStream().use { s ->
                    val b = ByteArray(64 * 1024)
                    var leidos = 0L
                    var ultimo = -1
                    while (true) {
                        val n = e.read(b)
                        if (n < 0) break
                        leidos += n
                        check(leidos <= total) { "El archivo no coincide con el publicado" }
                        suma.update(b, 0, n)
                        s.write(b, 0, n)
                        val p = (leidos * 100 / total).toInt()
                        if (p != ultimo) { ultimo = p; avance(p) }
                    }
                } }
            }
            val sha = suma.digest().joinToString("") { "%02x".format(it) }
            check(sha.equals(v.getString("sha256"), true)) { "El archivo llegó dañado o cambió. Inténtalo de nuevo en unos minutos" }
            val info = c.packageManager.getPackageArchiveInfo(f.path, 0)
            check(info != null && info.packageName == c.packageName && PackageInfoCompat.getLongVersionCode(info) == codigo.toLong()) { "El archivo no es una versión de RAnav" }
            return f
        } catch (e: Exception) {
            f.delete()
            throw e
        }
    }

    fun puedeInstalar(c: Context) = c.packageManager.canRequestPackageInstalls()
    fun instalador(u: android.net.Uri): Intent = Intent(Intent.ACTION_VIEW).setDataAndType(u, "application/vnd.android.package-archive")
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
}
