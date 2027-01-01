import SwiftUI
import UIKit
import PDFReaderCore
import PDFReaderSharedUI

struct IPadNativePageScrollRepresentable: UIViewRepresentable, Equatable {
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

    func makeUIView(context: Context) -> IPadNativePageHostView {
        let view = IPadNativePageHostView()
        view.store = store
        view.viewKind = viewKind
        view.registerSync()
        return view
    }

    func updateUIView(_ uiView: IPadNativePageHostView, context: Context) {
        uiView.store = store
        uiView.viewKind = viewKind
        uiView.registerSync()
        uiView.apply(
            layout: layout,
            images: images,
            pageWidth: pageWidth,
            isScrollMode: isScrollMode,
            pageIndexOffset: pageIndexOffset,
            blankPages: blankPages,
            blankPageCount: blankPageCount
        )
    }

    static func dismantleUIView(_ uiView: IPadNativePageHostView, coordinator: ()) {
        uiView.unregisterSync()
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: IPadNativePageHostView, context: Context) -> CGSize? {
        CGSize(width: proposal.width ?? 0, height: proposal.height ?? 0)
    }
}

final class IPadNativePageHostView: UIView, UIScrollViewDelegate, UIGestureRecognizerDelegate {
    var store: ReaderStore?
    var viewKind: ViewPaneKind = .enStudent

    private let scrollView = IPadPreviewScrollView()
    private let documentView = UIView()
    private var tiles: [Int: IPadPageTileView] = [:]
    private var recycled: [IPadPageTileView] = []
    private var layout = ScrollPageLayout(pageHeights: [], contentWidth: 0)
    private var images: [PageImageItem] = []
    private var pageWidth: CGFloat = 0
    private var isScrollMode = true
    private var pageIndexOffset = 0
    private var blankPages = false
    private var blankPageCount = 0
    private var isApplyingSync = false
    private var hasAppliedInitialSync = false
    private var lastAppliedTool: AnnotationTool?
    private var lastTheme: AppThemeMode?
    private var lastRemarksCount = -1
    private let imageCache = NSCache<NSString, UIImage>()
    private var loadTasks: [Int: Task<Void, Never>] = [:]
    private var prefetchTasks: [Int: Task<Void, Never>] = [:]
    private var lastNeededTiles = Set<Int>()
    private var lastTileViewport = CGSize.zero
    private var lastDecodePixelSize = 0
    private let pinchRecognizer = UIPinchGestureRecognizer()
    private var pinchAnchor: PinchAnchor?
    private var pinchStartZoom: Double = 1
    private var pinchActive = false
    private var pinchBaseDocSize: CGSize = .zero
    private var pinchContentPoint: CGPoint = .zero
    private var pinchLastZoom: Double = 1

