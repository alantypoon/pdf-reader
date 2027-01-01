import UIKit
import PDFReaderCore

/// Native Pencil / finger annotation surface. Uses coalesced UIKit touches so a
/// stroke keeps every sample instead of collapsing to the first contact point.
final class IPhoneTouchCanvasView: UIView {
    var pageId: String = "1"
    var annotationLangId: String = "en"
    var annotationRole: String = "student"
    var store: ReaderStore?
    var onQRTap: (() -> Void)?

    private var remarks: [AnnotationRemark] = []
    private var livePoints: [CGPoint] = []
    private var liveLayer = CAShapeLayer()
    private var dragStartRemark: (id: String, x: Double, y: Double)?
    private var activeTouch: UITouch?
    private var lastDrawnSize = CGSize.zero

    override init(frame: CGRect) {
        super.init(frame: frame)
        isMultipleTouchEnabled = true
        isExclusiveTouch = false
        backgroundColor = .clear
        isOpaque = false
        contentMode = .scaleToFill
        layer.drawsAsynchronously = false
        liveLayer.fillColor = UIColor.clear.cgColor
        liveLayer.lineCap = .round
        liveLayer.lineJoin = .round
        liveLayer.contentsScale = UIScreen.main.scale
        layer.addSublayer(liveLayer)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func layoutSubviews() {
        super.layoutSubviews()
        liveLayer.frame = bounds
        liveLayer.contentsScale = window?.screen.scale ?? UIScreen.main.scale
        if bounds.size != lastDrawnSize {
            lastDrawnSize = bounds.size
            setNeedsDisplay()
        }
    }

    func cancelActiveAnnotation() {
        activeTouch = nil
        livePoints = []
        liveLayer.path = nil
        dragStartRemark = nil
    }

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
            setNeedsDisplay()
        }
        isUserInteractionEnabled = store.activeTool != .hand
        isHidden = false
    }

    override func draw(_ rect: CGRect) {
        guard let ctx = UIGraphicsGetCurrentContext() else { return }
        for remark in remarks {
            if remark.tool == "pen" || remark.tool == "highlight" {
                stroke(remark, in: ctx)
            } else if remark.tool == "text", let text = remark.text {
                drawText(remark, text: text)
            }
        }
    }

    private func stroke(_ remark: AnnotationRemark, in ctx: CGContext) {
        guard let pts = remark.points, !pts.isEmpty else { return }
        let color = uiColor(remark.color ?? PopularColors.defaultHex)
        let highlight = remark.tool == "highlight"
        ctx.setStrokeColor((highlight ? color.withAlphaComponent(0.35) : color).cgColor)
        ctx.setFillColor((highlight ? color.withAlphaComponent(0.35) : color).cgColor)
        ctx.setLineCap(.round)
        ctx.setLineJoin(.round)
        let width = CGFloat(remark.lineWidth ?? 3) * (highlight ? 4 : 1)
        ctx.setLineWidth(width)
        if pts.count == 1 {
            let p = point(pts[0])
            ctx.fillEllipse(in: CGRect(x: p.x - width / 2, y: p.y - width / 2, width: width, height: width))
            return
        }
        ctx.beginPath()
        ctx.move(to: point(pts[0]))
        for pt in pts.dropFirst() {
            ctx.addLine(to: point(pt))
        }
        ctx.strokePath()
    }

    private func drawText(_ remark: AnnotationRemark, text: String) {
        let color = uiColor(remark.color ?? PopularColors.defaultHex)
        let origin = CGPoint(x: unit(remark.x ?? 0.1) * bounds.width, y: unit(remark.y ?? 0.1) * bounds.height)
        let attrs: [NSAttributedString.Key: Any] = [
            .font: UIFont.systemFont(ofSize: remark.fontSize ?? 15, weight: .medium),
            .foregroundColor: color
        ]
        (text as NSString).draw(at: origin, withAttributes: attrs)
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let store else { return }
        if shouldYieldToScroll(event: event, incoming: touches) {
            cancelActiveAnnotation()
            return
        }
        guard activeTouch == nil, let touch = preferredTouch(in: touches) else { return }
        activeTouch = touch
        let loc = touch.location(in: self)
        switch store.activeTool {
        case .pen, .highlight:
            livePoints = samples(for: touch, event: event)
            if livePoints.isEmpty { livePoints = [loc] }
            redrawLive()
        case .eraser:
            eraseNear(normalized(loc))
        case .move:
            beginMove(at: loc)
        case .text:
            break
        case .hand:
            break
        }
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        if shouldYieldToScroll(event: event, incoming: touches) {
            cancelActiveAnnotation()
            return
        }
        guard let activeTouch, touches.contains(where: { $0 === activeTouch }), let store else { return }
        let loc = activeTouch.location(in: self)
        switch store.activeTool {
        case .pen, .highlight:
            livePoints.append(contentsOf: samples(for: activeTouch, event: event))
            redrawLive()
        case .eraser:
            eraseNear(normalized(loc))
        case .move:
            continueMove(to: loc)
        case .text, .hand:
            break
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        if shouldYieldToScroll(event: event, incoming: touches) {
            cancelActiveAnnotation()
            return
        }
        guard let activeTouch, touches.contains(where: { $0 === activeTouch }) else { return }
        finishTouch(activeTouch, event: event, cancelled: false)
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let activeTouch, touches.contains(where: { $0 === activeTouch }) else { return }
        finishTouch(activeTouch, event: event, cancelled: true)
    }

    private func finishTouch(_ touch: UITouch, event: UIEvent?, cancelled: Bool) {
        defer {
            activeTouch = nil
            livePoints = []
            liveLayer.path = nil
            dragStartRemark = nil
        }
        guard let store else { return }
        if cancelled { return }
        let loc = touch.location(in: self)
        switch store.activeTool {
        case .pen, .highlight:
            livePoints.append(contentsOf: samples(for: touch, event: event))
            commitStroke()
        case .text:
            addText(at: loc)
        case .hand:
            onQRTap?()
        case .eraser, .move:
            break
        }
    }

    private func shouldYieldToScroll(event: UIEvent?, incoming: Set<UITouch>) -> Bool {
        if incoming.contains(where: { $0.type == .pencil }) { return false }
        if activeTouch?.type == .pencil { return false }
        return activeDirectTouchCount(event) >= 2
    }

    private func activeDirectTouchCount(_ event: UIEvent?) -> Int {
        guard let all = event?.allTouches else { return 0 }
        return all.filter { touch in
            touch.type == .direct && touch.phase != .ended && touch.phase != .cancelled
        }.count
    }

    private func preferredTouch(in touches: Set<UITouch>) -> UITouch? {
        touches.first(where: { $0.type == .pencil }) ?? touches.first(where: { $0.type == .direct }) ?? touches.first
    }

    private func samples(for touch: UITouch, event: UIEvent?) -> [CGPoint] {
        let coalesced = event?.coalescedTouches(for: touch) ?? [touch]
        return coalesced.map { $0.location(in: self) }
    }

    private func redrawLive() {
        guard let store, livePoints.count >= 1 else {
            liveLayer.path = nil
            return
        }
        let highlight = store.activeTool == .highlight
        let color = uiColor(store.activeColorHex)
        liveLayer.strokeColor = (highlight ? color.withAlphaComponent(0.35) : color).cgColor
        liveLayer.fillColor = UIColor.clear.cgColor
        liveLayer.lineWidth = CGFloat(store.lineWidth) * (highlight ? 4 : 1)
        let path = UIBezierPath()
        path.lineCapStyle = .round
        path.lineJoinStyle = .round
        path.move(to: livePoints[0])
        if livePoints.count == 1 {
            liveLayer.fillColor = liveLayer.strokeColor
            let w = liveLayer.lineWidth
            liveLayer.path = UIBezierPath(ovalIn: CGRect(x: livePoints[0].x - w / 2, y: livePoints[0].y - w / 2, width: w, height: w)).cgPath
            return
        }
        for pt in livePoints.dropFirst() {
            path.addLine(to: pt)
        }
        liveLayer.path = path.cgPath
    }

    private func commitStroke() {
        guard let store, !livePoints.isEmpty, bounds.width > 0, bounds.height > 0 else { return }
        var normalizedPoints: [NormalizedPoint] = []
        normalizedPoints.reserveCapacity(livePoints.count)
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
        setNeedsDisplay()
        store.addRemarkLocally(remark)
        Task { await store.addRemark(remark) }
    }

    private func eraseNear(_ point: NormalizedPoint) {
        guard let store else { return }
        let threshold = 0.03
        let matches = remarks.filter { remark in
            if let pts = remark.points {
                return pts.contains { hypot($0.unitX - point.x, $0.unitY - point.y) < threshold }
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
        if !matches.isEmpty { setNeedsDisplay() }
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
            setNeedsDisplay()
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
        setNeedsDisplay()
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

    private func uiColor(_ hex: String) -> UIColor {
        let rgb = HexColor.rgb(hex)
        return UIColor(red: rgb.r, green: rgb.g, blue: rgb.b, alpha: 1)
    }
}
