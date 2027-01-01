import SwiftUI
import PDFReaderCore

public struct SidebarView: View {
    @ObservedObject var store: ReaderStore
    let formFactor: AppleDeviceFormFactor
    let onCloseMobileSheet: (() -> Void)?

    @State private var showRailAccountPopover = false
    @State private var showRailSubjectPopover = false
    @State private var showRailMaterialPopover = false
    @State private var showRailViewPopover = false
    @State private var showRailBookPopover = false
    @State private var showRailSectionPopover = false
    @State private var showRailPagePopover = false
    @State private var showRailDisplayPopover = false

    public init(store: ReaderStore, formFactor: AppleDeviceFormFactor, onCloseMobileSheet: (() -> Void)? = nil) {
        self.store = store
        self.formFactor = formFactor
        self.onCloseMobileSheet = onCloseMobileSheet
    }

    private var palette: AppPalette { AppPalette.forTheme(store.theme) }
    private var popoverBg: Color { store.theme == .dark ? Color(hex: "#1c2235") : Color.white }
    private var popoverItemBg: Color { store.theme == .dark ? Color.white.opacity(0.08) : Color(hex: "#f1f5f9") }
    private var popoverText: Color { store.theme == .dark ? Color(hex: "#f1f5f9") : Color(hex: "#0f2942") }

    public var body: some View {
        Group {
            if store.sidebarState == .collapsed && formFactor != .iphone {
                collapsedRail
            } else {
                expandedSidebar
            }
        }
        .background(palette.sidebarBg)
        .clipped()
        .overlay(alignment: .trailing) {
            Rectangle()
                .fill(palette.border)
                .frame(width: 1)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if store.sidebarState == .expanded && store.bottomToolbarVisible {
                Color.clear.frame(height: 78)
            }
        }
        .onChange(of: store.showCacheManager) { _, isShown in
            if isShown {
                showRailSubjectPopover = false
                showRailBookPopover = false
                showRailSectionPopover = false
            }
        }
        .onChange(of: store.pendingDownloadConfirmScope) { _, scope in
            if scope != nil {
                showRailSubjectPopover = false
                showRailBookPopover = false
                showRailSectionPopover = false
            }
        }
    }

    // MARK: - Expanded Sidebar