    private struct PinchAnchor {
        var viewport: CGPoint
        var pageIndex: Int
        var fractionX: CGFloat
        var fractionY: CGFloat
        var content: CGPoint
        var pageWidth: CGFloat
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        imageCache.countLimit = 36
        imageCache.totalCostLimit = 96 * 1024 * 1024
        isMultipleTouchEnabled = true
        isOpaque = false
        backgroundColor = .clear
        clipsToBounds = true
        scrollView.clipsToBounds = true
        setContentHuggingPriority(.defaultLow, for: .horizontal)
        setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        scrollView.delegate = self
        documentView.backgroundColor = .clear
        documentView.isMultipleTouchEnabled = true
        documentView.isOpaque = false
        scrollView.addSubview(documentView)
        addSubview(scrollView)
        pinchRecognizer.addTarget(self, action: #selector(handlePinch(_:)))
        pinchRecognizer.delegate = self
        pinchRecognizer.cancelsTouchesInView = false
        scrollView.addGestureRecognizer(pinchRecognizer)
        scrollView.pinchGestureRecognizer?.isEnabled = false
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func didMoveToSuperview() {
        super.didMoveToSuperview()
        superview?.clipsToBounds = true
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if pinchActive {
            return
        }
        let sizeChanged = scrollView.frame.size != bounds.size
        scrollView.frame = bounds
        refreshDocumentSize()
        recycleAndPlaceTiles(force: sizeChanged)
        if pinchAnchor != nil {
            restorePinchAnchor()
        } else if viewKind.isTextbookPane, !hasAppliedInitialSync, scrollView.bounds.height > 10, let store {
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
        let layoutChanged = self.layout != layout
        let imagesChanged = self.images != images || self.blankPageCount != blankPageCount || self.blankPages != blankPages
        let modeChanged = self.isScrollMode != isScrollMode
        self.layout = layout
        self.images = images
        self.pageWidth = pageWidth
        self.isScrollMode = isScrollMode
        self.pageIndexOffset = pageIndexOffset
        self.blankPages = blankPages
        self.blankPageCount = blankPageCount

        let decodePixelSize = currentDecodePixelSize()
        let decodeSizeChanged = decodePixelSize != lastDecodePixelSize
        lastDecodePixelSize = decodePixelSize

        applyToolGestures()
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
        } else if viewKind.isTextbookPane, (layoutChanged || modeChanged || !hasAppliedInitialSync), scrollView.bounds.height > 10, let store {
            hasAppliedInitialSync = true
            applySyncedState(store.scrollSync.lastState)
        }
    }

    private func applyToolGestures() {
        guard let store else { return }
        let tool = store.activeTool
        let drawing = tool == .pen || tool == .highlight || tool == .eraser || tool == .move || tool == .text
        scrollView.panGestureRecognizer.minimumNumberOfTouches = drawing ? 2 : 1
        scrollView.panGestureRecognizer.maximumNumberOfTouches = 5
        scrollView.panGestureRecognizer.cancelsTouchesInView = true
        scrollView.canCancelContentTouches = true
        scrollView.delaysContentTouches = false
        scrollView.isScrollEnabled = true
        scrollView.decelerationRate = .normal
        if drawing {
            scrollView.panGestureRecognizer.allowedTouchTypes = [
                NSNumber(value: UITouch.TouchType.direct.rawValue)
            ]
        } else {
            scrollView.panGestureRecognizer.allowedTouchTypes = [
                NSNumber(value: UITouch.TouchType.direct.rawValue),
                NSNumber(value: UITouch.TouchType.pencil.rawValue),
                NSNumber(value: UITouch.TouchType.indirectPointer.rawValue)
            ]
        }
        lastAppliedTool = tool
        lastTheme = store.theme
    }

    private var pageCount: Int {
        blankPages ? blankPageCount : images.count
    }

    private func refreshDocumentSize() {
        let w = max(scrollView.bounds.width, CGFloat(layout.contentWidth))
        let h = max(scrollView.bounds.height, CGFloat(layout.totalContentHeight))
        documentView.frame = CGRect(x: 0, y: 0, width: w, height: h)
        if scrollView.contentSize != CGSize(width: w, height: h) {
            isApplyingSync = true
            scrollView.contentSize = CGSize(width: w, height: h)
            isApplyingSync = false
        }
    }

    private func pageFrame(_ index: Int) -> CGRect {
        let heights = layout.pageHeights
        guard index >= 0, index < heights.count else { return .zero }
        let y = CGFloat(layout.topY(forPage: index))
        let h = CGFloat(heights[index])
        let x = max(CGFloat(layout.padding), (documentView.bounds.width - pageWidth) / 2)
        return CGRect(x: x, y: y, width: pageWidth, height: h)
    }

    private func recycleAndPlaceTiles(force: Bool = false) {
        guard pageCount > 0, scrollView.bounds.height > 1 else { return }
        let overscan = Double(scrollView.bounds.height) * 1.25
        guard let visibleRange = layout.visiblePageIndexes(
            offsetY: Double(scrollView.contentOffset.y),
            viewportHeight: Double(scrollView.bounds.height),
            overscan: overscan
        ) else { return }
        var needed = Set<Int>()
        for i in visibleRange where i < pageCount {
            needed.insert(i)
        }
        if !force, needed == lastNeededTiles, scrollView.bounds.size == lastTileViewport, !tiles.isEmpty {
            prefetchNeighbors(around: needed)
            return
        }
        lastNeededTiles = needed
        lastTileViewport = scrollView.bounds.size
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

    private func dequeueTile() -> IPadPageTileView {
        if let tile = recycled.popLast() { return tile }
        return IPadPageTileView()
    }

    private func configure(tile: IPadPageTileView, index: Int) {
        guard let store else { return }
        let pageId = String(pageIndexOffset + index + 1)
        tile.canvas.apply(store: store, pageId: pageId, remarks: store.remarks, langId: viewKind.annotationLangId, role: viewKind.annotationRole)
        tile.setHandTapEnabled(store.activeTool == .hand)
        tile.onHandTap = { [weak self, weak tile] in
            guard let self, let tile else { return }
            self.handleQR(tile: tile, index: index)
        }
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
            await self?.loadImage(item: item, pageId: pageId, index: index, tile: tile)
        }
    }

    private func cacheKey(_ url: String) -> String {
        "\(url)|\(store?.theme.rawValue ?? "light")|\(currentDecodePixelSize())"
    }

    private func currentDecodePixelSize() -> Int {
        let scale = window?.screen.scale ?? UIScreen.main.scale
        let pageHeight = CGFloat(layout.pageHeights.max() ?? Double(pageWidth * 1.414))
        let pixels = Int(ceil(max(pageWidth, pageHeight, 1) * scale))
        return max(640, ((pixels + 127) / 128) * 128)
    }

    private func pageImageCost(_ image: UIImage) -> Int {
        let pixels = Int(image.size.width * image.scale) * Int(image.size.height * image.scale)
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
            await self?.loadImage(item: item, pageId: String((self?.pageIndexOffset ?? 0) + index + 1), index: index, tile: nil, prefetchOnly: true)
            await MainActor.run {
                guard let self else { return }
                self.prefetchTasks[index] = nil
                if let tile = self.tiles[index] {
                    self.configure(tile: tile, index: index)
                }
            }
        }
    }

