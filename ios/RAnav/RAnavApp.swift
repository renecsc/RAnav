import SwiftUI

/// RAnav para iPhone: la misma interfaz de la web, incluida en la app, con la ubicación,
/// la grabación en segundo plano, la brújula y los archivos a cargo del teléfono.
@main
struct RAnavApp: App {
    var body: some Scene {
        WindowGroup {
            Pantalla()
                .ignoresSafeArea()
                .onOpenURL { Interfaz.unica.recibir($0) }
        }
    }
}

private struct Pantalla: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> Interfaz { .unica }
    func updateUIViewController(_ c: Interfaz, context: Context) {}
}
