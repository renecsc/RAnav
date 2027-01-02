package io.github.renecsc.ranav

import android.Manifest.permission.ACCESS_COARSE_LOCATION
import android.Manifest.permission.ACCESS_FINE_LOCATION
import android.Manifest.permission.POST_NOTIFICATIONS
import android.annotation.SuppressLint
import android.content.ClipData
import android.content.Intent
import android.content.pm.PackageManager.PERMISSION_GRANTED
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.provider.Settings
import android.view.WindowManager
import android.webkit.GeolocationPermissions
import android.webkit.RenderProcessGoneDetail
import android.webkit.ServiceWorkerClient
import android.webkit.ServiceWorkerController
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts.RequestMultiplePermissions
import androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.core.content.FileProvider
import androidx.core.content.IntentCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread

/** Muestra la interfaz web incluida en la app. Lo que no puede hacer un navegador está en [Puente]. */
class MainActivity : ComponentActivity() {
    private lateinit var web: WebView

    private var trasPermiso: ((Boolean) -> Unit)? = null
    private val permisos = registerForActivityResult(RequestMultiplePermissions()) {
        trasPermiso?.invoke(tiene(ACCESS_FINE_LOCATION))
        trasPermiso = null
    }

    private var eleccion: ValueCallback<Array<Uri>>? = null
    private var foto: Uri? = null
    private val elegir = registerForActivityResult(StartActivityForResult()) { r ->
        val clip = r.data?.clipData
        val uris = when {
            r.resultCode != RESULT_OK -> null
            clip != null -> Array(clip.itemCount) { clip.getItemAt(it).uri }
            else -> (r.data?.data ?: foto)?.let { arrayOf(it) }
        }
        val cb = eleccion
        val propia = foto
        eleccion = null
        foto = null
        if (uris == null || uris.singleOrNull() == propia) cb?.onReceiveValue(uris) else thread {
            val copias = uris.map { copiar(it) }.toTypedArray()
            runOnUiThread { cb?.onReceiveValue(copias) }
        }
    }

