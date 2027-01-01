import SwiftUI
import PDFReaderCore
import PDFReaderSharedUI

@main
struct PDFReaderiPadApp: App {
    @StateObject private var store = ReaderStore()

    var body: some Scene {
        WindowGroup {
            MainReaderView(store: store, formFactor: .ipad) { kind in
                IPadPdfPaneView(store: store, viewKind: kind)
            }
        }
    }
}
