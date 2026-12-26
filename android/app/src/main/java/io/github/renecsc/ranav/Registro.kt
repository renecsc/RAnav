package io.github.renecsc.ranav

import android.content.Context
import android.location.Location
import java.io.File
import java.io.FileOutputStream
import java.util.Locale

/**
 * Lecturas crudas del recorrido en curso, una por línea: [t, lat, lon, exactitud, altitud].
 * Son la única copia hasta que la interfaz guarda la ficha y llama a [olvidar].
 * Qué lecturas forman el recorrido lo decide la interfaz, igual que en la versión web.
 */
object Registro {
    private const val SINCRONIZA_MS = 5_000L
    private var salida: FileOutputStream? = null
    private var sincronizado = 0L
    @Volatile var total = 0; private set
    @Volatile var ultima = 0L; private set

    private fun prefs(c: Context) = c.getSharedPreferences("grabacion", Context.MODE_PRIVATE)
    private fun archivo(c: Context, id: String) = File(c.filesDir, "recorrido-${id.filter { it.isLetterOrDigit() || it == '-' }}.jsonl")

    /** Recorrido que debe estar grabándose, aunque el sistema haya cerrado la app. */
    fun activo(c: Context): String? = prefs(c).getString("id", null)

    @Synchronized fun abrir(c: Context, id: String) {
        if (salida != null && activo(c) == id) return
        cerrar()
        val f = archivo(c, id)
        // Un apagón puede dejar la última línea a medias: se descarta.
        if (f.exists()) f.readBytes().let { b ->
            val fin = b.lastIndexOf('\n'.code.toByte()) + 1
            if (fin < b.size) f.writeBytes(b.copyOf(fin))
        }
        total = if (f.exists()) f.useLines { it.count() } else 0
        ultima = 0
        salida = FileOutputStream(f, true)
        prefs(c).edit().putString("id", id).commit()
    }

    @Synchronized fun agregar(l: Location) {
        val s = salida ?: return
        val alt = if (l.hasAltitude()) String.format(Locale.ROOT, "%.1f", l.altitude) else "null"
        s.write(String.format(Locale.ROOT, "[%d,%.7f,%.7f,%.1f,%s]\n", l.time, l.latitude, l.longitude, if (l.hasAccuracy()) l.accuracy else 0f, alt).toByteArray())
        total++
        ultima = System.currentTimeMillis()
        if (ultima - sincronizado > SINCRONIZA_MS) { s.fd.sync(); sincronizado = ultima }
    }

    @Synchronized fun terminar(c: Context) {
        cerrar()
        prefs(c).edit().remove("id").commit()
    }

    private fun cerrar() {
        salida?.let { runCatching { it.fd.sync() }; it.close() }
        salida = null
    }

    /** Hasta [max] lecturas desde la número [desde], como arreglo JSON. */
    @Synchronized fun leer(c: Context, id: String, desde: Int, max: Int): String {
        val f = archivo(c, id)
        if (!f.exists()) return "[]"
        return f.useLines { l -> l.drop(desde).take(max).filter { it.endsWith("]") }.joinToString(",", "[", "]") }
    }

    @Synchronized fun olvidar(c: Context, id: String) { if (activo(c) != id) archivo(c, id).delete() }
}
