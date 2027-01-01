import AppKit
import PDFReaderCore

/// Native AppKit annotation surface. Mouse tracking stays in AppKit so strokes
/// are not dropped by SwiftUI gesture arbitration.
final class MacAnnotationView: NSView {
    var pageId: String = "1"
    var annotationLangId: String = "en"
    var annotationRole: String = "student"
    var store: ReaderStore?
    var onHandTap: (() -> Void)?

    private var remarks: [AnnotationRemark] = []
    private var livePoints: [CGPoint] = []
    private var dragStartRemark: (id: String, x: Double, y: Double)?

    override var isFlipped: Bool { true }
    override var isOpaque: Bool { false }

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        wantsLayer = true
        layer?.backgroundColor = NSColor.clear.cgColor
        layer?.drawsAsynchronously = false
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    func apply(store: ReaderStore, pageId: String, remarks: [AnnotationRemark], langId: String, role: String) {
        self.store = store
        self.pageId = pageId
        self.annotationLangId = langId
        self.annotationRole = role
        let pageRemarks = remarks.filter { remark in
            let matchesPage = (remark.pageId ?? store.selectedPageId) == pageId
            let matchesLang = (remark.langId == nil || remark.langId?.isEmpty == true || remark.langId == langId)
            let matchesRole = (remark.role == nil || remark.role?.isEmpty == true || remark.role == role)
            return matchesPage && matchesLang && matchesRole
        }
        if pageRemarks != self.remarks {
            self.remarks = pageRemarks
            needsDisplay = true
        }
    }

    override func hitTest(_ point: NSPoint) -> NSView? {
        guard let store else { return nil }
        if store.activeTool == .hand { return nil }
        return super.hitTest(point)
    }

    override func draw(_ dirtyRect: NSRect) {
        for remark in remarks {
            if remark.tool == "pen" || remark.tool == "highlight" {
                stroke(remark)
            } else if remark.tool == "text", let text = remark.text {
                drawText(remark, text: text)
            }
        }
        if livePoints.count >= 1, let store, store.activeTool == .pen || store.activeTool == .highlight {
            strokeLive()
        }
    }

    private func stroke(_ remark: AnnotationRemark) {
        guard let pts = remark.points, !pts.isEmpty else { return }
        let color = nsColor(remark.color ?? PopularColors.defaultHex)
        let highlight = remark.tool == "highlight"
        let width = CGFloat(remark.lineWidth ?? 3) * (highlight ? 4 : 1)
        let drawColor = highlight ? color.withAlphaComponent(0.35) : color
        if pts.count == 1 {
            let p = point(pts[0])
            drawColor.setFill()
            NSBezierPath(ovalIn: CGRect(x: p.x - width / 2, y: p.y - width / 2, width: width, height: width)).fill()
            return
        }
        let path = NSBezierPath()
        path.lineCapStyle = .round
        path.lineJoinStyle = .round
        path.lineWidth = width
        path.move(to: point(pts[0]))
        for pt in pts.dropFirst() { path.line(to: point(pt)) }
        drawColor.setStroke()
        path.stroke()
    }

    private func strokeLive() {
        guard let store else { return }
        let highlight = store.activeTool == .highlight
        let color = nsColor(store.activeColorHex)
        let width = CGFloat(store.lineWidth) * (highlight ? 4 : 1)
        let drawColor = highlight ? color.withAlphaComponent(0.35) : color
        if livePoints.count == 1 {
            drawColor.setFill()
            let p = livePoints[0]
            NSBezierPath(ovalIn: CGRect(x: p.x - width / 2, y: p.y - width / 2, width: width, height: width)).fill()
            return
        }
        let path = NSBezierPath()
        path.lineCapStyle = .round
        path.lineJoinStyle = .round
        path.lineWidth = width
        path.move(to: livePoints[0])
        for pt in livePoints.dropFirst() { path.line(to: pt) }
        drawColor.setStroke()
        path.stroke()
    }

