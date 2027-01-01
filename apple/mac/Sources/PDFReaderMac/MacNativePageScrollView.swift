import SwiftUI
import AppKit
import PDFReaderCore
import PDFReaderSharedUI

struct MacNativePageScrollRepresentable: NSViewRepresentable, Equatable {
    let store: ReaderStore
    let viewKind: ViewPaneKind
    let layout: ScrollPageLayout
    let images: [PageImageItem]
    let pageWidth: CGFloat
    let isScrollMode: Bool
    let pageIndexOffset: Int
    let blankPages: Bool
    let blankPageCount: Int
    let activeTool: AnnotationTool
    let theme: AppThemeMode
    let remarks: [AnnotationRemark]

    init(
        store: ReaderStore,
        viewKind: ViewPaneKind,
        layout: ScrollPageLayout,
        images: [PageImageItem],
        pageWidth: CGFloat,
        isScrollMode: Bool,
        pageIndexOffset: Int,
        blankPages: Bool,
        blankPageCount: Int
    ) {
        self.store = store
        self.viewKind = viewKind
        self.layout = layout
        self.images = images
        self.pageWidth = pageWidth
        self.isScrollMode = isScrollMode
        self.pageIndexOffset = pageIndexOffset
        self.blankPages = blankPages
        self.blankPageCount = blankPageCount
        self.activeTool = store.activeTool
        self.theme = store.theme
        self.remarks = store.remarks
    }

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.viewKind == rhs.viewKind
            && lhs.layout == rhs.layout
            && lhs.images == rhs.images
            && lhs.pageWidth == rhs.pageWidth
            && lhs.isScrollMode == rhs.isScrollMode
            && lhs.pageIndexOffset == rhs.pageIndexOffset
            && lhs.blankPages == rhs.blankPages
            && lhs.blankPageCount == rhs.blankPageCount
            && lhs.activeTool == rhs.activeTool
            && lhs.theme == rhs.theme
            && lhs.remarks == rhs.remarks
    }

    func makeNSView(context: Context) -> MacNativePageHostView {
        let view = MacNativePageHostView()
        view.store = store
        view.viewKind = viewKind
        view.registerSync()
        return view
    }

    func updateNSView(_ nsView: MacNativePageHostView, context: Context) {
        nsView.store = store
        nsView.viewKind = viewKind
        nsView.registerSync()
        nsView.apply(
            layout: layout,
            images: images,
            pageWidth: pageWidth,
            isScrollMode: isScrollMode,
            pageIndexOffset: pageIndexOffset,
            blankPages: blankPages,
            blankPageCount: blankPageCount
        )
    }

    static func dismantleNSView(_ nsView: MacNativePageHostView, coordinator: ()) {
        nsView.unregisterSync()
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: MacNativePageHostView, context: Context) -> CGSize? {
        CGSize(width: proposal.width ?? 0, height: proposal.height ?? 0)
    }
}

final class MacFlippedView: NSView {
    override var isFlipped: Bool { true }
}

final class MacNativePageHostView: NSView {
    var store: ReaderStore?
    var viewKind: ViewPaneKind = .enStudent

    private let scrollView = MacPreviewScrollView()
    private let documentView = MacFlippedView()
    private var tiles: [Int: MacPageTileView] = [:]
    private var recycled: [MacPageTileView] = []
    private var pageLayout = ScrollPageLayout(pageHeights: [], contentWidth: 0)
    private var images: [PageImageItem] = []
    private var pageWidth: CGFloat = 0
    private var isScrollMode = true
    private var pageIndexOffset = 0
    private var blankPages = false
    private var blankPageCount = 0
    private var isApplyingSync = false
    private var hasAppliedInitialSync = false
    private var lastTheme: AppThemeMode?
    private let imageCache = NSCache<NSString, NSImage>()
    private var loadTasks: [Int: Task<Void, Never>] = [:]
    private var prefetchTasks: [Int: Task<Void, Never>] = [:]
    private var lastNeededTiles = Set<Int>()
    private var lastTileViewport = CGSize.zero
    private var lastDecodePixelSize = 0
    private var boundsObserver: NSObjectProtocol?
    private var liveScrollStartObserver: NSObjectProtocol?
    private var liveScrollEndObserver: NSObjectProtocol?
    private var magnifyMonitor: Any?
    private var pinchAnchor: PinchAnchor?
    private var pinchActive = false