    private func loadImage(item: PageImageItem, pageId: String, index: Int, tile: IPadPageTileView?, prefetchOnly: Bool = false) async {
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
        let image = UIImage(cgImage: cg)
        imageCache.setObject(image, forKey: cacheKey(item.url) as NSString, cost: pageImageCost(image))
        guard !prefetchOnly else { return }
        await MainActor.run {
            guard self.tiles[index] === tile || self.tiles[index] != nil else { return }
            self.tiles[index]?.showImage(image, url: item.url)
            self.tiles[index]?.pageData = data
        }
    }

    private func refreshTileAnnotations() {
        guard let store else { return }
        lastRemarksCount = store.remarks.count
        applyToolGestures()
        for (index, tile) in tiles {
            let pageId = String(pageIndexOffset + index + 1)
            tile.canvas.apply(store: store, pageId: pageId, remarks: store.remarks, langId: viewKind.annotationLangId, role: viewKind.annotationRole)
            tile.setHandTapEnabled(store.activeTool == .hand)
            if lastTheme != store.theme {
                tile.loadedURL = nil
                configure(tile: tile, index: index)
            }
        }
        lastTheme = store.theme
    }

    private func handleQR(tile: IPadPageTileView, index: Int) {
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

    @objc private func handlePinch(_ gesture: UIPinchGestureRecognizer) {
        guard let store else { return }
        switch gesture.state {
        case .began:
            pinchActive = true
            pinchStartZoom = store.currentZoom
            pinchLastZoom = pinchStartZoom
            pinchBaseDocSize = documentView.bounds.size
            pinchContentPoint = gesture.location(in: documentView)
            pinchAnchor = makePinchAnchor(from: gesture)
            scrollView.panGestureRecognizer.isEnabled = false
            store.beginLivePageScroll()
            for tile in tiles.values {
                tile.canvas.cancelActiveAnnotation()
            }
        case .changed:
            let next = min(5.0, max(0.1, pinchStartZoom * Double(gesture.scale)))
            pinchLastZoom = next
            let visualScale = CGFloat(next / max(0.05, pinchStartZoom))
            documentView.transform = CGAffineTransform(scaleX: visualScale, y: visualScale)
            documentView.frame.origin = .zero
            let scaledW = max(scrollView.bounds.width, pinchBaseDocSize.width * visualScale)
            let scaledH = max(scrollView.bounds.height, pinchBaseDocSize.height * visualScale)
            isApplyingSync = true
            scrollView.contentSize = CGSize(width: scaledW, height: scaledH)
            let viewportPoint = gesture.location(in: self)
            let maxX = max(0, scaledW - scrollView.bounds.width)
            let maxY = max(0, scaledH - scrollView.bounds.height)
            let offsetX = min(maxX, max(0, pinchContentPoint.x * visualScale - viewportPoint.x))
            let offsetY = min(maxY, max(0, pinchContentPoint.y * visualScale - viewportPoint.y))
            scrollView.setContentOffset(CGPoint(x: offsetX, y: offsetY), animated: false)
            isApplyingSync = false
        case .ended, .cancelled, .failed:
            let finalZoom = min(5.0, max(0.1, pinchLastZoom))
            pinchActive = false
            documentView.transform = .identity
            documentView.frame.origin = .zero
            pinchAnchor = makePinchAnchor(
                viewport: gesture.location(in: self),
                content: pinchContentPoint
            )
            scrollView.panGestureRecognizer.isEnabled = true
            applyToolGestures()
            if abs(finalZoom - store.currentZoom) > 0.0005 {
                store.applyPinchZoom(finalZoom)
            } else {
                refreshDocumentSize()
                restorePinchAnchor()
                pinchAnchor = nil
            }
            store.endLivePageScroll()
            publishVisibleScroll()
        default:
            break
        }
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
        true
    }

    override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        guard gestureRecognizer === pinchRecognizer else { return true }
        return bounds.insetBy(dx: -8, dy: -8).contains(gestureRecognizer.location(in: self))
    }

