import SwiftUI
import UniformTypeIdentifiers
import PDFReaderCore

public struct MainReaderView: View {
    @ObservedObject var store: ReaderStore
    public let formFactor: AppleDeviceFormFactor
    private let paneBuilder: (ViewPaneKind) -> AnyView

    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.scenePhase) private var scenePhase
    @State private var showPhoneSidebarSheet = false
    @State private var sidebarResizeStartWidth: Double?
    @State private var containerWidth: CGFloat = 1024

    public init<Pane: View>(
        store: ReaderStore,
        formFactor: AppleDeviceFormFactor,
        @ViewBuilder pane: @escaping (ViewPaneKind) -> Pane
    ) {
        self.store = store
        self.formFactor = formFactor
        self.paneBuilder = { AnyView(pane($0)) }
    }

    private var palette: AppPalette { AppPalette.forTheme(store.theme) }

    private var useStackedLayout: Bool {
        formFactor == .iphone || horizontalSizeClass == .compact
    }

    private var expandedSidebarMinWidth: Double {
        switch formFactor {
        case .ipad: return 440
        case .iphone: return 260
        case .mac: return 240
        }
    }

    private var expandedSidebarMaxWidth: Double {
        sidebarMaxWidth(containerWidth: containerWidth)
    }

    private var expandedSidebarDefaultWidth: Double {
        switch formFactor {
        case .ipad: return 500
        case .iphone: return 300
        case .mac: return 360
        }
    }

    private var expandedSidebarWidth: Double {
        sidebarWidth(containerWidth: containerWidth)
    }

    private var sidebarHandleHitWidth: CGFloat {
        formFactor == .mac ? 12 : 28
    }

    private var minimumMainViewWidth: Double {
        switch formFactor {
        case .ipad: return 240
        case .iphone: return 56
        case .mac: return 280
        }
    }

    private func reservedDrawerWidth(containerWidth: CGFloat) -> Double {
        guard formFactor != .iphone, store.activeDrawer != nil else { return 0 }
        let maxDrawer = max(0, Double(containerWidth) - expandedSidebarMinWidth - minimumMainViewWidth)
        return min(store.drawerWidth, maxDrawer)
    }

    private func sidebarMaxWidth(containerWidth: CGFloat) -> Double {
        let cap: Double
        switch formFactor {
        case .ipad: cap = 680
        case .iphone: cap = 420
        case .mac: cap = 520
        }
        let available = Double(containerWidth) - minimumMainViewWidth - reservedDrawerWidth(containerWidth: containerWidth)
        return max(0, min(cap, available))
    }

    private func sidebarWidth(containerWidth: CGFloat) -> Double {
        let maxWidth = sidebarMaxWidth(containerWidth: containerWidth)
        let minWidth = min(expandedSidebarMinWidth, maxWidth)
        return min(maxWidth, max(minWidth, store.sidebarWidth))
    }

    private func reservedSidebarWidth(containerWidth: CGFloat) -> Double {
        if formFactor == .iphone {
            return showPhoneSidebarSheet ? sidebarWidth(containerWidth: containerWidth) : 0
        }
        if store.sidebarState == .hidden { return 0 }
        if store.sidebarState == .collapsed { return 88 }
        return sidebarWidth(containerWidth: containerWidth)
    }

    private func clampSidebarWidthForFormFactor() {
        let maxWidth = sidebarMaxWidth(containerWidth: containerWidth)
        let minWidth = min(expandedSidebarMinWidth, maxWidth)
        if store.sidebarWidth < minWidth {
            store.sidebarWidth = min(maxWidth, max(minWidth, expandedSidebarDefaultWidth))
        } else if store.sidebarWidth > maxWidth {
            store.sidebarWidth = maxWidth
        }
    }

    public var body: some View {
        GeometryReader { geo in
            let sidebarSlot = reservedSidebarWidth(containerWidth: geo.size.width)
            let drawerSlot = reservedDrawerWidth(containerWidth: geo.size.width)
            let stageWidth = max(0, geo.size.width - sidebarSlot - drawerSlot)
            ZStack(alignment: .bottom) {
            LinearGradient(colors: [palette.bgTop, palette.bgBottom], startPoint: .top, endPoint: .bottom)
                .ignoresSafeArea()

            HStack(spacing: 0) {
                if sidebarSlot > 0 {
                    Color.clear
                        .frame(width: sidebarSlot)
                }
                readerStage
                    .frame(width: stageWidth, height: geo.size.height, alignment: .topLeading)
                    .clipped()
                if drawerSlot > 0, let drawer = store.activeDrawer {
                    rightDrawerContainer(drawer)
                        .frame(width: drawerSlot, height: geo.size.height)
                        .clipped()
                        .background(palette.surface)
                        .overlay(alignment: .leading) {
                            drawerResizeHandle
                        }
                }
            }
            .frame(width: geo.size.width, height: geo.size.height, alignment: .topLeading)
            .clipped()
            .overlay(alignment: .topLeading) {
                if formFactor != .iphone && store.sidebarState != .hidden {
                    SidebarView(store: store, formFactor: formFactor)
                        .frame(width: sidebarSlot, height: geo.size.height, alignment: .topLeading)
                        .clipped()
                        .background(palette.sidebarBg)
                        .overlay(alignment: .trailing) {
                            if store.sidebarState == .expanded {
                                sidebarResizeHandle
                                    .offset(x: sidebarHandleHitWidth / 2)
                            }
                        }
                }
            }

            if formFactor == .iphone && showPhoneSidebarSheet {
                phoneSidebarOverlay
            }

            // Floating restore button when sidebar is hidden or on iPhone
            if (store.sidebarState == .hidden || formFactor == .iphone) && !(formFactor == .iphone && showPhoneSidebarSheet) {
                VStack {
                    HStack {
                        Button {
                            if formFactor == .iphone {
                                showPhoneSidebarSheet = true
                            } else {
                                withAnimation(.easeInOut(duration: 0.2)) {
                                    store.sidebarState = .expanded
                                }
                            }
                        } label: {
                            Image(systemName: formFactor == .iphone ? "sidebar.left" : "chevron.right.2")
                                .frame(width: 40, height: 40)
                                .background(palette.iconBtnBg)
                                .foregroundStyle(palette.iconBtnText)
                                .clipShape(RoundedRectangle(cornerRadius: 12))
                                .overlay(RoundedRectangle(cornerRadius: 12).stroke(palette.iconBtnBorder, lineWidth: 1))
                                .shadow(radius: 4)
                        }
                        .buttonStyle(.plain)
                        .padding(.leading, 12)
                        .padding(.top, 12)
                        Spacer()
                    }
                    Spacer()
                }
            }

            // Bottom Docked Toolbar
            if store.bottomToolbarVisible {
                BottomToolbarView(store: store, formFactor: formFactor)
                    .padding(.bottom, 14)
                    .padding(.horizontal, 12)
            } else {
                HStack {
                    Spacer()
                    Button {
                        withAnimation { store.bottomToolbarVisible = true }
                    } label: {
                        Image(systemName: "slider.horizontal.3")
                            .padding(10)
                            .background(palette.accent)
                            .foregroundStyle(palette.accentText)
                            .clipShape(Circle())
                            .shadow(radius: 4)
                    }
                    .buttonStyle(.plain)
                    .padding(16)
                }
            }

            // Floating Audio Player
            if let audioURL = store.floatingAudioURL {
                VStack {
                    Spacer()
                    HStack {
                        Spacer()
                        FloatingAudioPlayerView(url: audioURL, title: store.floatingAudioTitle ?? "Audio") {
                            store.floatingAudioURL = nil
                        }
                        .padding(.trailing, 16)
                        .padding(.bottom, 80)
                    }
                }
            }

            // Floating Cache / Download Progress Toasts (matches web app corner toasts)
            if store.cacheProgress != nil || store.downloadProgress != nil {
                VStack(spacing: 8) {
                    Spacer()
                    HStack {
                        Spacer()
                        VStack(alignment: .trailing, spacing: 8) {
                            if let cp = store.cacheProgress {
                                progressToastCard(
                                    icon: "tray.and.arrow.down.fill",
                                    title: "Caching \(cp.label)",
                                    subtitle: cp.total > 0 ? "\(cp.done) / \(cp.total) pages" : "Scanning…",
                                    fraction: cp.total > 0 ? Double(cp.done) / Double(cp.total) : nil,
                                    onCancel: { store.cancelCaching() }
                                )
                            }
                            if let dp = store.downloadProgress {
                                let sizeText = dp.bytes > 0 ? " • \(ByteCountFormatter.string(fromByteCount: Int64(dp.bytes), countStyle: .file))" : ""
                                progressToastCard(
                                    icon: "arrow.down.to.line",
                                    title: "Downloading \(dp.label)",
                                    subtitle: "\(dp.done) / \(max(1, dp.total)) sections\(sizeText)",
                                    fraction: dp.total > 0 ? Double(dp.done) / Double(dp.total) : nil,
                                    onCancel: { store.cancelDownloading() }
                                )
                            }
                        }
                        .padding(.trailing, 16)
                        .padding(.bottom, 86)
                    }
                }
            }

            // Status Toast
            if let toast = store.statusToast {
                Text(toast)
                    .font(.caption.bold())
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .background(palette.accent)
                    .foregroundStyle(palette.accentText)
                    .clipShape(Capsule())
                    .padding(.bottom, 84)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
            .onAppear {
                containerWidth = geo.size.width
                clampSidebarWidthForFormFactor()
            }
            .onChange(of: geo.size.width) { _, width in
                containerWidth = width
                clampSidebarWidthForFormFactor()
            }
        }
        .preferredColorScheme(store.theme == .dark ? .dark : .light)
        .task {
            await store.connectAndLoad()
        }
        .onAppear {
            clampSidebarWidthForFormFactor()
        }
        .onChange(of: store.sidebarWidth) { _, _ in
            clampSidebarWidthForFormFactor()
        }
        .onChange(of: scenePhase) { _, newPhase in
            if newPhase == .inactive || newPhase == .background {
                Task { await store.flushSaveUserStateNow() }
            }
        }
        .sheet(item: Binding(
            get: { formFactor == .iphone ? store.activeDrawer : nil },
            set: { store.activeDrawer = $0 }
        )) { drawer in
            rightDrawerContainer(drawer)
        }
        .sheet(isPresented: $store.showServerSettings) {
            ServerSettingsModalView(store: store)
        }
        .sheet(isPresented: $store.showCacheManager) {
            CacheManagerModalView(store: store)
        }
        .sheet(item: $store.pendingDownloadConfirmScope) { scope in
            DownloadConfirmModalView(store: store, scope: scope)
        }
        .sheet(isPresented: $store.showActionLogs) {
            ActionLogsView(store: store)
        }
        .sheet(isPresented: $store.showEraseDialog) {
            EraseAnnotationsModalView(store: store)
        }
        .sheet(isPresented: $store.showCopyDialog) {
            CopyDialogModalView(store: store)
        }
        .sheet(item: Binding(
            get: { store.resourceModalURL.map { IdentifiableURL(url: $0) } },
            set: { if $0 == nil { store.resourceModalURL = nil } }
        )) { item in
            ResourceWebModalView(url: item.url, title: store.resourceModalTitle ?? "Resource") {
                store.resourceModalURL = nil
            }
        }
        .fileExporter(
            isPresented: Binding(
                get: { store.pendingZipExport != nil },
                set: { if !$0 { store.pendingZipExport = nil } }
            ),
            document: ZipFileDocument(data: store.pendingZipExport?.data ?? Data()),
            contentType: .zip,
            defaultFilename: store.pendingZipExport?.filename ?? "pdfs.zip"
        ) { result in
            switch result {
            case .success:
                store.showToast("Saved \(store.pendingZipExport?.filename ?? "ZIP") ✓")
            case .failure(let err):
                store.showToast("Save failed: \(err.localizedDescription)")
            }
            store.pendingZipExport = nil
        }
    }

    private func progressToastCard(icon: String, title: String, subtitle: String, fraction: Double?, onCancel: @escaping () -> Void) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Image(systemName: icon)
                    .foregroundStyle(palette.accent)
                VStack(alignment: .leading, spacing: 1) {
                    Text(title)
                        .font(.caption.bold())
                        .foregroundStyle(palette.text)
                        .lineLimit(1)
                    Text(subtitle)
                        .font(.caption2)
                        .foregroundStyle(palette.textSecondary)
                }
                Spacer(minLength: 8)
                Button(action: onCancel) {
                    Image(systemName: "xmark.circle.fill")
                        .foregroundStyle(.secondary)
                }
                .buttonStyle(.plain)
            }
            if let fraction {
                ProgressView(value: min(1, max(0, fraction)))
            } else {
                ProgressView()
                    .controlSize(.small)
            }
        }
        .padding(12)
        .frame(width: 280)
        .background(store.theme == .dark ? Color(hex: "#1c2235") : Color.white)
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(palette.border, lineWidth: 1))
        .shadow(color: .black.opacity(0.15), radius: 8, y: 3)
    }

    // MARK: - Stage

    private var readerStage: some View {
        let views = store.orderedActiveViews
        return Group {
            if useStackedLayout || views.count <= 1 {
                VStack(spacing: 8) {
                    ForEach(views) { kind in
                        paneBuilder(kind)
                            .frame(minWidth: 0, maxWidth: .infinity, minHeight: 0, maxHeight: .infinity)
                            .clipped()
                    }
                }
            } else {
                HStack(spacing: 8) {
                    ForEach(views) { kind in
                        paneBuilder(kind)
                            .frame(minWidth: 0, maxWidth: .infinity, minHeight: 0, maxHeight: .infinity)
                            .clipped()
                    }
                }
            }
        }
        .padding(formFactor == .iphone ? 6 : 12)
        .frame(minWidth: 0, maxWidth: .infinity, minHeight: 0, maxHeight: .infinity, alignment: .topLeading)
        .clipped()
    }

    // MARK: - Right Drawer

    @ViewBuilder
    private func rightDrawerContainer(_ kind: RightDrawerKind) -> some View {
        switch kind {
        case .resources:
            ResourcesDrawerView(store: store)
        case .ai:
            AIDrawerView(store: store)
        case .search:
            SearchDrawerView(store: store)
        case .bookmarks:
            BookmarksDrawerView(store: store)
        }
    }

    // MARK: - Resize Handles

    private var phoneSidebarOverlay: some View {
        ZStack(alignment: .leading) {
            Color.black.opacity(0.28)
                .ignoresSafeArea()
                .onTapGesture {
                    showPhoneSidebarSheet = false
                }
            SidebarView(store: store, formFactor: .iphone) {
                showPhoneSidebarSheet = false
            }
            .frame(width: expandedSidebarWidth)
            .frame(maxHeight: .infinity)
            .clipped()
            .overlay(alignment: .trailing) {
                sidebarResizeHandle
                    .offset(x: sidebarHandleHitWidth / 2)
            }
            .shadow(color: .black.opacity(0.18), radius: 12, x: 4)
        }
    }

    private var sidebarResizeHandle: some View {
        ZStack {
            Rectangle()
                .fill(palette.border)
                .frame(width: 1)
            Capsule()
                .fill(palette.accent)
                .frame(width: 5, height: 44)
                .overlay(
                    Capsule()
                        .stroke(palette.border, lineWidth: 1)
                )
                .shadow(color: .black.opacity(0.12), radius: 2, y: 1)
        }
        .frame(width: sidebarHandleHitWidth)
        .frame(maxHeight: .infinity)
        .contentShape(Rectangle())
        .highPriorityGesture(
            DragGesture(minimumDistance: 1)
                .onChanged { value in
                    if sidebarResizeStartWidth == nil {
                        sidebarResizeStartWidth = expandedSidebarWidth
                    }
                    let start = sidebarResizeStartWidth ?? expandedSidebarWidth
                    store.sidebarWidth = min(
                        expandedSidebarMaxWidth,
                        max(expandedSidebarMinWidth, start + value.translation.width)
                    )
                }
                .onEnded { _ in
                    sidebarResizeStartWidth = nil
                    clampSidebarWidthForFormFactor()
                }
        )
        .accessibilityLabel("Left sidebar width")
        .accessibilityHint("Drag to adjust the left sidebar width")
        .accessibilityAddTraits(.isButton)
    }

    private var drawerResizeHandle: some View {
        Rectangle()
            .fill(palette.border)
            .frame(width: 4)
            .contentShape(Rectangle())
            .gesture(
                DragGesture()
                    .onChanged { value in
                        store.drawerWidth = min(760, max(320, store.drawerWidth - value.translation.width))
                    }
            )
    }
}

private struct IdentifiableURL: Identifiable {
    let url: URL
    var id: String { url.absoluteString }
}

extension RightDrawerKind: Identifiable {
    public var id: String { rawValue }
}

extension ActionScope: Identifiable {
    public var id: String { rawValue }
}