    private struct PinchAnchor {
        var viewport: CGPoint
        var pageIndex: Int
        var fractionX: CGFloat
        var fractionY: CGFloat
        var content: CGPoint
        var pageWidth: CGFloat
    }

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        imageCache.countLimit = 36
        imageCache.totalCostLimit = 96 * 1024 * 1024
        wantsLayer = true
        clipsToBounds = true
        scrollView.wantsLayer = true
        scrollView.contentView.postsBoundsChangedNotifications = true
        documentView.wantsLayer = true
        documentView.layerContentsRedrawPolicy = .onSetNeedsDisplay
        scrollView.documentView = documentView
        scrollView.allowsMagnification = false
        scrollView.onMagnify = { [weak self] event in
            self?.handleMagnify(event)
        }
        addSubview(scrollView)
        magnifyMonitor = NSEvent.addLocalMonitorForEvents(matching: .magnify) { [weak self] event in
            guard let self, let window = self.window, event.window === window else { return event }
            let point = self.convert(event.locationInWindow, from: nil)
            guard self.bounds.contains(point), !self.isHidden else { return event }
            self.handleMagnify(event)
            return nil
        }
        // queue: nil runs on the posting thread so tile updates stay locked to
        // the native NSScrollView tracking loop instead of the next runloop.
        boundsObserver = NotificationCenter.default.addObserver(
            forName: NSView.boundsDidChangeNotification,
            object: scrollView.contentView,
            queue: nil
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.handleBoundsDidChange()
            }
        }
        liveScrollStartObserver = NotificationCenter.default.addObserver(
            forName: NSScrollView.willStartLiveScrollNotification,
            object: scrollView,
            queue: nil
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.store?.beginLivePageScroll()
            }
        }
        liveScrollEndObserver = NotificationCenter.default.addObserver(
            forName: NSScrollView.didEndLiveScrollNotification,
            object: scrollView,
            queue: nil
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.store?.endLivePageScroll()
            }
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    deinit {
        if let boundsObserver {
            NotificationCenter.default.removeObserver(boundsObserver)
        }
        if let liveScrollStartObserver {
            NotificationCenter.default.removeObserver(liveScrollStartObserver)
        }
        if let liveScrollEndObserver {
            NotificationCenter.default.removeObserver(liveScrollEndObserver)
        }
        if let magnifyMonitor {
            NSEvent.removeMonitor(magnifyMonitor)
        }
    }

    override func layout() {
        super.layout()
        let sizeChanged = scrollView.frame.size != bounds.size
        scrollView.frame = bounds
        refreshDocumentSize()
        recycleAndPlaceTiles(force: sizeChanged)
        if pinchActive || pinchAnchor != nil {
            restorePinchAnchor()
        } else if viewKind.isTextbookPane, !hasAppliedInitialSync, scrollView.contentSize.height > 10, let store {
            hasAppliedInitialSync = true
            applySyncedState(store.scrollSync.lastState)
        }
    }

    func registerSync() {
        guard viewKind.isTextbookPane, let store else { return }
        store.scrollSync.register(pane: viewKind) { [weak self] state in
            self?.applySyncedState(state)
        }
    }

    func unregisterSync() {
        store?.scrollSync.unregister(pane: viewKind)
        store?.endLivePageScroll()
        loadTasks.values.forEach { $0.cancel() }
        loadTasks.removeAll()
        prefetchTasks.values.forEach { $0.cancel() }
        prefetchTasks.removeAll()
    }

    func apply(
        layout: ScrollPageLayout,
        images: [PageImageItem],
        pageWidth: CGFloat,
        isScrollMode: Bool,
        pageIndexOffset: Int,
        blankPages: Bool,
        blankPageCount: Int
    ) {
        let layoutChanged = self.pageLayout != layout
        let imagesChanged = self.images != images || self.blankPageCount != blankPageCount || self.blankPages != blankPages
        let modeChanged = self.isScrollMode != isScrollMode
        self.pageLayout = layout
        self.images = images
        self.pageWidth = pageWidth
        self.isScrollMode = isScrollMode
        self.pageIndexOffset = pageIndexOffset
        self.blankPages = blankPages
        self.blankPageCount = blankPageCount

        let decodePixelSize = currentDecodePixelSize()
        let decodeSizeChanged = decodePixelSize != lastDecodePixelSize
        lastDecodePixelSize = decodePixelSize

        refreshDocumentSize()
        if imagesChanged || layoutChanged || decodeSizeChanged {
            recycleAllTiles()
        }
        recycleAndPlaceTiles(force: imagesChanged || layoutChanged || decodeSizeChanged || modeChanged)
        refreshTileAnnotations()

        if pinchActive || pinchAnchor != nil {
            restorePinchAnchor()
            if !pinchActive {
                pinchAnchor = nil
            }
        } else if viewKind.isTextbookPane, (layoutChanged || modeChanged || !hasAppliedInitialSync), scrollView.contentSize.height > 10, let store {
            hasAppliedInitialSync = true
            applySyncedState(store.scrollSync.lastState)
        }
    }

    private var pageCount: Int { blankPages ? blankPageCount : images.count }

    private func refreshDocumentSize() {
        let w = max(scrollView.contentSize.width, CGFloat(pageLayout.contentWidth))
        let h = max(scrollView.contentSize.height, CGFloat(pageLayout.totalContentHeight))
        if documentView.frame.size != CGSize(width: w, height: h) {
            isApplyingSync = true
            documentView.frame = CGRect(x: 0, y: 0, width: w, height: h)
            isApplyingSync = false
        }
    }

    private func pageFrame(_ index: Int) -> CGRect {
        let heights = pageLayout.pageHeights
        guard index >= 0, index < heights.count else { return .zero }
        let y = CGFloat(pageLayout.topY(forPage: index))
        let h = CGFloat(heights[index])
        let x = max(CGFloat(pageLayout.padding), (documentView.bounds.width - pageWidth) / 2)
        return CGRect(x: x, y: y, width: pageWidth, height: h)
    }

    private func recycleAndPlaceTiles(force: Bool = false) {
        guard pageCount > 0, scrollView.contentSize.height > 1 else { return }
        let overscan = Double(scrollView.contentSize.height) * 1.25
        guard let visibleRange = pageLayout.visiblePageIndexes(
            offsetY: Double(scrollView.contentView.bounds.origin.y),
            viewportHeight: Double(scrollView.contentSize.height),
            overscan: overscan
        ) else { return }
        var needed = Set<Int>()
        for i in visibleRange where i < pageCount {
            needed.insert(i)
        }
        if !force, needed == lastNeededTiles, scrollView.contentSize == lastTileViewport, !tiles.isEmpty {
            prefetchNeighbors(around: needed)
            return
        }
        lastNeededTiles = needed
        lastTileViewport = scrollView.contentSize
        for (index, tile) in tiles where !needed.contains(index) {
            tile.removeFromSuperview()
            recycled.append(tile)
            tiles.removeValue(forKey: index)
            loadTasks[index]?.cancel()
            loadTasks[index] = nil
        }
        for index in needed.sorted() {
            let tile = tiles[index] ?? dequeueTile()
            tiles[index] = tile
            let frame = pageFrame(index)
            if tile.frame != frame {
                tile.frame = frame
            }
            if tile.superview !== documentView {
                documentView.addSubview(tile)
            }
            configure(tile: tile, index: index)
        }
        prefetchNeighbors(around: needed)
    }

    private func recycleAllTiles() {
        for (_, tile) in tiles {
            tile.removeFromSuperview()
            recycled.append(tile)
        }
        tiles.removeAll()
        lastNeededTiles.removeAll()
        loadTasks.values.forEach { $0.cancel() }
        loadTasks.removeAll()
        prefetchTasks.values.forEach { $0.cancel() }
        prefetchTasks.removeAll()
    }

    private func dequeueTile() -> MacPageTileView {
        recycled.popLast() ?? MacPageTileView()
    }

    private func configure(tile: MacPageTileView, index: Int) {
        guard let store else { return }
        let pageId = String(pageIndexOffset + index + 1)
        tile.canvas.apply(store: store, pageId: pageId, remarks: store.remarks, langId: viewKind.annotationLangId, role: viewKind.annotationRole)
        tile.onHandTap = { [weak self, weak tile] in
            guard let self, let tile else { return }
            self.handleQR(tile: tile)
        }
        tile.canvas.onHandTap = tile.onHandTap
        if blankPages {
            tile.showBlank()
            return
        }
        guard index < images.count else { return }
        let item = images[index]
        if tile.loadedURL == item.url, tile.imageView.image != nil, lastTheme == store.theme {
            return
        }
        if let cached = imageCache.object(forKey: cacheKey(item.url) as NSString) {
            tile.showImage(cached, url: item.url)
            if tile.pageData == nil {
                Task { [weak tile] in
                    tile?.pageData = await store.pageCache.getData(forKey: item.url)
                }
            }
            return
        }
        tile.showPlaceholder(pageId: pageId)
        if prefetchTasks[index] != nil {
            return
        }
        loadTasks[index]?.cancel()
        loadTasks[index] = Task { [weak self, weak tile] in
            await self?.loadImage(item: item, index: index, tile: tile)
        }
    }

    private func cacheKey(_ url: String) -> String {
        "\(url)|\(store?.theme.rawValue ?? "light")|\(currentDecodePixelSize())"
    }

    private func currentDecodePixelSize() -> Int {
        let scale = window?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2
        let pageHeight = CGFloat(pageLayout.pageHeights.max() ?? Double(pageWidth * 1.414))
        let pixels = Int(ceil(max(pageWidth, pageHeight, 1) * scale))
        return max(640, ((pixels + 127) / 128) * 128)
    }

    private func pageImageCost(_ image: NSImage) -> Int {
        let pixels = Int(image.size.width) * Int(image.size.height)
        return max(1, pixels * 4)
    }

    private func prefetchNeighbors(around needed: Set<Int>) {
        guard !blankPages, let minIndex = needed.min(), let maxIndex = needed.max() else { return }
        let start = max(0, minIndex - 2)
        let end = min(images.count - 1, maxIndex + 2)
        guard start <= end else { return }
        for index in start...end where tiles[index] == nil {
            prefetch(index: index)
        }
    }

    private func prefetch(index: Int) {
        guard index >= 0, index < images.count else { return }
        let item = images[index]
        if imageCache.object(forKey: cacheKey(item.url) as NSString) != nil { return }
        if prefetchTasks[index] != nil || loadTasks[index] != nil { return }
        prefetchTasks[index] = Task { [weak self] in
            await self?.loadImage(item: item, index: index, tile: nil, prefetchOnly: true)
            await MainActor.run {
                guard let self else { return }
                self.prefetchTasks[index] = nil
                if let tile = self.tiles[index] {
                    self.configure(tile: tile, index: index)
                }
            }
        }
    }

    private func loadImage(item: PageImageItem, index: Int, tile: MacPageTileView?, prefetchOnly: Bool = false) async {
        guard let store else { return }
        let invert = store.theme == .dark
        let maxPixelSize = currentDecodePixelSize()
        let data: Data?
        if let cached = await store.pageCache.getData(forKey: item.url) {
            data = cached
        } else if let url = await store.api.resolveURL(item.url),
                  let downloaded = try? await store.api.downloadData(from: url) {
            await store.pageCache.setData(downloaded, forKey: item.url)
            data = downloaded
            await store.recomputeCacheStatuses()
        } else {
            data = nil
        }
        guard !Task.isCancelled, let data else { return }
        let cg = await Task.detached(priority: prefetchOnly ? .utility : .userInitiated) {
            PageImageDecoder.cgImage(from: data, invertDark: invert, maxPixelSize: maxPixelSize)
        }.value
        guard !Task.isCancelled, let cg else { return }
        let image = NSImage(cgImage: cg, size: NSSize(width: cg.width, height: cg.height))
        imageCache.setObject(image, forKey: cacheKey(item.url) as NSString, cost: pageImageCost(image))
        guard !prefetchOnly else { return }
        await MainActor.run {
            self.tiles[index]?.showImage(image, url: item.url)
            self.tiles[index]?.pageData = data
        }
    }

    private func refreshTileAnnotations() {
        guard let store else { return }
        for (index, tile) in tiles {
            let pageId = String(pageIndexOffset + index + 1)
            tile.canvas.apply(store: store, pageId: pageId, remarks: store.remarks, langId: viewKind.annotationLangId, role: viewKind.annotationRole)
            if lastTheme != store.theme {
                tile.loadedURL = nil
                configure(tile: tile, index: index)
            }
        }
        lastTheme = store.theme
    }

    private func handleQR(tile: MacPageTileView) {
        guard let store, store.activeTool == .hand, let data = tile.pageData else { return }
        Task {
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
    }

    override func magnify(with event: NSEvent) {
        handleMagnify(event)
    }

    private func handleMagnify(_ event: NSEvent) {
        guard let store else { return }
        let content = documentView.convert(event.locationInWindow, from: nil)
        let visible = scrollView.documentVisibleRect
        let viewport = CGPoint(x: content.x - visible.origin.x, y: content.y - visible.origin.y)
        switch event.phase {
        case .began:
            pinchActive = true
            pinchAnchor = makePinchAnchor(viewport: viewport, content: content)
            store.beginLivePageScroll()
        case .changed:
            pinchAnchor = makePinchAnchor(viewport: viewport, content: content)
            applyMagnification(event.magnification, store: store)
        case .ended, .cancelled:
            pinchActive = false
            restorePinchAnchor()
            pinchAnchor = nil
            store.endLivePageScroll()
            publishVisibleScroll()
        default:
            if event.magnification != 0 {
                if !pinchActive {
                    pinchActive = true
                    store.beginLivePageScroll()
                }
                pinchAnchor = makePinchAnchor(viewport: viewport, content: content)
                applyMagnification(event.magnification, store: store)
            }
        }
    }

    private func applyMagnification(_ magnification: CGFloat, store: ReaderStore) {
        let next = min(5.0, max(0.1, store.currentZoom * Double(1 + magnification)))
        if abs(next - store.currentZoom) > 0.0005 {
            store.applyPinchZoom(next)
        }
    }

    private func makePinchAnchor(viewport: CGPoint, content: CGPoint) -> PinchAnchor {
        var bestIndex = 0
        var bestDistance = CGFloat.greatestFiniteMagnitude
        var found = false
        for index in 0..<pageCount {
            let frame = pageFrame(index)
            if frame.contains(content) {
                let fractionX = frame.width > 0 ? (content.x - frame.minX) / frame.width : 0.5
                let fractionY = frame.height > 0 ? (content.y - frame.minY) / frame.height : 0.5
                return PinchAnchor(
                    viewport: viewport,
                    pageIndex: index,
                    fractionX: fractionX,
                    fractionY: fractionY,
                    content: content,
                    pageWidth: max(pageWidth, 1)
                )
            }
            let distance = abs(content.y - frame.midY)
            if distance < bestDistance {
                bestDistance = distance
                bestIndex = index
                found = true
            }
        }
        if found {
            let frame = pageFrame(bestIndex)
            let fractionX = frame.width > 0 ? min(1, max(0, (content.x - frame.minX) / frame.width)) : 0.5
            let fractionY = frame.height > 0 ? min(1, max(0, (content.y - frame.minY) / frame.height)) : 0.5
            return PinchAnchor(
                viewport: viewport,
                pageIndex: bestIndex,
                fractionX: fractionX,
                fractionY: fractionY,
                content: content,
                pageWidth: max(pageWidth, 1)
            )
        }
        return PinchAnchor(
            viewport: viewport,
            pageIndex: 0,
            fractionX: 0.5,
            fractionY: 0.5,
            content: content,
            pageWidth: max(pageWidth, 1)
        )
    }

    private func restorePinchAnchor() {
        guard let anchor = pinchAnchor, scrollView.contentSize.width > 0, scrollView.contentSize.height > 0 else { return }
        let frame = pageFrame(anchor.pageIndex)
        let content: CGPoint
        if frame.width > 1, frame.height > 1 {
            content = CGPoint(
                x: frame.minX + anchor.fractionX * frame.width,
                y: frame.minY + anchor.fractionY * frame.height
            )
        } else if anchor.pageWidth > 1 {
            let scale = pageWidth / anchor.pageWidth
            content = CGPoint(x: anchor.content.x * scale, y: anchor.content.y * scale)
        } else {
            return
        }
        let maxX = max(0, documentView.frame.width - scrollView.contentSize.width)
        let maxY = max(0, documentView.frame.height - scrollView.contentSize.height)
        let origin = NSPoint(
            x: min(maxX, max(0, content.x - anchor.viewport.x)),
            y: min(maxY, max(0, content.y - anchor.viewport.y))
        )
        isApplyingSync = true
        scrollView.contentView.scroll(to: origin)
        scrollView.reflectScrolledClipView(scrollView.contentView)
        isApplyingSync = false
        recycleAndPlaceTiles(force: true)
        publishVisibleScroll()
    }

    private func publishVisibleScroll() {
        guard scrollView.contentSize.height > 0, let store else { return }
        let origin = scrollView.contentView.bounds.origin
        let ox = Double(origin.x)
        let oy = Double(origin.y)
        store.scrollTop = oy
        store.scrollLeft = ox
        guard viewKind.isTextbookPane else { return }
        let (pageIdx, fracY) = pageLayout.pagePosition(forOffsetY: oy, viewportHeight: Double(scrollView.contentSize.height))
        let fracX = pageLayout.fractionX(forOffsetX: ox, viewportWidth: Double(scrollView.contentSize.width))
        store.scrollSync.paneDidScroll(
            source: viewKind,
            pageIndex: isScrollMode ? pageIdx : store.selectedPageIndex,
            fractionY: fracY,
            fractionX: fracX,
            isScrollMode: isScrollMode,
            offsetY: oy,
            offsetX: ox,
            contentHeight: Double(pageLayout.totalContentHeight),
            viewportHeight: Double(scrollView.contentSize.height),
            viewportWidth: Double(scrollView.contentSize.width)
        )
    }

    func applySyncedState(_ state: TextbookScrollState) {
        guard !pinchActive, pinchAnchor == nil else { return }
        guard scrollView.contentSize.height > 0, scrollView.contentSize.width > 0 else { return }
        let target = state.targetOffset(
            layout: pageLayout,
            viewportHeight: Double(scrollView.contentSize.height),
            viewportWidth: Double(scrollView.contentSize.width)
        )
        let cur = scrollView.contentView.bounds.origin
        guard hypot(Double(cur.x) - target.x, Double(cur.y) - target.y) > 0.5 else { return }
        isApplyingSync = true
        scrollView.contentView.scroll(to: NSPoint(x: target.x, y: target.y))
        scrollView.reflectScrolledClipView(scrollView.contentView)
        recycleAndPlaceTiles()
        DispatchQueue.main.async { [weak self] in
            self?.isApplyingSync = false
        }
    }

    private func handleBoundsDidChange() {
        recycleAndPlaceTiles()
        guard !isApplyingSync, scrollView.contentSize.height > 0, let store else { return }
        let origin = scrollView.contentView.bounds.origin
        let ox = Double(origin.x)
        let oy = Double(origin.y)
        store.scrollTop = oy
        store.scrollLeft = ox
        guard viewKind.isTextbookPane else { return }
        let (pageIdx, fracY) = pageLayout.pagePosition(forOffsetY: oy, viewportHeight: Double(scrollView.contentSize.height))
        let fracX = pageLayout.fractionX(forOffsetX: ox, viewportWidth: Double(scrollView.contentSize.width))
        store.scrollSync.paneDidScroll(
            source: viewKind,
            pageIndex: isScrollMode ? pageIdx : store.selectedPageIndex,
            fractionY: fracY,
            fractionX: fracX,
            isScrollMode: isScrollMode,
            offsetY: oy,
            offsetX: ox,
            contentHeight: Double(pageLayout.totalContentHeight),
            viewportHeight: Double(scrollView.contentSize.height),
            viewportWidth: Double(scrollView.contentSize.width)
        )
    }
}

