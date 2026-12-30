import WebKit

/// Entrega los archivos de la interfaz, empacados en la app, y los que otra app abrió con RAnav.
final class Incluidos: NSObject, WKURLSchemeHandler {
    private let base = Bundle.main.resourceURL!.appending(path: "www", directoryHint: .isDirectory)
    private let salida: URL
    init(salida: URL) { self.salida = salida }

    private static let tipos = [
        "html": "text/html; charset=utf-8", "js": "text/javascript", "css": "text/css", "svg": "image/svg+xml", "png": "image/png",
        "wasm": "application/wasm", "woff2": "font/woff2", "webmanifest": "application/manifest+json",
    ]

    private func archivo(_ u: URL) -> URL? {
        let ruta = u.path(percentEncoded: false)
        let (carpeta, f) = ruta.hasPrefix("/entrada/entrada-")
            ? (salida, salida.appending(path: String(ruta.dropFirst("/entrada/".count))))
            : (base, base.appending(path: ruta == "/" ? "index.html" : String(ruta.dropFirst())))
        // Nada fuera de su carpeta, aunque la ruta traiga «..».
        let real = f.standardizedFileURL.path
        return real.hasPrefix(carpeta.standardizedFileURL.path + "/") ? f : nil
    }

    func webView(_ w: WKWebView, start t: WKURLSchemeTask) {
        guard let u = t.request.url else { return }
        let f = archivo(u)
        let d = f.flatMap { try? Data(contentsOf: $0, options: .mappedIfSafe) }
        let tipo = Self.tipos[f?.pathExtension ?? ""] ?? "application/octet-stream"
        let r = HTTPURLResponse(url: u, statusCode: d == nil ? 404 : 200, httpVersion: "HTTP/1.1",
                                headerFields: ["Content-Type": d == nil ? "text/plain" : tipo, "Content-Length": "\(d?.count ?? 0)", "Cache-Control": "no-cache"])!
        t.didReceive(r)
        t.didReceive(d ?? Data())
        t.didFinish()
    }
    func webView(_ w: WKWebView, stop t: WKURLSchemeTask) {}
}
