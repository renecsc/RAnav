#if SONDA
import CoreLocation

/// Temporal: qué entrega iOS con cada configuración del GPS.
final class Sonda: NSObject, CLLocationManagerDelegate {
    static let una = Sonda()
    private func anota(_ t: String) {
        guard let h = FileHandle(forWritingAtPath: "/tmp/ranav-ios/sonda.txt") else { return }
        _ = try? h.seekToEnd(); try? h.write(contentsOf: Data("SONDA \(t)\n".utf8)); try? h.close()
    }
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
    func app(_ ls: [CLLocation]) { anota("app n=+\(ls.count) lat=\(ls.last!.coordinate.latitude)") }
    func locationManagerDidChangeAuthorization(_ m: CLLocationManager) {
        if m.authorizationStatus == .authorizedWhenInUse { m.startUpdatingLocation() }
    }
    func locationManager(_ m: CLLocationManager, didUpdateLocations ls: [CLLocation]) {
        guard let i = gps.firstIndex(where: { $0.1 === m }), let l = ls.last else { return }
        gps[i].2 += ls.count
        anota("\(gps[i].0) n=\(gps[i].2) lat=\(l.coordinate.latitude) hace=\(Int(-l.timestamp.timeIntervalSinceNow))")
    }
    func locationManager(_ m: CLLocationManager, didFailWithError e: Error) { anota("error \(e.localizedDescription)") }
}
#endif