    private var expandedSidebar: some View {
        Group {
            if formFactor == .iphone {
                VStack(alignment: .leading, spacing: 0) {
                    ScrollView {
                        sidebarMainSections
                            .padding(16)
                    }
                    sidebarFooter
                }
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        sidebarMainSections
                        displayModeSection
                        toolbarToggleRow
                    }
                    .padding(16)
                }
            }
        }
    }

    private var sidebarMainSections: some View {
        VStack(alignment: .leading, spacing: 14) {
            titleRow
            userRow
            subjectSection
            materialSection
            viewSection
            if store.materialMode == .papersByTopics || store.materialMode == .papersByYears {
                HStack {
                    Text(store.t("pastPaper"))
                        .font(.caption.bold())
                        .foregroundStyle(palette.textSecondary)
                    Spacer()
                    scopeActionButtons(
                        scope: .section,
                        cacheStatus: store.sectionCacheStatus,
                        disabled: false
                    )
                }
                pastPaperSelectors
            } else {
                chapterAndSectionSelectors
            }
            pageSelector
        }
    }

    private var sidebarFooter: some View {
        VStack(alignment: .leading, spacing: 14) {
            displayModeSection
            toolbarToggleRow
        }
        .padding(.horizontal, 16)
        .padding(.top, 12)
        .padding(.bottom, 16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.sidebarBg)
        .overlay(alignment: .top) {
            Rectangle()
                .fill(palette.border)
                .frame(height: 1)
        }
    }

    private var titleRow: some View {
        HStack(spacing: 6) {
            Image(systemName: "book.pages.fill")
                .font(.title3)
                .foregroundStyle(palette.accent)
            if formFactor != .iphone {
                Text(store.t("appTitle"))
                    .font(.headline.bold())
                    .foregroundStyle(palette.text)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
            Spacer(minLength: 4)

            if formFactor != .iphone {
                Button {
                    withAnimation(.easeInOut(duration: 0.2)) {
                        store.sidebarState = .collapsed
                    }
                } label: {
                    Image(systemName: "chevron.left.2")
                        .font(.caption)
                        .frame(width: 26, height: 26)
                }
                .buttonStyle(.bordered)
                .help(store.t("collapseSidebar"))
            }

            Button {
                store.theme = store.theme == .light ? .dark : .light
            } label: {
                Image(systemName: store.theme == .light ? "sun.max.fill" : "moon.fill")
                    .font(.caption)
                    .foregroundStyle(store.theme == .light ? Color.orange : palette.accent)
                    .frame(width: 26, height: 26)
            }
            .buttonStyle(.bordered)
            .help(store.theme == .light ? store.t("darkTheme") : store.t("lightTheme"))

            Button {
                withAnimation(.easeInOut(duration: 0.2)) {
                    store.sidebarState = .hidden
                    onCloseMobileSheet?()
                }
            } label: {
                Image(systemName: "xmark")
                    .font(.caption)
                    .foregroundStyle(.red)
                    .frame(width: 26, height: 26)
            }
            .buttonStyle(.bordered)
            .help(store.t("closeSidebar"))

            HStack(spacing: 2) {
                ForEach(UILanguage.allCases, id: \.self) { lang in
                    Button {
                        store.uiLang = lang
                    } label: {
                        Text(lang.label)
                            .font(.caption2.bold())
                            .lineLimit(1)
                            .fixedSize()
                            .padding(.horizontal, 6)
                            .padding(.vertical, 4)
                            .background(store.uiLang == lang ? palette.accent : Color.clear)
                            .foregroundStyle(store.uiLang == lang ? palette.accentText : palette.text)
                            .clipShape(RoundedRectangle(cornerRadius: 6))
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(2)
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(palette.border, lineWidth: 1))
        }
    }

    private var userRow: some View {
        HStack(spacing: 8) {
            Image(systemName: store.isAuthenticated ? "person.crop.circle.badge.checkmark" : "person.circle")
                .foregroundStyle(store.isAuthenticated ? palette.accent : palette.textSecondary)
            if store.isAuthenticated && !store.userId.isEmpty {
                Button {
                    store.showServerSettings = true
                } label: {
                    Text(store.userId)
                        .font(.system(.caption, design: .monospaced))
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(palette.surface)
                        .clipShape(RoundedRectangle(cornerRadius: 4))
                }
                .buttonStyle(.plain)
            }
            Spacer()
            if store.isAuthenticated {
                Button(store.t("actionLogs")) {
                    store.showActionLogs = true
                    Task { await store.loadActionLogs() }
                }
                .font(.caption)
                .buttonStyle(.borderless)

                Button(store.t("logout")) {
                    Task { await store.logoutWithAuthLogin() }
                }
                .font(.caption)
                .foregroundStyle(.red)
                .buttonStyle(.borderless)
            } else {
                Button(store.t("login")) {
                    store.showServerSettings = true
                }
                .font(.caption.bold())
                .buttonStyle(.borderedProminent)
                .controlSize(.small)
            }
        }
        .foregroundStyle(palette.textSecondary)
    }

    private var subjectSection: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(store.t("subject"))
                    .font(.caption.bold())
                    .foregroundStyle(palette.textSecondary)
                Spacer()
                scopeActionButtons(
                    scope: .subject,
                    cacheStatus: store.subjectCacheStatus,
                    disabled: store.catalogChapters.isEmpty
                )
            }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: formFactor == .ipad ? 132 : 95), spacing: 6)], spacing: 6) {
                ForEach(SubjectDefinition.allSubjects) { subj in
                    let isSelected = store.subjectId == subj.id
                    Button {
                        Task { await store.selectSubject(subj.id) }
                    } label: {
                        Text(store.uiLang == .tc ? subj.tcName : subj.enName)
                            .font(.caption.weight(.medium))
                            .lineLimit(1)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 6)
                            .padding(.horizontal, 8)
                            .background(isSelected ? palette.accent : palette.iconBtnBg)
                            .foregroundStyle(isSelected ? palette.accentText : palette.text)
                            .clipShape(RoundedRectangle(cornerRadius: 8))
                            .overlay(RoundedRectangle(cornerRadius: 8).stroke(palette.iconBtnBorder, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private var materialSection: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(store.t("material"))
                .font(.caption.bold())
                .foregroundStyle(palette.textSecondary)
            let modes: [(MaterialMode, String)] = [
                (.textbook, store.t("textbook")),
                (.inDepth, store.t(store.currentSubject.inDepthLabelKey)),
                (.papersByTopics, store.t("papersByTopics")),
                (.papersByYears, store.t("papersByYears"))
            ]
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 80), spacing: 6)], spacing: 6) {
                ForEach(modes, id: \.0) { mode, label in
                    if mode != .inDepth || store.currentSubject.hasInDepth {
                        let isSelected = store.materialMode == mode
                        Button {
                            store.materialMode = mode
                            if mode == .papersByTopics || mode == .papersByYears {
                                store.activeViews.insert(.pastPaper)
                                Task {
                                    await store.loadPastPapersCatalog()
                                    await store.loadCurrentPages()
                                }
                            } else {
                                Task { await store.loadCurrentPages() }
                            }
                        } label: {
                            Text(label)
                                .font(.caption.weight(.medium))
                                .lineLimit(1)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 6)
                                .padding(.horizontal, 6)
                                .background(isSelected ? palette.accent : palette.iconBtnBg)
                                .foregroundStyle(isSelected ? palette.accentText : palette.text)
                                .clipShape(RoundedRectangle(cornerRadius: 8))
                                .overlay(RoundedRectangle(cornerRadius: 8).stroke(palette.iconBtnBorder, lineWidth: 1))
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
    }

    private var viewSection: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(store.t("view"))
                .font(.caption.bold())
                .foregroundStyle(palette.textSecondary)
            let views: [(ViewPaneKind, String)] = [
                (.enStudent, store.t("enStudent")),
                (.tcStudent, store.t("tcStudent")),
                (.enTeacher, store.t("enTeacher")),
                (.tcTeacher, store.t("tcTeacher")),
                (.pastPaper, store.t("pastPaper")),
                (.ppRelated, store.t("ppRelated")),
                (.questions, store.t("questions")),
                (.answers, store.t("answers")),
                (.misc, store.t("misc")),
                (.myPaper, store.t("myPaper"))
            ]
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 84), spacing: 6)], spacing: 6) {
                ForEach(views, id: \.0) { kind, label in
                    let active = store.activeViews.contains(kind)
                    Button {
                        Task { await store.toggleView(kind) }
                    } label: {
                        Text(label)
                            .font(.caption2.weight(.medium))
                            .lineLimit(1)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 5)
                            .padding(.horizontal, 6)
                            .background(active ? palette.accent : palette.iconBtnBg)
                            .foregroundStyle(active ? palette.accentText : palette.text)
                            .clipShape(RoundedRectangle(cornerRadius: 7))
                            .overlay(RoundedRectangle(cornerRadius: 7).stroke(palette.iconBtnBorder, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private var chapterAndSectionSelectors: some View {
        VStack(alignment: .leading, spacing: 10) {
            if !store.catalogChapters.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Text(store.t("bookSection"))
                            .font(.caption.bold())
                            .foregroundStyle(palette.textSecondary)
                        Spacer()
                    }
                    HStack(spacing: 4) {
                        Button("-") { Task { await store.stepCombinedBookSection(delta: -1) } }
                            .buttonStyle(.bordered)
                        combinedBookSectionMenu
                        Button("+") { Task { await store.stepCombinedBookSection(delta: 1) } }
                            .buttonStyle(.bordered)
                    }
                }
            }
        }
    }

    private var combinedBookSectionMenu: some View {
        Menu {
            ForEach(store.catalogChapters) { chapter in
                Section(chapter.displayName(lang: store.uiLang)) {
                    ForEach(chapter.contents ?? []) { section in
                        Button {
                            Task { await store.selectCombinedBookSection(chapterId: chapter.id, sectionId: section.id) }
                        } label: {
                            if store.selectedChapterId == chapter.id && store.selectedSectionId == section.id {
                                Label(section.displayName(lang: store.uiLang), systemImage: "checkmark")
                            } else {
                                Text(section.displayName(lang: store.uiLang))
                            }
                        }
                    }
                }
            }
        } label: {
            HStack {
                Text(store.currentCombinedBookSectionLabel)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Image(systemName: "chevron.up.chevron.down")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.iconBtnBg)
            .clipShape(RoundedRectangle(cornerRadius: 7))
            .overlay(RoundedRectangle(cornerRadius: 7).stroke(palette.iconBtnBorder, lineWidth: 1))
        }
        .menuStyle(.borderlessButton)
    }

    private var pastPaperSelectors: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Picker("Lang", selection: $store.pastPaperLang) {
                    Text("EN").tag("en")
                    Text("TC").tag("tc")
                }
                .pickerStyle(.segmented)
                .onChange(of: store.pastPaperLang) { _, _ in
                    if let first = store.pastPaperTopics.first {
                        store.pastPaperTopicId = first.id
                    }
                    Task { await store.loadCurrentPages() }
                }

                if store.materialMode == .papersByTopics {
                    Picker("Paper", selection: $store.pastPaperPaperType) {
                        Text("P1").tag("1")
                        Text("P2").tag("2")
                    }
                    .pickerStyle(.segmented)
                    .onChange(of: store.pastPaperPaperType) { _, _ in
                        if let first = store.pastPaperTopics.first {
                            store.pastPaperTopicId = first.id
                        }
                        Task { await store.loadCurrentPages() }
                    }
                }
            }

            if store.materialMode == .papersByTopics, !store.pastPaperTopics.isEmpty {
                Picker("Topic", selection: $store.pastPaperTopicId) {
                    ForEach(store.pastPaperTopics) { topic in
                        Text(topic.displayName(lang: store.uiLang)).tag(topic.id)
                    }
                }
                .onChange(of: store.pastPaperTopicId) { _, _ in
                    Task { await store.loadCurrentPages() }
                }
            } else if !store.pastPaperYears.isEmpty {
                HStack {
                    Picker("Year", selection: $store.pastPaperYear) {
                        ForEach(store.pastPaperYears, id: \.self) { y in
                            Text(y).tag(y)
                        }
                    }
                    .onChange(of: store.pastPaperYear) { _, _ in
                        Task {
                            await store.loadPastPapersCatalog()
                            await store.loadCurrentPages()
                        }
                    }
                    Picker("Type", selection: $store.pastPaperYearType) {
                        ForEach(store.availableTypesForSelectedYear, id: \.self) { t in
                            Text(t.uppercased()).tag(t)
                        }
                    }
                    .pickerStyle(.segmented)
                    .frame(width: 130)
                    .onChange(of: store.pastPaperYearType) { _, _ in
                        Task { await store.loadCurrentPages() }
                    }
                }
            }
        }
    }

    private var pageSelector: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(store.t("page"))
                .font(.caption.bold())
                .foregroundStyle(palette.textSecondary)
            HStack(spacing: 4) {
                Button("-") { Task { await store.stepPage(delta: -1) } }
                    .buttonStyle(.bordered)
                Picker(store.t("page"), selection: Binding(
                    get: { store.selectedPageId },
                    set: { newPage in Task { await store.selectPage(newPage) } }
                )) {
                    let pages = store.activeViews == [.myPaper]
                        ? (1...max(1, store.myPaperPageCount)).map(String.init)
                        : store.availablePages
                    ForEach(pages, id: \.self) { p in
                        Text("\(p) / \(pages.count)").tag(p)
                    }
                }
                .labelsHidden()
                .frame(maxWidth: .infinity)
                Button("+") { Task { await store.stepPage(delta: 1) } }
                    .buttonStyle(.bordered)
            }
        }
    }

    private var displayModeSection: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(store.t("displayMode"))
                .font(.caption.bold())
                .foregroundStyle(palette.textSecondary)
            Picker(store.t("displayMode"), selection: $store.displayMode) {
                Text(store.t("paginated")).tag(DisplayMode.pagination)
                Text(store.t("scroll")).tag(DisplayMode.scrolling)
                Text(store.t("thumbs")).tag(DisplayMode.thumbnails)
            }
            .pickerStyle(.segmented)
        }
    }

    private var toolbarToggleRow: some View {
        Toggle(isOn: $store.bottomToolbarVisible) {
            Label(store.t("toolbar"), systemImage: "slider.horizontal.3")
                .font(.subheadline)
                .foregroundStyle(palette.text)
        }
        .toggleStyle(.switch)
    }

    private func scopeActionButtons(scope: ActionScope, cacheStatus: CacheStatus, disabled: Bool) -> some View {
        let isDownloadingThis = store.downloadProgress?.scope == scope
        let isCachingThis = store.cacheProgress?.scope == scope
        let downloadBusy = store.downloadProgress != nil
        let cacheBusy = store.cacheProgress != nil

        let downloadHelp: String
        let cacheHelp: String
        switch scope {
        case .subject:
            downloadHelp = store.t("downloadSubject")
            cacheHelp = store.t("cacheSubject")
        case .book:
            downloadHelp = store.t("downloadBook")
            cacheHelp = store.t("cacheBook")
        case .section:
            downloadHelp = store.t("downloadSection")
            cacheHelp = store.t("cacheSection")
        }

        let isCached = cacheStatus == .cached
        let isPartial = cacheStatus == .partial
        let cachedBg = store.theme == .dark ? Color.green.opacity(0.22) : Color(hex: "#e7f6ee")
        let cachedBorder = store.theme == .dark ? Color.green.opacity(0.55) : Color(hex: "#7fc9a0")
        let cachedFg = store.theme == .dark ? Color.green : Color(hex: "#2e9e5b")

        return HStack(spacing: 5) {
            // Download PDFs button (opens confirmation modal first)
            Button {
                store.requestDownloadPDFs(scope: scope)
            } label: {
                Group {
                    if isDownloadingThis {
                        ProgressView()
                            .controlSize(.mini)
                    } else {
                        Image(systemName: "arrow.down.to.line")
                            .font(.system(size: 13, weight: .semibold))
                    }
                }
                .foregroundStyle(palette.iconBtnText)
                .frame(width: 28, height: 28)
                .background(palette.themeActionBtnBg(store.theme))
                .clipShape(RoundedRectangle(cornerRadius: 8))
                .overlay(RoundedRectangle(cornerRadius: 8).stroke(palette.iconBtnBorder, lineWidth: 1))
            }
            .buttonStyle(.plain)
            .disabled(disabled || downloadBusy)
            .opacity((disabled || downloadBusy) && !isDownloadingThis ? 0.45 : 1)
            .help(downloadHelp)

            // Cache offline button (matches web app's cache icon + green check / partial dot)
            Button {
                store.openCacheManager(scope: scope)
            } label: {
                ZStack(alignment: .topTrailing) {
                    Group {
                        if isCachingThis {
                            ProgressView()
                                .controlSize(.mini)
                        } else if isCached {
                            Image(systemName: "checkmark.circle.fill")
                                .font(.system(size: 14, weight: .semibold))
                        } else {
                            Image(systemName: "tray.and.arrow.down")
                                .font(.system(size: 13, weight: .semibold))
                        }
                    }
                    .foregroundStyle(isCached ? cachedFg : palette.iconBtnText)
                    .frame(width: 28, height: 28)
                    .background(isCached ? cachedBg : palette.themeActionBtnBg(store.theme))
                    .clipShape(RoundedRectangle(cornerRadius: 8))
                    .overlay(
                        RoundedRectangle(cornerRadius: 8)
                            .stroke(isCached || isPartial ? cachedBorder : palette.iconBtnBorder, lineWidth: 1)
                    )

                    if isPartial && !isCachingThis {
                        Circle()
                            .fill(cachedFg)
                            .frame(width: 7, height: 7)
                            .offset(x: 2, y: -2)
                    }
                }
            }
            .buttonStyle(.plain)
            .disabled(disabled || cacheBusy)
            .opacity((disabled || cacheBusy) && !isCachingThis ? 0.45 : 1)
            .help(isCached ? store.t("cachedPages") : (isPartial ? store.t("partiallyCached") : cacheHelp))
        }
    }

    private func railScopeActionRow(scope: ActionScope, cacheStatus: CacheStatus, disabled: Bool) -> some View {
        scopeActionButtons(scope: scope, cacheStatus: cacheStatus, disabled: disabled)
            .frame(width: 64)
    }

    // MARK: - Collapsed Rail (88pt)

    private var collapsedRailBottomInset: CGFloat { 10 }

    private var collapsedRail: some View {
        GeometryReader { geo in
            ScrollView(.vertical, showsIndicators: true) {
                VStack(spacing: 6) {
                    // Expand Sidebar
                    Button {
                        withAnimation(.easeInOut(duration: 0.2)) {
                            store.sidebarState = .expanded
                        }
                    } label: {
                        Image(systemName: "chevron.right.2")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(palette.iconBtnText)
                            .frame(width: 64, height: 30)
                            .background(palette.iconBtnBg)
                            .clipShape(RoundedRectangle(cornerRadius: 10))
                            .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.iconBtnBorder, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                    .help(store.t("expandSidebar"))

                    // Theme + Hide Sidebar row
                    HStack(spacing: 6) {
                        Button {
                            store.theme = store.theme == .light ? .dark : .light
                        } label: {
                            Image(systemName: store.theme == .light ? "sun.max.fill" : "moon.fill")
                                .font(.caption)
                                .foregroundStyle(store.theme == .light ? Color.orange : palette.accent)
                                .frame(width: 29, height: 26)
                                .background(palette.iconBtnBg)
                                .clipShape(RoundedRectangle(cornerRadius: 8))
                                .overlay(RoundedRectangle(cornerRadius: 8).stroke(palette.iconBtnBorder, lineWidth: 1))
                        }
                        .buttonStyle(.plain)
                        .help(store.theme == .light ? store.t("darkTheme") : store.t("lightTheme"))

                        Button {
                            withAnimation(.easeInOut(duration: 0.2)) {
                                store.sidebarState = .hidden
                            }
                        } label: {
                            Image(systemName: "xmark")
                                .font(.caption.bold())
                                .foregroundStyle(.red)
                                .frame(width: 29, height: 26)
                                .background(palette.iconBtnBg)
                                .clipShape(RoundedRectangle(cornerRadius: 8))
                                .overlay(RoundedRectangle(cornerRadius: 8).stroke(palette.iconBtnBorder, lineWidth: 1))
                        }
                        .buttonStyle(.plain)
                        .help(store.t("closeSidebar"))
                    }

                    // Account / Logs / Logout + UI Language row
                    HStack(spacing: 6) {
                        Button {
                            showRailAccountPopover.toggle()
                        } label: {
                            Image(systemName: store.isAuthenticated ? "person.crop.circle.badge.checkmark" : "person.circle")
                                .font(.caption)
                                .foregroundStyle(store.isAuthenticated ? palette.accent : palette.iconBtnText)
                                .frame(width: 29, height: 26)
                                .background(palette.iconBtnBg)
                                .clipShape(RoundedRectangle(cornerRadius: 8))
                                .overlay(RoundedRectangle(cornerRadius: 8).stroke(palette.iconBtnBorder, lineWidth: 1))
                        }
                        .buttonStyle(.plain)
                        .popover(isPresented: $showRailAccountPopover, arrowEdge: .leading) {
                            railAccountPopover
                                .presentationBackground(popoverBg)
                                .presentationCompactAdaptation(.popover)
                        }

                        Button {
                            store.uiLang = store.uiLang == .en ? .tc : .en
                        } label: {
                            Text(store.uiLang.shortBadge)
                                .font(.caption2.bold())
                                .foregroundStyle(palette.iconBtnText)
                                .frame(width: 29, height: 26)
                                .background(palette.iconBtnBg)
                                .clipShape(RoundedRectangle(cornerRadius: 8))
                                .overlay(RoundedRectangle(cornerRadius: 8).stroke(palette.iconBtnBorder, lineWidth: 1))
                        }
                        .buttonStyle(.plain)
                        .help(store.t("uiLanguage"))
                    }

                    Divider().padding(.horizontal, 4)

                    // Subject (+ Subject Download/Cache inside popover)
                    Button {
                        showRailSubjectPopover.toggle()
                    } label: {
                        VStack(spacing: 1) {
                            Text(store.t("subject"))
                                .font(.system(size: 8, weight: .medium))
                                .opacity(0.8)
                            Text(store.currentSubject.shortCode)
                                .font(.caption.bold())
                                .lineLimit(1)
                                .minimumScaleFactor(0.7)
                        }
                        .frame(width: 64, height: 36)
                        .background(palette.accent)
                        .foregroundStyle(palette.accentText)
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                    }
                    .buttonStyle(.plain)
                    .popover(isPresented: $showRailSubjectPopover, arrowEdge: .leading) {
                        railSubjectPopover
                            .presentationBackground(popoverBg)
                            .presentationCompactAdaptation(.popover)
                    }

                    railScopeActionRow(
                        scope: .subject,
                        cacheStatus: store.subjectCacheStatus,
                        disabled: store.catalogChapters.isEmpty
                    )

                    // Material (Textbook / Intensive / PP-topics / PP-years)
                    Button {
                        showRailMaterialPopover.toggle()
                    } label: {
                        VStack(spacing: 1) {
                            Text(store.t("material"))
                                .font(.system(size: 8, weight: .medium))
                                .foregroundStyle(palette.textSecondary)
                            Text(materialShortBadge)
                                .font(.caption2.bold())
                                .foregroundStyle(palette.iconBtnText)
                                .lineLimit(1)
                        }
                        .frame(width: 64, height: 34)
                        .background(palette.iconBtnBg)
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                        .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.iconBtnBorder, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                    .popover(isPresented: $showRailMaterialPopover, arrowEdge: .leading) {
                        railMaterialPopover
                            .presentationBackground(popoverBg)
                            .presentationCompactAdaptation(.popover)
                    }

                    // Views (Multi-select popover with active count badge)
                    Button {
                        showRailViewPopover.toggle()
                    } label: {
                        ZStack(alignment: .topTrailing) {
                            VStack(spacing: 1) {
                                Image(systemName: "rectangle.split.2x1")
                                    .font(.system(size: 13, weight: .semibold))
                                Text(store.t("view"))
                                    .font(.system(size: 8, weight: .medium))
                            }
                            .foregroundStyle(palette.iconBtnText)
                            .frame(width: 64, height: 36)
                            .background(palette.iconBtnBg)
                            .clipShape(RoundedRectangle(cornerRadius: 10))
                            .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.iconBtnBorder, lineWidth: 1))

                            Text("\(store.activeViews.count)")
                                .font(.system(size: 9, weight: .bold))
                                .padding(.horizontal, 4)
                                .padding(.vertical, 1)
                                .background(palette.accent)
                                .foregroundStyle(palette.accentText)
                                .clipShape(Capsule())
                                .offset(x: 3, y: -3)
                        }
                    }
                    .buttonStyle(.plain)
                    .popover(isPresented: $showRailViewPopover, arrowEdge: .leading) {
                        railViewPopover
                            .presentationBackground(popoverBg)
                            .presentationCompactAdaptation(.popover)
                    }

                    // Combined Book + Section stepper (or Past Paper selector)
                    VStack(spacing: 2) {
                        if store.materialMode != .papersByTopics && store.materialMode != .papersByYears {
                            railStepperButton(systemName: "plus") {
                                Task { await store.stepCombinedBookSection(delta: 1) }
                            }
                        }

                        Button {
                            showRailSectionPopover.toggle()
                        } label: {
                            VStack(spacing: 0) {
                                Text(store.materialMode == .papersByTopics || store.materialMode == .papersByYears ? "PP" : store.t("bookSection"))
                                    .font(.system(size: 8, weight: .medium))
                                    .foregroundStyle(palette.textSecondary)
                                    .lineLimit(1)
                                    .minimumScaleFactor(0.7)
                                Text(railSectionBadge)
                                    .font(.caption.bold())
                                    .foregroundStyle(palette.iconBtnText)
                                    .lineLimit(1)
                            }
                            .frame(width: 56, height: 24)
                        }
                        .buttonStyle(.plain)
                        .popover(isPresented: $showRailSectionPopover, arrowEdge: .leading) {
                            railSectionPopover
                                .presentationBackground(popoverBg)
                                .presentationCompactAdaptation(.popover)
                        }

                        if store.materialMode != .papersByTopics && store.materialMode != .papersByYears {
                            railStepperButton(systemName: "minus") {
                                Task { await store.stepCombinedBookSection(delta: -1) }
                            }
                        }
                    }
                    .padding(.vertical, 4)
                    .padding(.horizontal, 4)
                    .frame(width: 64)
                    .background(palette.iconBtnBg)
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.iconBtnBorder, lineWidth: 1))

                    if store.materialMode == .papersByTopics || store.materialMode == .papersByYears {
                        railScopeActionRow(scope: .section, cacheStatus: store.sectionCacheStatus, disabled: false)
                    }

                    // Page stepper + Page picker popover
                    VStack(spacing: 2) {
                        railStepperButton(systemName: "plus") {
                            Task { await store.stepPage(delta: 1) }
                        }

                        Button {
                            showRailPagePopover.toggle()
                        } label: {
                            VStack(spacing: 0) {
                                Text(store.t("page"))
                                    .font(.system(size: 8, weight: .medium))
                                    .foregroundStyle(palette.textSecondary)
                                Text("\(store.selectedPageId)/\(railTotalPages)")
                                    .font(.system(size: 11, weight: .bold).monospacedDigit())
                                    .foregroundStyle(palette.iconBtnText)
                                    .lineLimit(1)
                                    .minimumScaleFactor(0.7)
                            }
                            .frame(width: 56, height: 24)
                        }
                        .buttonStyle(.plain)
                        .popover(isPresented: $showRailPagePopover, arrowEdge: .leading) {
                            railPagePopover
                                .presentationBackground(popoverBg)
                                .presentationCompactAdaptation(.popover)
                        }

                        railStepperButton(systemName: "minus") {
                            Task { await store.stepPage(delta: -1) }
                        }
                    }
                    .padding(.vertical, 4)
                    .padding(.horizontal, 4)
                    .frame(width: 64)
                    .background(palette.iconBtnBg)
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.iconBtnBorder, lineWidth: 1))

                    // Display Mode (Paginated / Scroll / Thumbs)
                    Button {
                        showRailDisplayPopover.toggle()
                    } label: {
                        VStack(spacing: 1) {
                            Image(systemName: displayModeIcon)
                                .font(.system(size: 12, weight: .semibold))
                            Text(displayModeShortLabel)
                                .font(.system(size: 8, weight: .medium))
                                .lineLimit(1)
                        }
                        .foregroundStyle(palette.iconBtnText)
                        .frame(width: 64, height: 34)
                        .background(palette.iconBtnBg)
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                        .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.iconBtnBorder, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                    .popover(isPresented: $showRailDisplayPopover, arrowEdge: .leading) {
                        railDisplayPopover
                            .presentationBackground(popoverBg)
                            .presentationCompactAdaptation(.popover)
                    }

                    // Bottom Toolbar toggle
                    Button {
                        store.bottomToolbarVisible.toggle()
                    } label: {
                        VStack(spacing: 1) {
                            Image(systemName: "slider.horizontal.3")
                                .font(.system(size: 13, weight: .semibold))
                            Text(store.t("toolbar"))
                                .font(.system(size: 8, weight: .medium))
                                .lineLimit(1)
                        }
                        .frame(width: 64, height: 34)
                        .background(store.bottomToolbarVisible ? palette.accent : palette.iconBtnBg)
                        .foregroundStyle(store.bottomToolbarVisible ? palette.accentText : palette.iconBtnText)
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                        .overlay(RoundedRectangle(cornerRadius: 10).stroke(store.bottomToolbarVisible ? Color.clear : palette.iconBtnBorder, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                }
                .padding(.top, 8)
                .padding(.bottom, collapsedRailBottomInset)
                .padding(.horizontal, 12)
                .frame(maxWidth: .infinity, minHeight: geo.size.height, alignment: .top)
            }
        }
        .frame(width: 88)
    }

    private func railStepperButton(systemName: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: systemName)
                .font(.caption2.bold())
                .foregroundStyle(palette.iconBtnText)
                .frame(width: 52, height: 18)
                .background(palette.themeActionBtnBg(store.theme))
                .clipShape(RoundedRectangle(cornerRadius: 6))
                .overlay(RoundedRectangle(cornerRadius: 6).stroke(palette.iconBtnBorder, lineWidth: 1))
        }
        .buttonStyle(.plain)
    }

    // MARK: - Collapsed Rail Badges & Popovers

    private var materialShortBadge: String {
        switch store.materialMode {
        case .textbook: return store.uiLang == .tc ? "課本" : "Text"
        case .inDepth: return store.uiLang == .tc ? "精讀" : "Int."
        case .papersByTopics: return "PP-T"
        case .papersByYears: return "PP-Y"
        }
    }

    private var railSectionBadge: String {
        if store.materialMode == .papersByYears {
            return store.pastPaperYear.isEmpty ? "—" : store.pastPaperYear
        }
        if store.materialMode == .papersByTopics {
            let topic = store.pastPaperTopics.first(where: { $0.id == store.pastPaperTopicId })?.section ?? "—"
            return "§\(topic)"
        }
        let book = store.selectedChapterId.isEmpty ? "—" : store.selectedChapterId.uppercased()
        return "\(book)·§\(store.currentSection?.section ?? "1")"
    }

    private var railTotalPages: Int {
        if store.activeViews == [.myPaper] {
            return max(1, store.myPaperPageCount)
        }
        return max(1, store.availablePages.count)
    }

    private var displayModeIcon: String {
        switch store.displayMode {
        case .pagination: return "doc.text"
        case .scrolling: return "arrow.up.and.down.text.horizontal"
        case .thumbnails: return "square.grid.2x2"
        }
    }

    private var displayModeShortLabel: String {
        switch store.displayMode {
        case .pagination: return store.t("paginated")
        case .scrolling: return store.t("scroll")
        case .thumbnails: return store.t("thumbs")
        }
    }

    private var railAccountPopover: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: store.isAuthenticated ? "person.crop.circle.badge.checkmark" : "person.circle")
                    .foregroundStyle(palette.accent)
                Text(store.isAuthenticated && !store.userId.isEmpty ? store.userId : store.t("dseLogin"))
                    .font(.subheadline.bold())
                    .foregroundStyle(popoverText)
            }
            Divider()
            if store.isAuthenticated {
                Button {
                    showRailAccountPopover = false
                    store.showActionLogs = true
                    Task { await store.loadActionLogs() }
                } label: {
                    Label(store.t("actionLogs"), systemImage: "list.bullet.rectangle")
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(9)
                        .background(popoverItemBg)
                        .clipShape(RoundedRectangle(cornerRadius: 8))
                }
                .buttonStyle(.plain)

                Button {
                    showRailAccountPopover = false
                    store.showServerSettings = true
                } label: {
                    Label(store.t("serverSettings"), systemImage: "gearshape")
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(9)
                        .background(popoverItemBg)
                        .clipShape(RoundedRectangle(cornerRadius: 8))
                }
                .buttonStyle(.plain)

                Button(role: .destructive) {
                    showRailAccountPopover = false
                    Task { await store.logoutWithAuthLogin() }
                } label: {
                    Label(store.t("logout"), systemImage: "rectangle.portrait.and.arrow.right")
                        .foregroundStyle(.red)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(9)
                        .background(Color.red.opacity(0.08))
                        .clipShape(RoundedRectangle(cornerRadius: 8))
                }
                .buttonStyle(.plain)
            } else {
                Button {
                    showRailAccountPopover = false
                    store.showServerSettings = true
                } label: {
                    Label(store.t("login"), systemImage: "lock.open")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
            }
        }
        .foregroundStyle(popoverText)
        .padding(14)
        .frame(width: 220)
    }

    private var railSubjectPopover: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(store.t("subject").uppercased())
                    .font(.caption.bold())
                    .foregroundStyle(.secondary)
                Spacer()
                scopeActionButtons(scope: .subject, cacheStatus: store.subjectCacheStatus, disabled: store.catalogChapters.isEmpty)
            }
            ForEach(SubjectDefinition.allSubjects) { subj in
                let isSelected = store.subjectId == subj.id
                Button {
                    showRailSubjectPopover = false
                    Task { await store.selectSubject(subj.id) }
                } label: {
                    HStack {
                        Text(store.uiLang == .tc ? subj.tcName : subj.enName)
                            .font(.subheadline.weight(isSelected ? .semibold : .regular))
                        Spacer()
                        if isSelected {
                            Image(systemName: "checkmark")
                                .font(.caption.bold())
                        }
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 9)
                    .background(isSelected ? palette.accent : popoverItemBg)
                    .foregroundStyle(isSelected ? palette.accentText : popoverText)
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                }
                .buttonStyle(.plain)
            }
        }
        .padding(14)
        .frame(width: 260)
    }

    private var railMaterialPopover: some View {
        let modes: [(MaterialMode, String)] = [
            (.textbook, store.t("textbook")),
            (.inDepth, store.t(store.currentSubject.inDepthLabelKey)),
            (.papersByTopics, store.t("papersByTopics")),
            (.papersByYears, store.t("papersByYears"))
        ]
        return VStack(alignment: .leading, spacing: 8) {
            Text(store.t("material").uppercased())
                .font(.caption.bold())
                .foregroundStyle(.secondary)
            ForEach(modes, id: \.0) { mode, label in
                if mode != .inDepth || store.currentSubject.hasInDepth {
                    let isSelected = store.materialMode == mode
                    Button {
                        store.materialMode = mode
                        showRailMaterialPopover = false
                        if mode == .papersByTopics || mode == .papersByYears {
                            store.activeViews.insert(.pastPaper)
                            Task {
                                await store.loadPastPapersCatalog()
                                await store.loadCurrentPages()
                            }
                        } else {
                            Task { await store.loadCurrentPages() }
                        }
                    } label: {
                        HStack {
                            Text(label)
                                .font(.subheadline.weight(isSelected ? .semibold : .regular))
                            Spacer()
                            if isSelected {
                                Image(systemName: "checkmark").font(.caption.bold())
                            }
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 9)
                        .background(isSelected ? palette.accent : popoverItemBg)
                        .foregroundStyle(isSelected ? palette.accentText : popoverText)
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .padding(14)
        .frame(width: 220)
    }

    private var railViewPopover: some View {
        let views: [(ViewPaneKind, String)] = [
            (.enStudent, store.t("enStudent")),
            (.tcStudent, store.t("tcStudent")),
            (.enTeacher, store.t("enTeacher")),
            (.tcTeacher, store.t("tcTeacher")),
            (.pastPaper, store.t("pastPaper")),
            (.ppRelated, store.t("ppRelated")),
            (.questions, store.t("questions")),
            (.answers, store.t("answers")),
            (.misc, store.t("misc")),
            (.myPaper, store.t("myPaper"))
        ]
        return VStack(alignment: .leading, spacing: 8) {
            Text(store.t("view").uppercased())
                .font(.caption.bold())
                .foregroundStyle(.secondary)
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)], spacing: 8) {
                ForEach(views, id: \.0) { kind, label in
                    let active = store.activeViews.contains(kind)
                    Button {
                        Task { await store.toggleView(kind) }
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: active ? "checkmark.square.fill" : "square")
                                .font(.caption)
                            Text(label)
                                .font(.caption.weight(.medium))
                                .lineLimit(1)
                            Spacer()
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 9)
                        .background(active ? palette.accent : popoverItemBg)
                        .foregroundStyle(active ? palette.accentText : popoverText)
                        .clipShape(RoundedRectangle(cornerRadius: 9))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .padding(14)
        .frame(width: 280)
    }

    private var railBookPopover: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(store.t("book").uppercased())
                    .font(.caption.bold())
                    .foregroundStyle(.secondary)
                Spacer()
            }
            ScrollView {
                VStack(spacing: 6) {
                    ForEach(store.catalogChapters) { ch in
                        let isSelected = store.selectedChapterId == ch.id
                        Button {
                            showRailBookPopover = false
                            Task { await store.selectChapter(ch.id) }
                        } label: {
                            HStack {
                                Text(ch.displayName(lang: store.uiLang))
                                    .font(.subheadline.weight(isSelected ? .semibold : .regular))
                                    .multilineTextAlignment(.leading)
                                Spacer()
                                if isSelected {
                                    Image(systemName: "checkmark").font(.caption.bold())
                                }
                            }
                            .padding(.horizontal, 12)
                            .padding(.vertical, 9)
                            .background(isSelected ? palette.accent : popoverItemBg)
                            .foregroundStyle(isSelected ? palette.accentText : popoverText)
                            .clipShape(RoundedRectangle(cornerRadius: 10))
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .frame(maxHeight: 360)
        }
        .padding(14)
        .frame(width: 300)
    }

    private var railSectionPopover: some View {
        VStack(alignment: .leading, spacing: 10) {
            if store.materialMode == .papersByTopics || store.materialMode == .papersByYears {
                HStack {
                    Text(store.t("pastPaper").uppercased())
                        .font(.caption.bold())
                        .foregroundStyle(.secondary)
                    Spacer()
                    scopeActionButtons(
                        scope: .section,
                        cacheStatus: store.sectionCacheStatus,
                        disabled: false
                    )
                }
                pastPaperSelectors
            } else {
                HStack {
                    Text(store.t("bookSection").uppercased())
                        .font(.caption.bold())
                        .foregroundStyle(.secondary)
                    Spacer()
                }
                ScrollView {
                    VStack(alignment: .leading, spacing: 10) {
                        ForEach(store.catalogChapters) { chapter in
                            Text(chapter.displayName(lang: store.uiLang))
                                .font(.caption.bold())
                                .foregroundStyle(.secondary)
                                .padding(.horizontal, 4)
                            VStack(spacing: 6) {
                                ForEach(chapter.contents ?? []) { sec in
                                    let isSelected = store.selectedChapterId == chapter.id && store.selectedSectionId == sec.id
                                    Button {
                                        showRailSectionPopover = false
                                        Task { await store.selectCombinedBookSection(chapterId: chapter.id, sectionId: sec.id) }
                                    } label: {
                                        HStack {
                                            Text(sec.displayName(lang: store.uiLang))
                                                .font(.subheadline.weight(isSelected ? .semibold : .regular))
                                                .multilineTextAlignment(.leading)
                                            Spacer()
                                            if isSelected {
                                                Image(systemName: "checkmark").font(.caption.bold())
                                            }
                                        }
                                        .padding(.horizontal, 12)
                                        .padding(.vertical, 9)
                                        .background(isSelected ? palette.accent : popoverItemBg)
                                        .foregroundStyle(isSelected ? palette.accentText : popoverText)
                                        .clipShape(RoundedRectangle(cornerRadius: 10))
                                    }
                                    .buttonStyle(.plain)
                                }
                            }
                        }
                    }
                }
                .frame(maxHeight: 380)
            }
        }
        .foregroundStyle(popoverText)
        .padding(14)
        .frame(width: 320)
    }

    private var railPagePopover: some View {
        let pages = store.activeViews == [.myPaper]
            ? (1...max(1, store.myPaperPageCount)).map(String.init)
            : store.availablePages
        return VStack(alignment: .leading, spacing: 10) {
            Text("\(store.t("page").uppercased()) (\(store.selectedPageId) / \(pages.count))")
                .font(.caption.bold())
                .foregroundStyle(.secondary)
            ScrollView {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: 5), spacing: 6) {
                    ForEach(pages, id: \.self) { p in
                        let isSelected = p == store.selectedPageId
                        Button {
                            showRailPagePopover = false
                            Task { await store.selectPage(p) }
                        } label: {
                            Text(p)
                                .font(.caption.bold().monospacedDigit())
                                .frame(maxWidth: .infinity, minHeight: 34)
                                .background(isSelected ? palette.accent : popoverItemBg)
                                .foregroundStyle(isSelected ? palette.accentText : popoverText)
                                .clipShape(RoundedRectangle(cornerRadius: 8))
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .frame(maxHeight: 300)
        }
        .padding(14)
        .frame(width: 270)
    }

    private var railDisplayPopover: some View {
        let modes: [(DisplayMode, String, String)] = [
            (.pagination, store.t("paginated"), "doc.text"),
            (.scrolling, store.t("scroll"), "arrow.up.and.down.text.horizontal"),
            (.thumbnails, store.t("thumbs"), "square.grid.2x2")
        ]
        return VStack(alignment: .leading, spacing: 8) {
            Text(store.t("displayMode").uppercased())
                .font(.caption.bold())
                .foregroundStyle(.secondary)
            ForEach(modes, id: \.0) { mode, label, icon in
                let isSelected = store.displayMode == mode
                Button {
                    store.displayMode = mode
                    showRailDisplayPopover = false
                } label: {
                    HStack(spacing: 10) {
                        Image(systemName: icon)
                            .frame(width: 18)
                        Text(label)
                            .font(.subheadline.weight(isSelected ? .semibold : .regular))
                        Spacer()
                        if isSelected {
                            Image(systemName: "checkmark").font(.caption.bold())
                        }
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 9)
                    .background(isSelected ? palette.accent : popoverItemBg)
                    .foregroundStyle(isSelected ? palette.accentText : popoverText)
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                }
                .buttonStyle(.plain)
            }
        }
        .padding(14)
        .frame(width: 210)
    }
}
