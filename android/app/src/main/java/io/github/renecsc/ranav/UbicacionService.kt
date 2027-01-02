package io.github.renecsc.ranav

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationManager
import android.net.ConnectivityManager
import android.net.Network
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import androidx.core.location.LocationListenerCompat
import androidx.core.location.LocationManagerCompat
import androidx.core.location.LocationRequestCompat
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.text.DateFormat
import java.util.Date
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/** Envía la ubicación al Puesto de Comando con la pantalla apagada o con otra app abierta. Solo si la persona la activó. */
class UbicacionService : Service(), LocationListenerCompat {
    private val reloj = Handler(Looper.getMainLooper())
    private val gps by lazy { getSystemService(LocationManager::class.java) }
    private val avisos by lazy { getSystemService(NotificationManager::class.java) }
    private val redes by lazy { getSystemService(ConnectivityManager::class.java) }
    private var bloqueo: PowerManager.WakeLock? = null
    /** De a un envío y en orden: el que borra la posición sale después de cualquier otro. */
    private val cola = Executors.newSingleThreadExecutor()
    private val enCamino = AtomicBoolean()
    private var lectura: Location? = null
    @Volatile private var enviada = 0L

    private val red = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(n: Network) { reloj.post { if (error.isNotEmpty()) enviar() } }
    }

    override fun onBind(i: Intent?): IBinder? = null

    @SuppressLint("MissingPermission", "WakelockTimeout")
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        avisos.createNotificationChannel(NotificationChannel(CANAL, "Ubicación compartida", NotificationManager.IMPORTANCE_LOW))
        try {
            ServiceCompat.startForeground(this, FIJO, aviso(texto()), if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION else 0)
            if (intent?.action == APAGAR) datos(this).edit(commit = true) { putInt(CADA, 0) }
            val cada = cada(this)
            if (cada == 0) { stopSelf(); return START_NOT_STICKY }
            if (bloqueo == null) {
                bloqueo = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ranav:ubicacion").apply { setReferenceCounted(false); acquire() }
                redes.registerDefaultNetworkCallback(red)
            }
            gps.removeUpdates(this)
            // Con un mínimo igual al plazo, Android descarta la lectura que se adelanta unas décimas.
            val pedido = LocationRequestCompat.Builder(cada * 1000L).setMinUpdateIntervalMillis(cada * 500L).setQuality(LocationRequestCompat.QUALITY_HIGH_ACCURACY).build()
            LocationManagerCompat.requestLocationUpdates(gps, LocationManager.GPS_PROVIDER, pedido, this, Looper.getMainLooper())
        } catch (e: Exception) {
            // Desde el fondo, Android puede negar la ubicación: hace falta que alguien abra la app.
            Log.e("RAnav", "No se pudo compartir la ubicación", e)
            error = "Android no permitió usar la ubicación. Abre RAnav para seguir"
            avisos.notify(INTERRUPCION, aviso("Tu ubicación dejó de enviarse. Toca aquí para seguir.", false))
            stopSelf()
            return START_NOT_STICKY
        }
        avisos.cancel(INTERRUPCION)
        reloj.removeCallbacksAndMessages(null)
        latir()
        return START_STICKY
    }

    /** Envía en el plazo elegido; si el anterior no llegó, insiste antes. */
    private fun latir() {
        enviar()
        avisos.notify(FIJO, aviso(texto()))
        val s = cada(this)
        reloj.postDelayed(::latir, 1000L * if (error.isEmpty() && ultima > 0) s else minOf(s, 15))
    }

    override fun onLocationChanged(l: Location) {
        val primera = lectura == null
        lectura = l
        if (primera) enviar()
    }
    override fun onProviderEnabled(p: String) = avisos.notify(FIJO, aviso(texto()))
    override fun onProviderDisabled(p: String) = avisos.notify(FIJO, aviso(texto()))

    private fun enviar() {
        val l = lectura
        if (l == null || l.elapsedRealtimeNanos <= enviada) return
        if (!enCamino.compareAndSet(false, true)) return
        val cada = cada(this)
        cola.execute {
            try {
                val (servidor, clave) = AvisosService.sesion(this)
                if (clave.isEmpty()) { error = "Falta entrar al servidor: abre RAnav con señal"; return@execute }
                val o = JSONObject().put("lat", l.latitude).put("lon", l.longitude).put("cada", cada)
                    .put("hace", maxOf(0L, (SystemClock.elapsedRealtimeNanos() - l.elapsedRealtimeNanos) / 1_000_000))
                if (l.hasAccuracy()) o.put("acc", l.accuracy.toDouble())
                if (l.hasAltitude()) o.put("ele", Math.round(l.altitude * 10) / 10.0)
                getSystemService(BatteryManager::class.java).getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY).let { if (it in 1..100) o.put("bateria", it) }
                when (val n = pedir("$servidor/api/ubicacion", clave, o.toString())) {
                    in 200..299 -> { enviada = l.elapsedRealtimeNanos; ultima = System.currentTimeMillis(); error = "" }
                    401 -> error = "La sesión terminó: vuelve a ingresar en RAnav"
                    404 -> error = "El servidor es de una versión anterior: hay que actualizarlo"
                    else -> error = "El servidor respondió $n"
                }
            } catch (e: Exception) {
                if (error.isEmpty()) Log.w("RAnav", "Ubicación sin enviar: $e")
                error = "Sin conexión con el puesto"
            } finally { enCamino.set(false) }
        }
    }

    private fun texto(): String {
        val u = ultima
        val antes = if (u > 0) " Último envío: ${DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(u))}" else ""
        return when {
            !gps.isProviderEnabled(LocationManager.GPS_PROVIDER) -> "La ubicación del teléfono está apagada."
            error.isNotEmpty() -> "$error."
            u == 0L -> "Buscando señal GPS"
            else -> "El puesto sabe dónde estás."
        } + antes
    }

    private fun aviso(texto: String, fijo: Boolean = true): Notification = NotificationCompat.Builder(this, CANAL)
        .setSmallIcon(R.drawable.grabando).setContentTitle(if (fijo) "Compartiendo tu ubicación" else "RAnav").setContentText(texto)
        .setStyle(NotificationCompat.BigTextStyle().bigText(texto)).setOngoing(fijo).setAutoCancel(!fijo).setOnlyAlertOnce(true)
        .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
        .setContentIntent(PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE))
        .apply { if (fijo) addAction(0, "Dejar de compartir", PendingIntent.getService(this@UbicacionService, 1, Intent(this@UbicacionService, UbicacionService::class.java).setAction(APAGAR), PendingIntent.FLAG_IMMUTABLE)) }
        .build()

    override fun onDestroy() {
        gps.removeUpdates(this)
        reloj.removeCallbacksAndMessages(null)
        if (bloqueo != null) redes.unregisterNetworkCallback(red)
        // Apagada por la persona: se borra del servidor. Si no hay señal, lo repite la interfaz al abrirse.
        if (cada(this) == 0) {
            val (servidor, clave) = AvisosService.sesion(this)
            if (clave.isNotEmpty()) cola.execute { runCatching { pedir("$servidor/api/ubicacion/detener", clave, "{}") } }
            ultima = 0
            error = ""
        }
        val b = bloqueo
        cola.execute { b?.release() }
        cola.shutdown()
        super.onDestroy()
    }

    companion object {
        private const val CANAL = "ubicacion"
        private const val CADA = "cada"
        private const val APAGAR = "apagar"
        private const val FIJO = 20
        private const val INTERRUPCION = 21
        @Volatile private var ultima = 0L
        @Volatile private var error = ""

        private fun datos(c: Context) = c.getSharedPreferences("ubicacion", Context.MODE_PRIVATE)
        /** Segundos entre envíos; 0 si está apagada. */
        fun cada(c: Context) = datos(c).getInt(CADA, 0)
        fun estado(c: Context): String = JSONObject().put("cada", cada(c)).put("ultima", ultima).put("error", error).toString()

        fun compartir(c: Context, cada: Int) {
            val antes = cada(c)
            datos(c).edit(commit = true) { putInt(CADA, cada) }
            val i = Intent(c, UbicacionService::class.java)
            if (cada > 0) ContextCompat.startForegroundService(c, i) else if (antes > 0) c.stopService(i)
        }

        private fun pedir(ruta: String, clave: String, cuerpo: String): Int {
            val c = URL(ruta).openConnection() as HttpURLConnection
            try {
                c.connectTimeout = 15_000
                c.readTimeout = 15_000
                c.requestMethod = "POST"
                c.doOutput = true
                c.setRequestProperty("Authorization", "Bearer $clave")
                c.setRequestProperty("Content-Type", "application/json")
                c.outputStream.use { it.write(cuerpo.toByteArray()) }
                return c.responseCode
            } finally { c.disconnect() }
        }
    }
}
