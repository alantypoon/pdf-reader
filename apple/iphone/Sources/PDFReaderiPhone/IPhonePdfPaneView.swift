import SwiftUI
import PDFReaderCore
import PDFReaderSharedUI

struct IPhonePdfPaneView: View {
    @ObservedObject var store: ReaderStore
    let viewKind: ViewPaneKind

    var body: some View {
        PdfPaneChrome(store: store, viewKind: viewKind) {
            if viewKind == .myPaper {
                myPaperBody
            } else if store.displayMode == .thumbnails {
                PdfThumbnailsGrid(store: store, viewKind: viewKind)
            } else if let pdfPath = store.panePdfURLs[viewKind], !pdfPath.isEmpty {
                RemotePDFKitView(store: store, pathOrURL: pdfPath, pageIndex: store.selectedPageIndex)
            } else {
                pageBody
            }
        }
    }

    private var pageBody: some View {
        let images = store.paneImages[viewKind] ?? []
        return GeometryReader { geo in
            if images.isEmpty {
                PdfPaneEmptyState(store: store)
            } else {
                let zoom = store.currentZoom
                let baseWidth = max(240, geo.size.width - 24) * zoom
                let padding: Double = 12
                let spacing: Double = 16
                let isScroll = store.displayMode == .scrolling
                let activeItems: [PageImageItem] = {
                    if isScroll { return images }
                    let idx = min(max(0, store.selectedPageIndex), images.count - 1)
                    return [images[idx]]
                }()
                let heights = activeItems.map { Double(PdfPageMetrics.pageHeight(for: $0, width: baseWidth)) }
                let contentWidth = max(Double(geo.size.width), Double(baseWidth) + padding * 2)
                let layout = ScrollPageLayout(
                    pageHeights: heights,
                    padding: padding,
                    spacing: spacing,
                    contentWidth: contentWidth
                )
                IPhoneNativePageScrollRepresentable(
                    store: store,
                    viewKind: viewKind,
                    layout: layout,
                    images: activeItems,
                    pageWidth: baseWidth,
                    isScrollMode: isScroll,
                    pageIndexOffset: isScroll ? 0 : min(max(0, store.selectedPageIndex), images.count - 1),
                    blankPages: false,
                    blankPageCount: 0
                )
                .equatable()
            }
        }
    }

    private var myPaperBody: some View {
        GeometryReader { geo in
            let width = max(280, geo.size.width - 24) * store.currentZoom
            let height = width * 1.414
            let count = max(1, store.myPaperPageCount)
            let padding: Double = 12
            let spacing: Double = 16
            let layout = ScrollPageLayout(
                pageHeights: Array(repeating: Double(height), count: count),
                padding: padding,
                spacing: spacing,
                contentWidth: max(Double(geo.size.width), Double(width) + padding * 2)
            )
            IPhoneNativePageScrollRepresentable(
                store: store,
                viewKind: viewKind,
                layout: layout,
                images: [],
                pageWidth: width,
                isScrollMode: true,
                pageIndexOffset: 0,
                blankPages: true,
                blankPageCount: count
            )
            .equatable()
        }
    }
}
