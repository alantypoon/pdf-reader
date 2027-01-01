import Foundation
import Combine

public enum CacheStatus: Sendable, Equatable {
    case none
    case partial
    case cached
}

public enum ActionScope: String, Sendable, Equatable {
    case section
    case book
    case subject
}

public struct CacheProgressState: Sendable, Equatable {
    public let scope: ActionScope
    public let label: String
    public let done: Int
    public let total: Int
    public let stored: Int
}

public struct DownloadProgressState: Sendable, Equatable {
    public let scope: ActionScope
    public let label: String
    public let done: Int
    public let total: Int
    public let bytes: Int
}

public struct ExportedZipPayload: Identifiable, Sendable {
    public let id = UUID()
    public let filename: String
    public let data: Data
}

public struct CacheSectionOption: Identifiable, Hashable, Sendable {
    public var id: String { fileKey }
    public let fileKey: String
    public let title: String
}

public struct CombinedBookSectionItem: Identifiable, Hashable, Sendable {
    public var id: String { "\(chapterId)::\(sectionId)" }
    public let chapterId: String
    public let sectionId: String
    public let fileKey: String
    public let bookLabel: String
    public let sectionLabel: String

    public var menuLabel: String {
        "\(chapterId.uppercased()) · \(sectionLabel)"
    }
}

public struct CacheBookSectionOption: Identifiable, Hashable, Sendable {
    public var id: String { "\(chapterId)::\(fileKey)" }
    public let chapterId: String
    public let fileKey: String
    public let title: String
}

@MainActor
public final class ReaderStore: ObservableObject {
    // MARK: - Connection & User
    @Published public var serverURLString: String {
        didSet { UserDefaults.standard.set(serverURLString, forKey: "pdfReaderBaseURL") }
    }
    @Published public var username: String {
        didSet { UserDefaults.standard.set(username, forKey: "pdfReaderUsername") }
    }
    @Published public var password: String = ""
    @Published public var userId: String = ""
    @Published public var isAuthenticated: Bool = false
    @Published public var isLoggingIn: Bool = false
    @Published public var connectionError: String?

    // MARK: - Preferences & Layout
    @Published public var uiLang: UILanguage = .en {
        didSet { UserDefaults.standard.set(uiLang.rawValue, forKey: "pdfReaderUILang") }
    }
    @Published public var theme: AppThemeMode = .light {
        didSet { UserDefaults.standard.set(theme.rawValue, forKey: "pdfReaderTheme") }
    }
    @Published public var sidebarState: SidebarState = .expanded
    @Published public var sidebarWidth: Double = 360 {
        didSet { UserDefaults.standard.set(sidebarWidth, forKey: "pdfReaderSidebarWidth") }
    }
    @Published public var drawerWidth: Double = 500 {
        didSet { UserDefaults.standard.set(drawerWidth, forKey: "pdfReaderAiDrawerWidth") }
    }
    @Published public var drawerFontSize: Double = 14 {
        didSet { UserDefaults.standard.set(drawerFontSize, forKey: "pdfReaderDrawerFontSize") }
    }
    @Published public var bottomToolbarVisible: Bool = true
    @Published public var activeDrawer: RightDrawerKind? = nil
    @Published public var lastStudyAction: StudyAction = .ai
    @Published public var isFullscreen: Bool = false

    // MARK: - Selection State
    @Published public var subjectId: String = "biology-oup"
    @Published public var materialMode: MaterialMode = .textbook
    @Published public var activeViews: Set<ViewPaneKind> = [.enStudent]
    @Published public var displayMode: DisplayMode = .pagination
    @Published public var thumbCols: Int = 3

    @Published public var catalogBooks: [String] = []
    @Published public var catalogChapters: [CatalogChapter] = []
    @Published public var catalogCache: [String: [CatalogChapter]] = [:]
    @Published public var selectedBookId: String = "1a"
    @Published public var selectedChapterId: String = ""
    @Published public var selectedSectionId: String = ""
    @Published public var selectedPageId: String = "1"
    @Published public var availablePages: [String] = ["1"]

    // Past Papers
    @Published public var pastPapersCatalog: PastPapersCatalogResponse?
    @Published public var pastPaperLang: String = "en"
    @Published public var pastPaperTopicId: String = ""
    @Published public var pastPaperPaperType: String = "1"
    @Published public var pastPaperYear: String = ""
    @Published public var pastPaperYearType: String = "p1"
    @Published public var ppVideos: [PpVideoSection] = []

    // Other Resources
    @Published public var otherResources = OtherLearningResourcesResponse()
    @Published public var selectedOtherResourceIdByCategory: [ViewPaneKind: String] = [:]

    // My Paper
    @Published public var myPaperPageCount: Int = 1

    // Page Images per View (all pages of the currently loaded section)
    @Published public var paneImages: [ViewPaneKind: [PageImageItem]] = [:]
    @Published public var panePdfURLs: [ViewPaneKind: String] = [:]
    @Published public var isLoadingPages: Bool = false

    // MARK: - Zoom & Scroll
    @Published public var zoomByBucket: [ZoomBucket: Double] = [
        .textbook: 1.0,
        .pastPaper: 1.0,
        .myPaper: 1.0
    ]
    @Published public var fitModeByBucket: [ZoomBucket: ZoomFitMode] = [
        .textbook: .none,
        .pastPaper: .none,
        .myPaper: .none
    ]
    /// Last scroll offset used for bookmarks. Not `@Published` so live scrolling
    /// never invalidates the SwiftUI tree.
    public var scrollTop: Double = 0
    public var scrollLeft: Double = 0
    /// True while a native pane is tracking or decelerating. Not `@Published`.
    public private(set) var isLivePageScroll = false
    private var pendingRemarksReloadAfterScroll = false
    private var pendingLocalDeleteIds: Set<String> = []
    private var remarksMutationVersion: Int = 0
    private var pendingSelectedPageId: String?

    // MARK: - Annotations
    @Published public var activeTool: AnnotationTool = .hand
    @Published public var activeColorHex: String = PopularColors.defaultHex
    @Published public var lineWidth: Double = 3.0
    @Published public var remarks: [AnnotationRemark] = []
    @Published public var undoCount: Int = 0
    @Published public var redoCount: Int = 0
    @Published public var selectedTextRemarkId: String? = nil

    // MARK: - Drawers State
    // AI
    @Published public var aiContent: AIContentEnvelope? = nil
    @Published public var aiLangTab: String = "en"
    @Published public var isLoadingAI: Bool = false
    @Published public var isGeneratingAI: Bool = false
    @Published public var aiError: String? = nil
    @Published public var quizSelections: [String: Int] = [:]
    @Published public var flippedCards: Set<String> = []

    // Search
    @Published public var searchQuery: String = ""
    @Published public var searchScopePage: Bool = false
    @Published public var searchScopeSection: Bool = false
    @Published public var searchWholeWord: Bool = false
    @Published public var searchSubjects: Set<String> = Set(SubjectDefinition.allSubjects.map(\.id))
    @Published public var searchResults: [SearchResultItem] = []
    @Published public var searchHasMore: Bool = false
    @Published public var isSearching: Bool = false
    @Published public var isLoadingMoreSearch: Bool = false
    private var searchDebounceTask: Task<Void, Never>?

    // Bookmarks
    @Published public var bookmarks: [BookmarkItem] = []
    @Published public var bookmarksTotal: Int = 0
    @Published public var bookmarkSort: String = "time"
    @Published public var bookmarkOrder: String = "desc"
    @Published public var bookmarkFilterText: String = ""
    @Published public var bookmarkSubjects: Set<String> = Set(SubjectDefinition.allSubjects.map(\.id))
    @Published public var bookmarkTextExtracts: [String: String] = [:]
    @Published public var isLoadingBookmarks: Bool = false
    @Published public var isLoadingMoreBookmarks: Bool = false

    // Action Logs
    @Published public var actionLogs: [UserActionLogItem] = []
    @Published public var actionLogsCursor: String? = nil
    @Published public var isLoadingLogs: Bool = false

    // Audio & Resource Modal
    @Published public var floatingAudioURL: URL? = nil
    @Published public var floatingAudioTitle: String? = nil
    @Published public var resourceModalURL: URL? = nil
    @Published public var resourceModalTitle: String? = nil

    // Modals & Alerts
    @Published public var showServerSettings: Bool = false
    @Published public var showCacheManager: Bool = false
    @Published public var cacheManagerInitialScope: ActionScope = .section
    @Published public var showActionLogs: Bool = false
    @Published public var showCopyDialog: Bool = false
    @Published public var showEraseDialog: Bool = false
    @Published public var statusToast: String? = nil

    // Cache & Download Status / Progress
    @Published public var sectionCacheStatus: CacheStatus = .none
    @Published public var bookCacheStatus: CacheStatus = .none
    @Published public var subjectCacheStatus: CacheStatus = .none
    @Published public var cacheProgress: CacheProgressState? = nil
    @Published public var downloadProgress: DownloadProgressState? = nil
    @Published public var pendingDownloadConfirmScope: ActionScope? = nil
    @Published public var pendingZipExport: ExportedZipPayload? = nil
    private var cacheTask: Task<Void, Never>?
    private var downloadTask: Task<Void, Never>?

    // Persistence (MongoDB user-selects)
    @Published public var savedSelectionsBySubject: [String: SubjectSelectionState] = [:]
    private var hasLoadedUserState: Bool = false
    private var isRestoringUserState: Bool = false
    private var saveUserStateTask: Task<Void, Never>?
    private var pageChangeTask: Task<Void, Never>?
    private var persistenceCancellables = Set<AnyCancellable>()

    // Services
    public let api: APIClient
    public let queue: AnnotationQueue
    public let pageCache: PageCache
    public let scrollSync = TextbookScrollSyncCoordinator()

