import CoreLocation
import UIKit

/// GPS y brújula. Un solo gestor sirve a la pantalla y a la grabación; esta sigue con el teléfono bloqueado.
final class Ubicacion: NSObject, CLLocationManagerDelegate {
    private let gps = CLLocationManager()
    let registro = Registro()
    var evento: (String, [String: Any]) -> Void = { _, _ in }
    private var mostrar = false
    private var medirRumbo = false
    private var espera: ((String?) -> Void)?
    private var desde = Date.distantPast

    override init() {
        super.init()
        gps.delegate = self
        gps.desiredAccuracy = kCLLocationAccuracyBest
        gps.distanceFilter = kCLDistanceFilterNone
        gps.activityType = .fitness
        // iOS pausaría al detenerse el equipo y podría no volver a partir.
        gps.pausesLocationUpdatesAutomatically = false
        gps.headingFilter = 0.5
    }

    // MARK: Posición en pantalla

    func ver() {
        mostrar = true
        if gps.authorizationStatus == .notDetermined { gps.requestWhenInUseAuthorization() } else { aplicarPermiso() }
    }

    private func aplicarPermiso() {
        switch gps.authorizationStatus {
        case .authorizedAlways, .authorizedWhenInUse:
            if mostrar || registro.abierto { gps.startUpdatingLocation() }
        case .notDetermined: break
        default: if mostrar { evento("ranav-ubicacion", ["error": 1]) }
        }
    }

    // MARK: Grabación

    func grabar(_ id: String, listo: @escaping (String?) -> Void) {
        switch gps.authorizationStatus {
        case .notDetermined:
            espera = { [weak self] e in if let e { listo(e) } else { self?.grabar(id, listo: listo) } }
            gps.requestWhenInUseAuthorization()
        case .authorizedAlways, .authorizedWhenInUse:
            guard gps.accuracyAuthorization == .fullAccuracy else {
                listo("Falta activar «Ubicación exacta» para RAnav en los ajustes del iPhone")
                return
            }
            do {
                try registro.abrir(id)
                desde = .now
                gps.allowsBackgroundLocationUpdates = true
                gps.showsBackgroundLocationIndicator = true
                gps.startUpdatingLocation()
                listo(nil)
            } catch { listo("No se pudo iniciar la grabación: \(error.localizedDescription)") }
        default:
            listo("Falta permitir la ubicación para RAnav en los ajustes del iPhone")
        }
    }

    func detener() {
        registro.terminar()
        gps.allowsBackgroundLocationUpdates = false
        if !mostrar { gps.stopUpdatingLocation() }
    }

    // MARK: Brújula

    /// Falso si el teléfono no tiene brújula, como el simulador.
    func brujula() -> Bool {
        guard CLLocationManager.headingAvailable() else { return false }
        medirRumbo = true
        gps.startUpdatingHeading()
        return true
    }
    /// Con la app oculta no se mide: el recorrido no la usa.
    func visible(_ si: Bool) {
        guard medirRumbo else { return }
        if si { gps.startUpdatingHeading() } else { gps.stopUpdatingHeading() }
    }
    func girar(_ o: UIInterfaceOrientation) {
        gps.headingOrientation = switch o {
        case .landscapeLeft: .landscapeRight // iOS nombra al revés la pantalla y el equipo
        case .landscapeRight: .landscapeLeft
        case .portraitUpsideDown: .portraitUpsideDown
        default: .portrait
        }
    }

    // MARK: CLLocationManagerDelegate

    func locationManagerDidChangeAuthorization(_ m: CLLocationManager) {
        guard m.authorizationStatus != .notDetermined else { return }
        let f = espera
        espera = nil
        let permitida = m.authorizationStatus == .authorizedWhenInUse || m.authorizationStatus == .authorizedAlways
        f?(permitida ? nil : "Falta permitir la ubicación para RAnav en los ajustes del iPhone")
        aplicarPermiso()
    }

    func locationManager(_ m: CLLocationManager, didUpdateLocations ls: [CLLocation]) {
        #if MAC_VIRTUAL
        // Para las pruebas: lo que iOS entregó, antes de cualquier filtro.
        let lineas = ls.map { "\(String(format: "%.7f", $0.coordinate.latitude)) \($0.timestamp.timeIntervalSince1970) \(Date.now.timeIntervalSince1970)\n" }.joined()
        if let h = FileHandle(forWritingAtPath: "/tmp/ranav-ios/entregadas.txt") { _ = try? h.seekToEnd(); try? h.write(contentsOf: Data(lineas.utf8)); try? h.close() }
        #endif
        #if SONDA
        Sonda.una.app(ls)
        #endif
        for l in ls where l.horizontalAccuracy >= 0 {
            // La primera puede ser una posición antigua que iOS tenía guardada.
            if registro.abierto && l.timestamp >= desde.addingTimeInterval(-1) {
                do { try registro.agregar(l) } catch { evento("ranav-falla", ["texto": "No se puede guardar el recorrido: revisa el espacio del teléfono"]) }
            }
            guard mostrar else { continue }
            var d: [String: Any] = ["t": (l.timestamp.timeIntervalSince1970 * 1000).rounded(), "lat": l.coordinate.latitude, "lon": l.coordinate.longitude, "acc": l.horizontalAccuracy]
            if l.verticalAccuracy > 0 { d["ele"] = l.altitude }
            evento("ranav-ubicacion", d)
        }
    }
    func locationManager(_ m: CLLocationManager, didFailWithError e: Error) {
        // Sin lectura por ahora: iOS sigue intentando.
        if mostrar { evento("ranav-ubicacion", ["error": (e as? CLError)?.code == .denied ? 1 : 2]) }
    }

    func locationManager(_ m: CLLocationManager, didUpdateHeading h: CLHeading) {
        let e = h.headingAccuracy
        evento("ranav-rumbo", ["rumbo": (h.magneticHeading * 10).rounded() / 10, "calidad": e < 0 ? 0 : e > 25 ? 1 : e > 15 ? 2 : 3])
    }
    func locationManagerShouldDisplayHeadingCalibration(_ m: CLLocationManager) -> Bool { true }
}
