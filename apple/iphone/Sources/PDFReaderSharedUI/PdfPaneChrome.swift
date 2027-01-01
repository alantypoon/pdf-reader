import SwiftUI
import PDFKit
import PDFReaderCore
import ImageIO
import CoreGraphics

public enum PdfPageMetrics {
    public static func pageHeight(for item: PageImageItem, width: CGFloat) -> CGFloat {
        if let w = item.w, let h = item.h, w > 0, h > 0 {
            return width * CGFloat(h / w)
        }
        return width * 1.414
    }
}

public enum PageImageDecoder {
    public static func cgImage(from data: Data, invertDark: Bool, maxPixelSize: Int? = nil) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: true] as CFDictionary) else {
            return nil
        }
        let image: CGImage?
        if let maxPixelSize, maxPixelSize > 0 {
            let options: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: maxPixelSize,
                kCGImageSourceShouldCacheImmediately: true
            ]
            image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
        } else {
            image = CGImageSourceCreateImageAtIndex(source, 0, [kCGImageSourceShouldCacheImmediately: true] as CFDictionary)
        }
        guard let image else { return nil }
        guard invertDark else { return image }
        return inverted(image) ?? image
    }

    private static func inverted(_ image: CGImage) -> CGImage? {
        let width = image.width
        let height = image.height
        guard width > 0, height > 0 else { return nil }
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return nil }
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        guard let data = ctx.data else { return nil }
        let ptr = data.bindMemory(to: UInt8.self, capacity: ctx.bytesPerRow * height)
        for y in 0..<height {
            let row = ptr.advanced(by: y * ctx.bytesPerRow)
            for x in 0..<width {
                let i = x * 4
                row[i] = 255 &- row[i]
                row[i + 1] = 255 &- row[i + 1]
                row[i + 2] = 255 &- row[i + 2]
            }
        }
        return ctx.makeImage()
    }
}

public struct PdfPaneChrome<Content: View>: View {
    @ObservedObject var store: ReaderStore
    let viewKind: ViewPaneKind
    let content: Content

    public init(store: ReaderStore, viewKind: ViewPaneKind, @ViewBuilder content: () -> Content) {
        self.store = store
        self.viewKind = viewKind
        self.content = content()
    }

    private var palette: AppPalette { AppPalette.forTheme(store.theme) }

    public var body: some View {
        VStack(spacing: 0) {
            PdfPaneHeader(store: store, viewKind: viewKind)
            content
        }
        .frame(minWidth: 0, maxWidth: .infinity, minHeight: 0, maxHeight: .infinity)
        .background(palette.surface)
        .clipShape(RoundedRectangle(cornerRadius: 10))
        .clipped()
        .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1))
    }
}

public struct PdfPaneHeader: View {
    @ObservedObject var store: ReaderStore
    let viewKind: ViewPaneKind

    public init(store: ReaderStore, viewKind: ViewPaneKind) {
        self.store = store
        self.viewKind = viewKind
    }

    private var palette: AppPalette { AppPalette.forTheme(store.theme) }

    public var body: some View {
        HStack {
            Text(viewKind.rawValue.uppercased())
                .font(.caption.bold())
                .foregroundStyle(palette.accent)
            if let ch = store.currentChapter, let sec = store.currentSection {
                Text("• \(ch.id.uppercased()) \(sec.displayName(lang: store.uiLang))")
                    .font(.caption)
                    .foregroundStyle(palette.textSecondary)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .layoutPriority(-1)
            }
            Spacer(minLength: 4)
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
        .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
        .background(palette.sidebarBg)
        .contextMenu {
            Button {
                store.showCopyDialog = true
            } label: {
                Label(store.t("copyToClipboard"), systemImage: "doc.on.doc")
            }
        }
    }
}

public struct PdfPaneEmptyState: View {
    @ObservedObject var store: ReaderStore

    public init(store: ReaderStore) {
        self.store = store
    }