    private func makePinchAnchor(from gesture: UIPinchGestureRecognizer) -> PinchAnchor {
        makePinchAnchor(
            viewport: gesture.location(in: scrollView),
            content: gesture.location(in: documentView)
        )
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
        guard let anchor = pinchAnchor, scrollView.bounds.width > 0, scrollView.bounds.height > 0 else { return }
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
        let maxX = max(0, scrollView.contentSize.width - scrollView.bounds.width)
        let maxY = max(0, scrollView.contentSize.height - scrollView.bounds.height)
        let offset = CGPoint(
            x: min(maxX, max(0, content.x - anchor.viewport.x)),
            y: min(maxY, max(0, content.y - anchor.viewport.y))
        )
        isApplyingSync = true
        scrollView.setContentOffset(offset, animated: false)
        isApplyingSync = false
        recycleAndPlaceTiles(force: true)
        publishVisibleScroll()
    }

    private func publishVisibleScroll() {
        guard scrollView.bounds.height > 0, let store else { return }
        let ox = Double(scrollView.contentOffset.x)
        let oy = Double(scrollView.contentOffset.y)
        store.scrollTop = oy
        store.scrollLeft = ox
        guard viewKind.isTextbookPane else { return }
        let (pageIdx, fracY) = layout.pagePosition(forOffsetY: oy, viewportHeight: Double(scrollView.bounds.height))
        let fracX = layout.fractionX(forOffsetX: ox, viewportWidth: Double(scrollView.bounds.width))
        store.scrollSync.paneDidScroll(
            source: viewKind,
            pageIndex: isScrollMode ? pageIdx : store.selectedPageIndex,
            fractionY: fracY,
            fractionX: fracX,
            isScrollMode: isScrollMode,
            offsetY: oy,
            offsetX: ox,
            contentHeight: Double(layout.totalContentHeight),
            viewportHeight: Double(scrollView.bounds.height),
            viewportWidth: Double(scrollView.bounds.width)
        )
    }

