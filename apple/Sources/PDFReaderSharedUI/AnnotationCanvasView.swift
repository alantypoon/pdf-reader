import SwiftUI
import PDFReaderCore

/// Interactive annotation overlay supporting pen, highlight, text, eraser, move, and hand/QR tap.
public struct AnnotationCanvasView: View {
    @ObservedObject var store: ReaderStore
    let pageId: String
    let size: CGSize
    let onTapQR: ((CGPoint) -> Void)?

    @State private var currentPoints: [NormalizedPoint] = []
    @State private var editingRemarkId: String? = nil
    @State private var editingText: String = ""
    @State private var dragStartRemarkPos: (id: String, x: Double, y: Double)? = nil

    public init(store: ReaderStore, pageId: String, size: CGSize, onTapQR: ((CGPoint) -> Void)? = nil) {
        self.store = store
        self.pageId = pageId
        self.size = size
        self.onTapQR = onTapQR
    }

    public var body: some View {
        ZStack(alignment: .topLeading) {
            Canvas { context, canvasSize in
                for remark in store.remarks where (remark.pageId ?? store.selectedPageId) == pageId {
                    if remark.tool == "pen" || remark.tool == "highlight" {
                        drawStroke(remark: remark, in: &context, size: canvasSize)
                    }
                }
                if !currentPoints.isEmpty && (store.activeTool == .pen || store.activeTool == .highlight) {
                    let preview = AnnotationRemark(
                        createdAt: "preview",
                        tool: store.activeTool.rawValue,
                        color: store.activeColorHex,
                        lineWidth: store.lineWidth,
                        points: currentPoints
                    )
                    drawStroke(remark: preview, in: &context, size: canvasSize)
                }
            }
            .allowsHitTesting(store.activeTool != .hand)
            .gesture(drawingGesture)
            .onTapGesture { location in
                handleTap(at: location)
            }

            // Text Annotations Layer
            ForEach(store.remarks.filter { ($0.pageId ?? store.selectedPageId) == pageId && $0.tool == "text" }) { remark in
                textAnnotationView(remark)
            }
        }
        .frame(width: size.width, height: size.height)
    }

