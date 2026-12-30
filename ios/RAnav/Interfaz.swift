import os
import UIKit
import WebKit

/// Muestra la interfaz incluida y atiende lo que pide. Su par en TypeScript es web/src/nativo.ts.
final class Interfaz: UIViewController {
    static let unica = Interfaz()
    static let esquema = "ranav"
    private static let inicio = URL(string: "ranav://app/index.html")!

    private var web: WKWebView!
    private let ubicacion = Ubicacion()
    /// Carpeta temporal para lo que entra o sale de la app.
    private let salida = URL.cachesDirectory.appending(path: "salida", directoryHint: .isDirectory)
    private var llegados: [URL] = []

    override func viewDidLoad() {
        super.viewDidLoad()
        #if SONDA
        Sonda.una.partir()
        #endif
        view.backgroundColor = UIColor(named: "Fondo")
        limpiar()

        let c = WKWebViewConfiguration()
        c.setURLSchemeHandler(Incluidos(salida: salida), forURLScheme: Self.esquema)
        c.userContentController.addUserScript(WKUserScript(source: Self.puente, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        c.userContentController.add(self, name: "ranav")
        #if MAC_VIRTUAL
        // Solo en las pruebas: adapta WebGL al simulador (ver ios/Pruebas/sin_bloques.js). El simulador lee el disco del Mac.
        c.userContentController.addUserScript(WKUserScript(source: try! String(contentsOfFile: "/tmp/ranav-ios/guion.js", encoding: .utf8), injectionTime: .atDocumentStart, forMainFrameOnly: true))
        #endif
        c.allowsInlineMediaPlayback = true
        web = WKWebView(frame: view.bounds, configuration: c)
        web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        web.uiDelegate = self
        web.navigationDelegate = self
        web.isOpaque = false
        web.backgroundColor = view.backgroundColor
        web.scrollView.contentInsetAdjustmentBehavior = .never // la interfaz ya deja libres la muesca y los bordes
        web.scrollView.bounces = false
        #if DEBUG
        web.isInspectable = true
        #endif
        view.addSubview(web)
        ubicacion.evento = { [weak self] in self?.evento($0, $1) }
        web.load(URLRequest(url: Self.inicio))

        let n = NotificationCenter.default
        n.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in self?.ubicacion.visible(true) }
        n.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in self?.ubicacion.visible(false) }
    }

    override func viewDidAppear(_ a: Bool) {
        super.viewDidAppear(a)
        orientar()
    }
    override func viewWillTransition(to t: CGSize, with c: UIViewControllerTransitionCoordinator) {
        super.viewWillTransition(to: t, with: c)
        c.animate(alongsideTransition: nil) { [weak self] _ in self?.orientar() }
    }
    private func orientar() { if let o = view.window?.windowScene?.interfaceOrientation { ubicacion.girar(o) } }

    private func evento(_ nombre: String, _ d: [String: Any]) {
        guard let j = try? JSONSerialization.data(withJSONObject: d), let s = String(data: j, encoding: .utf8) else { return }
        web.evaluateJavaScript("dispatchEvent(new CustomEvent('\(nombre)',{detail:\(s)}))")
    }

    // MARK: Archivos

