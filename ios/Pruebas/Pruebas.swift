import CoreLocation
import XCTest

/// La app instalada en un iPhone simulado, manejada como lo haría una persona. Lo que se guarda en la app
/// Archivos lo revisa después otro programa: ios/revisar.py. Se ejecutan en orden con ios/probar.sh.
final class Pruebas: XCTestCase {
    private let app = XCUIApplication()
    private let inicio = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    /// El simulador comparte el disco con el Mac: aquí se dejan los datos para la revisión.
    private let carpeta = URL(filePath: "/tmp/ranav-ios")
    private var enviadas: [[Double]] = []

    override func setUp() { continueAfterFailure = false }
    /// Al fallar deja en el registro todo lo que iOS veía en la app.
    override func record(_ issue: XCTIssue) { print(app.debugDescription); super.record(issue) }
    override func tearDown() { foto("final-\(name.filter { $0.isLetter || $0.isNumber })") }

    private func foto(_ n: String) { try? XCUIScreen.main.screenshot().pngRepresentation.write(to: carpeta.appending(path: "\(n).png")) }
    private func paso(_ t: String) { print("✓ \(t)") }
    private var web: XCUIElement { app.webViews.firstMatch }
    private func espera(_ e: XCUIElement, _ s: TimeInterval = 30, _ que: String = "") { XCTAssertTrue(e.waitForExistence(timeout: s), "no aparece \(que.isEmpty ? e.description : que)") }
    private func boton(_ t: String) -> XCUIElement { web.buttons.matching(NSPredicate(format: "label == %@", t)).firstMatch }
    /// Un texto en pantalla, suelto o dentro de un botón (iOS no muestra por separado el texto de un botón).
    private func dice(_ t: String) -> XCUIElement {
        web.descendants(matching: .any).matching(NSPredicate(format: "elementType IN %@ AND label CONTAINS %@", [XCUIElement.ElementType.staticText.rawValue, XCUIElement.ElementType.button.rawValue], t)).firstMatch
    }
    private func toca(_ e: XCUIElement, _ que: String = "") { espera(e, 30, que); e.tap() }
    /// Toca una fila del menú: su nombre incluye también la explicación.
    private func fila(_ t: String) { toca(web.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", t)).firstMatch, t) }
    private func escribe(_ campo: XCUIElement, _ t: String) { toca(campo); campo.typeText(t) }

    /// Abre la app y espera a que iOS exponga la página; en un Mac prestado puede tardar.
    private func abreApp() {
        let t = Date.now
        app.launch()
        espera(boton("Capas del mapa"), 120, "la página")
        print("  la página tardó \(Int(Date.now.timeIntervalSince(t))) s en aparecer")
    }

    private func ubica(_ lat: Double, _ lon: Double) {
        XCUIDevice.shared.location = XCUILocation(location: CLLocation(coordinate: .init(latitude: lat, longitude: lon), altitude: 1200, horizontalAccuracy: 5, verticalAccuracy: 5, timestamp: .now))
    }
    /// Camina hacia el norte: 20 m cada segundo y medio, o más si iOS tarda en entregar la posición a la app.
    private func camina(_ n: Int, confirma: Bool = true) {
        for _ in 0..<n {
            let p = [-36.02 + Double(enviadas.count) * 0.00018, -71.2]
            let t = Date.now
            ubica(p[0], p[1])
            enviadas.append(p)
            Thread.sleep(forTimeInterval: 1.5)
            guard confirma else { continue }
            let marca = String(format: "%.7f ", p[0])
            while !entregadas().contains(marca) {
                XCTAssertLessThan(Date.now.timeIntervalSince(t), 30, "iOS no entregó a la app la posición \(enviadas.count - 1)")
                Thread.sleep(forTimeInterval: 0.2)
            }
            let s = Date.now.timeIntervalSince(t)
            if s > 3 { print("  iOS tardó \(Int(s)) s en entregar la posición \(enviadas.count - 1)") }
        }
    }
    private func entregadas() -> String { (try? String(contentsOf: carpeta.appending(path: "entregadas.txt"), encoding: .utf8)) ?? "" }
    private func bloqueo() {
        let s = NSSelectorFromString("pressLockButton")
        XCTAssertTrue(XCUIDevice.shared.responds(to: s))
        XCUIDevice.shared.perform(s)
    }
    /// Guarda en «En mi iPhone» con el selector de iOS.
    private func guardaEnArchivos() {
        let b = app.navigationBars.buttons.matching(NSPredicate(format: "label IN {'Guardar', 'Save', 'Mover', 'Move', 'Exportar', 'Export'}")).firstMatch
        espera(b, 30, "el selector para guardar")
        for t in ["En mi iPhone", "On My iPhone"] where app.cells.staticTexts[t].exists { app.cells.staticTexts[t].firstMatch.tap() }
        foto("selector")
        b.tap()
        XCTAssertTrue(b.waitForNonExistence(timeout: 20), "el selector no se cerró")
    }

    func test1Grabacion() throws {
        ubica(-36.02, -71.2)
        app.launch()
        // El permiso verdadero, que la app pide al abrir: «Permitir al usar la app» es la segunda opción.
        let permiso = inicio.alerts.firstMatch
        espera(permiso, 60, "el permiso de ubicación")
        foto("permiso")
        permiso.buttons.element(boundBy: 1).tap()
        XCTAssertTrue(permiso.waitForNonExistence(timeout: 10), "el permiso no se cerró")
        escribe(web.textFields.firstMatch, "Op iPhone")
        toca(boton("Crear operación"))
        espera(dice("6011594"), 30, "la posición del GPS") // norte UTM de 36,02° S y 71,2° O, según PROJ
        foto("mapa")
        paso("abre sin red propia, pide el permiso de iOS y muestra la posición")

        toca(boton("Grabar"))
        espera(dice("puedes apagar la pantalla"))
        camina(5)
        bloqueo()
        camina(50) // 75 s: más que la pausa de 60 s que cortaría el tramo
        bloqueo()
        app.activate()
        espera(dice("1,0"), 20, "la distancia de lo grabado con la pantalla apagada")
        foto("tras-bloqueo")
        paso("75 s con el teléfono bloqueado")

        XCUIDevice.shared.press(.home)
        let ajustes = XCUIApplication(bundleIdentifier: "com.apple.Preferences")
        ajustes.launch()
        camina(20)
        paso("30 s con otra app abierta")
        app.activate()
        Thread.sleep(forTimeInterval: 3)

        app.terminate()
        app.launch()
        espera(dice("puedes apagar la pantalla"), 30, "la grabación retomada")
        Thread.sleep(forTimeInterval: 3)
        camina(5)
        Thread.sleep(forTimeInterval: 3)
        toca(boton("Detener"))
        espera(web.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Recorrido'")).firstMatch)
        foto("recorrido")
        try JSONSerialization.data(withJSONObject: enviadas).write(to: carpeta.appending(path: "enviadas.json"))
        paso("tras un cierre se retoma, y el recorrido queda guardado")

        toca(boton("Cerrar"))
        toca(boton("Más"))
        fila("Exportar e importar")
        escribe(web.textFields.firstMatch, "Ana\n")
        toca(boton("Guardar archivo"))
        guardaEnArchivos()
        paso("guarda la operación en la app Archivos")

        toca(boton("Compartir operación"))
        let hoja = app.otherElements["ActivityListView"]
        espera(hoja, 30, "la hoja para compartir")
        foto("compartir")
        paso("abre la hoja de iOS para compartir (AirDrop, mensajes, correo)")
    }

    #if SONDA
    func testSonda() {
        ubica(-36.02, -71.2)
        abreApp()
        camina(8, confirma: false)
        escribe(web.textFields.firstMatch, "Op Sonda")
        toca(boton("Crear operación"))
        toca(boton("Grabar"))
        espera(dice("puedes apagar la pantalla"))
        camina(8, confirma: false)
        print("SONDA pantalla: \(dice("6011").label) · \(dice("6012").exists)")
    }
    #endif

    /// Entre la prueba anterior y esta, probar.sh dejó en Archivos una operación hecha por otro programa.
    func test2Archivo() {
        let archivos = XCUIApplication(bundleIdentifier: "com.apple.DocumentsApp")
        archivos.launch()
        abre("op recibida", en: archivos)
        espera(app.webViews.firstMatch, 30, "RAnav, abierta desde Archivos")
        espera(dice("De C1-R1 Rosa"))
        foto("juntar")
        toca(boton("Juntar"))
        espera(dice("3 elementos nuevos, 1 foto."))
        toca(boton("Ver la lista"))
        espera(web.staticTexts["Abanico Rosa"])
        espera(dice("60%"))
        foto("lista")
        paso("abre un .ranav desde Archivos y lo junta completo")
        toca(boton("Cerrar"))
        toca(boton("Más"))
        fila("Exportar e importar")
        toca(boton("Guardar archivo"))
        guardaEnArchivos()
        paso("lo vuelve a guardar")
        archivos.launch()
        abre("op recibida", en: archivos)
        espera(dice("Ya los tenías"))
        Thread.sleep(forTimeInterval: 2)
        XCTAssertFalse(boton("Juntar").isEnabled && dice("Nuevos").exists && web.staticTexts["3"].exists, "el mismo archivo aparece como nuevo")
        foto("repetido")
        paso("con la app abierta, el mismo archivo no duplica nada")
    }

    private func abre(_ n: String, en a: XCUIApplication) {
        let f = a.cells.matching(NSPredicate(format: "label CONTAINS %@ OR identifier CONTAINS %@", n, n)).firstMatch
        if !f.waitForExistence(timeout: 8) {
            for t in ["Explorar", "Browse"] where a.tabBars.buttons[t].exists { a.tabBars.buttons[t].tap() }
            for t in ["En mi iPhone", "On My iPhone"] where a.staticTexts[t].waitForExistence(timeout: 5) { a.staticTexts[t].firstMatch.tap(); break }
        }
        foto("archivos")
        toca(f, "\(n) en la app Archivos")
    }

    /// Guarda una zona y fotografía el mapa. La siguiente repite la foto sin acceso a los servidores de mapas.
    func test3Zona() {
        abreApp()
        toca(boton("Más"))
        fila("Mapas sin señal")
        toca(boton("Elegir zona en el mapa"))
        espera(dice("MB"))
        foto("elegir-zona")
        toca(boton("Guardar zona"))
        toca(boton("Más"))
        fila("Mapas sin señal")
        espera(dice("MB ·"), 240, "la zona completa")
        XCTAssertFalse(dice("Incompleta").exists)
        foto("zona")
        paso("descarga la zona completa")
        verZona("con-red")
    }
    func test4SinRed() {
        abreApp()
        toca(boton("Más"))
        fila("Mapas sin señal")
        espera(dice("MB ·"), 30, "la zona guardada")
        XCTAssertFalse(dice("Incompleta").exists, "la zona quedó incompleta tras cerrar la app")
        verZona("sin-red")
        paso("dibuja la zona guardada sin acceso a los mapas")
    }
    private func verZona(_ n: String) {
        ubica(-36.02, -71.2) // con una posición reciente la tarjeta mide lo mismo en ambas fotos
        web.buttons.matching(NSPredicate(format: "label CONTAINS 'MB ·'")).firstMatch.tap()
        Thread.sleep(forTimeInterval: 12)
        foto(n)
        // Al acercarse aparecen curvas y leyendas más detalladas, también desde lo guardado.
        for _ in 0..<2 { toca(boton("Acercar el mapa")); Thread.sleep(forTimeInterval: 2) }
        Thread.sleep(forTimeInterval: 8)
        foto("\(n)-cerca")
    }
}
