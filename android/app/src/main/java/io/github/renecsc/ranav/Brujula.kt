package io.github.renecsc.ranav

import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.view.Surface
import kotlin.math.abs
import kotlin.math.atan2

/**
 * Rumbo magnético directo del sensor del teléfono, sin depender del permiso de sensores del navegador interno.
 * Acostado mide hacia el borde superior de la pantalla; de pie, hacia donde mira la cámara.
 */
class Brujula(private val a: MainActivity, private val avisar: (rumbo: Double, calidad: Int) -> Unit) : SensorEventListener {
    private val m = a.getSystemService(Context.SENSOR_SERVICE) as SensorManager
    private val giro: Sensor? = m.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR) ?: m.getDefaultSensor(Sensor.TYPE_GEOMAGNETIC_ROTATION_VECTOR)
    private val iman: Sensor? = m.getDefaultSensor(Sensor.TYPE_MAGNETIC_FIELD)
    /** 0 a 3, según Android. -1 mientras no informa. */
    private var calidad = -1
    private var midiendo = false
    val hay = giro != null && iman != null

    fun medir() {
        if (midiendo || !hay) return
        midiendo = true
        m.registerListener(this, giro, 50_000)
        m.registerListener(this, iman, 200_000) // solo para saber si está bien calibrado
    }
    fun parar() {
        midiendo = false
        m.unregisterListener(this)
    }

    override fun onAccuracyChanged(s: Sensor, c: Int) { if (s.type == Sensor.TYPE_MAGNETIC_FIELD) calidad = c }
    override fun onSensorChanged(e: SensorEvent) {
        if (e.sensor.type == Sensor.TYPE_MAGNETIC_FIELD) { calidad = e.accuracy; return }
        val r = FloatArray(9)
        SensorManager.getRotationMatrixFromVector(r, e.values)
        // Los ejes del sensor son los del aparato: se llevan a los de la pantalla, que puede estar girada.
        val (x, y) = @Suppress("DEPRECATION") when (a.windowManager.defaultDisplay.rotation) {
            Surface.ROTATION_90 -> SensorManager.AXIS_Y to SensorManager.AXIS_MINUS_X
            Surface.ROTATION_180 -> SensorManager.AXIS_MINUS_X to SensorManager.AXIS_MINUS_Y
            Surface.ROTATION_270 -> SensorManager.AXIS_MINUS_Y to SensorManager.AXIS_X
            else -> SensorManager.AXIS_X to SensorManager.AXIS_Y
        }
        val p = FloatArray(9)
        SensorManager.remapCoordinateSystem(r, x, y, p)
        val dePie = abs(p[7]) > 0.77
        val este = if (dePie) -p[2] else p[1]
        val norte = if (dePie) -p[5] else p[4]
        avisar((Math.toDegrees(atan2(este, norte).toDouble()) + 360) % 360, calidad)
    }
}