    public init() {
        let savedURL = UserDefaults.standard.string(forKey: "pdfReaderBaseURL") ?? APIClient.defaultBaseURL.absoluteString
        let savedUser = UserDefaults.standard.string(forKey: "pdfReaderUsername") ?? ""
        self.serverURLString = savedURL
        self.username = savedUser
        if let rawLang = UserDefaults.standard.string(forKey: "pdfReaderUILang"), let l = UILanguage(rawValue: rawLang) {
            self.uiLang = l
        }
        if let rawTheme = UserDefaults.standard.string(forKey: "pdfReaderTheme"), let t = AppThemeMode(rawValue: rawTheme) {
            self.theme = t
        }
        let savedSW = UserDefaults.standard.double(forKey: "pdfReaderSidebarWidth")
        if savedSW >= 240 { self.sidebarWidth = savedSW }
        let savedDW = UserDefaults.standard.double(forKey: "pdfReaderAiDrawerWidth")
        if savedDW >= 300 { self.drawerWidth = savedDW }
        let savedFS = UserDefaults.standard.double(forKey: "pdfReaderDrawerFontSize")
        if savedFS >= 10 && savedFS <= 28 { self.drawerFontSize = savedFS }

        let url = URL(string: savedURL) ?? APIClient.defaultBaseURL
        let client = APIClient(baseURL: url)
        self.api = client
        self.queue = AnnotationQueue(apiClient: client)
        self.pageCache = PageCache()
        self.scrollSync.onVisiblePageIndexChanged = { [weak self] newIndex in
            guard let self else { return }
            let targetPage = String(newIndex + 1)
            guard self.availablePages.contains(targetPage) else { return }
            if self.isLivePageScroll {
                if self.selectedPageId != targetPage {
                    self.pendingSelectedPageId = targetPage
                    self.pendingRemarksReloadAfterScroll = true
                }
                return
            }
            guard self.selectedPageId != targetPage else { return }
            self.selectedPageId = targetPage
            self.refreshAnnotationCounts()
            self.scheduleRemarksReloadAfterPageChange()
        }
        self.scrollSync.onScrollStateChanged = { [weak self] _ in
            guard let self, !self.isLivePageScroll else { return }
            self.scheduleSaveUserState()
        }
        setupPersistenceObservers()
    }

    // MARK: - Database Preference & Selection Persistence

    private func setupPersistenceObservers() {
        let triggers: [AnyPublisher<Void, Never>] = [
            $uiLang.map { _ in () }.eraseToAnyPublisher(),
            $theme.map { _ in () }.eraseToAnyPublisher(),
            $sidebarState.map { _ in () }.eraseToAnyPublisher(),
            $sidebarWidth.map { _ in () }.eraseToAnyPublisher(),
            $drawerWidth.map { _ in () }.eraseToAnyPublisher(),
            $drawerFontSize.map { _ in () }.eraseToAnyPublisher(),
            $bottomToolbarVisible.map { _ in () }.eraseToAnyPublisher(),
            $materialMode.map { _ in () }.eraseToAnyPublisher(),
            $activeViews.map { _ in () }.eraseToAnyPublisher(),
            $displayMode.map { _ in () }.eraseToAnyPublisher(),
            $thumbCols.map { _ in () }.eraseToAnyPublisher(),
            $zoomByBucket.map { _ in () }.eraseToAnyPublisher(),
            $fitModeByBucket.map { _ in () }.eraseToAnyPublisher(),
            $activeTool.map { _ in () }.eraseToAnyPublisher(),
            $activeColorHex.map { _ in () }.eraseToAnyPublisher(),
            $lineWidth.map { _ in () }.eraseToAnyPublisher(),
            $aiLangTab.map { _ in () }.eraseToAnyPublisher(),
            $lastStudyAction.map { _ in () }.eraseToAnyPublisher(),
            $searchScopePage.map { _ in () }.eraseToAnyPublisher(),
            $searchScopeSection.map { _ in () }.eraseToAnyPublisher(),
            $searchWholeWord.map { _ in () }.eraseToAnyPublisher(),
            $searchSubjects.map { _ in () }.eraseToAnyPublisher(),
            $bookmarkSort.map { _ in () }.eraseToAnyPublisher(),
            $bookmarkOrder.map { _ in () }.eraseToAnyPublisher(),
            $bookmarkSubjects.map { _ in () }.eraseToAnyPublisher(),
            $subjectId.map { _ in () }.eraseToAnyPublisher(),
            $selectedChapterId.map { _ in () }.eraseToAnyPublisher(),
            $selectedSectionId.map { _ in () }.eraseToAnyPublisher(),
            $selectedPageId.map { _ in () }.eraseToAnyPublisher(),
            $pastPaperLang.map { _ in () }.eraseToAnyPublisher(),
            $pastPaperPaperType.map { _ in () }.eraseToAnyPublisher(),
            $pastPaperTopicId.map { _ in () }.eraseToAnyPublisher(),
            $pastPaperYear.map { _ in () }.eraseToAnyPublisher(),
            $pastPaperYearType.map { _ in () }.eraseToAnyPublisher()
        ]

        Publishers.MergeMany(triggers)
            .dropFirst()
            .sink { [weak self] _ in
                guard let self, !self.isLivePageScroll else { return }
                self.scheduleSaveUserState()
            }
            .store(in: &persistenceCancellables)
    }

    public func currentPreferencesSnapshot() -> UserPreferencesState {
        UserPreferencesState(
            uiLanguage: uiLang.rawValue,
            theme: theme.rawValue,
            sidebarState: sidebarState.rawValue,
            sidebarWidth: sidebarWidth,
            drawerWidth: drawerWidth,
            drawerFontSize: drawerFontSize,
            bottomToolbarVisible: bottomToolbarVisible,
            materialMode: materialMode.rawValue,
            selectedViews: orderedActiveViews.map(\.rawValue),
            displayMode: displayMode.rawValue,
            thumbCols: thumbCols,
            zoomByBucket: Dictionary(uniqueKeysWithValues: zoomByBucket.map { ($0.key.rawValue, $0.value) }),
            fitModeByBucket: Dictionary(uniqueKeysWithValues: fitModeByBucket.map { ($0.key.rawValue, $0.value.rawValue) }),
            activeTool: activeTool.rawValue,
            activeColorHex: activeColorHex,
            lineWidth: lineWidth,
            aiLangTab: aiLangTab,
            searchScopePage: searchScopePage,
            searchScopeSection: searchScopeSection,
            searchWholeWord: searchWholeWord,
            searchSubjects: Array(searchSubjects).sorted(),
            bookmarkSort: bookmarkSort,
            bookmarkOrder: bookmarkOrder,
            bookmarkSubjects: Array(bookmarkSubjects).sorted()
        )
    }

    public func applyUserSelectsResponse(_ resp: UserSelectsResponse) {
        if let selections = resp.selections {
            self.savedSelectionsBySubject = selections
        }
        if let lastActionRaw = resp.lastStudyAction, let action = StudyAction(rawValue: lastActionRaw) {
            self.lastStudyAction = action
        }
        if let lastSubj = resp.lastSubjectId,
           !lastSubj.isEmpty,
           SubjectDefinition.allSubjects.contains(where: { $0.id == lastSubj }) {
            self.subjectId = lastSubj
        }

        if let prefs = resp.preferences {
            if let v = prefs.uiLanguage, let l = UILanguage(rawValue: v) { self.uiLang = l }
            if let v = prefs.theme, let t = AppThemeMode(rawValue: v) { self.theme = t }
            if let v = prefs.sidebarState, let s = SidebarState(rawValue: v) { self.sidebarState = s }
            if let v = prefs.sidebarWidth, v >= 240 && v <= 600 { self.sidebarWidth = v }
            if let v = prefs.drawerWidth, v >= 300 && v <= 800 { self.drawerWidth = v }
            if let v = prefs.drawerFontSize, v >= 10 && v <= 28 { self.drawerFontSize = v }
            if let v = prefs.bottomToolbarVisible { self.bottomToolbarVisible = v }
            if let v = prefs.materialMode, let m = MaterialMode(rawValue: v) { self.materialMode = m }
            if let views = prefs.selectedViews {
                let parsed = Set(views.compactMap(ViewPaneKind.init(rawValue:)))
                if !parsed.isEmpty { self.activeViews = parsed }
            }
            if let v = prefs.displayMode, let d = DisplayMode(rawValue: v) { self.displayMode = d }
            if let v = prefs.thumbCols, v >= 1 && v <= 8 { self.thumbCols = v }
            if let zooms = prefs.zoomByBucket {
                for (k, val) in zooms {
                    if let bucket = ZoomBucket(rawValue: k) {
                        self.zoomByBucket[bucket] = min(5.0, max(0.1, val))
                    }
                }
            }
            if let fits = prefs.fitModeByBucket {
                for (k, val) in fits {
                    if let bucket = ZoomBucket(rawValue: k), let fit = ZoomFitMode(rawValue: val) {
                        self.fitModeByBucket[bucket] = fit
                    }
                }
            }
            if let v = prefs.activeTool, let tool = AnnotationTool(rawValue: v) { self.activeTool = tool }
            if let v = prefs.activeColorHex, !v.isEmpty { self.activeColorHex = v }
            if let v = prefs.lineWidth, v >= 1 && v <= 10 { self.lineWidth = v }
            if let v = prefs.aiLangTab, v == "en" || v == "zh" { self.aiLangTab = v }
            if let v = prefs.searchScopePage { self.searchScopePage = v }
            if let v = prefs.searchScopeSection { self.searchScopeSection = v }
            if let v = prefs.searchWholeWord { self.searchWholeWord = v }
            if let arr = prefs.searchSubjects, !arr.isEmpty { self.searchSubjects = Set(arr) }
            if let v = prefs.bookmarkSort, !v.isEmpty { self.bookmarkSort = v }
            if let v = prefs.bookmarkOrder, !v.isEmpty { self.bookmarkOrder = v }
            if let arr = prefs.bookmarkSubjects, !arr.isEmpty { self.bookmarkSubjects = Set(arr) }
        }
    }

    private func loadUserStateFromDatabase() async {
        guard isAuthenticated, !userId.isEmpty else { return }
        isRestoringUserState = true
        if let resp = try? await api.fetchUserSelects(userId: userId) {
            applyUserSelectsResponse(resp)
        }
    }

    public func beginLivePageScroll() {
        isLivePageScroll = true
    }

    public func endLivePageScroll() {
        guard isLivePageScroll || pendingRemarksReloadAfterScroll || pendingSelectedPageId != nil else { return }
        isLivePageScroll = false
        if let pending = pendingSelectedPageId {
            pendingSelectedPageId = nil
            if selectedPageId != pending {
                selectedPageId = pending
            }
            refreshAnnotationCounts()
        }
        scheduleSaveUserState()
        guard pendingRemarksReloadAfterScroll else { return }
        pendingRemarksReloadAfterScroll = false
        scheduleRemarksReloadAfterPageChange()
    }

