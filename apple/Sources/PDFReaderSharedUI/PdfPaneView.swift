import SwiftUI
import PDFKit
import PDFReaderCore

public struct PdfPaneView: View {
    @ObservedObject var store: ReaderStore
    let viewKind: ViewPaneKind
    let formFactor: AppleDeviceFormFactor

    public init(store: ReaderStore, viewKind: ViewPaneKind, formFactor: AppleDeviceFormFactor) {
        self.store = store
        self.viewKind = viewKind
        self.formFactor = formFactor
    }

    private var palette: AppPalette { AppPalette.forTheme(store.theme) }

    public var body: some View {
        VStack(spacing: 0) {
            paneHeader
            if viewKind == .myPaper {
                myPaperContent
            } else if store.displayMode == .thumbnails {
                thumbnailsGrid
            } else if let pdfPath = store.panePdfURLs[viewKind], !pdfPath.isEmpty {
                RemotePDFKitView(store: store, pathOrURL: pdfPath, pageIndex: store.selectedPageIndex)
            } else {
                pageImagesView
            }
        }
        .background(palette.surface)
        .clipShape(RoundedRectangle(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1))
    }

    private var paneHeader: some View {
        HStack {
            Text(viewKind.rawValue.uppercased())
                .font(.caption.bold())
                .foregroundStyle(palette.accent)
            if let ch = store.currentChapter, let sec = store.currentSection {
                Text("• \(ch.id.uppercased()) \(sec.displayName(lang: store.uiLang))")
                    .font(.caption)
                    .foregroundStyle(palette.textSecondary)
                    .lineLimit(1)
            }
            Spacer()
            if viewKind == .myPaper {
                Button {
                    store.myPaperPageCount += 1
                } label: {
                    Label(store.t("myPaperAddPage"), systemImage: "plus.rectangle")
                        .font(.caption)
                }
                .buttonStyle(.borderless)
            }
            let total = store.paneImages[viewKind]?.count ?? store.availablePages.count
            Text("P.\(store.selectedPageId)/\(max(1, total))")
                .font(.caption.monospacedDigit())
                .foregroundStyle(palette.textSecondary)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(palette.sidebarBg)
    }

    private func pageHeight(for item: PageImageItem, width: CGFloat) -> CGFloat {
        if let w = item.w, let h = item.h, w > 0, h > 0 {
            return width * CGFloat(h / w)
        }
        return width * 1.414
    }

    private var pageImagesView: some View {
        let images = store.paneImages[viewKind] ?? []
        return GeometryReader { geo in
            let zoom = store.currentZoom
            let baseWidth = max(240, geo.size.width - 24) * zoom
            let padding: Double = 12
            let spacing: Double = 16

            if images.isEmpty {
                ScrollView {
                    if store.isLoadingPages {
                        ProgressView()
                            .padding(40)
                    } else {
                        VStack(spacing: 10) {
                            ContentUnavailableView(
                                store.isAuthenticated ? "No Page Image" : store.t("dseLogin"),
                                systemImage: store.isAuthenticated ? "doc.text.magnifyingglass" : "lock.shield",
                                description: Text(store.connectionError ?? "Server: \(store.serverURLString)")
                            )
                            HStack(spacing: 10) {
                                if !store.isAuthenticated {
                                    Button(store.t("login")) {
                                        store.showServerSettings = true
                                    }
                                    .buttonStyle(.borderedProminent)
                                }
                                Button(store.t("retry")) {
                                    Task { await store.connectAndLoad() }
                                }
                                .buttonStyle(.bordered)
                            }
                        }
                        .frame(width: max(260, geo.size.width - 24), height: 420)
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                let isScroll = store.displayMode == .scrolling
                let activeItems: [(index: Int, item: PageImageItem)] = {
                    if isScroll {
                        return Array(images.enumerated()).map { ($0.offset, $0.element) }
                    } else {
                        let idx = min(max(0, store.selectedPageIndex), images.count - 1)
                        return [(idx, images[idx])]
                    }
                }()

                let heights = activeItems.map { Double(pageHeight(for: $0.item, width: baseWidth)) }
                let contentWidth = max(Double(geo.size.width), Double(baseWidth) + padding * 2)
                let layout = ScrollPageLayout(
                    pageHeights: heights,
                    padding: padding,
                    spacing: spacing,
                    contentWidth: contentWidth
                )
                let allowOneFingerScroll = store.activeTool == .hand || store.activeTool == .text

                SyncedScrollView(
                    viewKind: viewKind,
                    syncCoordinator: store.scrollSync,
                    layout: layout,
                    isScrollMode: isScroll,
                    currentPageIndex: store.selectedPageIndex,
                    allowOneFingerScroll: allowOneFingerScroll,
                    onScrollOffsetChanged: { top, left in
                        store.scrollTop = top
                        store.scrollLeft = left
                    }
                ) {
                    VStack(spacing: CGFloat(spacing)) {
                        ForEach(activeItems, id: \.item.id) { entry in
                            let h = pageHeight(for: entry.item, width: baseWidth)
                            let shouldLoad = !isScroll || abs(entry.index - store.selectedPageIndex) <= 3
                            CachedRemotePageImage(
                                store: store,
                                item: entry.item,
                                pageId: String(entry.index + 1),
                                targetWidth: baseWidth,
                                targetHeight: h,
                                interactive: true,
                                shouldLoad: shouldLoad
                            )
                        }
                    }
                    .padding(CGFloat(padding))
                    .frame(width: CGFloat(contentWidth), height: CGFloat(layout.totalContentHeight), alignment: .top)
                }
            }
        }
    }

    private var thumbnailsGrid: some View {
        let images = store.paneImages[viewKind] ?? []
        let cols = Array(repeating: GridItem(.flexible(), spacing: 12), count: max(1, store.thumbCols))
        return GeometryReader { geo in
            let colWidth = max(90, (geo.size.width - CGFloat(max(1, store.thumbCols) + 1) * 14) / CGFloat(max(1, store.thumbCols)))
            ScrollView {
                LazyVGrid(columns: cols, spacing: 12) {
                    if !images.isEmpty {
                        ForEach(Array(images.enumerated()), id: \.element.id) { idx, img in
                            let p = String(idx + 1)
                            let isSelected = p == store.selectedPageId
                            Button {
                                store.displayMode = .pagination
                                Task { await store.selectPage(p) }
                            } label: {
                                VStack(spacing: 6) {
                                    CachedRemotePageImage(
                                        store: store,
                                        item: img,
                                        pageId: p,
                                        targetWidth: colWidth,
                                        targetHeight: pageHeight(for: img, width: colWidth),
                                        interactive: false,
                                        shouldLoad: true
                                    )
                                    .clipShape(RoundedRectangle(cornerRadius: 6))
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 6)
                                            .stroke(isSelected ? palette.accent : palette.border, lineWidth: isSelected ? 3 : 1)
                                    )
                                    Text(p)
                                        .font(.caption.bold())
                                        .foregroundStyle(isSelected ? palette.accent : palette.textSecondary)
                                }
                            }
                            .buttonStyle(.plain)
                        }
                    } else {
                        ForEach(store.availablePages, id: \.self) { p in
                            let isSelected = p == store.selectedPageId
                            Button {
                                store.displayMode = .pagination
                                Task { await store.selectPage(p) }
                            } label: {
                                VStack(spacing: 6) {
                                    RoundedRectangle(cornerRadius: 8)
                                        .fill(Color.white)
                                        .aspectRatio(0.707, contentMode: .fit)
                                        .overlay(
                                            Text("Page \(p)")
                                                .font(.headline)
                                                .foregroundStyle(Color(hex: "#1f4d6c"))
                                        )
                                        .overlay(
                                            RoundedRectangle(cornerRadius: 8)
                                                .stroke(isSelected ? palette.accent : palette.border, lineWidth: isSelected ? 3 : 1)
                                        )
                                    Text(p)
                                        .font(.caption.bold())
                                        .foregroundStyle(isSelected ? palette.accent : palette.textSecondary)
                                }
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                .padding(16)
            }
        }
    }

    private var myPaperContent: some View {
        GeometryReader { geo in
            ScrollView([.horizontal, .vertical]) {
                let width = max(280, geo.size.width - 24) * store.currentZoom
                let height = width * 1.414 // A4 aspect ratio
                VStack(spacing: 16) {
                    ForEach(1...max(1, store.myPaperPageCount), id: \.self) { pageNum in
                        ZStack {
                            Color.white
                            AnnotationCanvasView(
                                store: store,
                                pageId: String(pageNum),
                                size: CGSize(width: width, height: height)
                            )
                        }
                        .frame(width: width, height: height)
                        .shadow(color: .black.opacity(0.08), radius: 4, y: 2)
                    }
                }
                .padding(12)
            }
        }
    }
}

struct CachedRemotePageImage: View {
    @ObservedObject var store: ReaderStore
    let item: PageImageItem
    let pageId: String
    let targetWidth: CGFloat
    let targetHeight: CGFloat
    let interactive: Bool
    let shouldLoad: Bool

    @State private var loadedData: Data?
    @State private var loadError: String?

    var body: some View {
        ZStack {
            if let data = loadedData, let image = platformImage(from: data) {
                image
                    .resizable()
                    .scaledToFit()
                    .frame(width: targetWidth, height: targetHeight)
                    .colorInvertIfDark(store.theme == .dark)
                    .overlay {
                        if interactive {
                            AnnotationCanvasView(store: store, pageId: pageId, size: CGSize(width: targetWidth, height: targetHeight)) { _ in
                                Task {
                                    await handleQRDecode(data: data)
                                }
                            }
                        }
                    }
            } else if let loadError {
                VStack(spacing: 8) {
                    Image(systemName: "exclamationmark.triangle")
                        .font(.title2)
                        .foregroundStyle(.orange)
                    Text(loadError)
                        .font(.caption)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal)
                }
                .frame(width: targetWidth, height: targetHeight)
                .background(Color.white.opacity(0.6))
            } else if !shouldLoad {
                VStack(spacing: 6) {
                    Text("Page \(pageId)")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
                .frame(width: targetWidth, height: targetHeight)
                .background(Color.white.opacity(0.75))
            } else {
                ProgressView()
                    .frame(width: targetWidth, height: targetHeight)
                    .background(Color.white.opacity(0.5))
            }
        }
        .frame(width: targetWidth, height: targetHeight)
        .task(id: "\(item.url)|\(shouldLoad)") {
            guard shouldLoad else { return }
            if loadedData != nil { return }
            loadError = nil
            if let cached = await store.pageCache.getData(forKey: item.url) {
                loadedData = cached
                return
            }
            guard let url = await store.api.resolveURL(item.url) else {
                loadError = "Invalid URL: \(item.url)"
                return
            }
            do {
                let data = try await store.api.downloadData(from: url)
                await store.pageCache.setData(data, forKey: item.url)
                loadedData = data
                await store.recomputeCacheStatuses()
            } catch {
                loadError = error.localizedDescription
            }
        }
    }

    private func handleQRDecode(data: Data) async {
        let base64 = data.base64EncodedString()
        if let decoded = try? await store.api.decodeQR(base64PNG: base64), !decoded.isEmpty {
            if let url = URL(string: decoded) {
                store.resourceModalTitle = "QR Link"
                store.resourceModalURL = url
            } else {
                store.showToast("QR: \(decoded)")
            }
        }
    }

    private func platformImage(from data: Data) -> Image? {
        #if canImport(AppKit)
        guard let ns = NSImage(data: data) else { return nil }
        return Image(nsImage: ns)
        #elseif canImport(UIKit)
        guard let ui = UIImage(data: data) else { return nil }
        return Image(uiImage: ui)
        #else
        return nil
        #endif
    }
}

private extension View {
    @ViewBuilder
    func colorInvertIfDark(_ dark: Bool) -> some View {
        if dark {
            self.colorInvert().hueRotation(.degrees(180))
        } else {
            self
        }
    }
}

struct RemotePDFKitView: View {
    @ObservedObject var store: ReaderStore
    let pathOrURL: String
    let pageIndex: Int
    @State private var pdfDocument: PDFDocument?

    var body: some View {
        Group {
            if let doc = pdfDocument {
                PDFKitRepresentable(document: doc, scale: store.currentZoom, pageIndex: pageIndex)
                    .colorInvertIfDark(store.theme == .dark)
            } else {
                ProgressView()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .task(id: pathOrURL) {
            if let cached = await store.pageCache.getData(forKey: pathOrURL),
               let doc = PDFDocument(data: cached) {
                pdfDocument = doc
                return
            }
            if let url = await store.api.resolveURL(pathOrURL),
               let data = try? await store.api.downloadData(from: url),
               let doc = PDFDocument(data: data) {
                await store.pageCache.setData(data, forKey: pathOrURL)
                pdfDocument = doc
            }
        }
    }
}

#if canImport(AppKit)
struct PDFKitRepresentable: NSViewRepresentable {
    let document: PDFDocument
    let scale: Double
    let pageIndex: Int

    func makeNSView(context: Context) -> PDFView {
        let view = PDFView()
        view.autoScales = false
        view.displayMode = .singlePageContinuous
        return view
    }

    func updateNSView(_ nsView: PDFView, context: Context) {
        if nsView.document !== document {
            nsView.document = document
        }
        nsView.scaleFactor = scale
        if let targetPage = document.page(at: min(max(0, pageIndex), max(0, document.pageCount - 1))),
           nsView.currentPage !== targetPage {
            nsView.go(to: targetPage)
        }
    }
}
#elseif canImport(UIKit)
struct PDFKitRepresentable: UIViewRepresentable {
    let document: PDFDocument
    let scale: Double
    let pageIndex: Int

    func makeUIView(context: Context) -> PDFView {
        let view = PDFView()
        view.autoScales = false
        view.displayMode = .singlePageContinuous
        return view
    }

    func updateUIView(_ uiView: PDFView, context: Context) {
        if uiView.document !== document {
            uiView.document = document
        }
        uiView.scaleFactor = scale
        if let targetPage = document.page(at: min(max(0, pageIndex), max(0, document.pageCount - 1))),
           uiView.currentPage !== targetPage {
            uiView.go(to: targetPage)
        }
    }
}
#endif
