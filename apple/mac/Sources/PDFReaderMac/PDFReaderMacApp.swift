import SwiftUI
import PDFReaderCore
import PDFReaderSharedUI

@main
struct PDFReaderMacApp: App {
    @StateObject private var store = ReaderStore()

    var body: some Scene {
        WindowGroup {
            MainReaderView(store: store, formFactor: .mac) { kind in
                MacPdfPaneView(store: store, viewKind: kind)
            }
            .frame(minWidth: 960, minHeight: 640)
        }
        .commands {
            CommandGroup(after: .toolbar) {
                Button("Toggle Sidebar") {
                    switch store.sidebarState {
                    case .expanded: store.sidebarState = .collapsed
                    case .collapsed: store.sidebarState = .hidden
                    case .hidden: store.sidebarState = .expanded
                    }
                }
                .keyboardShortcut("s", modifiers: [.command, .shift])

                Button("Toggle Bottom Toolbar") {
                    store.bottomToolbarVisible.toggle()
                }
                .keyboardShortcut("t", modifiers: [.command, .shift])

                Divider()

                Button("Zoom In") {
                    store.currentZoom += 0.1
                }
                .keyboardShortcut("+", modifiers: .command)

                Button("Zoom Out") {
                    store.currentZoom -= 0.1
                }
                .keyboardShortcut("-", modifiers: .command)

                Button("Actual Size (100%)") {
                    store.currentZoom = 1.0
                }
                .keyboardShortcut("0", modifiers: .command)
            }
        }
    }
}
