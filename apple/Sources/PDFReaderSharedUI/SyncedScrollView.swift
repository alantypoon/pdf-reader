import SwiftUI
import PDFReaderCore

/// Native scroll view wrapper (`UIScrollView` on iOS/iPadOS, `NSScrollView` on macOS)
/// providing continuous 60/120fps synchronized scrolling across all textbook panes
/// (`en-student`, `tc-student`, `en-teacher`, `tc-teacher`).
public struct SyncedScrollView<Content: View>: View {
    let viewKind: ViewPaneKind
    let syncCoordinator: TextbookScrollSyncCoordinator
    let layout: ScrollPageLayout
    let isScrollMode: Bool
    let currentPageIndex: Int
    let allowOneFingerScroll: Bool
    let onScrollOffsetChanged: ((Double, Double) -> Void)?
    let content: Content

    public init(
        viewKind: ViewPaneKind,
        syncCoordinator: TextbookScrollSyncCoordinator,
        layout: ScrollPageLayout,
        isScrollMode: Bool,
        currentPageIndex: Int,
        allowOneFingerScroll: Bool,
        onScrollOffsetChanged: ((Double, Double) -> Void)? = nil,
        @ViewBuilder content: () -> Content
    ) {
        self.viewKind = viewKind
        self.syncCoordinator = syncCoordinator
        self.layout = layout
        self.isScrollMode = isScrollMode
        self.currentPageIndex = currentPageIndex
        self.allowOneFingerScroll = allowOneFingerScroll
        self.onScrollOffsetChanged = onScrollOffsetChanged
        self.content = content()
    }

    public var body: some View {
        #if canImport(UIKit)
        UIKitSyncedScrollView(
            viewKind: viewKind,
            syncCoordinator: syncCoordinator,
            layout: layout,
            isScrollMode: isScrollMode,
            currentPageIndex: currentPageIndex,
            allowOneFingerScroll: allowOneFingerScroll,
            onScrollOffsetChanged: onScrollOffsetChanged,
            content: content
        )
        #elseif canImport(AppKit)
        AppKitSyncedScrollView(
            viewKind: viewKind,
            syncCoordinator: syncCoordinator,
            layout: layout,
            isScrollMode: isScrollMode,
            currentPageIndex: currentPageIndex,
            onScrollOffsetChanged: onScrollOffsetChanged,
            content: content
        )
        #endif
    }
}

#if canImport(UIKit)
import UIKit

private struct UIKitSyncedScrollView<Content: View>: UIViewRepresentable {
    let viewKind: ViewPaneKind
    let syncCoordinator: TextbookScrollSyncCoordinator
    let layout: ScrollPageLayout
    let isScrollMode: Bool
    let currentPageIndex: Int
    let allowOneFingerScroll: Bool
    let onScrollOffsetChanged: ((Double, Double) -> Void)?
    let content: Content

    func makeCoordinator() -> Coordinator {
        Coordinator(
            viewKind: viewKind,
            syncCoordinator: syncCoordinator,
            layout: layout,
            isScrollMode: isScrollMode,
            currentPageIndex: currentPageIndex,
            onScrollOffsetChanged: onScrollOffsetChanged
        )
    }

    func makeUIView(context: Context) -> UIScrollView {
        let scrollView = UIScrollView()
        scrollView.delegate = context.coordinator
        scrollView.bounces = true
        scrollView.alwaysBounceVertical = true
        scrollView.showsVerticalScrollIndicator = true
        scrollView.showsHorizontalScrollIndicator = true
        scrollView.backgroundColor = .clear
        scrollView.panGestureRecognizer.minimumNumberOfTouches = allowOneFingerScroll ? 1 : 2
        scrollView.delaysContentTouches = allowOneFingerScroll

        let hosting = UIHostingController(rootView: content)
        hosting.view.backgroundColor = .clear
        scrollView.addSubview(hosting.view)

        context.coordinator.scrollView = scrollView
        context.coordinator.hostingController = hosting
        context.coordinator.register()
        return scrollView
    }

    func updateUIView(_ scrollView: UIScrollView, context: Context) {
        let coord = context.coordinator
        let layoutChanged = coord.layout != layout
        let modeChanged = coord.isScrollMode != isScrollMode
        coord.layout = layout
        coord.isScrollMode = isScrollMode
        coord.currentPageIndex = currentPageIndex
        coord.onScrollOffsetChanged = onScrollOffsetChanged

        scrollView.panGestureRecognizer.minimumNumberOfTouches = allowOneFingerScroll ? 1 : 2
        scrollView.delaysContentTouches = allowOneFingerScroll

        if let hosting = coord.hostingController {
            hosting.rootView = content
            let w = max(scrollView.bounds.width, CGFloat(layout.contentWidth))
            let h = max(scrollView.bounds.height, CGFloat(layout.totalContentHeight))
            if hosting.view.frame.size != CGSize(width: w, height: h) {
                hosting.view.frame = CGRect(x: 0, y: 0, width: w, height: h)
            }
            if scrollView.contentSize != CGSize(width: w, height: h) {
                coord.isApplyingSync = true
                scrollView.contentSize = CGSize(width: w, height: h)
                coord.isApplyingSync = false
            }
        }

        // Re-align when layout/zoom/mode changes (or first valid bounds after mount)
        if viewKind.isTextbookPane && (layoutChanged || modeChanged || !coord.hasAppliedInitialSync), scrollView.bounds.height > 10 {
            coord.hasAppliedInitialSync = true
            coord.applySyncedState(syncCoordinator.lastState)
        }
    }

