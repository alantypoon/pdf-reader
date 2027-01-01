import SwiftUI
import PDFReaderCore
import PDFReaderSharedUI

@main
struct PDFReaderiPhoneApp: App {
    @StateObject private var store = ReaderStore()

    var body: some Scene {
        WindowGroup {
            MainReaderView(store: store, formFactor: .iphone) { kind in
                IPhonePdfPaneView(store: store, viewKind: kind)
            }
        }
    }
}