    func applySyncedState(_ state: TextbookScrollState) {
        guard !pinchActive, pinchAnchor == nil else { return }
        guard scrollView.bounds.height > 0, scrollView.bounds.width > 0 else { return }
        let target = state.targetOffset(
            layout: layout,
            viewportHeight: Double(scrollView.bounds.height),
            viewportWidth: Double(scrollView.bounds.width)
        )
        let newOffset = CGPoint(x: target.x, y: target.y)
        guard hypot(scrollView.contentOffset.x - newOffset.x, scrollView.contentOffset.y - newOffset.y) > 0.5 else { return }
        isApplyingSync = true
        scrollView.setContentOffset(newOffset, animated: false)
        recycleAndPlaceTiles()
        DispatchQueue.main.async { [weak self] in
            self?.isApplyingSync = false
        }
    }

    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
        store?.beginLivePageScroll()
        if store?.activeTool != .hand {
            for tile in tiles.values {
                tile.canvas.cancelActiveAnnotation()
            }
        }
    }

    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
        if !decelerate {
            store?.endLivePageScroll()
        }
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
        store?.endLivePageScroll()
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        recycleAndPlaceTiles()
        guard !isApplyingSync, scrollView.bounds.height > 0, let store else { return }
        let ox = Double(scrollView.contentOffset.x)
        let oy = Double(scrollView.contentOffset.y)
        store.scrollTop = oy
        store.scrollLeft = ox
        guard viewKind.isTextbookPane else { return }
        let (pageIdx, fracY) = layout.pagePosition(forOffsetY: oy, viewportHeight: Double(scrollView.bounds.height))
        let fracX = layout.fractionX(forOffsetX: ox, viewportWidth: Double(scrollView.bounds.width))
        store.scrollSync.paneDidScroll(
            source: viewKind,
            pageIndex: isScrollMode ? pageIdx : store.selectedPageIndex,
            fractionY: fracY,
            fractionX: fracX,
            isScrollMode: isScrollMode,
            offsetY: oy,
            offsetX: ox,
            contentHeight: Double(layout.totalContentHeight),
            viewportHeight: Double(scrollView.bounds.height),
            viewportWidth: Double(scrollView.bounds.width)
        )
    }
}

final class IPadPageTileView: UIView {
    let imageView = UIImageView()
    let canvas = IPadPencilCanvasView()
    let placeholder = UILabel()
    var loadedURL: String?
    var pageData: Data?
    var onHandTap: (() -> Void)?
    private let handTap = UITapGestureRecognizer()

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .white
        isOpaque = true
        clipsToBounds = true
        imageView.contentMode = .scaleToFill
        imageView.clipsToBounds = true
        imageView.isOpaque = true
        imageView.layer.drawsAsynchronously = false
        imageView.layer.minificationFilter = .trilinear
        placeholder.textAlignment = .center
        placeholder.textColor = .secondaryLabel
        placeholder.font = .preferredFont(forTextStyle: .subheadline)
        addSubview(imageView)
        addSubview(placeholder)
        addSubview(canvas)
        handTap.addTarget(self, action: #selector(handleHandTap))
        handTap.cancelsTouchesInView = false
        addGestureRecognizer(handTap)
    }

    func setHandTapEnabled(_ enabled: Bool) {
        handTap.isEnabled = enabled
    }

    @objc private func handleHandTap() {
        onHandTap?()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func layoutSubviews() {
        super.layoutSubviews()
        imageView.frame = bounds
        placeholder.frame = bounds
        canvas.frame = bounds
    }

    func showPlaceholder(pageId: String) {
        loadedURL = nil
        pageData = nil
        imageView.image = nil
        placeholder.isHidden = false
        placeholder.text = "Page \(pageId)"
        backgroundColor = .white
        isOpaque = true
    }

    func showBlank() {
        loadedURL = "blank"
        pageData = nil
        imageView.image = nil
        placeholder.isHidden = true
        backgroundColor = .white
    }

    func showImage(_ image: UIImage, url: String) {
        loadedURL = url
        imageView.image = image
        placeholder.isHidden = true
        backgroundColor = .white
        isOpaque = true
    }
}

/// Native UIKit scroll engine. Finger tracking, bounce, and deceleration stay
/// inside UIScrollView, which is the same low-level component Preview uses.
final class IPadPreviewScrollView: UIScrollView {
    override init(frame: CGRect) {
        super.init(frame: frame)
        isMultipleTouchEnabled = true
        delaysContentTouches = false
        canCancelContentTouches = true
        decelerationRate = .normal
        bounces = true
        alwaysBounceVertical = true
        alwaysBounceHorizontal = false
        isDirectionalLockEnabled = false
        showsVerticalScrollIndicator = true
        showsHorizontalScrollIndicator = true
        backgroundColor = .clear
        contentInsetAdjustmentBehavior = .never
        scrollsToTop = true
        indicatorStyle = .default
        if #available(iOS 17.4, *) {
            allowsKeyboardScrolling = true
        }
        panGestureRecognizer.cancelsTouchesInView = true
        panGestureRecognizer.delaysTouchesBegan = false
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func touchesShouldCancel(in view: UIView) -> Bool {
        true
    }
}
