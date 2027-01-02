package io.github.renecsc.ranav

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.text.DateFormat
import java.util.Date
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.thread
import kotlin.concurrent.withLock

/** Recibe los avisos del Puesto de Comando con la pantalla apagada o la app cerrada. No depende de la interfaz. */
class AvisosService : Service() {
    private val avisos by lazy { getSystemService(NotificationManager::class.java) }
    private val redes by lazy { getSystemService(ConnectivityManager::class.java) }
    private val principal = Handler(Looper.getMainLooper())
    private var bloqueo: PowerManager.WakeLock? = null
    @Volatile private var vivo = true
    @Volatile private var hilo: Thread? = null
    @Volatile private var conexion: HttpURLConnection? = null
    /** Lo que mostró la app y nadie ha confirmado: si la app se oculta, pasa a la barra de notificaciones. */
    private val sinConfirmar = LinkedHashMap<String, JSONObject>()
    /** Confirmadas en la app: pudo ser antes de que llegaran aquí. */
    private val confirmadas = HashSet<String>()
    private val candado = ReentrantLock()
    private val despertar = candado.newCondition()

    // Al volver la señal, la espera anterior puede estar muerta sin saberlo.
    private val red = object : ConnectivityManager.NetworkCallback() {
        // Android llama también al registrarse, con la red que ya había: esa no es novedad.
        private var primera = true
        override fun onAvailable(n: Network) { if (primera) primera = false else reintentar() }
    }

    override fun onBind(i: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        canales(this)
        actual = this
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        try {
            ServiceCompat.startForeground(this, FIJO, fijo("Conectando con el puesto"), if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0)
        } catch (e: Exception) {
            Log.e("RAnav", "No se pudieron activar los avisos", e)
            stopSelf()
            return START_NOT_STICKY
        }
        if (!activos(this) || datos(this).getString(CLAVE, "").isNullOrEmpty()) { stopSelf(); return START_NOT_STICKY }
        if (hilo == null) {
            andando = true
            @Suppress("WakelockTimeout") // vive lo mismo que el servicio, y se puede apagar desde la app
            bloqueo = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ranav:avisos").apply { setReferenceCounted(false); acquire() }
            redes.registerDefaultNetworkCallback(red)
            hilo = thread(name = "avisos") { escuchar() }
        } else reintentar()
        return START_STICKY
    }

    private fun reintentar() {
        val c = conexion
        // Cerrar un socket puede bloquear: nunca en el hilo principal.
        thread { c?.disconnect(); candado.withLock { despertar.signalAll() } }
    }

    private fun escuchar() {
        var fallas = 0
        var conectado = false
        var estado = ""
        val decir = { t: String -> if (t != estado) { estado = t; avisos.notify(FIJO, fijo(t)) } }
        while (vivo) {
            val p = datos(this)
            val clave = p.getString(CLAVE, "")!!
            if (clave.isEmpty()) { principal.post { stopSelf() }; return }
            val desde = p.getLong(CURSOR, 0)
            try {
                val (codigo, texto) = pedir("/api/avisos?desde=$desde&espera=${if (conectado) 55 else 0}", null) // la primera responde enseguida: confirma la conexión
                when (codigo) {
                    200 -> {
                        fallas = 0
                        conectado = true
                        decir("Conectado con el puesto")
                        val o = JSONObject(texto)
                        // La sesión pudo cambiar durante la espera: lo que llegó ya no es de esta persona.
                        if (datos(this).getString(CLAVE, "") == clave) recibir(o)
                        continue
                    }
                    401 -> { cerrar(this); return }
                    404 -> { decir("El servidor es de una versión sin avisos"); esperar(600_000) }
                    else -> throw IllegalStateException("respuesta $codigo")
                }
            } catch (e: Exception) {
                if (!vivo) return
                conectado = false
                if (fallas++ == 0) Log.w("RAnav", "Avisos sin conexión: $e")
                if (fallas == 3) decir("Sin conexión con el puesto desde las ${hora(System.currentTimeMillis())}")
                esperar(minOf(60_000L, 1000L shl minOf(fallas, 6)))
            }
        }
    }

