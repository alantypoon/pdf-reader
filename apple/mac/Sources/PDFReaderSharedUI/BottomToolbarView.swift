import SwiftUI
import PDFReaderCore

public struct BottomToolbarView: View {
    @ObservedObject var store: ReaderStore
    let formFactor: AppleDeviceFormFactor

    @State private var showZoomMenu = false
    @State private var showToolMenu = false
    @State private var showStudyMenu = false
    @State private var selectedCustomColor: Color = Color(hex: PopularColors.defaultHex)

    public init(store: ReaderStore, formFactor: AppleDeviceFormFactor) {
        self.store = store
        self.formFactor = formFactor
    }

    private var palette: AppPalette { AppPalette.forTheme(store.theme) }
    private var isCompactPhone: Bool { formFactor == .iphone }

    public var body: some View {
        HStack(spacing: isCompactPhone ? 6 : 10) {
            // Primary Group: Prev / Next + Zoom + Thumbs Cols
            HStack(spacing: 6) {
                Button {
                    Task { await store.stepPage(delta: -1) }
                } label: {
                    Image(systemName: "chevron.left")
                        .frame(width: btnSize, height: btnSize)
                }
                .buttonStyle(.bordered)
                .help(store.t("prevPage"))

                Button {
                    Task { await store.stepPage(delta: 1) }
                } label: {
                    Image(systemName: "chevron.right")
                        .frame(width: btnSize, height: btnSize)
                }
                .buttonStyle(.bordered)
                .help(store.t("nextPage"))

                // Split Zoom Button
                HStack(spacing: 0) {
                    Button {
                        store.currentZoom = 1.0
                        store.currentFitMode = .none
                    } label: {
                        Text("\(Int(round(store.currentZoom * 100)))%")
                            .font(.caption.monospacedDigit().bold())
                            .frame(minWidth: 44, minHeight: btnSize)
                    }
                    .buttonStyle(.plain)

                    Button {
                        showZoomMenu.toggle()
                    } label: {
                        Image(systemName: "chevron.up")
                            .font(.caption2)
                            .frame(width: 22, height: btnSize)
                    }
                    .buttonStyle(.plain)
                    .popover(isPresented: $showZoomMenu, arrowEdge: .bottom) {
                        zoomPopover
                            .presentationBackground(popoverBg)
                            .presentationCompactAdaptation(.popover)
                    }
                }
                .background(palette.iconBtnBg)
                .clipShape(RoundedRectangle(cornerRadius: 8))
                .overlay(RoundedRectangle(cornerRadius: 8).stroke(palette.iconBtnBorder, lineWidth: 1))

                if store.displayMode == .thumbnails {
                    HStack(spacing: 4) {
                        Text(store.t("cols"))
                            .font(.caption)
                        Stepper("\(store.thumbCols)", value: $store.thumbCols, in: 1...8)
                            .labelsHidden()
                        Text("\(store.thumbCols)")
                            .font(.caption.monospacedDigit().bold())
                    }
                    .padding(.horizontal, 6)
                }
            }

            Divider().frame(height: 24)

            // Secondary Group: Annotation Tool + Undo/Redo + Study Drawer
            HStack(spacing: 6) {
                // Split Tool Button
                HStack(spacing: 0) {
                    Button {
                        showToolMenu.toggle()
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: iconForTool(store.activeTool))
                            if store.activeTool.supportsColor {
                                Circle()
                                    .fill(Color(hex: store.activeColorHex))
                                    .frame(width: 10, height: 10)
                            }
                        }
                        .frame(width: 44, height: btnSize)
                    }
                    .buttonStyle(.plain)
                    .popover(isPresented: $showToolMenu, arrowEdge: .bottom) {
                        toolPopover
                            .presentationBackground(popoverBg)
                            .presentationCompactAdaptation(.popover)
                    }
                }
                .background(palette.iconBtnBg)
                .clipShape(RoundedRectangle(cornerRadius: 8))
                .overlay(RoundedRectangle(cornerRadius: 8).stroke(palette.iconBtnBorder, lineWidth: 1))

                if !isCompactPhone {
                    Button {
                        Task { await store.undoLastAnnotation() }
                    } label: {
                        ZStack(alignment: .topTrailing) {
                            Image(systemName: "arrow.uturn.backward")
                                .frame(width: btnSize, height: btnSize)
                            if store.undoCount > 0 {
                                badgeView(store.undoCount)
                            }
                        }
                    }
                    .buttonStyle(.bordered)
                    .disabled(store.undoCount == 0)
                    .help(store.t("undo"))
                    .accessibilityLabel(store.t("undo"))

                    Button {
                        Task { await store.redoLastAnnotation() }
                    } label: {
                        ZStack(alignment: .topTrailing) {
                            Image(systemName: "arrow.uturn.forward")
                                .frame(width: btnSize, height: btnSize)
                            if store.redoCount > 0 {
                                badgeView(store.redoCount)
                            }
                        }
                    }
                    .buttonStyle(.bordered)
                    .disabled(store.redoCount == 0)
                    .help(store.t("redo"))
                    .accessibilityLabel(store.t("redo"))
                }

                // Split Study Drawer Button
                HStack(spacing: 0) {
                    Button {
                        openStudyAction(store.lastStudyAction)
                    } label: {
                        Image(systemName: iconForStudy(store.lastStudyAction))
                            .foregroundStyle(palette.accentText)
                            .frame(width: 34, height: btnSize)
                    }
                    .buttonStyle(.plain)

                    Button {
                        showStudyMenu.toggle()
                    } label: {
                        Image(systemName: "chevron.up")
                            .font(.caption2)
                            .foregroundStyle(palette.accentText)
                            .frame(width: 22, height: btnSize)
                    }
                    .buttonStyle(.plain)
                    .popover(isPresented: $showStudyMenu, arrowEdge: .bottom) {
                        studyPopover
                            .presentationBackground(popoverBg)
                            .presentationCompactAdaptation(.popover)
                    }
                }
                .background(palette.accent)
                .clipShape(RoundedRectangle(cornerRadius: 8))
            }

