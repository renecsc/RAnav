import CoreLocation
import Foundation

/// Lecturas crudas del recorrido en curso, una por línea: [t, lat, lon, exactitud, altitud].
/// Son la única copia hasta que la interfaz guarda la ficha y llama a `olvidar`.
/// Qué lecturas forman el recorrido lo decide la interfaz, igual que en Android y en la web.
final class Registro {
    private let carpeta: URL
    private var salida: FileHandle?
    private var sincronizado = Date.distantPast
    private static let clave = "recorrido"

    init() {
        carpeta = URL.applicationSupportDirectory.appending(path: "recorridos", directoryHint: .isDirectory)
        // Con la protección completa no se podría escribir con el teléfono bloqueado.
        try? FileManager.default.createDirectory(at: carpeta, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
    }

    /// Recorrido que debe estar grabándose, aunque el sistema haya cerrado la app.
    var activo: String? { UserDefaults.standard.string(forKey: Self.clave) }
    var abierto: Bool { salida != nil }

    private func archivo(_ id: String) -> URL {
        carpeta.appending(path: "recorrido-\(id.filter { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }).jsonl")
    }

    func abrir(_ id: String) throws {
        if salida != nil && activo == id { return }
        cerrar()
        let f = archivo(id)
        if let b = try? Data(contentsOf: f) {
            // Un apagón puede dejar la última línea a medias: se descarta.
            let fin = (b.lastIndex(of: 10) ?? -1) + 1
            if fin < b.count { try b.prefix(fin).write(to: f) }
        } else {
            try Data().write(to: f, options: .completeFileProtectionUntilFirstUserAuthentication)
        }
        let s = try FileHandle(forWritingTo: f)
        try s.seekToEnd()
        salida = s
        UserDefaults.standard.set(id, forKey: Self.clave)
    }

    func agregar(_ l: CLLocation) throws {
        guard let s = salida else { return }
        let alt = l.verticalAccuracy > 0 ? String(format: "%.1f", l.altitude) : "null"
        let linea = String(format: "[%lld,%.7f,%.7f,%.1f,%@]\n", Int64((l.timestamp.timeIntervalSince1970 * 1000).rounded()), l.coordinate.latitude, l.coordinate.longitude, l.horizontalAccuracy, alt)
        try s.write(contentsOf: Data(linea.utf8))
        if sincronizado.timeIntervalSinceNow < -5 { try s.synchronize(); sincronizado = .now }
    }

    func terminar() {
        cerrar()
        UserDefaults.standard.removeObject(forKey: Self.clave)
    }

    func cerrar() {
        try? salida?.synchronize()
        try? salida?.close()
        salida = nil
    }

    /// Hasta `max` lecturas desde la número `desde`, como arreglo JSON.
    func leer(_ id: String, desde: Int, max: Int = 2000) -> String {
        // La interfaz pregunta cada segundo y medio: se sigue desde donde quedó, sin leer de nuevo horas de recorrido.
        let desdeCero = marca.id != id || marca.linea != desde
        guard let f = try? FileHandle(forReadingFrom: archivo(id)) else { return "[]" }
        defer { try? f.close() }
        try? f.seek(toOffset: desdeCero ? 0 : marca.byte)
        guard let b = try? f.readToEnd(), let fin = b.lastIndex(of: 10) else { return "[]" }
        let lineas = b[...fin].split(separator: 10).dropFirst(desdeCero ? desde : 0).prefix(max)
        guard let ultima = lineas.last else { return "[]" }
        marca = (id, desde + lineas.count, (desdeCero ? 0 : marca.byte) + UInt64(ultima.endIndex - b.startIndex + 1))
        return "[" + lineas.map { String(decoding: $0, as: UTF8.self) }.joined(separator: ",") + "]"
    }
    private var marca: (id: String, linea: Int, byte: UInt64) = ("", 0, 0)

    func olvidar(_ id: String) { if activo != id { try? FileManager.default.removeItem(at: archivo(id)) } }
}