    static func dismantleUIView(_ uiView: UIScrollView, coordinator: Coordinator) {
        coordinator.unregister()
    }

    @MainActor
    final class Coordinator: NSObject, UIScrollViewDelegate {
        let viewKind: ViewPaneKind
        let syncCoordinator: TextbookScrollSyncCoordinator
        var layout: ScrollPageLayout
        var isScrollMode: Bool
        var currentPageIndex: Int
        var onScrollOffsetChanged: ((Double, Double) -> Void)?
        weak var scrollView: UIScrollView?
        var hostingController: UIHostingController<Content>?
        var isApplyingSync = false
        var hasAppliedInitialSync = false

        init(
            viewKind: ViewPaneKind,
            syncCoordinator: TextbookScrollSyncCoordinator,
            layout: ScrollPageLayout,
            isScrollMode: Bool,
            currentPageIndex: Int,
            onScrollOffsetChanged: ((Double, Double) -> Void)?
        ) {
            self.viewKind = viewKind
            self.syncCoordinator = syncCoordinator
            self.layout = layout
            self.isScrollMode = isScrollMode
            self.currentPageIndex = currentPageIndex
            self.onScrollOffsetChanged = onScrollOffsetChanged
        }

        func register() {
            syncCoordinator.register(pane: viewKind) { [weak self] state in
                self?.applySyncedState(state)
            }
        }

        func unregister() {
            syncCoordinator.unregister(pane: viewKind)
        }

        func applySyncedState(_ state: TextbookScrollState) {
            guard let sv = scrollView, sv.bounds.height > 0, sv.bounds.width > 0 else { return }
            let targetY = layout.offsetY(forPageIndex: state.pageIndex, fractionY: state.fractionY, viewportHeight: Double(sv.bounds.height))
            let targetX = layout.offsetX(forFractionX: state.fractionX, viewportWidth: Double(sv.bounds.width))
            let newOffset = CGPoint(x: targetX, y: targetY)
            guard hypot(sv.contentOffset.x - newOffset.x, sv.contentOffset.y - newOffset.y) > 0.5 else { return }
            isApplyingSync = true
            sv.setContentOffset(newOffset, animated: false)
            isApplyingSync = false
        }

        func scrollViewDidScroll(_ scrollView: UIScrollView) {
            guard !isApplyingSync, scrollView.bounds.height > 0 else { return }
            let ox = Double(scrollView.contentOffset.x)
            let oy = Double(scrollView.contentOffset.y)
            onScrollOffsetChanged?(oy, ox)

            guard viewKind.isTextbookPane else { return }
            let (pageIdx, fracY) = layout.pagePosition(forOffsetY: oy, viewportHeight: Double(scrollView.bounds.height))
            let fracX = layout.fractionX(forOffsetX: ox, viewportWidth: Double(scrollView.bounds.width))
            syncCoordinator.paneDidScroll(
                source: viewKind,
                pageIndex: isScrollMode ? pageIdx : currentPageIndex,
                fractionY: fracY,
                fractionX: fracX,
                isScrollMode: isScrollMode
            )
        }
    }
}
#elseif canImport(AppKit)
import AppKit

private final class FlippedHostingContainer<Content: View>: NSView {
    let hostingView: NSHostingView<Content>
    override var isFlipped: Bool { true }

    init(rootView: Content) {
        self.hostingView = NSHostingView(rootView: rootView)
        super.init(frame: .zero)
        addSubview(hostingView)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func layout() {
        super.layout()
        hostingView.frame = bounds
    }
}

private struct AppKitSyncedScrollView<Content: View>: NSViewRepresentable {
    let viewKind: ViewPaneKind
    let syncCoordinator: TextbookScrollSyncCoordinator
    let layout: ScrollPageLayout
    let isScrollMode: Bool
    let currentPageIndex: Int
    let onScrollOffsetChanged: ((Double, Double) -> Void)?
    let content: Content

    func makeCoordinator() -> Coordinator {
        Coordinator(
            viewKind: viewKind,
            syncCoordinator: syncCoordinator,
            layout: layout,
            isScrollMode: isScrollMode,
            currentPageIndex: currentPageIndex,
            onScrollOffsetChanged: onScrollOffsetChanged
        )
    }

    func makeNSView(context: Context) -> NSScrollView {
        let scrollView = NSScrollView()
        scrollView.hasVerticalScroller = true
        scrollView.hasHorizontalScroller = true
        scrollView.drawsBackground = false
        scrollView.contentView.postsBoundsChangedNotifications = true

        let docView = FlippedHostingContainer(rootView: content)
        scrollView.documentView = docView

        context.coordinator.scrollView = scrollView
        context.coordinator.docView = docView
        context.coordinator.startObserving()
        context.coordinator.register()
        return scrollView
    }