    private func limpiar() {
        let fm = FileManager.default
        try? fm.createDirectory(at: salida, withIntermediateDirectories: true)
        for f in (try? fm.contentsOfDirectory(at: salida, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        where ((try? f.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? .now).timeIntervalSinceNow < -86_400 {
            try? fm.removeItem(at: f)
        }
    }

    /// Archivo que otra app abre o comparte con RAnav. Se copia de inmediato: el permiso para leerlo dura poco.
    func recibir(_ u: URL) {
        guard u.isFileURL else { return }
        loadViewIfNeeded()
        let permiso = u.startAccessingSecurityScopedResource()
        defer { if permiso { u.stopAccessingSecurityScopedResource() } }
        do {
            let d = salida.appending(path: "entrada-\(UUID().uuidString)", directoryHint: .isDirectory)
            try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
            let f = d.appending(path: u.lastPathComponent)
            // El original es de la persona y puede estar en iCloud: se lee coordinado y se trabaja con una copia.
            var falla: NSError?, error: Error?
            NSFileCoordinator().coordinate(readingItemAt: u, options: .withoutChanges, error: &falla) { v in
                do { try FileManager.default.copyItem(at: v, to: f) } catch let e { error = e }
            }
            if let e = (falla as Error?) ?? error { throw e }
            // Lo que llega por compartir queda además en la bandeja propia de RAnav, que nadie más borra.
            let bandeja = URL.documentsDirectory.appending(path: "Inbox", directoryHint: .isDirectory).resolvingSymlinksInPath().path
            if u.deletingLastPathComponent().resolvingSymlinksInPath().path == bandeja { try? FileManager.default.removeItem(at: u) }
            llegados.append(f)
            evento("ranav-archivo", [:])
        } catch { avisar("No se pudo leer el archivo") }
    }

    private func recibidos() -> String {
        let l = llegados.map { f in
            var c = URLComponents()
            c.scheme = Self.esquema
            c.host = "app"
            c.path = "/entrada/\(f.deletingLastPathComponent().lastPathComponent)/\(f.lastPathComponent)"
            return ["nombre": f.lastPathComponent, "ruta": c.string ?? ""]
        }
        llegados = []
        return (try? JSONSerialization.data(withJSONObject: l)).flatMap { String(data: $0, encoding: .utf8) } ?? "[]"
    }

    private var partes: URL { salida.appending(path: "partes.tmp") }
    private func parte(_ base64: String, primera: Bool) throws {
        guard let d = Data(base64Encoded: base64) else { throw CocoaError(.fileReadCorruptFile) }
        if primera { try d.write(to: partes); return }
        let h = try FileHandle(forWritingTo: partes)
        defer { try? h.close() }
        try h.seekToEnd()
        try h.write(contentsOf: d)
    }
    private func entregar(_ nombre: String, _ base64: String, compartir: Bool) throws {
        if !base64.isEmpty { try parte(base64, primera: true) }
        let f = salida.appending(path: nombre.replacingOccurrences(of: "/", with: "-"))
        try? FileManager.default.removeItem(at: f)
        try FileManager.default.moveItem(at: partes, to: f)
        mostrar(compartir ? hoja([f]) : UIDocumentPickerViewController(forExporting: [f], asCopy: true))
    }
    private func hoja(_ que: [Any]) -> UIViewController {
        let h = UIActivityViewController(activityItems: que, applicationActivities: nil)
        // En iPad la hoja necesita un lugar desde donde salir.
        h.popoverPresentationController?.sourceView = view
        h.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 0, height: 0)
        h.popoverPresentationController?.permittedArrowDirections = []
        return h
    }
    private func mostrar(_ c: UIViewController) {
        var arriba: UIViewController = self
        while let p = arriba.presentedViewController, !p.isBeingDismissed { arriba = p }
        arriba.present(c, animated: true)
    }
    private func avisar(_ t: String) {
        let a = UIAlertController(title: nil, message: t, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "Aceptar", style: .default))
        mostrar(a)
    }

    // MARK: Puente

    /// Lo que se responde de inmediato pasa por `prompt`, la única vía sincrónica entre la página y la app.
    private static let puente = """
    (() => {
      const pide = (...a) => prompt('ranav', JSON.stringify(a)) ?? '';
      const manda = (...a) => webkit.messageHandlers.ranav.postMessage(a);
      window.RanavNativo = Object.freeze({
        grabar: (id) => manda('grabar', id),
        detener: () => { pide('detener'); },
        activo: () => pide('activo'),
        puntos: (id, desde) => pide('puntos', id, desde),
        olvidar: (id) => { pide('olvidar', id); },
        guardar: (nombre, tipo, base64) => manda('guardar', nombre, base64),
        compartir: (nombre, tipo, base64) => manda('compartir', nombre, base64),
        parte: (base64, primera) => manda('parte', base64, primera),
        recibidos: () => pide('recibidos'),
        compartirTexto: (texto) => manda('texto', texto),
        pantalla: (encendida) => manda('pantalla', encendida),
        brujula: () => pide('brujula') === '1',
        minimizar: () => {},
        sinRestriccion: () => true,
        pedirSinRestriccion: () => {},
        version: () => pide('version'),
      });
      // La posición viene de la app: la del navegador pediría permiso dos veces y se detiene al grabar.
      const oyen = new Map();
      let n = 0, ultima = null;
      const avisa = ([ok, falla], d) => {
        if (d.error) falla?.({ code: d.error, message: '', PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 });
        else ok({ timestamp: d.t, coords: { latitude: d.lat, longitude: d.lon, accuracy: d.acc, altitude: d.ele ?? null, altitudeAccuracy: null, heading: null, speed: null } });
      };
      addEventListener('ranav-ubicacion', (e) => { ultima = e.detail; for (const o of [...oyen.values()]) avisa(o, e.detail); });
      const escucha = (ok, falla) => { oyen.set(++n, [ok, falla]); manda('ubicar'); return n; };
      const quita = (id) => { oyen.delete(id); };
      Object.defineProperty(navigator, 'geolocation', { value: {
        watchPosition: (ok, falla) => { const id = escucha(ok, falla); if (ultima && !ultima.error) avisa([ok, falla], ultima); return id; },
        getCurrentPosition: (ok, falla) => { const id = escucha((p) => { quita(id); ok(p); }, (e) => { quita(id); falla?.(e); }); },
        clearWatch: quita,
      } });
    })();
    """

    private func responder(_ a: [Any]) -> String {
        let s = { (i: Int) in i < a.count ? a[i] as? String ?? "" : "" }
        switch s(0) {
        case "detener": ubicacion.detener()
        case "activo": return ubicacion.registro.activo ?? ""
        case "puntos": return ubicacion.registro.leer(s(1), desde: a.last as? Int ?? 0)
        case "olvidar": ubicacion.registro.olvidar(s(1))
        case "recibidos": return recibidos()
        case "brujula": return ubicacion.brujula() ? "1" : ""
        case "version":
            let v = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
            return "{\"app\":\"\(v)\",\"ios\":\"\(UIDevice.current.systemVersion)\",\"modelo\":\"\(Self.modelo)\"}"
        default: break
        }
        return ""
    }
    private static let modelo: String = {
        var u = utsname()
        uname(&u)
        return withUnsafeBytes(of: &u.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
    }()
}

extension Interfaz: WKScriptMessageHandler {
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        guard propia(m.frameInfo), let a = m.body as? [Any], let que = a.first as? String else { return }
        let s = { (i: Int) in i < a.count ? a[i] as? String ?? "" : "" }
        do {
            switch que {
            case "ubicar": ubicacion.ver()
            case "grabar":
                let id = s(1)
                ubicacion.grabar(id) { [weak self] e in self?.evento("ranav-grabacion", ["id": id, "error": e ?? NSNull()]) }
            case "parte": try parte(s(1), primera: a.last as? Bool ?? false)
            case "guardar", "compartir": try entregar(s(1), s(2), compartir: que == "compartir")
            case "texto": mostrar(hoja([s(1)]))
            case "pantalla": UIApplication.shared.isIdleTimerDisabled = a.last as? Bool ?? false
            default: break
            }
        } catch { avisar("No se pudo preparar el archivo: \(error.localizedDescription)") }
    }

    /// El puente solo atiende a la interfaz incluida.
    private func propia(_ f: WKFrameInfo) -> Bool { f.isMainFrame && f.securityOrigin.protocol == Self.esquema }
}

extension Interfaz: WKUIDelegate, WKNavigationDelegate {
    func webView(_ w: WKWebView, runJavaScriptTextInputPanelWithPrompt p: String, defaultText t: String?, initiatedByFrame f: WKFrameInfo, completionHandler h: @escaping (String?) -> Void) {
        guard p == "ranav", propia(f), let d = t?.data(using: .utf8), let a = try? JSONSerialization.jsonObject(with: d) as? [Any] else { h(nil); return }
        h(responder(a))
    }

    func webView(_ w: WKWebView, decidePolicyFor n: WKNavigationAction, decisionHandler h: @escaping (WKNavigationActionPolicy) -> Void) {
        let u = n.request.url
        if u?.scheme == Self.esquema || u?.scheme == "blob" || u?.scheme == "about" { h(.allow); return }
        if let u { UIApplication.shared.open(u) }
        h(.cancel)
    }
    func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for n: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let u = n.request.url, u.scheme == "https" { UIApplication.shared.open(u) }
        return nil
    }
    /// iOS puede cerrar el proceso de la página, sobre todo en segundo plano. La grabación no depende de él.
    func webViewWebContentProcessDidTerminate(_ w: WKWebView) {
        Logger(subsystem: "io.github.renecsc.ranav", category: "interfaz").error("iOS cerró el proceso de la página; se vuelve a cargar")
        w.load(URLRequest(url: Self.inicio))
    }
}