    private func scheduleRemarksReloadAfterPageChange() {
        pageChangeTask?.cancel()
        pageChangeTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 140_000_000)
            guard let self, !Task.isCancelled else { return }
            await self.loadRemarks()
            if self.activeDrawer == .ai {
                await self.loadAIContent()
            }
        }
    }

    public func scheduleSaveUserState() {
        guard hasLoadedUserState, !isRestoringUserState, isAuthenticated, !userId.isEmpty, !selectedChapterId.isEmpty else {
            return
        }
        // Keep local in-memory cache per subject updated immediately
        let currentSel = SubjectSelectionState(
            bookId: selectedChapterId,
            sectionId: currentSection?.fileKey ?? "1",
            pageId: selectedPageId,
            physicsChapterId: subjectId == "physics-oup" ? selectedChapterId : "",
            pastPaperYear: pastPaperYear.isEmpty ? nil : pastPaperYear,
            pastPaperLanguage: pastPaperLang,
            pastPaperYearType: pastPaperYearType,
            pastPaperPaperType: pastPaperPaperType,
            pastPaperTopicId: pastPaperTopicId.isEmpty ? nil : pastPaperTopicId,
            scrollFractionY: scrollSync.lastState.fractionY,
            scrollFractionX: scrollSync.lastState.fractionX
        )
        savedSelectionsBySubject[subjectId] = currentSel

        saveUserStateTask?.cancel()
        saveUserStateTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 350_000_000)
            guard let self, !Task.isCancelled else { return }
            await self.flushSaveUserStateNow()
        }
    }

    public func flushSaveUserStateNow() async {
        guard hasLoadedUserState, !isRestoringUserState, isAuthenticated, !userId.isEmpty, !selectedChapterId.isEmpty else {
            return
        }
        saveUserStateTask?.cancel()
        saveUserStateTask = nil

        let payload = SaveUserSelectsPayload(
            userId: userId,
            lastSubjectId: subjectId,
            subjectId: subjectId,
            bookId: selectedChapterId,
            sectionId: currentSection?.fileKey ?? "1",
            pageId: selectedPageId,
            physicsChapterId: subjectId == "physics-oup" ? selectedChapterId : "",
            pastPaperYear: pastPaperYear.isEmpty ? nil : pastPaperYear,
            pastPaperLanguage: pastPaperLang,
            pastPaperYearType: pastPaperYearType,
            pastPaperPaperType: pastPaperPaperType,
            pastPaperTopicId: pastPaperTopicId.isEmpty ? nil : pastPaperTopicId,
            scrollFractionY: scrollSync.lastState.fractionY,
            scrollFractionX: scrollSync.lastState.fractionX,
            lastStudyAction: lastStudyAction.rawValue,
            preferences: currentPreferencesSnapshot()
        )
        try? await api.saveUserSelects(payload)
    }

    public func t(_ key: String) -> String {
        L10n.t(key, lang: uiLang)
    }

    public var currentSubject: SubjectDefinition {
        SubjectDefinition.allSubjects.first { $0.id == subjectId } ?? SubjectDefinition.allSubjects[0]
    }

    public var currentChapter: CatalogChapter? {
        catalogChapters.first { $0.id == selectedChapterId }
    }

    public var currentSections: [CatalogSection] {
        currentChapter?.contents ?? []
    }

    public var currentSection: CatalogSection? {
        currentSections.first { $0.id == selectedSectionId }
    }

    public var combinedBookSectionItems: [CombinedBookSectionItem] {
        catalogChapters.flatMap { chapter in
            (chapter.contents ?? []).map { section in
                CombinedBookSectionItem(
                    chapterId: chapter.id,
                    sectionId: section.id,
                    fileKey: section.fileKey,
                    bookLabel: chapter.displayName(lang: uiLang),
                    sectionLabel: section.displayName(lang: uiLang)
                )
            }
        }
    }

    public var currentCombinedBookSectionId: String {
        guard !selectedChapterId.isEmpty, !selectedSectionId.isEmpty else { return "" }
        return "\(selectedChapterId)::\(selectedSectionId)"
    }

    public var currentCombinedBookSectionLabel: String {
        let book = selectedChapterId.isEmpty ? "—" : selectedChapterId.uppercased()
        let section = currentSection?.displayName(lang: uiLang) ?? "—"
        return "\(book) · \(section)"
    }

    public var cacheBookSectionOptions: [CacheBookSectionOption] {
        catalogChapters.flatMap { chapter in
            cacheSectionOptions(chapterId: chapter.id).map { option in
                CacheBookSectionOption(
                    chapterId: chapter.id,
                    fileKey: option.fileKey,
                    title: "\(chapter.id.uppercased()) · \(option.title)"
                )
            }
        }
    }

    public var selectedPageIndex: Int {
        max(0, (Int(selectedPageId) ?? 1) - 1)
    }

    public var pastPaperTopics: [CatalogSection] {
        (pastPapersCatalog?.byTopics?.contents ?? []).filter { item in
            let langMatch = (item.lang == nil || item.lang == pastPaperLang)
            let paperMatch = (item.paper == nil || item.paper == pastPaperPaperType)
            return langMatch && paperMatch
        }
    }

    public var pastPaperYears: [String] {
        let keys = pastPapersCatalog?.byYears?.availableTypesByYear?.keys.sorted(by: >) ?? []
        if !keys.isEmpty { return keys }
        let fromContents = Set((pastPapersCatalog?.byYears?.contents ?? []).compactMap(\.year))
        return fromContents.sorted(by: >)
    }

    public var availableTypesForSelectedYear: [String] {
        pastPapersCatalog?.byYears?.availableTypesByYear?[pastPaperYear] ?? ["p1", "p2", "ans"]
    }

    public var currentZoomBucket: ZoomBucket {
        activeViews.first?.zoomBucket ?? .textbook
    }

    public var currentZoom: Double {
        get { zoomByBucket[currentZoomBucket] ?? 1.0 }
        set { zoomByBucket[currentZoomBucket] = min(5.0, max(0.1, newValue)) }
    }

    public var currentFitMode: ZoomFitMode {
        get { fitModeByBucket[currentZoomBucket] ?? .none }
        set { fitModeByBucket[currentZoomBucket] = newValue }
    }

    public func applyPinchZoom(_ zoom: Double) {
        currentFitMode = .none
        currentZoom = zoom
    }

    public var orderedActiveViews: [ViewPaneKind] {
        ViewPaneKind.allCases.filter { activeViews.contains($0) }
    }

    public var currentRemarksForPage: [AnnotationRemark] {
        remarks.filter { ($0.pageId ?? selectedPageId) == selectedPageId }
    }

    private var currentPageRedo: [RedoEntry] = []

    private var annotationBookId: String {
        selectedBookId.isEmpty ? selectedChapterId : selectedBookId
    }

    private var annotationSectionId: String {
        currentSection?.fileKey ?? "1"
    }

    public func refreshAnnotationCounts() {
        undoCount = currentRemarksForPage.count
        redoCount = currentPageRedo.count
    }

    // MARK: - Connection & Auth-Login

    public func connectAndLoad() async {
        guard let url = URL(string: serverURLString.trimmingCharacters(in: .whitespacesAndNewlines)) else {
            connectionError = "Invalid server URL"
            return
        }
        await api.configure(baseURL: url)
        connectionError = nil

        do {
            let session = try await api.fetchSessionUser()
            let trimmed = (session.userId ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
                self.userId = trimmed
                self.isAuthenticated = true
                self.showServerSettings = false
            } else {
                // Direct localhost:3007 without nginx auth-login returns empty userId
                self.userId = ""
                self.isAuthenticated = false
            }
        } catch APIError.authenticationRequired {
            self.userId = ""
            self.isAuthenticated = false
            self.connectionError = t("loginRequired")
            self.showServerSettings = true
            return
        } catch {
            self.connectionError = error.localizedDescription
            return
        }

        if isAuthenticated {
            await loadUserStateFromDatabase()
        }
        selectedChapterId = ""
        selectedSectionId = ""
        await loadCatalog()
        if materialMode == .papersByTopics || materialMode == .papersByYears {
            await loadPastPapersCatalog()
        }
        await loadOtherResources()
        isRestoringUserState = false
        hasLoadedUserState = isAuthenticated
    }

    public func loginWithAuthLogin() async -> Bool {
        guard let url = URL(string: serverURLString.trimmingCharacters(in: .whitespacesAndNewlines)) else {
            connectionError = "Invalid server URL"
            return false
        }
        isLoggingIn = true
        connectionError = nil
        defer { isLoggingIn = false }

        await api.configure(baseURL: url)
        do {
            let confirmedUser = try await api.loginWithAuthLogin(username: username, password: password)
            self.userId = confirmedUser
            self.isAuthenticated = true
            self.password = ""
            self.connectionError = nil
            self.showServerSettings = false
            await loadUserStateFromDatabase()
            selectedChapterId = ""
            selectedSectionId = ""
            await loadCatalog()
            if materialMode == .papersByTopics || materialMode == .papersByYears {
                await loadPastPapersCatalog()
            }
            await loadOtherResources()
            isRestoringUserState = false
            hasLoadedUserState = true
            return true
        } catch {
            self.connectionError = error.localizedDescription
            self.isAuthenticated = false
            return false
        }
    }

    public func logoutWithAuthLogin() async {
        await flushSaveUserStateNow()
        hasLoadedUserState = false
        isRestoringUserState = false
        savedSelectionsBySubject = [:]
        await api.logoutWithAuthLogin(subjectId: subjectId)
        self.userId = ""
        self.isAuthenticated = false
        self.password = ""
        self.catalogChapters = []
        self.paneImages = [:]
        self.panePdfURLs = [:]
        self.remarks = []
        self.bookmarks = []
        self.aiContent = nil
        self.showServerSettings = true
    }

    public func loadCatalog() async {
        do {
            let resp = try await api.fetchCatalog(subjectId: subjectId)
            let chapters = resp.chapters ?? []
            self.catalogBooks = resp.books ?? []
            self.catalogChapters = chapters
            self.catalogCache[subjectId] = chapters
            self.connectionError = nil

            let savedSel = savedSelectionsBySubject[subjectId]
            var restoredPageId = "1"
            var restoredFracY: Double = 0
            var restoredFracX: Double = 0

            if selectedChapterId.isEmpty || !chapters.contains(where: { $0.id == selectedChapterId }) {
                let targetCh: CatalogChapter?
                if let savedBook = savedSel?.bookId, !savedBook.isEmpty,
                   let foundCh = chapters.first(where: { $0.id.lowercased() == savedBook.lowercased() }) {
                    targetCh = foundCh
                } else {
                    targetCh = chapters.first
                }

                if let ch = targetCh {
                    selectedChapterId = ch.id
                    selectedBookId = ch.id
                    if let savedSec = savedSel?.sectionId, !savedSec.isEmpty,
                       let foundSec = ch.contents?.first(where: { $0.fileKey == savedSec || $0.section == savedSec || $0.id == savedSec }) {
                        selectedSectionId = foundSec.id
                    } else if let firstSec = ch.contents?.first(where: { $0.page != nil }) ?? ch.contents?.first {
                        selectedSectionId = firstSec.id
                    } else {
                        selectedSectionId = ""
                    }
                    if let savedPage = savedSel?.pageId, !savedPage.isEmpty {
                        restoredPageId = savedPage
                    }
                    if let fy = savedSel?.scrollFractionY { restoredFracY = fy }
                    if let fx = savedSel?.scrollFractionX { restoredFracX = fx }
                }
            } else if selectedSectionId.isEmpty || !currentSections.contains(where: { $0.id == selectedSectionId }) {
                selectedSectionId = currentSections.first(where: { $0.page != nil })?.id ?? currentSections.first?.id ?? ""
            }

            if let savedYear = savedSel?.pastPaperYear, !savedYear.isEmpty { pastPaperYear = savedYear }
            if let savedPPLang = savedSel?.pastPaperLanguage, !savedPPLang.isEmpty { pastPaperLang = savedPPLang }
            if let savedPPType = savedSel?.pastPaperYearType, !savedPPType.isEmpty { pastPaperYearType = savedPPType }
            if let savedPPPaper = savedSel?.pastPaperPaperType, !savedPPPaper.isEmpty { pastPaperPaperType = savedPPPaper }
            if let savedPPTopic = savedSel?.pastPaperTopicId, !savedPPTopic.isEmpty { pastPaperTopicId = savedPPTopic }

            selectedPageId = restoredPageId
            // If current textbook views have no audience in this subject (e.g. physics-oup only has contents.tn),
            // switch student <-> teacher automatically so content displays immediately.
            if let aud = resp.availableAudiences {
                let enHasStudent = aud["en"]?.contains("contents") ?? false
                let enHasTeacher = aud["en"]?.contains("contents.tn") ?? false
                let tcHasStudent = aud["tc"]?.contains("contents") ?? false
                let tcHasTeacher = aud["tc"]?.contains("contents.tn") ?? false
                if activeViews.contains(.enStudent) && !enHasStudent && enHasTeacher {
                    activeViews.remove(.enStudent)
                    activeViews.insert(.enTeacher)
                }
                if activeViews.contains(.tcStudent) && !tcHasStudent && tcHasTeacher {
                    activeViews.remove(.tcStudent)
                    activeViews.insert(.tcTeacher)
                }
            }
            await loadCurrentPages()
            if availablePages.contains(restoredPageId) {
                selectedPageId = restoredPageId
            }
            let targetIdx = max(0, (Int(selectedPageId) ?? 1) - 1)
            scrollSync.scrollAllTo(pageIndex: targetIdx, fractionY: restoredFracY, fractionX: restoredFracX)
            await loadRemarks()
        } catch APIError.authenticationRequired {
            self.isAuthenticated = false
            self.connectionError = t("loginRequired")
            self.showServerSettings = true
        } catch {
            self.connectionError = error.localizedDescription
        }
    }

    public func loadOtherResources() async {
        if let resp = try? await api.fetchOtherLearningResources() {
            self.otherResources = resp
            if selectedOtherResourceIdByCategory[.questions] == nil, let first = resp.questions?.first {
                selectedOtherResourceIdByCategory[.questions] = first.id
            }
            if selectedOtherResourceIdByCategory[.answers] == nil, let first = resp.answers?.first {
                selectedOtherResourceIdByCategory[.answers] = first.id
            }
            if selectedOtherResourceIdByCategory[.misc] == nil, let first = resp.misc?.first {
                selectedOtherResourceIdByCategory[.misc] = first.id
            }
        }
    }

    public func selectSubject(_ newSubjectId: String) async {
        await flushSaveUserStateNow()
        isRestoringUserState = true
        subjectId = newSubjectId
        selectedChapterId = ""
        selectedSectionId = ""
        selectedPageId = "1"
        await loadCatalog()
        if materialMode == .papersByTopics || materialMode == .papersByYears {
            await loadPastPapersCatalog()
        }
        isRestoringUserState = false
        scheduleSaveUserState()
    }

    public func selectChapter(_ chapterId: String) async {
        selectedChapterId = chapterId
        selectedBookId = chapterId
        if let ch = currentChapter {
            selectedSectionId = ch.contents?.first(where: { $0.page != nil })?.id ?? ch.contents?.first?.id ?? ""
        } else {
            selectedSectionId = ""
        }
        selectedPageId = "1"
        scrollSync.resetPosition()
        await loadCurrentPages()
        await loadRemarks()
        if activeDrawer == .ai {
            await loadAIContent()
        }
    }

    public func selectSection(_ sectionId: String) async {
        selectedSectionId = sectionId
        selectedPageId = "1"
        scrollSync.resetPosition()
        await loadCurrentPages()
        await loadRemarks()
        if activeDrawer == .ai {
            await loadAIContent()
        }
    }

    public func selectPage(_ pageId: String) async {
        selectedPageId = pageId
        let idx = max(0, (Int(pageId) ?? 1) - 1)
        scrollSync.scrollAllTo(pageIndex: idx, fractionY: 0, fractionX: 0)
        await loadRemarks()
        if activeDrawer == .ai {
            await loadAIContent()
        }
    }

    public func stepPage(delta: Int) async {
        if activeViews == [.myPaper] {
            let current = Int(selectedPageId) ?? 1
            let next = max(1, min(myPaperPageCount, current + delta))
            await selectPage(String(next))
            return
        }
        guard let idx = availablePages.firstIndex(of: selectedPageId) else {
            if let first = availablePages.first {
                await selectPage(first)
            }
            return
        }
        let nextIdx = idx + delta
        if nextIdx >= 0 && nextIdx < availablePages.count {
            await selectPage(availablePages[nextIdx])
        } else if delta > 0 {
            await stepCombinedBookSection(delta: 1)
        } else if delta < 0 {
            await stepCombinedBookSection(delta: -1)
        }
    }

    public func stepSection(delta: Int) async {
        guard let idx = currentSections.firstIndex(where: { $0.id == selectedSectionId }) else { return }
        let nextIdx = idx + delta
        if nextIdx >= 0 && nextIdx < currentSections.count {
            await selectSection(currentSections[nextIdx].id)
        }
    }

    public func selectCombinedBookSection(chapterId: String, sectionId: String) async {
        guard let chapter = catalogChapters.first(where: { $0.id == chapterId }) else { return }
        let sections = chapter.contents ?? []
        let resolvedSectionId = sections.contains(where: { $0.id == sectionId })
            ? sectionId
            : (sections.first(where: { $0.page != nil })?.id ?? sections.first?.id ?? "")
        selectedChapterId = chapterId
        selectedBookId = chapterId
        selectedSectionId = resolvedSectionId
        selectedPageId = "1"
        scrollSync.resetPosition()
        await loadCurrentPages()
        await loadRemarks()
        if activeDrawer == .ai {
            await loadAIContent()
        }
    }

    public func selectCombinedBookSection(_ combinedId: String) async {
        // ids are "chapter::sectionId", and sectionId itself may contain "::"
        guard let separator = combinedId.range(of: "::") else { return }
        let chapterId = String(combinedId[..<separator.lowerBound])
        let sectionId = String(combinedId[separator.upperBound...])
        await selectCombinedBookSection(chapterId: chapterId, sectionId: sectionId)
    }

    public func stepCombinedBookSection(delta: Int) async {
        let items = combinedBookSectionItems
        guard let idx = items.firstIndex(where: { $0.id == currentCombinedBookSectionId }) else { return }
        let nextIdx = idx + delta
        guard items.indices.contains(nextIdx) else { return }
        await selectCombinedBookSection(items[nextIdx].id)
    }

    private func refreshAvailablePagesFromLoadedPanes() {
        let maxCount = paneImages.values.map(\.count).max() ?? 0
        if maxCount > 0 {
            availablePages = (1...maxCount).map(String.init)
        } else {
            availablePages = ["1"]
        }
        if !availablePages.contains(selectedPageId) {
            selectedPageId = availablePages.first ?? "1"
        }
    }

    public func toggleView(_ view: ViewPaneKind) async {
        if activeViews.contains(view) {
            if activeViews.count > 1 {
                activeViews.remove(view)
            }
        } else {
            activeViews.insert(view)
        }
        await loadCurrentPages()
    }

    public func loadCurrentPages() async {
        isLoadingPages = true
        defer { isLoadingPages = false }

        var newImages: [ViewPaneKind: [PageImageItem]] = [:]
        var newPdfs: [ViewPaneKind: String] = [:]

        let sectionFile = currentSection?.fileKey ?? "1"

        for view in orderedActiveViews {
            if view == .myPaper {
                continue
            }
            if view == .questions || view == .answers || view == .misc {
                let list: [OtherResourceEntry]
                switch view {
                case .questions: list = otherResources.questions ?? []
                case .answers: list = otherResources.answers ?? []
                case .misc: list = otherResources.misc ?? []
                default: list = []
                }
                let chosenId = selectedOtherResourceIdByCategory[view] ?? list.first?.id
                if let entry = list.first(where: { $0.id == chosenId }) ?? list.first {
                    if let srcs = entry.source, !srcs.isEmpty {
                        newImages[view] = srcs.map { PageImageItem(url: $0) }
                    } else if let pdf = entry.pdfUrl, !pdf.isEmpty {
                        newPdfs[view] = pdf
                    }
                }
                continue
            }
            if view == .pastPaper || view == .ppRelated {
                let mode = materialMode == .papersByYears ? "by-years" : "by-topics"
                let topicFile = pastPaperTopics.first(where: { $0.id == pastPaperTopicId })?.fileKey ?? pastPaperTopicId
                if let resp = try? await api.fetchPastPaperPages(
                    subjectId: subjectId,
                    mode: mode,
                    lang: pastPaperLang,
                    paper: mode == "by-topics" ? pastPaperPaperType : nil,
                    topic: mode == "by-topics" ? (topicFile.isEmpty ? nil : topicFile) : nil,
                    year: mode == "by-years" ? (pastPaperYear.isEmpty ? nil : pastPaperYear) : nil,
                    type: mode == "by-years" ? pastPaperYearType : nil
                ) {
                    if let imgs = resp.images, !imgs.isEmpty { newImages[view] = imgs }
                    if let pdf = resp.resolvedPdfURL { newPdfs[view] = pdf }
                }
                continue
            }

            let lang = (view == .tcStudent || view == .tcTeacher) ? "tc" : "en"
            let role = (view == .enTeacher || view == .tcTeacher) ? "teacher" : "student"
            guard !selectedChapterId.isEmpty else { continue }
            do {
                let resp = try await api.fetchPage(
                    book: subjectId,
                    chapter: selectedChapterId,
                    language: lang,
                    page: sectionFile,
                    role: role
                )
                if let imgs = resp.images, !imgs.isEmpty {
                    newImages[view] = imgs
                }
                if let pdf = resp.resolvedPdfURL {
                    newPdfs[view] = pdf
                }
            } catch {
                self.connectionError = error.localizedDescription
            }
        }

        self.paneImages = newImages
        self.panePdfURLs = newPdfs
        refreshAvailablePagesFromLoadedPanes()
        await recomputeCacheStatuses()
    }

    public func loadPastPapersCatalog() async {
        if let resp = try? await api.fetchPastPapersCatalog(subjectId: subjectId) {
            self.pastPapersCatalog = resp
            if pastPaperTopicId.isEmpty, let firstTopic = pastPaperTopics.first {
                pastPaperTopicId = firstTopic.id
            }
            if pastPaperYear.isEmpty, let firstYear = pastPaperYears.first {
                pastPaperYear = firstYear
            }
            if let types = resp.byYears?.availableTypesByYear?[pastPaperYear], !types.isEmpty, !types.contains(pastPaperYearType) {
                pastPaperYearType = types[0]
            }
        }
        if !pastPaperYear.isEmpty, let videos = try? await api.fetchPpVideos(subjectId: subjectId, year: pastPaperYear) {
            self.ppVideos = videos.sections
        }
    }

    // MARK: - Annotations

    public func loadRemarks() async {
        let book = annotationBookId
        guard !book.isEmpty else { return }
        for _ in 0..<3 {
            await queue.flush()
            let versionBeforeFetch = remarksMutationVersion
            guard let resp = try? await api.fetchRemarks(
                userId: userId,
                subjectId: subjectId,
                bookId: book,
                sectionId: currentSection?.fileKey
            ) else {
                break
            }
            if remarksMutationVersion != versionBeforeFetch {
                // A local draw/erase occurred while fetchRemarks was in flight;
                // retry after flushing so a stale snapshot never resurrects erased strokes.
                continue
            }
            let pending = await queue.pendingChanges(
                userId: userId,
                subjectId: subjectId,
                bookId: book,
                sectionId: currentSection?.fileKey
            )
            var merged = resp.remarks.filter { !pending.deletedIds.contains($0.id) && !pendingLocalDeleteIds.contains($0.id) }
            let existingIds = Set(merged.map(\.id))
            for added in pending.added where !existingIds.contains(added.id) && !pendingLocalDeleteIds.contains(added.id) {
                merged.append(added)
            }
            self.remarks = merged
            break
        }
        await loadRedoForCurrentPage()
        refreshAnnotationCounts()
    }

    private func loadRedoForCurrentPage() async {
        let book = annotationBookId
        guard !book.isEmpty else {
            currentPageRedo = []
            return
        }
        if let actions = try? await api.fetchRedoActions(
            userId: userId,
            subjectId: subjectId,
            bookId: book,
            sectionId: annotationSectionId,
            pageId: selectedPageId
        ) {
            currentPageRedo = actions.compactMap(\.entry)
        }
    }

    public func addRemarkLocally(_ remark: AnnotationRemark) {
        var stored = remark
        if stored.pageId == nil || stored.pageId?.isEmpty == true {
            stored.pageId = selectedPageId
        }
        remarksMutationVersion &+= 1
        pendingLocalDeleteIds.remove(stored.id)
        if !remarks.contains(where: { $0.id == stored.id }) {
            remarks.append(stored)
        }
        refreshAnnotationCounts()
    }

    public func addRemark(_ remark: AnnotationRemark, clearRedo: Bool = true) async {
        var stored = remark
        if stored.pageId == nil || stored.pageId?.isEmpty == true {
            stored.pageId = selectedPageId
        }
        if pendingLocalDeleteIds.contains(stored.id) {
            // Stroke was already erased before this async Task started.
            return
        }
        remarksMutationVersion &+= 1
        if !remarks.contains(where: { $0.id == stored.id }) {
            remarks.append(stored)
        }
        let pageId = stored.pageId ?? selectedPageId
        refreshAnnotationCounts()
        await queue.enqueue(
            userId: userId,
            subjectId: subjectId,
            bookId: annotationBookId,
            sectionId: annotationSectionId,
            type: "addRemark",
            remark: stored
        )
        if clearRedo {
            await clearRedoHistory(pageId: pageId)
        }
    }

    private func clearRedoHistory(pageId: String) async {
        if pageId == selectedPageId {
            currentPageRedo = []
            redoCount = 0
        }
        try? await api.clearRedoActions(
            userId: userId,
            subjectId: subjectId,
            bookId: annotationBookId,
            sectionId: annotationSectionId,
            pageId: pageId
        )
    }

    public func updateTextRemark(id: String, text: String, x: Double? = nil, y: Double? = nil, width: Double? = nil, fontSize: Double? = nil, color: String? = nil) async {
        guard let idx = remarks.firstIndex(where: { $0.id == id }) else { return }
        remarks[idx].text = text
        if let x { remarks[idx].x = x }
        if let y { remarks[idx].y = y }
        if let width { remarks[idx].width = width }
        if let fontSize { remarks[idx].fontSize = fontSize }
        if let color { remarks[idx].color = color }
        remarksMutationVersion &+= 1
        let updated = remarks[idx]
        await queue.enqueue(
            userId: userId,
            subjectId: subjectId,
            bookId: selectedBookId.isEmpty ? selectedChapterId : selectedBookId,
            sectionId: currentSection?.fileKey ?? "1",
            type: "addRemark",
            remark: updated
        )
    }

    public func removeRemarkLocally(_ remark: AnnotationRemark) {
        remarksMutationVersion &+= 1
        pendingLocalDeleteIds.insert(remark.id)
        remarks.removeAll { $0.id == remark.id }
        refreshAnnotationCounts()
    }

    public func deleteRemark(
        _ remark: AnnotationRemark,
        fallbackPageId: String? = nil,
        fallbackLangId: String? = nil,
        fallbackRole: String? = nil,
        clearRedo: Bool = true
    ) async {
        remarksMutationVersion &+= 1
        pendingLocalDeleteIds.insert(remark.id)
        remarks.removeAll { $0.id == remark.id }
        refreshAnnotationCounts()
        var stored = remark
        if stored.pageId == nil || stored.pageId?.isEmpty == true {
            stored.pageId = (fallbackPageId?.isEmpty == false ? fallbackPageId : nil) ?? selectedPageId
        }
        if stored.langId == nil || stored.langId?.isEmpty == true {
            stored.langId = (fallbackLangId?.isEmpty == false ? fallbackLangId : nil)
        }
        if stored.role == nil || stored.role?.isEmpty == true {
            stored.role = (fallbackRole?.isEmpty == false ? fallbackRole : nil)
        }
        await queue.enqueue(
            userId: userId,
            subjectId: subjectId,
            bookId: annotationBookId,
            sectionId: annotationSectionId,
            type: "deleteRemark",
            remark: stored
        )
        pendingLocalDeleteIds.remove(remark.id)
        if clearRedo {
            await clearRedoHistory(pageId: stored.pageId ?? selectedPageId)
        }
    }

    public func undoLastAnnotation() async {
        guard let last = currentRemarksForPage.last else { return }
        await deleteRemark(last, clearRedo: false)
        currentPageRedo.append(RedoEntry(remarks: [last]))
        refreshAnnotationCounts()
        try? await api.pushRedoAction(
            userId: userId,
            subjectId: subjectId,
            bookId: annotationBookId,
            sectionId: annotationSectionId,
            pageId: last.pageId ?? selectedPageId,
            remark: last
        )
    }

    public func redoLastAnnotation() async {
        let entry: RedoEntry?
        if let local = currentPageRedo.popLast() {
            entry = local
            _ = try? await api.popLastRedoAction(
                userId: userId,
                subjectId: subjectId,
                bookId: annotationBookId,
                sectionId: annotationSectionId,
                pageId: selectedPageId
            )
        } else if let popped = try? await api.popLastRedoAction(
            userId: userId,
            subjectId: subjectId,
            bookId: annotationBookId,
            sectionId: annotationSectionId,
            pageId: selectedPageId
        ) {
            entry = popped.entry
        } else {
            entry = nil
        }
        guard let entry else {
            refreshAnnotationCounts()
            return
        }
        for remark in entry.remarks {
            await addRemark(remark, clearRedo: false)
        }
        refreshAnnotationCounts()
    }

    public func eraseAnnotations(scope: String) async {
        remarksMutationVersion &+= 1
        let book = annotationBookId
        let sec = annotationSectionId
        switch scope {
        case "page":
            let pageRemarks = currentRemarksForPage
            remarks.removeAll { ($0.pageId ?? selectedPageId) == selectedPageId }
            if !pageRemarks.isEmpty {
                currentPageRedo.append(RedoEntry(remarks: pageRemarks))
                try? await api.pushRedoRestore(
                    userId: userId,
                    subjectId: subjectId,
                    bookId: book,
                    sectionId: sec,
                    pageId: selectedPageId,
                    remarks: pageRemarks
                )
            }
            try? await api.eraseRemarks(subjectId: subjectId, bookId: book, sectionId: sec, pageId: selectedPageId)
        case "section":
            remarks.removeAll()
            currentPageRedo = []
            try? await api.eraseRemarks(subjectId: subjectId, bookId: book, sectionId: sec)
            try? await api.clearRedoActions(userId: userId, subjectId: subjectId, bookId: book, sectionId: sec, pageId: selectedPageId)
        case "book":
            remarks.removeAll()
            currentPageRedo = []
            try? await api.eraseRemarks(subjectId: subjectId, bookId: book)
        default:
            break
        }
        refreshAnnotationCounts()
    }

    // MARK: - AI Study Materials

    public func loadAIContent() async {
        aiError = nil
        isLoadingAI = true
        quizSelections.removeAll()
        flippedCards.removeAll()
        defer { isLoadingAI = false }
        let book = selectedBookId.isEmpty ? selectedChapterId : selectedBookId
        let sec = currentSection?.fileKey ?? "1"
        guard !book.isEmpty else {
            self.aiContent = nil
            return
        }
        do {
            let resp = try await api.fetchAIContent(
                subjectId: subjectId,
                bookId: book,
                sectionId: sec,
                pageId: selectedPageId
            )
            if let env = resp.content, (env.en?.hasDisplayableContent == true || env.zh?.hasDisplayableContent == true) {
                self.aiContent = env
            } else {
                self.aiContent = nil
            }
        } catch APIError.authenticationRequired {
            self.aiContent = nil
            self.showServerSettings = true
        } catch {
            self.aiContent = nil
            self.aiError = error.localizedDescription
        }
    }

    public func generateAIContent(force: Bool = false, skipExtraction: Bool = false, skipSummary: Bool = false, skipFlashcards: Bool = false, skipQuiz: Bool = false) async {
        isGeneratingAI = true
        aiError = nil
        defer { isGeneratingAI = false }
        do {
            let resp = try await api.generateAIContent(
                subjectId: subjectId,
                bookId: selectedBookId.isEmpty ? selectedChapterId : selectedBookId,
                sectionId: currentSection?.fileKey ?? "1",
                pageId: selectedPageId,
                sectionName: currentSection?.displayName(lang: uiLang) ?? selectedSectionId,
                userId: userId,
                force: force,
                skipExtraction: skipExtraction,
                skipSummary: skipSummary,
                skipFlashcards: skipFlashcards,
                skipQuiz: skipQuiz
            )
            self.aiContent = resp.content
        } catch {
            self.aiError = error.localizedDescription
        }
    }

    // MARK: - Helpers for Subject Short Names, Section Titles & Share URLs

    public func subjectShortName(_ sid: String) -> String {
        let norm = sid.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let tc = uiLang == .tc
        switch norm {
        case "biology-oup": return tc ? "生物" : "Bio"
        case "chemistry-aristo": return tc ? "化學" : "Chem"
        case "chemistry-winter", "chemistry-winter2": return tc ? "化學.W" : "Chem.W"
        case "math-oup": return tc ? "數學" : "Math"
        case "physics-oup": return tc ? "物理" : "Phy"
        case "bafs-a-nss": return tc ? "企會財(必)" : "BAFS-A"
        case "bafs-b-nss": return tc ? "企會財(會)" : "BAFS-B"
        default: return String(sid.prefix(8))
        }
    }

    public func sectionTitle(subjectId sid: String, bookId: String, sectionId: String) -> String {
        guard let chapters = catalogCache[sid],
              let ch = chapters.first(where: { $0.id.lowercased() == bookId.lowercased() }),
              let sec = ch.contents?.first(where: { $0.fileKey == sectionId || $0.section == sectionId || $0.id == sectionId }) else {
            return ""
        }
        let preferred = uiLang == .tc ? (sec.tc?.name ?? sec.en?.name) : (sec.en?.name ?? sec.tc?.name)
        return (preferred ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    public func ensureCatalogsCached(for subjectIds: [String]) async {
        let missing = Set(subjectIds).filter { !$0.isEmpty && catalogCache[$0] == nil }
        guard !missing.isEmpty else { return }
        await withTaskGroup(of: (String, [CatalogChapter]?).self) { group in
            for sid in missing {
                group.addTask { [api] in
                    let chapters = try? await api.fetchCatalog(subjectId: sid).chapters
                    return (sid, chapters)
                }
            }
            for await (sid, chapters) in group {
                if let chapters, !chapters.isEmpty {
                    self.catalogCache[sid] = chapters
                }
            }
        }
    }

    public func textExtractKey(subjectId sid: String, bookId: String, sectionId: String, pageId: String) -> String {
        let lang = uiLang == .tc ? "tc" : "en"
        return "\(sid)|\(bookId)|\(sectionId)|\(pageId)|\(lang)"
    }

    public func fetchBookmarkTextExtracts(for items: [BookmarkItem]) async {
        let lang = uiLang == .tc ? "tc" : "en"
        let missing = items.filter { item in
            let key = "\(item.subjectId)|\(item.bookId)|\(item.sectionId)|\(item.pageId)|\(lang)"
            return bookmarkTextExtracts[key] == nil
        }
        guard !missing.isEmpty else { return }
        await withTaskGroup(of: (String, String).self) { group in
            for item in missing {
                let key = "\(item.subjectId)|\(item.bookId)|\(item.sectionId)|\(item.pageId)|\(lang)"
                group.addTask { [api] in
                    let text = (try? await api.fetchPageTextExtract(
                        subjectId: item.subjectId,
                        bookId: item.bookId,
                        sectionId: item.sectionId,
                        pageId: item.pageId,
                        language: lang
                    )) ?? ""
                    return (key, text)
                }
            }
            for await (key, text) in group {
                self.bookmarkTextExtracts[key] = text
            }
        }
    }

    public func shareURL(for item: BookmarkItem) -> String {
        let base = serverURLString.trimmingCharacters(in: .whitespacesAndNewlines)
        var components = URLComponents(string: base)
        components?.queryItems = [
            URLQueryItem(name: "subject", value: item.subjectId),
            URLQueryItem(name: "book", value: item.bookId),
            URLQueryItem(name: "section", value: item.sectionId),
            URLQueryItem(name: "page", value: item.pageId)
        ]
        return components?.url?.absoluteString ?? base
    }

    // MARK: - Search & Bookmarks & Logs

    public func scheduleSearch() {
        searchDebounceTask?.cancel()
        let q = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else {
            searchResults = []
            searchHasMore = false
            isSearching = false
            return
        }
        searchDebounceTask = Task {
            try? await Task.sleep(nanoseconds: 300_000_000)
            guard !Task.isCancelled else { return }
            await runSearch(reset: true)
        }
    }

    public func runSearch(reset: Bool = true) async {
        let q = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else {
            searchResults = []
            searchHasMore = false
            return
        }
        if reset {
            isSearching = true
        } else {
            isLoadingMoreSearch = true
        }
        defer {
            isSearching = false
            isLoadingMoreSearch = false
        }
        let offset = reset ? 0 : searchResults.count
        let allSubjectIds = SubjectDefinition.allSubjects.map(\.id)
        let scopedSubjects: [String]
        let scopedBook: String?
        let scopedSection: String?
        let scopedPage: String?

        if searchScopePage || searchScopeSection {
            scopedSubjects = [subjectId]
            scopedBook = selectedBookId.isEmpty ? selectedChapterId : selectedBookId
            scopedSection = currentSection?.fileKey
            scopedPage = searchScopePage ? selectedPageId : nil
        } else {
            let allSelected = allSubjectIds.allSatisfy { searchSubjects.contains($0) }
            if allSelected || searchSubjects.isEmpty {
                scopedSubjects = []
            } else {
                var expanded = Array(searchSubjects)
                if searchSubjects.contains("chemistry-aristo") {
                    expanded.append(contentsOf: ["chemistry-winter", "chemistry-winter2"])
                }
                scopedSubjects = expanded
            }
            scopedBook = nil
            scopedSection = nil
            scopedPage = nil
        }

        do {
            let resp = try await api.search(
                query: q,
                subjectIds: scopedSubjects,
                bookId: scopedBook,
                sectionId: scopedSection,
                pageId: scopedPage,
                wholeWord: searchWholeWord,
                includeAnnotations: true,
                offset: offset,
                limit: 50,
                language: uiLang == .tc ? "tc" : "en"
            )
            if reset {
                searchResults = resp.results
            } else {
                searchResults.append(contentsOf: resp.results)
            }
            searchHasMore = resp.hasMore ?? false
            let resultSubjects = resp.results.compactMap(\.subjectId)
            Task { await self.ensureCatalogsCached(for: resultSubjects) }
        } catch APIError.authenticationRequired {
            self.showServerSettings = true
        } catch {
            statusToast = error.localizedDescription
        }
    }

    public func navigateToLocation(subjectId targetSubject: String?, bookId targetBook: String?, sectionId targetSection: String?, pageId targetPage: String?) async {
        if let targetSubject, !targetSubject.isEmpty, targetSubject != subjectId {
            subjectId = targetSubject
            selectedChapterId = ""
            selectedSectionId = ""
            await loadCatalog()
        }
        if let targetBook, !targetBook.isEmpty,
           let matchedCh = catalogChapters.first(where: { $0.id.lowercased() == targetBook.lowercased() }) {
            selectedChapterId = matchedCh.id
            selectedBookId = matchedCh.id
        }
        if let targetSection, !targetSection.isEmpty,
           let matchedSec = currentSections.first(where: { $0.fileKey == targetSection || $0.section == targetSection || $0.id == targetSection }) {
            selectedSectionId = matchedSec.id
        }
        if let targetPage, !targetPage.isEmpty {
            selectedPageId = targetPage
        } else {
            selectedPageId = "1"
        }
        await loadCurrentPages()
        if let targetPage, !targetPage.isEmpty {
            selectedPageId = targetPage
        }
        let targetIdx = max(0, (Int(selectedPageId) ?? 1) - 1)
        scrollSync.scrollAllTo(pageIndex: targetIdx, fractionY: 0, fractionX: 0)
        await loadRemarks()
        if activeDrawer == .ai {
            await loadAIContent()
        }
    }

    public func loadBookmarks(reset: Bool = true) async {
        if reset {
            isLoadingBookmarks = true
        } else {
            isLoadingMoreBookmarks = true
        }
        defer {
            isLoadingBookmarks = false
            isLoadingMoreBookmarks = false
        }
        let offset = reset ? 0 : bookmarks.count
        let allSubjectIds = SubjectDefinition.allSubjects.map(\.id)
        let allSelected = allSubjectIds.allSatisfy { bookmarkSubjects.contains($0) }
        let subjectsParam: [String]
        if allSelected || bookmarkSubjects.isEmpty {
            subjectsParam = []
        } else {
            var expanded = Array(bookmarkSubjects)
            if bookmarkSubjects.contains("chemistry-aristo") {
                expanded.append(contentsOf: ["chemistry-winter", "chemistry-winter2"])
            }
            subjectsParam = expanded
        }

        if let resp = try? await api.fetchBookmarks(
            userId: userId,
            offset: offset,
            limit: 20,
            sort: bookmarkSort,
            order: bookmarkOrder,
            subjects: subjectsParam
        ) {
            if reset {
                self.bookmarks = resp.items
            } else {
                let existingIds = Set(self.bookmarks.map(\.id))
                self.bookmarks.append(contentsOf: resp.items.filter { !existingIds.contains($0.id) })
            }
            self.bookmarksTotal = resp.total ?? self.bookmarks.count
            let loadedItems = resp.items
            Task {
                await self.ensureCatalogsCached(for: loadedItems.map(\.subjectId))
                await self.fetchBookmarkTextExtracts(for: loadedItems)
            }
        }
    }

    public func addCurrentBookmark() async {
        do {
            try await api.addBookmark(
                subjectId: subjectId,
                bookId: selectedBookId.isEmpty ? selectedChapterId : selectedBookId,
                sectionId: currentSection?.fileKey ?? "1",
                pageId: selectedPageId,
                scrollTop: scrollTop,
                scrollLeft: scrollLeft
            )
            showToast(t("addBookmark") + " ✓")
            if activeDrawer == .bookmarks {
                await loadBookmarks(reset: true)
            }
        } catch {
            showToast(error.localizedDescription)
        }
    }

    public func deleteBookmark(_ item: BookmarkItem) async {
        bookmarks.removeAll { $0.id == item.id }
        bookmarksTotal = max(0, bookmarksTotal - 1)
        try? await api.deleteBookmark(id: item.id, userId: userId)
    }

    public func navigateToBookmark(_ item: BookmarkItem) async {
        await navigateToLocation(
            subjectId: item.subjectId,
            bookId: item.bookId,
            sectionId: item.sectionId,
            pageId: item.pageId
        )
    }

    public func loadActionLogs(search: String = "", sort: String = "datetime", direction: String = "desc") async {
        isLoadingLogs = true
        defer { isLoadingLogs = false }
        if let resp = try? await api.fetchUserActions(userId: nil, search: search, sort: sort, direction: direction) {
            self.actionLogs = resp.items
            self.actionLogsCursor = resp.nextCursor
        }
    }

    // MARK: - Offline Caching & PDF ZIP Downloads (Section, Book, Subject)

    public var activeTextbookViewIds: [String] {
        let allowed: Set<ViewPaneKind> = [.enStudent, .tcStudent, .enTeacher, .tcTeacher]
        let views = orderedActiveViews.filter { allowed.contains($0) }.map(\.rawValue)
        return views.isEmpty ? [ViewPaneKind.enStudent.rawValue] : views
    }

    public func currentSectionCacheURLs() -> [String] {
        var urls: [String] = []
        for view in orderedActiveViews {
            if let imgs = paneImages[view] {
                urls.append(contentsOf: imgs.map(\.url))
            }
            if let pdf = panePdfURLs[view], !pdf.isEmpty {
                urls.append(pdf)
            }
        }
        return Array(NSOrderedSet(array: urls)) as? [String] ?? urls
    }

    public func recomputeCacheStatuses() async {
        let cachedKeys = await pageCache.allKeys()

        // Section status
        let secUrls = currentSectionCacheURLs()
        if secUrls.isEmpty {
            sectionCacheStatus = .none
        } else {
            let hitCount = secUrls.filter { cachedKeys.contains($0) }.count
            if hitCount == 0 {
                sectionCacheStatus = .none
            } else if hitCount >= secUrls.count {
                sectionCacheStatus = .cached
            } else {
                sectionCacheStatus = .partial
            }
        }

        // Book status
        if !selectedChapterId.isEmpty {
            let bookPrefix = "/data/textbooks/\(subjectId)/\(selectedChapterId)/"
            let bookCachedKeys = cachedKeys.filter { $0.contains(bookPrefix) }
            if bookCachedKeys.isEmpty {
                bookCacheStatus = .none
            } else {
                let expectedSections = Set(currentSections.compactMap { $0.fileKey.isEmpty ? nil : $0.fileKey })
                let cachedSections = Set(bookCachedKeys.compactMap { key -> String? in
                    guard let last = key.split(separator: "/").last else { return nil }
                    return last.split(separator: "-").first.map(String.init)
                })
                if !expectedSections.isEmpty && expectedSections.isSubset(of: cachedSections) {
                    bookCacheStatus = .cached
                } else {
                    bookCacheStatus = .partial
                }
            }
        } else {
            bookCacheStatus = .none
        }

        // Subject status
        let subjectPrefix = "/data/textbooks/\(subjectId)/"
        let subjectCachedKeys = cachedKeys.filter { $0.contains(subjectPrefix) }
        if subjectCachedKeys.isEmpty {
            subjectCacheStatus = .none
        } else {
            let expectedBooks = Set(catalogChapters.map(\.id))
            let cachedBooks = Set(subjectCachedKeys.compactMap { key -> String? in
                guard let range = key.range(of: subjectPrefix) else { return nil }
                return key[range.upperBound...].split(separator: "/").first.map(String.init)
            })
            if !expectedBooks.isEmpty && expectedBooks.isSubset(of: cachedBooks) && bookCacheStatus == .cached {
                subjectCacheStatus = .cached
            } else {
                subjectCacheStatus = .partial
            }
        }
    }

    public func openCacheManager(scope: ActionScope) {
        cacheManagerInitialScope = scope
        showCacheManager = true
    }

    public func cancelCaching() {
        cacheTask?.cancel()
        cacheTask = nil
        cacheProgress = nil
        Task { await recomputeCacheStatuses() }
    }

    public func parseCacheBookSectionId(_ combinedId: String) -> (chapterId: String, fileKey: String)? {
        guard let separator = combinedId.range(of: "::") else { return nil }
        let chapterId = String(combinedId[..<separator.lowerBound])
        let fileKey = String(combinedId[separator.upperBound...])
        guard !chapterId.isEmpty, !fileKey.isEmpty else { return nil }
        return (chapterId, fileKey)
    }

    public func cacheSectionOptions(chapterId: String) -> [CacheSectionOption] {
        guard let chapter = catalogChapters.first(where: { $0.id == chapterId }) else { return [] }
        var seen = Set<String>()
        return (chapter.contents ?? []).compactMap { sec in
            let fileKey = sec.fileKey
            guard !fileKey.isEmpty, seen.insert(fileKey).inserted else { return nil }
            return CacheSectionOption(fileKey: fileKey, title: sec.displayName(lang: uiLang))
        }
    }

    public func startCaching(scope: ActionScope) {
        guard cacheProgress == nil else { return }
        cacheTask = Task { [weak self] in
            guard let self else { return }
            await self.performCaching(scope: scope)
        }
    }

    public func startCachingBookRange(fromChapterId: String, toChapterId: String) {
        guard cacheProgress == nil else { return }
        let targets = cacheTargets(
            fromChapterId: fromChapterId,
            fromFileKey: nil,
            toChapterId: toChapterId,
            toFileKey: nil
        )
        let ordered = orderedChapterIds(fromChapterId, toChapterId)
        let label: String
        if ordered.0 == ordered.1 {
            label = "\(currentSubject.shortCode) \(ordered.0.uppercased())"
        } else {
            label = "\(currentSubject.shortCode) \(ordered.0.uppercased())–\(ordered.1.uppercased())"
        }
        cacheTask = Task { [weak self] in
            guard let self else { return }
            await self.performCachingTargets(targets, scope: .book, label: label, preferCurrentSectionURLs: false)
        }
    }

    public func startCachingSectionRange(
        fromChapterId: String,
        fromFileKey: String,
        toChapterId: String,
        toFileKey: String
    ) {
        guard cacheProgress == nil else { return }
        let targets = cacheTargets(
            fromChapterId: fromChapterId,
            fromFileKey: fromFileKey,
            toChapterId: toChapterId,
            toFileKey: toFileKey
        )
        let label = sectionRangeLabel(
            fromChapterId: fromChapterId,
            fromFileKey: fromFileKey,
            toChapterId: toChapterId,
            toFileKey: toFileKey
        )
        let isCurrentSectionOnly = targets.count == 1
            && targets[0].chapterId == selectedChapterId
            && targets[0].fileKey == (currentSection?.fileKey ?? "")
        cacheTask = Task { [weak self] in
            guard let self else { return }
            await self.performCachingTargets(
                targets,
                scope: .section,
                label: label,
                preferCurrentSectionURLs: isCurrentSectionOnly
            )
        }
    }

    private func performCaching(scope: ActionScope) async {
        let scopeLabel: String
        let targets: [(chapterId: String, fileKey: String)]
        switch scope {
        case .section:
            scopeLabel = "\(selectedChapterId.uppercased()) §\(currentSection?.fileKey ?? "1")"
            if let fileKey = currentSection?.fileKey, !selectedChapterId.isEmpty, !fileKey.isEmpty {
                targets = [(selectedChapterId, fileKey)]
            } else {
                targets = []
            }
        case .book:
            scopeLabel = "\(currentSubject.shortCode) \(selectedChapterId.uppercased())"
            targets = cacheTargets(
                fromChapterId: selectedChapterId,
                fromFileKey: nil,
                toChapterId: selectedChapterId,
                toFileKey: nil
            )
        case .subject:
            scopeLabel = uiLang == .tc ? currentSubject.tcName : currentSubject.enName
            if let first = catalogChapters.first, let last = catalogChapters.last {
                targets = cacheTargets(
                    fromChapterId: first.id,
                    fromFileKey: nil,
                    toChapterId: last.id,
                    toFileKey: nil
                )
            } else {
                targets = []
            }
        }

        await performCachingTargets(
            targets,
            scope: scope,
            label: scopeLabel,
            preferCurrentSectionURLs: scope == .section
        )
    }

    private func performCachingTargets(
        _ targets: [(chapterId: String, fileKey: String)],
        scope: ActionScope,
        label: String,
        preferCurrentSectionURLs: Bool
    ) async {
        defer {
            cacheProgress = nil
            cacheTask = nil
            Task { await self.recomputeCacheStatuses() }
        }

        cacheProgress = CacheProgressState(scope: scope, label: label, done: 0, total: 0, stored: 0)

        var targetURLs: [String] = []
        if preferCurrentSectionURLs {
            targetURLs = currentSectionCacheURLs()
        }
        if targetURLs.isEmpty {
            let textbookViews = activeTextbookViewIds
            var seenURLs = Set<String>()

            for target in targets {
                if Task.isCancelled { return }
                for viewId in textbookViews {
                    let lang = (viewId == "tc-student" || viewId == "tc-teacher") ? "tc" : "en"
                    let role = (viewId == "en-teacher" || viewId == "tc-teacher") ? "teacher" : "student"
                    if let resp = try? await api.fetchPage(book: subjectId, chapter: target.chapterId, language: lang, page: target.fileKey, role: role) {
                        for img in resp.images ?? [] where seenURLs.insert(img.url).inserted {
                            targetURLs.append(img.url)
                        }
                        if let pdf = resp.resolvedPdfURL, seenURLs.insert(pdf).inserted {
                            targetURLs.append(pdf)
                        }
                    }
                }
                cacheProgress = CacheProgressState(scope: scope, label: "\(label) (scanning…)", done: 0, total: targetURLs.count, stored: 0)
            }
        }

        guard !targetURLs.isEmpty else {
            showToast("Nothing to cache")
            return
        }

        var done = 0
        var stored = 0
        let total = targetURLs.count
        cacheProgress = CacheProgressState(scope: scope, label: label, done: 0, total: total, stored: 0)

        // Download in bounded batches of 4
        let batchSize = 4
        var idx = 0
        while idx < total {
            if Task.isCancelled { return }
            let end = min(total, idx + batchSize)
            let slice = Array(targetURLs[idx..<end])

            await withTaskGroup(of: Bool.self) { group in
                for path in slice {
                    group.addTask { [api, pageCache] in
                        if Task.isCancelled { return false }
                        if await pageCache.hasKey(path) { return false }
                        guard let url = await api.resolveURL(path),
                              let data = try? await api.downloadData(from: url) else {
                            return false
                        }
                        await pageCache.setData(data, forKey: path)
                        return true
                    }
                }
                for await didStore in group {
                    done += 1
                    if didStore { stored += 1 }
                    cacheProgress = CacheProgressState(scope: scope, label: label, done: done, total: total, stored: stored)
                }
            }
            idx = end
        }

        await recomputeCacheStatuses()
        showToast("Cached \(label) (\(total) pages) ✓")
    }

    private func cacheTargets(
        fromChapterId: String,
        fromFileKey: String?,
        toChapterId: String,
        toFileKey: String?
    ) -> [(chapterId: String, fileKey: String)] {
        var all: [(chapterId: String, fileKey: String)] = []
        for chapter in catalogChapters {
            for option in cacheSectionOptions(chapterId: chapter.id) {
                all.append((chapter.id, option.fileKey))
            }
        }
        guard !all.isEmpty else { return [] }

        func index(chapterId: String, fileKey: String?, preferLast: Bool) -> Int? {
            if let fileKey, !fileKey.isEmpty,
               let idx = all.firstIndex(where: { $0.chapterId == chapterId && $0.fileKey == fileKey }) {
                return idx
            }
            let matches = all.indices.filter { all[$0].chapterId == chapterId }
            return preferLast ? matches.last : matches.first
        }

        guard let startIdx = index(chapterId: fromChapterId, fileKey: fromFileKey, preferLast: false),
              let endIdx = index(chapterId: toChapterId, fileKey: toFileKey, preferLast: true) else {
            return []
        }
        let lo = min(startIdx, endIdx)
        let hi = max(startIdx, endIdx)
        return Array(all[lo...hi])
    }

    private func orderedChapterIds(_ a: String, _ b: String) -> (String, String) {
        let ids = catalogChapters.map(\.id)
        guard let ia = ids.firstIndex(of: a), let ib = ids.firstIndex(of: b) else { return (a, b) }
        return ia <= ib ? (a, b) : (b, a)
    }

    private func sectionRangeLabel(
        fromChapterId: String,
        fromFileKey: String,
        toChapterId: String,
        toFileKey: String
    ) -> String {
        let targets = cacheTargets(
            fromChapterId: fromChapterId,
            fromFileKey: fromFileKey,
            toChapterId: toChapterId,
            toFileKey: toFileKey
        )
        guard let first = targets.first, let last = targets.last else {
            return "\(fromChapterId.uppercased()) §\(fromFileKey)"
        }
        if first.chapterId == last.chapterId && first.fileKey == last.fileKey {
            return "\(first.chapterId.uppercased()) §\(first.fileKey)"
        }
        return "\(first.chapterId.uppercased()) §\(first.fileKey) – \(last.chapterId.uppercased()) §\(last.fileKey)"
    }

    public func requestDownloadPDFs(scope: ActionScope) {
        guard downloadProgress == nil else { return }
        pendingDownloadConfirmScope = scope
    }

    public func cancelDownloading() {
        downloadTask?.cancel()
        downloadTask = nil
        downloadProgress = nil
    }

    public func startDownloadingPDFs(scope: ActionScope) {
        guard downloadProgress == nil else { return }
        downloadTask = Task { [weak self] in
            guard let self else { return }
            await self.performDownloadPDFs(scope: scope)
        }
    }

    private func performDownloadPDFs(scope: ActionScope) async {
        defer {
            downloadProgress = nil
            downloadTask = nil
        }

        let textbookViews = activeTextbookViewIds

        if scope == .section {
            let label = "\(selectedChapterId.uppercased()) §\(currentSection?.fileKey ?? "1")"
            downloadProgress = DownloadProgressState(scope: .section, label: label, done: 0, total: 1, bytes: 0)

            let includePP = activeViews.contains(.pastPaper) || activeViews.contains(.ppRelated)
            let ppMode: String? = includePP ? (materialMode == .papersByYears ? "by-years" : "by-topics") : nil
            let ppTopicFile = pastPaperTopics.first(where: { $0.id == pastPaperTopicId })?.fileKey ?? pastPaperTopicId
            let resIds = [ViewPaneKind.questions, .answers, .misc]
                .filter { activeViews.contains($0) }
                .compactMap { selectedOtherResourceIdByCategory[$0] }

            do {
                let (data, filename) = try await api.downloadSectionPdfsZip(
                    book: subjectId,
                    chapter: selectedChapterId,
                    section: currentSection?.fileKey ?? "1",
                    views: textbookViews,
                    ppMode: ppMode,
                    ppLang: pastPaperLang,
                    ppPaper: pastPaperPaperType,
                    ppTopic: ppTopicFile,
                    ppYear: pastPaperYear,
                    ppType: pastPaperYearType,
                    resourceIds: resIds
                )
                if Task.isCancelled { return }
                downloadProgress = DownloadProgressState(scope: .section, label: label, done: 1, total: 1, bytes: data.count)
                pendingZipExport = ExportedZipPayload(filename: filename, data: data)
            } catch APIError.authenticationRequired {
                showServerSettings = true
            } catch {
                showToast("Download failed: \(error.localizedDescription)")
            }
            return
        }

        // Book-level or Subject-level: download every section ZIP and merge stored PDF entries into one ZIP
        let chapters: [CatalogChapter] = scope == .book
            ? (currentChapter.map { [$0] } ?? [])
            : catalogChapters

        var tasks: [(chapterId: String, fileKey: String)] = []
        for ch in chapters {
            var seen = Set<String>()
            for sec in ch.contents ?? [] {
                let fk = sec.fileKey
                if !fk.isEmpty && seen.insert(fk).inserted {
                    tasks.append((ch.id, fk))
                }
            }
        }

        guard !tasks.isEmpty else {
            showToast("No sections to download")
            return
        }

        let scopeLabel = scope == .book
            ? "\(currentSubject.shortCode) \(selectedChapterId.uppercased())"
            : (uiLang == .tc ? currentSubject.tcName : currentSubject.enName)

        var mergedEntries: [StoredZipArchive.Entry] = []
        var seenEntryNames = Set<String>()
        var totalBytes = 0

        for (i, item) in tasks.enumerated() {
            if Task.isCancelled { return }
            downloadProgress = DownloadProgressState(
                scope: scope,
                label: "\(scopeLabel) (\(item.chapterId.uppercased()) §\(item.fileKey))",
                done: i,
                total: tasks.count,
                bytes: totalBytes
            )
            do {
                let (zipData, _) = try await api.downloadSectionPdfsZip(
                    book: subjectId,
                    chapter: item.chapterId,
                    section: item.fileKey,
                    views: textbookViews
                )
                let extracted = StoredZipArchive.extractStoredEntries(from: zipData)
                for entry in extracted {
                    let finalName = scope == .subject ? "\(item.chapterId)/\(entry.name)" : entry.name
                    if seenEntryNames.insert(finalName).inserted {
                        mergedEntries.append(StoredZipArchive.Entry(name: finalName, data: entry.data))
                        totalBytes += entry.data.count
                    }
                }
            } catch APIError.authenticationRequired {
                showServerSettings = true
                return
            } catch {
                // Skip sections that don't have a PDF (e.g., header-only sections)
                continue
            }
        }

        guard !mergedEntries.isEmpty else {
            showToast("No PDFs found for \(scopeLabel)")
            return
        }

        let combinedZip = StoredZipArchive.buildStoredZip(entries: mergedEntries)
        let zipFilename = scope == .book
            ? "\(subjectId)-\(selectedChapterId)-pdfs.zip"
            : "\(subjectId)-pdfs.zip"
        pendingZipExport = ExportedZipPayload(filename: zipFilename, data: combinedZip)
    }

    public func showToast(_ msg: String) {
        statusToast = msg
        Task {
            try? await Task.sleep(nanoseconds: 2_500_000_000)
            if self.statusToast == msg {
                self.statusToast = nil
            }
        }
    }
}