    private func drawText(_ remark: AnnotationRemark, text: String) {
        let color = nsColor(remark.color ?? PopularColors.defaultHex)
        let origin = CGPoint(x: unit(remark.x ?? 0.1) * bounds.width, y: unit(remark.y ?? 0.1) * bounds.height)
        let attrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: remark.fontSize ?? 15, weight: .medium),
            .foregroundColor: color
        ]
        (text as NSString).draw(at: origin, withAttributes: attrs)
    }

    override func mouseDown(with event: NSEvent) {
        guard let store else { return }
        let loc = convert(event.locationInWindow, from: nil)
        switch store.activeTool {
        case .pen, .highlight:
            livePoints = [loc]
            needsDisplay = true
        case .eraser:
            eraseNear(normalized(loc))
        case .move:
            beginMove(at: loc)
        case .text, .hand:
            break
        }
    }

    override func mouseDragged(with event: NSEvent) {
        guard let store else { return }
        let loc = convert(event.locationInWindow, from: nil)
        switch store.activeTool {
        case .pen, .highlight:
            livePoints.append(loc)
            needsDisplay = true
        case .eraser:
            eraseNear(normalized(loc))
        case .move:
            continueMove(to: loc)
        case .text, .hand:
            break
        }
    }

    override func mouseUp(with event: NSEvent) {
        guard let store else { return }
        let loc = convert(event.locationInWindow, from: nil)
        defer {
            livePoints = []
            dragStartRemark = nil
            needsDisplay = true
        }
        switch store.activeTool {
        case .pen, .highlight:
            livePoints.append(loc)
            commitStroke()
        case .text:
            addText(at: loc)
        case .hand:
            onHandTap?()
        case .eraser, .move:
            break
        }
    }

    private func commitStroke() {
        guard let store, !livePoints.isEmpty, bounds.width > 0, bounds.height > 0 else { return }
        var normalizedPoints: [NormalizedPoint] = []
        var last: CGPoint?
        for pt in livePoints {
            if let last, hypot(pt.x - last.x, pt.y - last.y) < 0.4 { continue }
            normalizedPoints.append(normalized(pt))
            last = pt
        }
        if normalizedPoints.isEmpty, let first = livePoints.first {
            normalizedPoints = [normalized(first)]
        }
        let remark = AnnotationRemark(
            createdAt: AnnotationClock.stamp(),
            tool: store.activeTool.rawValue,
            color: store.activeColorHex,
            lineWidth: store.lineWidth,
            points: normalizedPoints,
            langId: annotationLangId,
            role: annotationRole,
            pageId: pageId,
            sectionId: store.currentSection?.fileKey ?? "1",
            bookId: store.selectedBookId,
            subjectId: store.subjectId
        )
        remarks.append(remark)
        store.addRemarkLocally(remark)
        Task { await store.addRemark(remark) }
    }

    private func eraseNear(_ point: NormalizedPoint) {
        guard let store else { return }
        let matches = remarks.filter { remark in
            if let pts = remark.points {
                return pts.contains { hypot($0.unitX - point.x, $0.unitY - point.y) < 0.03 }
            }
            if let x = remark.x, let y = remark.y {
                return hypot(unit(x) - point.x, unit(y) - point.y) < 0.06
            }
            return false
        }
        for match in matches {
            remarks.removeAll { $0.id == match.id }
            store.removeRemarkLocally(match)
            let fallbackPage = pageId
            let fallbackLang = annotationLangId
            let fallbackRole = annotationRole
            Task {
                await store.deleteRemark(
                    match,
                    fallbackPageId: fallbackPage,
                    fallbackLangId: fallbackLang,
                    fallbackRole: fallbackRole
                )
            }
        }
        if !matches.isEmpty { needsDisplay = true }
    }

    private func beginMove(at loc: CGPoint) {
        let start = normalized(loc)
        if let hit = remarks.first(where: {
            $0.tool == "text" && hypot(unit($0.x ?? 0) - start.x, unit($0.y ?? 0) - start.y) < 0.08
        }) {
            dragStartRemark = (hit.id, hit.x ?? 0, hit.y ?? 0)
        }
    }

    private func continueMove(to loc: CGPoint) {
        guard let store, let dragging = dragStartRemark else { return }
        let point = normalized(loc)
        if let idx = remarks.firstIndex(where: { $0.id == dragging.id }) {
            remarks[idx].x = point.x
            remarks[idx].y = point.y
            needsDisplay = true
        }
        Task {
            await store.updateTextRemark(
                id: dragging.id,
                text: store.remarks.first(where: { $0.id == dragging.id })?.text ?? "",
                x: point.x,
                y: point.y
            )
        }
    }

    private func addText(at loc: CGPoint) {
        guard let store, bounds.width > 0, bounds.height > 0 else { return }
        let remark = AnnotationRemark(
            createdAt: AnnotationClock.stamp(),
            tool: "text",
            color: store.activeColorHex,
            x: min(0.9, max(0.02, loc.x / bounds.width)),
            y: min(0.9, max(0.02, loc.y / bounds.height)),
            width: 0.25,
            fontSize: 16,
            text: "New note",
            langId: annotationLangId,
            role: annotationRole,
            pageId: pageId,
            sectionId: store.currentSection?.fileKey ?? "1",
            bookId: store.selectedBookId,
            subjectId: store.subjectId
        )
        remarks.append(remark)
        store.addRemarkLocally(remark)
        Task { await store.addRemark(remark) }
    }

    private func normalized(_ point: CGPoint) -> NormalizedPoint {
        NormalizedPoint(
            x: min(1, max(0, Double(point.x / max(bounds.width, 1)))),
            y: min(1, max(0, Double(point.y / max(bounds.height, 1))))
        )
    }

    private func point(_ pt: NormalizedPoint) -> CGPoint {
        CGPoint(x: pt.unitX * bounds.width, y: pt.unitY * bounds.height)
    }

    private func unit(_ value: Double) -> Double {
        value > 1 ? value / 100 : value
    }

    private func nsColor(_ hex: String) -> NSColor {
        let rgb = HexColor.rgb(hex)
        return NSColor(calibratedRed: rgb.r, green: rgb.g, blue: rgb.b, alpha: 1)
    }
}