    private fun esperar(ms: Long) = candado.withLock { if (vivo) despertar.await(ms, TimeUnit.MILLISECONDS) }

    private fun pedir(ruta: String, cuerpo: String?): Pair<Int, String> {
        val p = datos(this)
        val c = URL(p.getString(SERVIDOR, "") + ruta).openConnection() as HttpURLConnection
        conexion = c
        try {
            c.connectTimeout = 15_000
            c.readTimeout = 75_000
            c.setRequestProperty("Authorization", "Bearer ${p.getString(CLAVE, "")}")
            if (cuerpo != null) {
                c.requestMethod = "POST"
                c.doOutput = true
                c.setRequestProperty("Content-Type", "application/json")
                c.outputStream.use { it.write(cuerpo.toByteArray()) }
            }
            val n = c.responseCode
            return n to if (n in 200..299) c.inputStream.use { it.readBytes().decodeToString() } else ""
        } finally {
            conexion = null
            c.disconnect()
        }
    }

    private fun recibir(o: JSONObject) {
        val l = o.getJSONArray("alerts")
        val acuses = JSONArray()
        for (i in 0 until l.length()) {
            val a = l.getJSONObject(i)
            val id = a.getString("id")
            if (a.getBoolean("cancelled")) { retirar(id); continue }
            if (!a.getBoolean("mine") || !a.isNull("seen")) continue
            acuses.put(JSONObject().put("id", id).put("seen", false).put("at", System.currentTimeMillis()))
            // Con la app a la vista, la muestra ella. Al apagarse la pantalla, Android tarda en decir que la app se ocultó.
            synchronized(sinConfirmar) {
                when {
                    id in confirmadas -> {}
                    MainActivity.visible && getSystemService(PowerManager::class.java).isInteractive -> sinConfirmar[id] = a
                    else -> mostrar(a)
                }
            }
        }
        // Se anota el avance antes del acuse: si el acuse falla, la interfaz lo repite.
        datos(this).edit(commit = true) { putLong(CURSOR, o.getLong("cursor")) }
        if (acuses.length() > 0) runCatching { pedir("/api/avisos/acuse", acuses.toString()) }.onFailure { Log.w("RAnav", "Acuse pendiente: $it") }
    }

    private fun retirar(id: String) = synchronized(sinConfirmar) { sinConfirmar.remove(id); avisos.cancel(id, AVISO) }

    private fun confirmada(id: String) = synchronized(sinConfirmar) { confirmadas.add(id); retirar(id) }

    private fun pasarALaBarra() = synchronized(sinConfirmar) { sinConfirmar.values.forEach(::mostrar); sinConfirmar.clear() }

    private fun mostrar(a: JSONObject) {
        val id = a.getString("id")
        val nivel = a.getString("level")
        val urgente = nivel == "urgente"
        val armar = { insiste: Boolean ->
            NotificationCompat.Builder(this, if (urgente) URGENTE else NORMAL)
                .setSmallIcon(R.drawable.grabando)
                .setContentTitle(when (nivel) { "urgente" -> "ALERTA URGENTE"; "instruccion" -> "Instrucción"; else -> "Información" })
                .setContentText(a.getString("text"))
                .setStyle(NotificationCompat.BigTextStyle().bigText("${a.getString("text")}\n${a.getString("by")}"))
                .setWhen(a.getLong("at")).setShowWhen(true)
                .setCategory(if (urgente) NotificationCompat.CATEGORY_ALARM else NotificationCompat.CATEGORY_MESSAGE)
                .setPriority(if (urgente) NotificationCompat.PRIORITY_MAX else NotificationCompat.PRIORITY_HIGH)
                .setOnlyAlertOnce(!insiste)
                .setContentIntent(abrir(this))
                .build().apply { if (insiste) flags = flags or Notification.FLAG_INSISTENT }
        }
        avisos.notify(id, AVISO, armar(urgente))
        // Suena hasta que alguien la atienda, dos minutos a lo más. Después queda visible, en silencio.
        if (urgente) principal.postDelayed({ if (avisos.activeNotifications.any { it.tag == id }) avisos.notify(id, AVISO, armar(false)) }, 120_000)
    }

