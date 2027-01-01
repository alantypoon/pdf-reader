import Foundation

/// Deterministic page geometry inside a textbook scroll container (both Paginated and Scroll modes).
public struct ScrollPageLayout: Equatable, Sendable {
    public let pageHeights: [Double]
    public let padding: Double
    public let spacing: Double
    public let contentWidth: Double

    public init(pageHeights: [Double], padding: Double = 12, spacing: Double = 16, contentWidth: Double) {
        self.pageHeights = pageHeights
        self.padding = padding
        self.spacing = spacing
        self.contentWidth = contentWidth
    }

    public var totalContentHeight: Double {
        let sumH = pageHeights.reduce(0, +)
        let gaps = max(0, pageHeights.count - 1)
        return padding * 2 + sumH + Double(gaps) * spacing
    }

    /// Top Y coordinate of page `index` (0-based).
    public func topY(forPage index: Int) -> Double {
        guard !pageHeights.isEmpty else { return 0 }
        let clamped = min(max(0, index), pageHeights.count - 1)
        var y = padding
        for i in 0..<clamped {
            y += pageHeights[i] + spacing
        }
        return y
    }

    /// Page indexes whose frames intersect the viewport plus overscan.
    public func visiblePageIndexes(offsetY: Double, viewportHeight: Double, overscan: Double) -> ClosedRange<Int>? {
        guard !pageHeights.isEmpty else { return nil }
        let top = offsetY - overscan
        let bottom = offsetY + max(viewportHeight, 1) + overscan
        var first: Int?
        var last: Int?
        var y = padding
        for i in 0..<pageHeights.count {
            let pageBottom = y + pageHeights[i]
            if pageBottom >= top && y <= bottom {
                if first == nil { first = i }
                last = i
            } else if first != nil && y > bottom {
                break
            }
            y = pageBottom + (i < pageHeights.count - 1 ? spacing : padding)
        }
        guard let first, let last else { return firstVisibleFallback(offsetY: offsetY) }
        return first...last
    }

    private func firstVisibleFallback(offsetY: Double) -> ClosedRange<Int>? {
        guard !pageHeights.isEmpty else { return nil }
        let (index, _) = pagePosition(forOffsetY: offsetY, viewportHeight: 1)
        return index...index
    }

    /// Converts a scroll `offsetY` into `(pageIndex, fractionY)` where `fractionY` is in `0...1`.
    /// In single-page mode (`pageHeights.count == 1`), `fractionY` is the normalized fraction across scrollable height.
    public func pagePosition(forOffsetY offsetY: Double, viewportHeight: Double) -> (pageIndex: Int, fractionY: Double) {
        guard !pageHeights.isEmpty else { return (0, 0) }
        if pageHeights.count == 1 {
            let maxY = max(0, totalContentHeight - viewportHeight)
            let frac = maxY > 0.5 ? min(1, max(0, offsetY / maxY)) : 0
            return (0, frac)
        }
        let y = max(0, offsetY)
        var cursor = padding
        for i in 0..<pageHeights.count {
            let step = pageHeights[i] + (i < pageHeights.count - 1 ? spacing : padding)
            let nextCursor = cursor + step
            if y < nextCursor || i == pageHeights.count - 1 {
                let rel = max(0, y - cursor)
                let frac = step > 0 ? min(1, max(0, rel / step)) : 0
                return (i, frac)
            }
            cursor = nextCursor
        }
        return (pageHeights.count - 1, 0)
    }

    /// Converts `(pageIndex, fractionY)` back into a clamped scroll `offsetY` for this pane's dimensions.
    public func offsetY(forPageIndex pageIndex: Int, fractionY: Double, viewportHeight: Double) -> Double {
        guard !pageHeights.isEmpty else { return 0 }
        let maxY = max(0, totalContentHeight - viewportHeight)
        if pageHeights.count == 1 {
            return min(maxY, max(0, fractionY * maxY))
        }
        let clampedIdx = min(max(0, pageIndex), pageHeights.count - 1)
        let top = topY(forPage: clampedIdx)
        let step = pageHeights[clampedIdx] + (clampedIdx < pageHeights.count - 1 ? spacing : padding)
        let rawY = top + min(1, max(0, fractionY)) * step
        return min(maxY, max(0, rawY))
    }

    public func fractionX(forOffsetX offsetX: Double, viewportWidth: Double) -> Double {
        let maxX = max(0, contentWidth - viewportWidth)
        return maxX > 0.5 ? min(1, max(0, offsetX / maxX)) : 0
    }

    public func offsetX(forFractionX fractionX: Double, viewportWidth: Double) -> Double {
        let maxX = max(0, contentWidth - viewportWidth)
        return min(maxX, max(0, fractionX * maxX))
    }
}

public struct TextbookScrollState: Equatable, Sendable {
    public var pageIndex: Int
    public var fractionY: Double
    public var fractionX: Double
    public var offsetY: Double
    public var offsetX: Double
    public var contentHeight: Double
    public var viewportHeight: Double
    public var viewportWidth: Double