    /**
     * Trae el archivo completo antes de entregarlo a la interfaz. WebView confía en el tamaño que declara
     * la otra app, y varias apps y nubes no lo declaran: el archivo llegaba vacío.
     */
    private fun copiar(u: Uri): Uri = copia(u)?.let { uri(it) } ?: u
    private fun copia(u: Uri): File? = runCatching {
        val nombre = contentResolver.query(u, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
            ?: u.lastPathSegment ?: "archivo"
        val f = File(File(salida(), "entrada-${System.nanoTime()}").apply { mkdirs() }, nombre.replace(Regex("[/\\\\\u0000]"), "-").takeLast(120))
        contentResolver.openInputStream(u)!!.use { e -> f.outputStream().use { e.copyTo(it) } }
        f
    }.getOrNull()

    private var porGuardar: File? = null
    private val guardar = registerForActivityResult(StartActivityForResult()) { r ->
        val destino = r.data?.data
        val f = porGuardar
        porGuardar = null
        if (r.resultCode != RESULT_OK || destino == null || f == null) return@registerForActivityResult
        val ok = runCatching { contentResolver.openOutputStream(destino, "wt")!!.use { o -> f.inputStream().use { it.copyTo(o) } } }.isSuccess
        Toast.makeText(this, if (ok) "Archivo guardado" else "No se pudo guardar el archivo", Toast.LENGTH_LONG).show()
    }

    private var porInstalar: File? = null
    private val permisoInstalar = registerForActivityResult(StartActivityForResult()) {
        if (Actualizador.puedeInstalar(this)) instalar() else version("error", "error" to "Falta permitir que RAnav instale aplicaciones")
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(b: Bundle?) {
        super.onCreate(b)
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        web = WebView(this)
        val marco = FrameLayout(this).apply { setBackgroundResource(R.color.fondo); addView(web) }
        setContentView(marco)
        ViewCompat.setOnApplyWindowInsetsListener(marco) { v, i ->
            val m = i.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
            v.setPadding(m.left, m.top, m.right, m.bottom)
            WindowInsetsCompat.CONSUMED
        }
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            textZoom = 100
            userAgentString = "$userAgentString RAnav/${BuildConfig.VERSION_NAME}"
        }
        // Con poca memoria el sistema puede cerrar la interfaz oculta; la grabación no depende de ella.
        web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, true)
        ServiceWorkerController.getInstance().setServiceWorkerClient(object : ServiceWorkerClient() {
            override fun shouldInterceptRequest(r: WebResourceRequest) = incluido(r.url)
        })
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(v: WebView, r: WebResourceRequest) = incluido(r.url)
            // El puente solo queda al alcance de la interfaz incluida: lo demás se abre fuera.
            override fun shouldOverrideUrlLoading(v: WebView, r: WebResourceRequest): Boolean {
                if (r.url.host == HOST) return false
                if (r.url.scheme in setOf("https", "tel", "mailto")) runCatching { startActivity(Intent(Intent.ACTION_VIEW, r.url)) }
                return true
            }
            override fun onRenderProcessGone(v: WebView, d: RenderProcessGoneDetail): Boolean {
                marco.removeView(v)
                v.destroy()
                recreate()
                return true
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onGeolocationPermissionsShowPrompt(origen: String, cb: GeolocationPermissions.Callback) =
                conUbicacion { cb.invoke(origen, it, false) }
            override fun onShowFileChooser(v: WebView, cb: ValueCallback<Array<Uri>>, p: FileChooserParams): Boolean {
                eleccion?.onReceiveValue(null)
                eleccion = cb
                val i = if (p.isCaptureEnabled) camara() else Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE)
                    // GPX, KML y GeoJSON no tienen un tipo que todos los teléfonos reconozcan.
                    .setType(p.acceptTypes.singleOrNull()?.takeIf { '/' in it } ?: "*/*")
                    .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, p.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
                return runCatching { elegir.launch(i) }.onFailure { eleccion = null; foto = null }.isSuccess
            }
        }
        web.addJavascriptInterface(Puente(this), "RanavNativo")
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = evento("ranav-atras", JSONObject())
        })
        web.loadUrl("https://$HOST/index.html")
        if (b == null) recibir(intent)
    }

    override fun onNewIntent(i: Intent) {
        super.onNewIntent(i)
        recibir(i)
    }

    private val llegados = mutableListOf<File>()
    /** Archivos que otra app abre o comparte con RAnav. Se copian de inmediato: el permiso para leerlos dura poco. */
    private fun recibir(i: Intent) {
        val uris = when (i.action) {
            Intent.ACTION_VIEW -> listOfNotNull(i.data)
            Intent.ACTION_SEND -> listOfNotNull(IntentCompat.getParcelableExtra(i, Intent.EXTRA_STREAM, Uri::class.java))
            Intent.ACTION_SEND_MULTIPLE -> IntentCompat.getParcelableArrayListExtra(i, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
            else -> return
        }.filter { it.scheme == "content" } // un file:// podría apuntar a los datos de esta misma app
        if (uris.isEmpty()) return
        thread {
            val copias = uris.mapNotNull { copia(it) }
            runOnUiThread {
                if (copias.size < uris.size) Toast.makeText(this, "No se pudo leer el archivo", Toast.LENGTH_LONG).show()
                synchronized(llegados) { llegados += copias }
                if (copias.isNotEmpty() && !isDestroyed) evento("ranav-archivo", JSONObject())
            }
        }
    }
    fun recibidos(): String = synchronized(llegados) {
        val l = JSONArray()
        llegados.forEach { l.put(JSONObject().put("nombre", it.name).put("ruta", "https://$HOST/$ENTRADA${it.parentFile!!.name}/${Uri.encode(it.name)}")) }
        llegados.clear()
        l.toString()
    }

    override fun onStart() {
        super.onStart()
        visible = true
        // Tras un reinicio o un cierre del sistema, al abrir la app se sigue grabando.
        Registro.activo(this)?.let { if (tiene(ACCESS_FINE_LOCATION)) runCatching { GrabadorService.iniciar(this, it) } }
        UbicacionService.cada(this).let { if (it > 0 && tiene(ACCESS_FINE_LOCATION)) runCatching { UbicacionService.compartir(this, it) } }
    }

    override fun onStop() { visible = false; AvisosService.appOculta(); super.onStop() }

    /** Sin este permiso Android no muestra los avisos del puesto. Si hay otra pregunta en pantalla, se hará la próxima vez. */
    fun permisoAvisos() {
        if (Build.VERSION.SDK_INT >= 33 && trasPermiso == null && AvisosService.escucha(this) && !tiene(POST_NOTIFICATIONS)) permisos.launch(arrayOf(POST_NOTIFICATIONS))
    }

    private val brujula by lazy { Brujula(this) { r, c -> evento("ranav-rumbo", JSONObject().put("rumbo", Math.round(r * 10) / 10.0).put("calidad", c)) } }
    private var conBrujula = false
    fun brujula(): Boolean {
        if (brujula.hay) runOnUiThread { conBrujula = true; if (lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) brujula.medir() }
        return brujula.hay
    }
    // Con la app oculta no se mide: el sensor gasta batería y el recorrido no lo usa.
    override fun onResume() { super.onResume(); if (conBrujula) brujula.medir() }
    override fun onPause() { if (conBrujula) brujula.parar(); super.onPause() }

    override fun onDestroy() {
        web.destroy()
        cola.shutdown()
        super.onDestroy()
    }

    /** Archivos de la interfaz, empacados en la app. Null deja pasar la petición a internet. */
    private fun incluido(u: Uri): WebResourceResponse? {
        if (u.host != HOST) return null
        val ruta = u.path.orEmpty().trimStart('/').ifEmpty { "index.html" }
        return try {
            if (ruta.startsWith(ENTRADA)) {
                val f = File(salida(), ruta.removePrefix(ENTRADA))
                // Solo lo que llegó de otra app, nunca otro archivo de la carpeta privada.
                if (!f.canonicalPath.startsWith(File(cacheDir, "salida/entrada-").canonicalPath)) throw FileNotFoundException()
                return WebResourceResponse("application/octet-stream", null, f.inputStream())
            }
            WebResourceResponse(TIPOS[ruta.substringAfterLast('.')] ?: "application/octet-stream", null, assets.open("www/$ruta"))
        } catch (_: FileNotFoundException) {
            WebResourceResponse("text/plain", "utf-8", 404, "No existe", emptyMap(), ByteArrayInputStream(ByteArray(0)))
        }
    }

    private fun tiene(p: String) = ContextCompat.checkSelfPermission(this, p) == PERMISSION_GRANTED

    private fun conUbicacion(vararg otros: String, f: (Boolean) -> Unit) {
        val faltan = (listOf(ACCESS_FINE_LOCATION, ACCESS_COARSE_LOCATION) + otros).filter { !tiene(it) }
        if (faltan.isEmpty() || (tiene(ACCESS_FINE_LOCATION) && otros.isEmpty())) { f(true); return }
        val previo = trasPermiso
        trasPermiso = { previo?.invoke(it); f(it) }
        if (previo == null) permisos.launch(faltan.toTypedArray())
    }

    fun evento(nombre: String, d: JSONObject) = web.evaluateJavascript("dispatchEvent(new CustomEvent('$nombre',{detail:$d}))", null)

    fun grabar(id: String) = conUbicacion(*(if (Build.VERSION.SDK_INT >= 33) arrayOf(POST_NOTIFICATIONS) else emptyArray())) { permitido ->
        // Se responde cuando ya graba: solo entonces es cierto que se puede apagar la pantalla.
        val responder = { error: String? ->
            if (error != null) GrabadorService.detener(this)
            if (!isDestroyed) evento("ranav-grabacion", JSONObject().put("id", id).put("error", error ?: JSONObject.NULL))
        }
        if (!permitido) responder("Falta permitir la ubicación precisa en los ajustes del teléfono")
        else runCatching { Registro.abrir(this, id); GrabadorService.iniciar(this, id, responder) }.exceptionOrNull()?.let { responder("No se pudo iniciar la grabación: ${it.message}") }
    }

    fun compartirUbicacion(cada: Int) {
        if (cada == 0) { UbicacionService.compartir(this, 0); return }
        conUbicacion(*(if (Build.VERSION.SDK_INT >= 33) arrayOf(POST_NOTIFICATIONS) else emptyArray())) { permitido ->
            val error = if (!permitido) "Falta permitir la ubicación precisa en los ajustes del teléfono"
                else runCatching { UbicacionService.compartir(this, cada) }.exceptionOrNull()?.let { "No se pudo compartir la ubicación: ${it.message}" }
            if (!isDestroyed) evento("ranav-ubicacion", JSONObject().put("error", error ?: JSONObject.NULL))
        }
    }

    private var nueva: JSONObject? = null
    /** De a una y en orden: lo que se pide durante una revisión automática espera su turno, no se pierde. */
    private val cola = java.util.concurrent.Executors.newSingleThreadExecutor()
    private val pedida = AtomicBoolean()

    private fun version(fase: String, vararg d: Pair<String, Any>) = runOnUiThread {
        if (!isDestroyed) evento("ranav-actualizacion", JSONObject(d.toMap()).put("fase", fase))
    }
    private fun enFondo(f: () -> Unit) {
        cola.execute {
            try { f() } catch (e: Exception) {
                version("error", "error" to if (e is IOException) "No se pudo descargar: revisa la señal y el espacio del teléfono" else e.message ?: "No se pudo actualizar")
            }
        }
    }

    fun buscarActualizacion() = enFondo {
        try {
            nueva = Actualizador.buscar()
            if (!pedida.get()) nueva?.let { version("disponible", "version" to it) } ?: version("al_dia")
        } catch (e: Exception) { if (!pedida.get()) throw e } // la descarga que espera dará su propio resultado
    }

    fun actualizar() { if (pedida.compareAndSet(false, true)) enFondo { try { descargarEInstalar() } finally { pedida.set(false) } } }

    private fun descargarEInstalar() {
        exigirSinGrabar()
        val v = checkNotNull(nueva ?: Actualizador.buscar()) { "Ya tienes la última versión" }
        version("bajando", "avance" to 0)
        porInstalar = Actualizador.descargar(this, salida(), v) { version("bajando", "avance" to it) }
        runOnUiThread {
            if (Actualizador.puedeInstalar(this)) instalar() else {
                version("permiso")
                permisoInstalar.launch(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName")))
            }
        }
    }

    /** Instalar cierra la app: cortaría el recorrido en curso. */
    private fun exigirSinGrabar() = check(Registro.activo(this) == null) { "Detén la grabación antes de actualizar" }

    private fun instalar() {
        try {
            exigirSinGrabar()
            startActivity(Actualizador.instalador(uri(checkNotNull(porInstalar) { "Descarga la versión otra vez" })))
            version("instalando")
        } catch (e: Exception) { version("error", "error" to (e.message ?: "No se pudo abrir el instalador")) }
    }

    private fun camara(): Intent {
        val f = File(salida(), "foto-${System.currentTimeMillis()}.jpg")
        foto = uri(f)
        return Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, foto)
            .apply { clipData = ClipData.newRawUri("", foto) }
            .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }

    /** Carpeta temporal para lo que entra o sale de la app. */
    private fun salida() = File(cacheDir, "salida").apply {
        mkdirs()
        listFiles()?.filter { System.currentTimeMillis() - it.lastModified() > 86_400_000 }?.forEach { it.deleteRecursively() }
    }
    private fun uri(f: File): Uri = FileProvider.getUriForFile(this, "$packageName.archivos", f)

    private val partes by lazy { File(salida(), "partes.tmp") }
    fun parte(datos: ByteArray, primera: Boolean) = if (primera) partes.writeBytes(datos) else partes.appendBytes(datos)

    fun archivo(nombre: String, tipo: String, compartir: Boolean) {
        val f = File(salida(), nombre.replace('/', '-'))
        f.delete()
        check(partes.renameTo(f)) { "No se pudo preparar el archivo" }
        val mime = tipo.substringBefore(';')
        runOnUiThread {
            if (compartir) {
                val u = uri(f)
                val i = Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM, u).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                i.clipData = ClipData.newRawUri("", u)
                startActivity(Intent.createChooser(i, null).putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, arrayOf(componentName)))
            } else {
                porGuardar = f
                guardar.launch(Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(mime).putExtra(Intent.EXTRA_TITLE, nombre))
            }
        }
    }
    fun compartirTexto(t: String) = startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, t), null))

    fun pantalla(encendida: Boolean) = if (encendida) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

    fun sinRestriccion() = getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(packageName)
    @SuppressLint("BatteryLife")
    fun pedirSinRestriccion() { runCatching { startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName"))) } }

    companion object {
        /** A la vista de la persona: los avisos los muestra la interfaz. */
        @Volatile var visible = false
            private set
        /** Dominio reservado por Android para contenido local: nunca sale a internet. */
        private const val HOST = "appassets.androidplatform.net"
        private const val ENTRADA = "entrada/"
        private val TIPOS = mapOf(
            "html" to "text/html", "js" to "text/javascript", "css" to "text/css", "svg" to "image/svg+xml", "png" to "image/png",
            "wasm" to "application/wasm", "woff2" to "font/woff2", "webmanifest" to "application/manifest+json",
        )
    }
}
