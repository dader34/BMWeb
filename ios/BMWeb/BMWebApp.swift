import SwiftUI

/// The iOS shell: the web app in a WKWebView plus a TCP bridge to the WiFi adapter.
/// All diagnostic logic stays in the web app.
@main
struct BMWebApp: App {
    var body: some Scene {
        WindowGroup {
            ContentView()
        }
    }
}