            Divider().frame(height: 24)

            Button {
                withAnimation(.easeInOut(duration: 0.2)) {
                    store.bottomToolbarVisible = false
                }
            } label: {
                Image(systemName: "xmark")
                    .foregroundStyle(.red)
                    .frame(width: 30, height: btnSize)
            }
            .buttonStyle(.bordered)
        }
        .padding(.horizontal, isCompactPhone ? 10 : 14)
        .padding(.vertical, 8)
        .background(.ultraThinMaterial)
        .clipShape(RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).stroke(palette.border, lineWidth: 1))
        .shadow(color: .black.opacity(0.14), radius: 10, y: 4)
    }

    private var btnSize: CGFloat { isCompactPhone ? 34 : 38 }
    private var popoverBg: Color { store.theme == .dark ? Color(hex: "#1c2235") : Color.white }
    private var popoverItemBg: Color { store.theme == .dark ? Color.white.opacity(0.08) : Color(hex: "#f1f5f9") }
    private var popoverItemText: Color { store.theme == .dark ? Color(hex: "#f1f5f9") : Color(hex: "#0f2942") }
    private var popoverHeaderText: Color { store.theme == .dark ? Color(hex: "#94a3b8") : Color(hex: "#7b8ba1") }

    private func badgeView(_ count: Int) -> some View {
        Text("\(count)")
            .font(.system(size: 9, weight: .bold))
            .padding(.horizontal, 4)
            .padding(.vertical, 1)
            .background(palette.accent)
            .foregroundStyle(palette.accentText)
            .clipShape(Capsule())
            .offset(x: 4, y: -4)
    }

    private var zoomPopover: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Button("-") { store.currentZoom -= 0.1 }
                    .buttonStyle(.bordered)
                Slider(value: Binding(
                    get: { store.currentZoom },
                    set: { store.currentZoom = $0; store.currentFitMode = .none }
                ), in: 0.1...5.0, step: 0.05)
                .frame(width: 150)
                Button("+") { store.currentZoom += 0.1 }
                    .buttonStyle(.bordered)
            }
            HStack {
                Button(store.t("fitWidth")) {
                    store.currentFitMode = .width
                    store.currentZoom = 1.0
                    showZoomMenu = false
                }
                .buttonStyle(.bordered)
                Button(store.t("fitHeight")) {
                    store.currentFitMode = .height
                    store.currentZoom = 0.85
                    showZoomMenu = false
                }
                .buttonStyle(.bordered)
            }
        }
        .padding(14)
        .foregroundStyle(popoverItemText)
    }

    private var toolPopover: some View {
        VStack(alignment: .leading, spacing: 12) {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 84), spacing: 6)], spacing: 6) {
                ForEach(AnnotationTool.allCases) { tool in
                    Button {
                        store.activeTool = tool
                    } label: {
                        Label(toolLabel(tool), systemImage: iconForTool(tool))
                            .font(.caption)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 6)
                            .background(store.activeTool == tool ? palette.accent : palette.iconBtnBg)
                            .foregroundStyle(store.activeTool == tool ? palette.accentText : palette.text)
                            .clipShape(RoundedRectangle(cornerRadius: 6))
                    }
                    .buttonStyle(.plain)
                }
            }

            if isCompactPhone {
                HStack {
                    Button {
                        Task { await store.undoLastAnnotation() }
                    } label: {
                        Label("\(store.t("undo")) (\(store.undoCount))", systemImage: "arrow.uturn.backward")
                    }
                    .buttonStyle(.bordered)
                    .disabled(store.undoCount == 0)

                    Button {
                        Task { await store.redoLastAnnotation() }
                    } label: {
                        Label("\(store.t("redo")) (\(store.redoCount))", systemImage: "arrow.uturn.forward")
                    }
                    .buttonStyle(.bordered)
                    .disabled(store.redoCount == 0)
                }
            }

            Divider()

            Text(store.t("color"))
                .font(.caption.bold())
            LazyVGrid(columns: Array(repeating: GridItem(.fixed(24), spacing: 6), count: 7), spacing: 6) {
                ForEach(PopularColors.palette, id: \.self) { hex in
                    Circle()
                        .fill(Color(hex: hex))
                        .frame(width: 22, height: 22)
                        .overlay(
                            Circle()
                                .stroke(Color.primary, lineWidth: store.activeColorHex == hex ? 2 : 0)
                        )
                        .onTapGesture {
                            store.activeColorHex = hex
                        }
                }
                ColorPicker("", selection: $selectedCustomColor)
                    .labelsHidden()
                    .onChange(of: selectedCustomColor) { _, newColor in
                        store.activeColorHex = newColor.hexString
                    }
            }

            HStack {
                Text("\(store.t("thickness")): \(Int(store.lineWidth))")
                    .font(.caption)
                Slider(value: $store.lineWidth, in: 1...10, step: 1)
            }

            Button(role: .destructive) {
                showToolMenu = false
                store.showEraseDialog = true
            } label: {
                Label(store.t("erase"), systemImage: "trash")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
        }
        .padding(14)
        .frame(width: 280)
        .foregroundStyle(popoverItemText)
    }

    private var studyPopover: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(store.t("resources").uppercased())
                .font(.caption.bold())
                .tracking(0.8)
                .foregroundStyle(popoverHeaderText)
                .padding(.horizontal, 4)

            studyMenuRow(title: store.t("resources"), systemImage: "link") {
                openStudyAction(.resources)
                showStudyMenu = false
            }
            studyMenuRow(title: store.t("aiGeneration"), systemImage: "sparkles") {
                openStudyAction(.ai)
                showStudyMenu = false
            }
            studyMenuRow(title: store.t("search"), systemImage: "magnifyingglass") {
                openStudyAction(.search)
                showStudyMenu = false
            }

            Text(store.t("bookmarks").uppercased())
                .font(.caption.bold())
                .tracking(0.8)
                .foregroundStyle(popoverHeaderText)
                .padding(.horizontal, 4)
                .padding(.top, 6)

            studyMenuRow(title: store.t("addBookmark"), systemImage: "bookmark") {
                Task { await store.addCurrentBookmark() }
                showStudyMenu = false
            }
            studyMenuRow(title: store.t("bookmarks"), systemImage: "bookmark.fill") {
                openStudyAction(.bookmarks)
                showStudyMenu = false
            }
        }
        .padding(14)
        .frame(minWidth: 230)
        .background(popoverBg)
    }

    private func studyMenuRow(title: String, systemImage: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: systemImage)
                    .font(.system(size: 16, weight: .semibold))
                    .frame(width: 22, alignment: .center)
                Text(title)
                    .font(.system(size: 15, weight: .medium))
                Spacer()
            }
            .foregroundStyle(popoverItemText)
            .padding(.horizontal, 14)
            .padding(.vertical, 11)
            .background(popoverItemBg)
            .clipShape(RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(.plain)
    }

    private func openStudyAction(_ action: StudyAction) {
        store.lastStudyAction = action
        switch action {
        case .resources:
            store.activeDrawer = .resources
        case .ai:
            store.activeDrawer = .ai
            Task { await store.loadAIContent() }
        case .search:
            store.activeDrawer = .search
        case .bookmarks:
            store.activeDrawer = .bookmarks
            Task { await store.loadBookmarks() }
        }
    }

    private func iconForTool(_ tool: AnnotationTool) -> String {
        switch tool {
        case .highlight: return "highlighter"
        case .pen: return "pencil.tip"
        case .text: return "textformat"
        case .eraser: return "eraser"
        case .move: return "arrow.up.and.down.and.arrow.left.and.right"
        case .hand: return "hand.raised"
        }
    }

    private func toolLabel(_ tool: AnnotationTool) -> String {
        switch tool {
        case .highlight: return store.t("highlighter")
        case .pen: return store.t("pen")
        case .text: return store.t("textTool")
        case .eraser: return store.t("eraser")
        case .move: return store.t("moveTool")
        case .hand: return store.t("handPan")
        }
    }

    private func iconForStudy(_ action: StudyAction) -> String {
        switch action {
        case .resources: return "folder"
        case .ai: return "sparkles"
        case .search: return "magnifyingglass"
        case .bookmarks: return "bookmark"
        }
    }
}