    public var body: some View {
        Group {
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
                .frame(maxWidth: .infinity, minHeight: 420)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

public struct PdfThumbnailsGrid: View {
    @ObservedObject var store: ReaderStore
    let viewKind: ViewPaneKind

    public init(store: ReaderStore, viewKind: ViewPaneKind) {
        self.store = store
        self.viewKind = viewKind
    }

    private var palette: AppPalette { AppPalette.forTheme(store.theme) }

    @State private var pinchStartCols: Int?

    public var body: some View {
        let images = store.paneImages[viewKind] ?? []
        let cols = Array(repeating: GridItem(.flexible(), spacing: 12), count: max(1, store.thumbCols))
        GeometryReader { geo in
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
                                    ThumbnailPageImage(
                                        store: store,
                                        item: img,
                                        targetWidth: colWidth,
                                        targetHeight: PdfPageMetrics.pageHeight(for: img, width: colWidth)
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
            .simultaneousGesture(
                MagnificationGesture()
                    .onChanged { scale in
                        if pinchStartCols == nil {
                            pinchStartCols = store.thumbCols
                        }
                        let start = Double(pinchStartCols ?? store.thumbCols)
                        let next = Int((start / max(Double(scale), 0.05)).rounded())
                        store.thumbCols = min(8, max(1, next))
                    }
                    .onEnded { _ in
                        pinchStartCols = nil
                    }
            )
        }
    }
}

private struct ThumbnailPageImage: View {
    @ObservedObject var store: ReaderStore
    let item: PageImageItem
    let targetWidth: CGFloat
    let targetHeight: CGFloat
    @State private var loadedData: Data?

    var body: some View {
        ZStack {
            if let data = loadedData, let image = platformImage(from: data) {
                image
                    .resizable()
                    .scaledToFit()
                    .frame(width: targetWidth, height: targetHeight)
                    .colorInvertIfDark(store.theme == .dark)
            } else {
                ProgressView()
                    .frame(width: targetWidth, height: targetHeight)
                    .background(Color.white.opacity(0.5))
            }
        }
        .frame(width: targetWidth, height: targetHeight)
        .task(id: item.url) {
            if loadedData != nil { return }
            if let cached = await store.pageCache.getData(forKey: item.url) {
                loadedData = cached
                return
            }
            guard let url = await store.api.resolveURL(item.url) else { return }
            if let data = try? await store.api.downloadData(from: url) {
                await store.pageCache.setData(data, forKey: item.url)
                loadedData = data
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

public struct RemotePDFKitView: View {
    @ObservedObject var store: ReaderStore
    let pathOrURL: String
    let pageIndex: Int
    @State private var pdfDocument: PDFDocument?

    public init(store: ReaderStore, pathOrURL: String, pageIndex: Int) {
        self.store = store
        self.pathOrURL = pathOrURL
        self.pageIndex = pageIndex
    }

    public var body: some View {
        Group {
            if let doc = pdfDocument {
                PDFKitRepresentable(store: store, document: doc, scale: store.currentZoom, pageIndex: pageIndex)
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

#if canImport(AppKit)
struct PDFKitRepresentable: NSViewRepresentable {
    @ObservedObject var store: ReaderStore
    let document: PDFDocument
    let scale: Double
    let pageIndex: Int

    func makeCoordinator() -> PDFKitZoomCoordinator {
        PDFKitZoomCoordinator(store: store)
    }

    func makeNSView(context: Context) -> PDFView {
        let view = PDFView()
        view.autoScales = false
        view.displayMode = .singlePageContinuous
        view.minScaleFactor = 0.1
        view.maxScaleFactor = 5.0
        context.coordinator.attach(view)
        return view
    }

    func updateNSView(_ nsView: PDFView, context: Context) {
        context.coordinator.store = store
        if nsView.document !== document {
            nsView.document = document
        }
        if abs(nsView.scaleFactor - scale) > 0.001 {
            nsView.scaleFactor = scale
        }
        if let targetPage = document.page(at: min(max(0, pageIndex), max(0, document.pageCount - 1))),
           nsView.currentPage !== targetPage {
            nsView.go(to: targetPage)
        }
    }
}
#elseif canImport(UIKit)
struct PDFKitRepresentable: UIViewRepresentable {
    @ObservedObject var store: ReaderStore
    let document: PDFDocument
    let scale: Double
    let pageIndex: Int

    func makeCoordinator() -> PDFKitZoomCoordinator {
        PDFKitZoomCoordinator(store: store)
    }

    func makeUIView(context: Context) -> PDFView {
        let view = PDFView()
        view.autoScales = false
        view.displayMode = .singlePageContinuous
        view.minScaleFactor = 0.1
        view.maxScaleFactor = 5.0
        context.coordinator.attach(view)
        return view
    }

    func updateUIView(_ uiView: PDFView, context: Context) {
        context.coordinator.store = store
        if uiView.document !== document {
            uiView.document = document
        }
        if abs(uiView.scaleFactor - scale) > 0.001 {
            uiView.scaleFactor = scale
        }
        if let targetPage = document.page(at: min(max(0, pageIndex), max(0, document.pageCount - 1))),
           uiView.currentPage !== targetPage {
            uiView.go(to: targetPage)
        }
    }
}
#endif

final class PDFKitZoomCoordinator {
    var store: ReaderStore
    private var observer: NSObjectProtocol?

    init(store: ReaderStore) {
        self.store = store
    }

    func attach(_ view: PDFView) {
        observer = NotificationCenter.default.addObserver(
            forName: .PDFViewScaleChanged,
            object: view,
            queue: .main
        ) { [weak self, weak view] _ in
            guard let self, let view else { return }
            let next = min(5.0, max(0.1, Double(view.scaleFactor)))
            if abs(self.store.currentZoom - next) > 0.001 {
                self.store.applyPinchZoom(next)
            }
        }
    }

    deinit {
        if let observer {
            NotificationCenter.default.removeObserver(observer)
        }
    }
}