    public init(
        pageIndex: Int = 0,
        fractionY: Double = 0,
        fractionX: Double = 0,
        offsetY: Double = 0,
        offsetX: Double = 0,
        contentHeight: Double = 0,
        viewportHeight: Double = 0,
        viewportWidth: Double = 0
    ) {
        self.pageIndex = pageIndex
        self.fractionY = fractionY
        self.fractionX = fractionX
        self.offsetY = offsetY
        self.offsetX = offsetX
        self.contentHeight = contentHeight
        self.viewportHeight = viewportHeight
        self.viewportWidth = viewportWidth
    }

    /// Use the source pixel offset when both panes share the same geometry;
    /// otherwise keep the same page and intra-page fraction.
    public func targetOffset(
        layout: ScrollPageLayout,
        viewportHeight: Double,
        viewportWidth: Double
    ) -> (x: Double, y: Double) {
        let sameGeometry = contentHeight > 0
            && abs(contentHeight - layout.totalContentHeight) < 2
            && abs(self.viewportHeight - viewportHeight) < 2
            && abs(self.viewportWidth - viewportWidth) < 2
        if sameGeometry {
            let maxY = max(0, layout.totalContentHeight - viewportHeight)
            let maxX = max(0, layout.contentWidth - viewportWidth)
            return (min(maxX, max(0, offsetX)), min(maxY, max(0, offsetY)))
        }
        return (
            layout.offsetX(forFractionX: fractionX, viewportWidth: viewportWidth),
            layout.offsetY(forPageIndex: pageIndex, fractionY: fractionY, viewportHeight: viewportHeight)
        )
    }
}

/// Coordinates synchronized scrolling across all open textbook panes
/// (`en-student`, `tc-student`, `en-teacher`, `tc-teacher`), keeping them locked
/// to the same page and the same intra-page scroll position.
@MainActor
public final class TextbookScrollSyncCoordinator {
    public typealias ApplyScrollHandler = @MainActor (TextbookScrollState) -> Void

    private var handlers: [ViewPaneKind: ApplyScrollHandler] = [:]
    private var isBroadcasting: Bool = false
    public private(set) var lastState = TextbookScrollState()
    public var onVisiblePageIndexChanged: ((Int) -> Void)?
    public var onScrollStateChanged: ((TextbookScrollState) -> Void)?

    public init() {}

    public func register(pane: ViewPaneKind, apply: @escaping ApplyScrollHandler) {
        guard pane.isTextbookPane else { return }
        let isNew = handlers[pane] == nil
        handlers[pane] = apply
        // Immediately align a newly opened textbook pane to the current synced position
        guard isNew else { return }
        let current = lastState
        if current.pageIndex > 0 || current.fractionY > 0.001 || current.fractionX > 0.001 || current.offsetY > 0.5 || current.offsetX > 0.5 {
            isBroadcasting = true
            apply(current)
            isBroadcasting = false
        }
    }

    public func unregister(pane: ViewPaneKind) {
        handlers.removeValue(forKey: pane)
    }

    /// Called by a textbook pane when the user scrolls it.
    public func paneDidScroll(
        source: ViewPaneKind,
        pageIndex: Int,
        fractionY: Double,
        fractionX: Double,
        isScrollMode: Bool,
        offsetY: Double = 0,
        offsetX: Double = 0,
        contentHeight: Double = 0,
        viewportHeight: Double = 0,
        viewportWidth: Double = 0
    ) {
        guard source.isTextbookPane, !isBroadcasting else { return }
        let newState = TextbookScrollState(
            pageIndex: max(0, pageIndex),
            fractionY: min(1, max(0, fractionY)),
            fractionX: min(1, max(0, fractionX)),
            offsetY: offsetY,
            offsetX: offsetX,
            contentHeight: contentHeight,
            viewportHeight: viewportHeight,
            viewportWidth: viewportWidth
        )
        let prevPage = lastState.pageIndex
        lastState = newState

        isBroadcasting = true
        for (pane, apply) in handlers where pane != source {
            apply(newState)
        }
        isBroadcasting = false

        if isScrollMode && newState.pageIndex != prevPage {
            onVisiblePageIndexChanged?(newState.pageIndex)
        }
        onScrollStateChanged?(newState)
    }

    /// Programmatically scrolls ALL open textbook panes to a target page (and optional intra-page offset).
    public func scrollAllTo(pageIndex: Int, fractionY: Double = 0, fractionX: Double = 0) {
        let target = TextbookScrollState(
            pageIndex: max(0, pageIndex),
            fractionY: min(1, max(0, fractionY)),
            fractionX: min(1, max(0, fractionX))
        )
        lastState = target
        guard !handlers.isEmpty else { return }
        isBroadcasting = true
        for (_, apply) in handlers {
            apply(target)
        }
        isBroadcasting = false
    }

    public func resetPosition() {
        scrollAllTo(pageIndex: 0, fractionY: 0, fractionX: 0)
    }
}