final class MacPageTileView: NSView {
    let imageView = NSImageView()
    let canvas = MacAnnotationView()
    let placeholder = NSTextField(labelWithString: "")
    var loadedURL: String?
    var pageData: Data?
    var onHandTap: (() -> Void)?

    override var isFlipped: Bool { true }

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        wantsLayer = true
        layer?.backgroundColor = NSColor.white.cgColor
        layer?.drawsAsynchronously = false
        imageView.imageScaling = .scaleAxesIndependently
        imageView.wantsLayer = true
        imageView.layer?.drawsAsynchronously = false
        imageView.layer?.minificationFilter = .trilinear
        placeholder.alignment = .center
        placeholder.textColor = .secondaryLabelColor
        addSubview(imageView)
        addSubview(placeholder)
        addSubview(canvas)
        let click = NSClickGestureRecognizer(target: self, action: #selector(handleClick))
        addGestureRecognizer(click)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func layout() {
        super.layout()
        imageView.frame = bounds
        placeholder.frame = bounds
        canvas.frame = bounds
    }

    @objc private func handleClick() {
        guard canvas.store?.activeTool == .hand else { return }
        onHandTap?()
    }

    func showPlaceholder(pageId: String) {
        loadedURL = nil
        pageData = nil
        imageView.image = nil
        placeholder.isHidden = false
        placeholder.stringValue = "Page \(pageId)"
    }

    func showBlank() {
        loadedURL = "blank"
        pageData = nil
        imageView.image = nil
        placeholder.isHidden = true
    }

    func showImage(_ image: NSImage, url: String) {
        loadedURL = url
        imageView.image = image
        placeholder.isHidden = true
    }
}

/// Native AppKit scroll engine. Trackpad tracking, elasticity, and momentum stay
/// inside NSScrollView, which is the same low-level component Preview uses.
final class MacPreviewScrollView: NSScrollView {
    var onMagnify: ((NSEvent) -> Void)?

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        hasVerticalScroller = true
        hasHorizontalScroller = true
        drawsBackground = false
        autohidesScrollers = true
        borderType = .noBorder
        scrollerStyle = .overlay
        verticalScrollElasticity = .allowed
        horizontalScrollElasticity = .automatic
        usesPredominantAxisScrolling = false
        automaticallyAdjustsContentInsets = false
        allowsMagnification = false
        wantsLayer = true
        contentView.wantsLayer = true
    }

    override func magnify(with event: NSEvent) {
        if let onMagnify {
            onMagnify(event)
        } else {
            super.magnify(with: event)
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }
}
