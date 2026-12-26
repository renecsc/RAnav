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
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.location.LocationListenerCompat
import androidx.core.location.LocationManagerCompat
import androidx.core.location.LocationRequestCompat
import java.text.DateFormat
import java.util.Date

/** Graba el GPS con la pantalla apagada o con otra app abierta. No depende de la interfaz. */
class GrabadorService : Service(), LocationListenerCompat {
    private val reloj = Handler(Looper.getMainLooper())
    private var bloqueo: PowerManager.WakeLock? = null
    private val gps by lazy { getSystemService(LocationManager::class.java) }
    private val avisos by lazy { getSystemService(NotificationManager::class.java) }

    override fun onBind(i: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Sin intent: el sistema la reinició tras cerrarla.
        val id = intent?.getStringExtra(ID) ?: Registro.activo(this)
        if (id == null) { stopSelf(); return START_NOT_STICKY }
        avisos.createNotificationChannel(NotificationChannel(CANAL, "Grabación del recorrido", NotificationManager.IMPORTANCE_LOW))
        try {
            ServiceCompat.startForeground(this, AVISO, aviso(texto()), if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION else 0)
            Registro.abrir(this, id)
            escuchar()
        } catch (e: Exception) {
            // Desde el fondo, Android puede negar la ubicación: hace falta que alguien abra la app.
            Log.e("RAnav", "No se pudo grabar", e)
            avisos.notify(INTERRUPCION, aviso("La grabación se interrumpió. Toca aquí para seguir.", false))
            stopSelf()
            responder("Android no permitió grabar: ${e.message}")
            return START_NOT_STICKY
        }
        avisos.cancel(INTERRUPCION)
        responder(null)
        return START_STICKY
    }

    @SuppressLint("MissingPermission", "WakelockTimeout")
    private fun escuchar() {
        if (bloqueo == null) bloqueo = getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ranav:recorrido").apply { setReferenceCounted(false); acquire() }
        gps.removeUpdates(this)
        // Con un mínimo entre lecturas, Android descarta las que se adelantan unas décimas: se piden todas.
        val pedido = LocationRequestCompat.Builder(1000L).setMinUpdateIntervalMillis(0L).setQuality(LocationRequestCompat.QUALITY_HIGH_ACCURACY).build()
        LocationManagerCompat.requestLocationUpdates(gps, LocationManager.GPS_PROVIDER, pedido, this, Looper.getMainLooper())
        reloj.removeCallbacksAndMessages(null)
        refrescar()
    }

    private fun refrescar() {
        avisos.notify(AVISO, aviso(texto()))
        reloj.postDelayed(::refrescar, 15_000)
    }

    private fun texto(): String {
        val u = Registro.ultima
        val hora = { t: Long -> DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(t)) }
        return when {
            !gps.isProviderEnabled(LocationManager.GPS_PROVIDER) -> "La ubicación del teléfono está apagada"
            u == 0L -> "Buscando señal GPS"
            System.currentTimeMillis() - u > 60_000 -> "Sin señal GPS desde las ${hora(u)}"
            else -> "${Registro.total} lecturas, la última a las ${hora(u)}"
        }
    }

    private fun aviso(texto: String, fijo: Boolean = true): Notification = NotificationCompat.Builder(this, CANAL)
        .setSmallIcon(R.drawable.grabando)
        .setContentTitle(if (fijo) "Grabando recorrido" else "RAnav")
        .setContentText(texto)
        .setOngoing(fijo)
        .setAutoCancel(!fijo)
        .setOnlyAlertOnce(true)
        .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
        .setContentIntent(PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE))
        .build()

    override fun onLocationChanged(l: Location) {
        try {
            Registro.agregar(l)
        } catch (e: Exception) {
            Log.e("RAnav", "No se pudo escribir la lectura", e)
            avisos.notify(AVISO, aviso("No se puede guardar: revisa el espacio del teléfono"))
        }
    }
    override fun onProviderEnabled(p: String) = avisos.notify(AVISO, aviso(texto()))
    override fun onProviderDisabled(p: String) = avisos.notify(AVISO, aviso(texto()))

    override fun onDestroy() {
        gps.removeUpdates(this)
        reloj.removeCallbacksAndMessages(null)
        bloqueo?.release()
        super.onDestroy()
    }

    companion object {
        private const val ID = "id"
        private const val CANAL = "grabacion"
        private const val AVISO = 1
        private const val INTERRUPCION = 2
        private const val PLAZO_MS = 10_000L
        private val principal = Handler(Looper.getMainLooper())
        private var espera: ((String?) -> Unit)? = null

        /** Avisa a quien pidió grabar. Todo ocurre en el hilo principal. */
        private fun responder(error: String?) {
            principal.removeCallbacksAndMessages(null)
            espera?.also { espera = null }?.invoke(error)
        }

        /** Android inicia el servicio después de esta llamada: [listo] recibe null cuando ya está grabando, o el error. */
        fun iniciar(c: Context, id: String, listo: ((String?) -> Unit)? = null) {
            ContextCompat.startForegroundService(c, Intent(c, GrabadorService::class.java).putExtra(ID, id))
            if (listo == null) return
            espera = listo
            principal.removeCallbacksAndMessages(null)
            principal.postDelayed({ responder("Android no inició la grabación. Inténtalo otra vez") }, PLAZO_MS)
        }
        fun detener(c: Context) { Registro.terminar(c); c.stopService(Intent(c, GrabadorService::class.java)) }
    }
}
