#if SONDA
import CoreLocation
import os

/// Temporal: qué entrega iOS con cada configuración del GPS.
final class Sonda: NSObject, CLLocationManagerDelegate {
    static let una = Sonda()
    private let anota = Logger(subsystem: "io.github.renecsc.ranav", category: "sonda")
    private var gps: [(String, CLLocationManager, Int)] = []

    func partir() {
        for (n, actividad, fondo) in [("simple", CLActivityType.other, false), ("fitness", .fitness, false), ("fitness+fondo", .fitness, true), ("otra+fondo", .other, true), ("navegacion", .otherNavigation, false)] {
            let m = CLLocationManager()
            m.delegate = self
            m.desiredAccuracy = kCLLocationAccuracyBest
            m.activityType = actividad
            m.pausesLocationUpdatesAutomatically = false
            if fondo { m.allowsBackgroundLocationUpdates = true }
            gps.append((n, m, 0))
        }
    }
    func app(_ ls: [CLLocation]) { anota.notice("SONDA app n=+\(ls.count) lat=\(ls.last!.coordinate.latitude, privacy: .public)") }
    func locationManagerDidChangeAuthorization(_ m: CLLocationManager) {
        if m.authorizationStatus == .authorizedWhenInUse { m.startUpdatingLocation() }
    }
    func locationManager(_ m: CLLocationManager, didUpdateLocations ls: [CLLocation]) {
        guard let i = gps.firstIndex(where: { $0.1 === m }), let l = ls.last else { return }
        gps[i].2 += ls.count
        anota.notice("SONDA \(self.gps[i].0, privacy: .public) n=\(self.gps[i].2) lat=\(l.coordinate.latitude, privacy: .public) hace=\(-l.timestamp.timeIntervalSinceNow, privacy: .public)")
    }
    func locationManager(_ m: CLLocationManager, didFailWithError e: Error) { anota.notice("SONDA error \(e.localizedDescription, privacy: .public)") }
}
#endif