    func updateNSView(_ scrollView: NSScrollView, context: Context) {
        let coord = context.coordinator
        let layoutChanged = coord.layout != layout
        let modeChanged = coord.isScrollMode != isScrollMode
        coord.layout = layout
        coord.isScrollMode = isScrollMode
        coord.currentPageIndex = currentPageIndex
        coord.onScrollOffsetChanged = onScrollOffsetChanged

        if let docView = coord.docView {
            docView.hostingView.rootView = content
            let w = max(scrollView.contentSize.width, CGFloat(layout.contentWidth))
            let h = max(scrollView.contentSize.height, CGFloat(layout.totalContentHeight))
            if docView.frame.size != CGSize(width: w, height: h) {
                coord.isApplyingSync = true
                docView.frame = CGRect(x: 0, y: 0, width: w, height: h)
                coord.isApplyingSync = false
            }
        }

        if viewKind.isTextbookPane && (layoutChanged || modeChanged || !coord.hasAppliedInitialSync), scrollView.contentSize.height > 10 {
            coord.hasAppliedInitialSync = true
            coord.applySyncedState(syncCoordinator.lastState)
        }
    }

    static func dismantleNSView(_ nsView: NSScrollView, coordinator: Coordinator) {
        coordinator.stopObserving()
        coordinator.unregister()
    }

    @MainActor
    final class Coordinator: NSObject {
        let viewKind: ViewPaneKind
        let syncCoordinator: TextbookScrollSyncCoordinator
        var layout: ScrollPageLayout
        var isScrollMode: Bool
        var currentPageIndex: Int
        var onScrollOffsetChanged: ((Double, Double) -> Void)?
        weak var scrollView: NSScrollView?
        var docView: FlippedHostingContainer<Content>?
        var isApplyingSync = false
        var hasAppliedInitialSync = false
        private var observer: NSObjectProtocol?

        init(
            viewKind: ViewPaneKind,
            syncCoordinator: TextbookScrollSyncCoordinator,
            layout: ScrollPageLayout,
            isScrollMode: Bool,
            currentPageIndex: Int,
            onScrollOffsetChanged: ((Double, Double) -> Void)?
        ) {
            self.viewKind = viewKind
            self.syncCoordinator = syncCoordinator
            self.layout = layout
            self.isScrollMode = isScrollMode
            self.currentPageIndex = currentPageIndex
            self.onScrollOffsetChanged = onScrollOffsetChanged
        }

        func startObserving() {
            guard let clipView = scrollView?.contentView else { return }
            observer = NotificationCenter.default.addObserver(
                forName: NSView.boundsDidChangeNotification,
                object: clipView,
                queue: .main
            ) { [weak self] _ in
                Task { @MainActor [weak self] in
                    self?.handleBoundsDidChange()
                }
            }
        }

        func stopObserving() {
            if let observer {
                NotificationCenter.default.removeObserver(observer)
                self.observer = nil
            }
        }

        func register() {
            syncCoordinator.register(pane: viewKind) { [weak self] state in
                self?.applySyncedState(state)
            }
        }

        func unregister() {
            syncCoordinator.unregister(pane: viewKind)
        }

        func applySyncedState(_ state: TextbookScrollState) {
            guard let sv = scrollView, sv.contentSize.height > 0, sv.contentSize.width > 0 else { return }
            let targetY = layout.offsetY(forPageIndex: state.pageIndex, fractionY: state.fractionY, viewportHeight: Double(sv.contentSize.height))
            let targetX = layout.offsetX(forFractionX: state.fractionX, viewportWidth: Double(sv.contentSize.width))
            let cur = sv.contentView.bounds.origin
            guard hypot(Double(cur.x) - targetX, Double(cur.y) - targetY) > 0.5 else { return }
            isApplyingSync = true
            sv.contentView.scroll(to: NSPoint(x: targetX, y: targetY))
            sv.reflectScrolledClipView(sv.contentView)
            isApplyingSync = false
        }

        private func handleBoundsDidChange() {
            guard !isApplyingSync, let sv = scrollView, sv.contentSize.height > 0 else { return }
            let origin = sv.contentView.bounds.origin
            let ox = Double(origin.x)
            let oy = Double(origin.y)
            onScrollOffsetChanged?(oy, ox)

            guard viewKind.isTextbookPane else { return }
            let (pageIdx, fracY) = layout.pagePosition(forOffsetY: oy, viewportHeight: Double(sv.contentSize.height))
            let fracX = layout.fractionX(forOffsetX: ox, viewportWidth: Double(sv.contentSize.width))
            syncCoordinator.paneDidScroll(
                source: viewKind,
                pageIndex: isScrollMode ? pageIdx : currentPageIndex,
                fractionY: fracY,
                fractionX: fracX,
                isScrollMode: isScrollMode
            )
        }
    }
}
#endif