    private fun hora(t: Long) = DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(t))

    private fun fijo(texto: String): Notification = NotificationCompat.Builder(this, ESPERA)
        .setSmallIcon(R.drawable.grabando).setContentTitle("Avisos del puesto").setContentText(texto).setOngoing(true).setOnlyAlertOnce(true)
        .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE).setContentIntent(abrir(this)).build()

    override fun onDestroy() {
        vivo = false
        andando = false
        if (actual === this) actual = null
        if (hilo != null) redes.unregisterNetworkCallback(red)
        reintentar()
        principal.removeCallbacksAndMessages(null)
        bloqueo?.release()
        super.onDestroy()
    }

    companion object {
        private const val SERVIDOR = "servidor"
        private const val CLAVE = "clave"
        private const val CURSOR = "cursor"
        private const val ACTIVOS = "activos"
        private const val ESPERA = "espera"
        private const val NORMAL = "instrucciones"
        private const val URGENTE = "urgentes"
        private const val FIJO = 10
        private const val AVISO = 11

        @Volatile private var andando = false
        @Volatile private var actual: AvisosService? = null
        private fun datos(c: Context) = c.getSharedPreferences("avisos", Context.MODE_PRIVATE)
        private fun abrir(c: Context) = PendingIntent.getActivity(c, 0, Intent(c, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)

        private fun canales(c: Context) {
            val alarma = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()
            c.getSystemService(NotificationManager::class.java).createNotificationChannels(listOf(
                NotificationChannel(ESPERA, "Conexión con el puesto", NotificationManager.IMPORTANCE_LOW),
                NotificationChannel(NORMAL, "Instrucciones e información", NotificationManager.IMPORTANCE_HIGH).apply { enableVibration(true); vibrationPattern = longArrayOf(0, 300, 150, 300) },
                NotificationChannel(URGENTE, "Alertas urgentes", NotificationManager.IMPORTANCE_HIGH).apply {
                    enableVibration(true)
                    vibrationPattern = longArrayOf(0, 800, 200, 800, 200, 800)
                    lockscreenVisibility = Notification.VISIBILITY_PUBLIC
                    // Como la alarma del reloj: se oye con el teléfono en silencio.
                    setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM), alarma)
                },
            ))
        }

        fun activos(c: Context) = datos(c).getBoolean(ACTIVOS, true)
        fun activar(c: Context, si: Boolean) { datos(c).edit(commit = true) { putBoolean(ACTIVOS, si) }; ajustar(c) }

        /** Con qué sesión escucha. La clave queda en la carpeta privada de la app. */
        fun sesion(c: Context, servidor: String, clave: String) {
            val p = datos(c)
            val nueva = p.getString(SERVIDOR, "") != servidor || p.getString(CLAVE, "") != clave
            if (nueva) {
                p.edit(commit = true) { putString(SERVIDOR, servidor); putString(CLAVE, clave); putLong(CURSOR, 0) }
                actual?.run { synchronized(sinConfirmar) { sinConfirmar.clear() } }
            }
            // La interfaz la repite cada vez que cambia algo de la persona: no hay que cortar la espera en curso.
            if (nueva || !andando) ajustar(c)
        }
        /** Servidor y clave de quien ingresó en este teléfono. */
        fun sesion(c: Context): Pair<String, String> = datos(c).run { getString(SERVIDOR, "")!! to getString(CLAVE, "")!! }
        fun escucha(c: Context) = activos(c) && !datos(c).getString(CLAVE, "").isNullOrEmpty()
        private fun cerrar(c: Context) { datos(c).edit(commit = true) { remove(CLAVE) }; ajustar(c) }

        private fun ajustar(c: Context) {
            val i = Intent(c, AvisosService::class.java)
            if (escucha(c)) ContextCompat.startForegroundService(c, i) else c.stopService(i)
        }
        fun appOculta() { actual?.pasarALaBarra() }
        fun visto(c: Context, id: String) { actual?.confirmada(id) ?: c.getSystemService(NotificationManager::class.java).cancel(id, AVISO) }
    }
}
