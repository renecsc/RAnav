package io.github.renecsc.ranav

import android.database.Cursor
import android.database.MatrixCursor
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract.Document
import android.provider.DocumentsContract.Root
import android.provider.DocumentsProvider
import kotlin.concurrent.thread

/**
 * Solo en la compilación de prueba: se comporta como las apps y nubes que entregan el archivo
 * a medida que llega, sin declarar su tamaño. La usa web/e2e/android-importar.mjs.
 */
class NubeDePrueba : DocumentsProvider() {
    private val archivos = mapOf(
        "sin-tamano.gpx" to """<?xml version="1.0"?><gpx version="1.1" creator="x" xmlns="http://www.topografix.com/GPX/1/1"><wpt lat="-36.02" lon="-71.2"><name>Refugio Nube</name></wpt></gpx>""",
        "vacio.gpx" to "",
    )

    override fun onCreate() = true

    override fun queryRoots(p: Array<out String>?): Cursor =
        MatrixCursor(arrayOf(Root.COLUMN_ROOT_ID, Root.COLUMN_DOCUMENT_ID, Root.COLUMN_TITLE, Root.COLUMN_FLAGS, Root.COLUMN_ICON, Root.COLUMN_MIME_TYPES))
            .apply { addRow(arrayOf("nube", "raiz", "Nube de prueba", 0, android.R.drawable.ic_menu_upload, "*/*")) }

    private fun documentos(vararg ids: String): Cursor =
        MatrixCursor(arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE, Document.COLUMN_FLAGS, Document.COLUMN_SIZE, Document.COLUMN_LAST_MODIFIED))
            .apply { for (id in ids) addRow(arrayOf(id, id, if (id == "raiz") Document.MIME_TYPE_DIR else "application/octet-stream", 0, null, null)) }

    override fun queryDocument(id: String, p: Array<out String>?) = documentos(id)
    override fun queryChildDocuments(padre: String, p: Array<out String>?, orden: String?) = documentos(*archivos.keys.toTypedArray())

    override fun openDocument(id: String, modo: String, s: CancellationSignal?): ParcelFileDescriptor {
        val (lee, escribe) = ParcelFileDescriptor.createPipe()
        thread { runCatching { ParcelFileDescriptor.AutoCloseOutputStream(escribe).use { it.write(archivos.getValue(id).toByteArray()) } } }
        return lee
    }
}