    private func drawStroke(remark: AnnotationRemark, in context: inout GraphicsContext, size: CGSize) {
        guard let pts = remark.points, pts.count >= 2 else { return }
        var path = Path()
        path.move(to: CGPoint(x: pts[0].x * size.width, y: pts[0].y * size.height))
        for pt in pts.dropFirst() {
            path.addLine(to: CGPoint(x: pt.x * size.width, y: pt.y * size.height))
        }
        let baseColor = Color(hex: remark.color ?? PopularColors.defaultHex)
        let isHighlight = remark.tool == "highlight"
        let strokeColor = isHighlight ? baseColor.opacity(0.35) : baseColor
        let width = (remark.lineWidth ?? 3.0) * (isHighlight ? 4.0 : 1.0)
        context.stroke(
            path,
            with: .color(strokeColor),
            style: StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round)
        )
    }

    private var drawingGesture: some Gesture {
        DragGesture(minimumDistance: 0)
            .onChanged { value in
                guard size.width > 0, size.height > 0 else { return }
                let norm = NormalizedPoint(
                    x: min(1, max(0, value.location.x / size.width)),
                    y: min(1, max(0, value.location.y / size.height))
                )
                switch store.activeTool {
                case .pen, .highlight:
                    currentPoints.append(norm)
                case .eraser:
                    eraseNear(norm)
                case .move:
                    moveNear(norm, start: value.startLocation)
                case .text, .hand:
                    break
                }
            }
            .onEnded { value in
                defer {
                    currentPoints = []
                    dragStartRemarkPos = nil
                }
                guard size.width > 0, size.height > 0 else { return }
                if store.activeTool == .pen || store.activeTool == .highlight, currentPoints.count >= 2 {
                    let remark = AnnotationRemark(
                        createdAt: ISO8601DateFormatter().string(from: Date()),
                        tool: store.activeTool.rawValue,
                        color: store.activeColorHex,
                        lineWidth: store.lineWidth,
                        points: currentPoints,
                        pageId: pageId,
                        sectionId: store.selectedSectionId,
                        bookId: store.selectedBookId,
                        subjectId: store.subjectId
                    )
                    Task { await store.addRemark(remark) }
                } else if store.activeTool == .text && hypot(value.translation.width, value.translation.height) < 5 {
                    let normX = min(0.9, max(0.02, value.location.x / size.width))
                    let normY = min(0.9, max(0.02, value.location.y / size.height))
                    let remark = AnnotationRemark(
                        createdAt: ISO8601DateFormatter().string(from: Date()),
                        tool: "text",
                        color: store.activeColorHex,
                        x: normX,
                        y: normY,
                        width: 0.25,
                        fontSize: 16,
                        text: "New note",
                        pageId: pageId,
                        sectionId: store.selectedSectionId,
                        bookId: store.selectedBookId,
                        subjectId: store.subjectId
                    )
                    editingRemarkId = remark.id
                    editingText = "New note"
                    Task { await store.addRemark(remark) }
                }
            }
    }

    private func handleTap(at location: CGPoint) {
        if store.activeTool == .hand {
            onTapQR?(location)
        }
    }

    private func eraseNear(_ point: NormalizedPoint) {
        let threshold = 0.03
        let matches = store.remarks.filter { remark in
            guard (remark.pageId ?? store.selectedPageId) == pageId else { return false }
            if let pts = remark.points {
                return pts.contains { hypot($0.x - point.x, $0.y - point.y) < threshold }
            }
            if let x = remark.x, let y = remark.y {
                return hypot(x - point.x, y - point.y) < 0.06
            }
            return false
        }
        for m in matches {
            Task { await store.deleteRemark(m) }
        }
    }

    private func moveNear(_ point: NormalizedPoint, start: CGPoint) {
        guard size.width > 0, size.height > 0 else { return }
        if dragStartRemarkPos == nil {
            let startNorm = NormalizedPoint(x: start.x / size.width, y: start.y / size.height)
            if let hit = store.remarks.first(where: {
                ($0.pageId ?? store.selectedPageId) == pageId &&
                $0.tool == "text" &&
                hypot(($0.x ?? 0) - startNorm.x, ($0.y ?? 0) - startNorm.y) < 0.08
            }) {
                dragStartRemarkPos = (hit.id, hit.x ?? 0, hit.y ?? 0)
            }
        }
        if let dragging = dragStartRemarkPos {
            Task {
                await store.updateTextRemark(id: dragging.id, text: store.remarks.first(where: { $0.id == dragging.id })?.text ?? "", x: point.x, y: point.y)
            }
        }
    }

    @ViewBuilder
    private func textAnnotationView(_ remark: AnnotationRemark) -> some View {
        let xPos = (remark.x ?? 0.1) * size.width
        let yPos = (remark.y ?? 0.1) * size.height
        let isEditing = editingRemarkId == remark.id

        VStack(alignment: .leading, spacing: 4) {
            if isEditing {
                HStack(spacing: 6) {
                    TextField("Note", text: $editingText, axis: .vertical)
                        .textFieldStyle(.roundedBorder)
                        .frame(minWidth: 160, maxWidth: 260)
                    Button {
                        Task {
                            await store.updateTextRemark(id: remark.id, text: editingText)
                            editingRemarkId = nil
                        }
                    } label: {
                        Image(systemName: "checkmark.circle.fill")
                            .foregroundStyle(.green)
                    }
                    .buttonStyle(.plain)
                    Button {
                        Task {
                            await store.deleteRemark(remark)
                            editingRemarkId = nil
                        }
                    } label: {
                        Image(systemName: "trash.circle.fill")
                            .foregroundStyle(.red)
                    }
                    .buttonStyle(.plain)
                }
                .padding(6)
                .background(.ultraThickMaterial)
                .clipShape(RoundedRectangle(cornerRadius: 8))
                .shadow(radius: 4)
            } else {
                Text(remark.text ?? "")
                    .font(.system(size: remark.fontSize ?? 15, weight: .medium))
                    .foregroundStyle(Color(hex: remark.color ?? PopularColors.defaultHex))
                    .padding(6)
                    .background(Color.white.opacity(0.75))
                    .clipShape(RoundedRectangle(cornerRadius: 6))
                    .overlay(RoundedRectangle(cornerRadius: 6).stroke(Color(hex: remark.color ?? PopularColors.defaultHex).opacity(0.5), lineWidth: 1))
                    .onTapGesture {
                        editingRemarkId = remark.id
                        editingText = remark.text ?? ""
                    }
            }
        }
        .position(x: xPos + 60, y: yPos + 16)
    }
}
