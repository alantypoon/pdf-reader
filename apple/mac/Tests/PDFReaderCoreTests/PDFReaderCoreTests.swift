import XCTest
@testable import PDFReaderCore

final class PDFReaderCoreTests: XCTestCase {
    func testLocalizationKeys() {
        XCTAssertEqual(L10n.t("appTitle", lang: .en), "PDF Reader")
        XCTAssertEqual(L10n.t("appTitle", lang: .tc), "PDF 閱讀器")
        XCTAssertEqual(L10n.t("pen", lang: .en), "Pen")
        XCTAssertEqual(L10n.t("pen", lang: .tc), "畫筆")
    }

    func testMathFormatter() {
        XCTAssertEqual(MathFormatter.format("$x^2 + H_2O$"), "x² + H₂O")
        XCTAssertEqual(MathFormatter.format("\\alpha \\to \\beta"), "α → β")
        XCTAssertEqual(MathFormatter.format("\\frac{a}{b}"), "(a)/(b)")
    }

    func testZoomBuckets() {
        XCTAssertEqual(ViewPaneKind.enStudent.zoomBucket, .textbook)
        XCTAssertEqual(ViewPaneKind.pastPaper.zoomBucket, .pastPaper)
        XCTAssertEqual(ViewPaneKind.myPaper.zoomBucket, .myPaper)
    }

    func testPageCacheRoundTrip() async {
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let cache = PageCache(directory: tmp)
        let payload = Data("hello-pdf".utf8)
        await cache.setData(payload, forKey: "page-1")
        let loaded = await cache.getData(forKey: "page-1")
        XCTAssertEqual(loaded, payload)
        let stats = await cache.totalStats()
        XCTAssertEqual(stats.count, 1)
        XCTAssertEqual(stats.bytes, payload.count)
        await cache.clearAll()
        let after = await cache.totalStats()
        XCTAssertEqual(after.count, 0)
    }

    func testCatalogAndPageDecodingMatchesBackendSchema() throws {
        let catalogJSON = """
        {
          "chapters": [
            {
              "id": "1a",
              "name": "1A - Cells and Molecules of Life",
              "nameEn": "Cells and Molecules of Life",
              "nameZh": "細胞與生命分子",
              "contents": [
                {
                  "section": "1",
                  "page": 1,
                  "en": {
                    "name": "Introducing Biology",
                    "resources": [
                      {"name": "Pronunciation", "page": "1-1", "type": "audio", "url": "/pdf-reader/data/biology-oup/1a/en/mp3s/bio.mp3"}
                    ]
                  },
                  "tc": {"name": "生物學簡介", "resources": []}
                },
                {"section": "1.1", "page": 1.1, "en": {"name": "Lab", "resources": []}},
                {"section": "appendix", "page": "appendix", "en": {"name": "Appendix", "resources": []}},
                {"section": "2", "en": {"name": "Header Only"}}
              ],
              "availableLanguages": ["en", "tc"],
              "availableAudiences": {"en": ["contents", "contents.tn"], "tc": ["contents"]}
            }
          ],
          "books": ["biology-oup", "chemistry-aristo"],
          "activeBookId": "biology-oup"
        }
        """.data(using: .utf8)!

        let catalog = try JSONDecoder().decode(CatalogResponse.self, from: catalogJSON)
        XCTAssertEqual(catalog.books?.count, 2)
        XCTAssertEqual(catalog.chapters?.count, 1)
        let contents = try XCTUnwrap(catalog.chapters?.first?.contents)
        XCTAssertEqual(contents.count, 4)
        XCTAssertEqual(contents[0].fileKey, "1")
        XCTAssertEqual(contents[0].displayName(lang: .en), "1 - Introducing Biology")
        XCTAssertEqual(contents[0].allResources.first?.displayTitle, "Pronunciation")
        XCTAssertEqual(contents[1].fileKey, "1.1")
        XCTAssertEqual(contents[2].fileKey, "appendix")
        XCTAssertEqual(contents[3].fileKey, "2")

        let objectPagesJSON = """
        {"images":[{"url":"/pdf-reader/data/textbooks/biology-oup/1a/en/contents/pages/1-1.png","w":1654,"h":2339}]}
        """.data(using: .utf8)!
        let objectPages = try JSONDecoder().decode(PageImagesResponse.self, from: objectPagesJSON)
        XCTAssertEqual(objectPages.images?.first?.url, "/pdf-reader/data/textbooks/biology-oup/1a/en/contents/pages/1-1.png")
        XCTAssertEqual(objectPages.images?.first?.w, 1654)

        let stringPagesJSON = """
        {"images":["/pdf-reader/data/past-papers/biology/by-topics/en/paper-1/1/pages/1-1.png"]}
        """.data(using: .utf8)!
        let stringPages = try JSONDecoder().decode(PageImagesResponse.self, from: stringPagesJSON)
        XCTAssertEqual(stringPages.images?.first?.url, "/pdf-reader/data/past-papers/biology/by-topics/en/paper-1/1/pages/1-1.png")
    }

    func testResolveURLPreservesPercentEncodingAndRootRelativePaths() async {
        let api = APIClient(baseURL: URL(string: "https://ai-edu.dedyn.io/pdf-reader/")!)
        let url = await api.resolveURL("/pdf-reader/data/other-learning-resources/pages/02%20CC/page-1.png")
        XCTAssertEqual(url?.absoluteString, "https://ai-edu.dedyn.io/pdf-reader/data/other-learning-resources/pages/02%20CC/page-1.png")
    }

    func testAuthLoginEndpointsAndFormEncoding() async {
        let api = APIClient(baseURL: URL(string: "https://ai-edu.dedyn.io/pdf-reader")!)
        let loginURL = await api.loginEndpointURL()
        let logoutURL = await api.logoutEndpointURL()
        let next = await api.nextPath()
        XCTAssertEqual(loginURL?.absoluteString, "https://ai-edu.dedyn.io/dse-login.php")
        XCTAssertEqual(logoutURL?.absoluteString, "https://ai-edu.dedyn.io/dse-logout.php")
        XCTAssertEqual(next, "/pdf-reader/")

        let encoded = String(data: APIClient.formURLEncode([
            ("username", "alice+1"),
            ("password", "p@ss&w=rd"),
            ("next", "/pdf-reader/")
        ]), encoding: .utf8)
        XCTAssertEqual(encoded, "username=alice%2B1&password=p%40ss%26w%3Drd&next=%2Fpdf-reader%2F")

        let errHTML = "<div class=\"panel\"><div class=\"error\">Invalid username or password.</div></div>"
        XCTAssertEqual(APIClient.extractLoginErrorMessage(from: errHTML), "Invalid username or password.")
    }

    func testAIContentAndSearchDecodingMatchesBackendSchema() throws {
        let aiJSON = """
        {
          "content": {
            "en": {
              "summary": ["Point 1", "Point 2"],
              "flashcards": [
                {"question": "What is Sophia?", "answer": "A robot"}
              ],
              "mcq": [
                {
                  "question": "Pick one",
                  "options": ["Option 1", "Option 2", "Option 3"],
                  "correct": "B",
                  "explanation": "Because B"
                }
              ]
            }
          },
          "textExtracts": {"en": "Sample extract", "zh": ""},
          "updatedAt": "2026-07-03T20:06:57.047502+00:00"
        }
        """.data(using: .utf8)!

        let resp = try JSONDecoder().decode(AIContentResponse.self, from: aiJSON)
        let en = try XCTUnwrap(resp.content?.en)
        XCTAssertEqual(en.summary, ["Point 1", "Point 2"])
        XCTAssertEqual(en.flashcards.count, 1)
        XCTAssertEqual(en.flashcards[0].question, "What is Sophia?")
        XCTAssertEqual(en.flashcards[0].answer, "A robot")
        XCTAssertEqual(en.mcq.count, 1)
        XCTAssertEqual(en.mcq[0].resolvedCorrectIndex, 1)

        let searchJSON = """
        {
          "results": [
            {
              "_id": "6a481661",
              "subjectId": "biology-oup",
              "bookId": "1a",
              "sectionId": 1,
              "pageId": 5,
              "snippet": "Viruses can reproduce...",
              "inlineText": "Viruses can reproduce in living cells",
              "source": "ai"
            }
          ],
          "hasMore": true
        }
        """.data(using: .utf8)!
        let searchResp = try JSONDecoder().decode(SearchResponse.self, from: searchJSON)
        XCTAssertEqual(searchResp.results.count, 1)
        XCTAssertEqual(searchResp.results[0].sectionId, "1")
        XCTAssertEqual(searchResp.results[0].pageId, "5")
        XCTAssertEqual(searchResp.results[0].displaySnippet, "Viruses can reproduce in living cells")
        XCTAssertEqual(searchResp.hasMore, true)
    }

    func testStoredZipArchiveRoundTripAndPageCacheGrouping() async {
        let e1 = StoredZipArchive.Entry(name: "1a/1a-1-en-student.pdf", data: Data("PDF-1-CONTENT".utf8))
        let e2 = StoredZipArchive.Entry(name: "1a/1a-2-en-student.pdf", data: Data("PDF-2-LONGER-CONTENT".utf8))
        let zipData = StoredZipArchive.buildStoredZip(entries: [e1, e2])
        let extracted = StoredZipArchive.extractStoredEntries(from: zipData)
        XCTAssertEqual(extracted.count, 2)
        XCTAssertEqual(extracted[0].name, "1a/1a-1-en-student.pdf")
        XCTAssertEqual(extracted[0].data, e1.data)
        XCTAssertEqual(extracted[1].name, "1a/1a-2-en-student.pdf")
        XCTAssertEqual(extracted[1].data, e2.data)

        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let cache = PageCache(directory: tmp)
        await cache.setData(Data("img1".utf8), forKey: "/pdf-reader/data/textbooks/biology-oup/1a/en/contents/pages/1-1.png")
        await cache.setData(Data("img2".utf8), forKey: "/pdf-reader/data/textbooks/biology-oup/1a/en/contents/pages/1-2.png")
        let groups = await cache.groupedEntries()
        XCTAssertEqual(groups.count, 1)
        XCTAssertEqual(groups[0].group, "biology-oup / 1A / EN Student / §1")
        XCTAssertEqual(groups[0].pages, 2)
        await cache.deleteKeys(groups[0].keys)
        let after = await cache.groupedEntries()
        XCTAssertTrue(after.isEmpty)
    }

    @MainActor
    func testTextbookScrollSyncCoordinatorAndLayout() {
        // Different page heights between EN and TC panes
        let enLayout = ScrollPageLayout(pageHeights: [1000, 1000, 1000], padding: 12, spacing: 16, contentWidth: 800)
        let tcLayout = ScrollPageLayout(pageHeights: [1200, 1200, 1200], padding: 12, spacing: 16, contentWidth: 900)

        // Scroll EN to halfway through page 2 (index 1)
        let enOffsetY = enLayout.topY(forPage: 1) + (1000 + 16) * 0.5
        let (pageIdx, fracY) = enLayout.pagePosition(forOffsetY: enOffsetY, viewportHeight: 600)
        XCTAssertEqual(pageIdx, 1)
        XCTAssertEqual(fracY, 0.5, accuracy: 0.001)

        // Verify TC resolves to halfway through its own page 2
        let tcOffsetY = tcLayout.offsetY(forPageIndex: pageIdx, fractionY: fracY, viewportHeight: 600)
        let expectedTcY = tcLayout.topY(forPage: 1) + (1200 + 16) * 0.5
        XCTAssertEqual(tcOffsetY, expectedTcY, accuracy: 0.5)

        // Verify coordinator broadcasts to other textbook panes without echoing back
        let coord = TextbookScrollSyncCoordinator()
        var enApplied: [TextbookScrollState] = []
        var tcApplied: [TextbookScrollState] = []
        var teacherApplied: [TextbookScrollState] = []
        var visiblePages: [Int] = []
        coord.onVisiblePageIndexChanged = { visiblePages.append($0) }

        coord.register(pane: .enStudent) { enApplied.append($0) }
        coord.register(pane: .tcStudent) { tcApplied.append($0) }
        coord.register(pane: .pastPaper) { _ in XCTFail("PastPaper should not register for textbook scroll sync") }

        coord.paneDidScroll(source: .enStudent, pageIndex: 2, fractionY: 0.35, fractionX: 0.25, isScrollMode: true)
        XCTAssertEqual(enApplied.count, 0)
        XCTAssertEqual(tcApplied, [TextbookScrollState(pageIndex: 2, fractionY: 0.35, fractionX: 0.25)])
        XCTAssertEqual(visiblePages, [2])

        // Newly opened textbook pane immediately syncs to lastState
        coord.register(pane: .enTeacher) { teacherApplied.append($0) }
        XCTAssertEqual(teacherApplied, [TextbookScrollState(pageIndex: 2, fractionY: 0.35, fractionX: 0.25)])

        // Programmatic jump scrolls all textbook panes
        coord.scrollAllTo(pageIndex: 0, fractionY: 0, fractionX: 0)
        XCTAssertEqual(enApplied.last, TextbookScrollState(pageIndex: 0, fractionY: 0, fractionX: 0))
        XCTAssertEqual(tcApplied.last, TextbookScrollState(pageIndex: 0, fractionY: 0, fractionX: 0))
        XCTAssertEqual(teacherApplied.last, TextbookScrollState(pageIndex: 0, fractionY: 0, fractionX: 0))
    }

    @MainActor
    func testUserSelectsAndPreferencesRoundTrip() throws {
        let json = """
        {
          "userId": "alan",
          "lastSubjectId": "physics-oup",
          "lastStudyAction": "bookmarks",
          "selections": {
            "physics-oup": {
              "bookId": "5",
              "sectionId": 2,
              "pageId": 32,
              "scrollFractionY": 0.42,
              "scrollFractionX": 0.1
            },
            "biology-oup": {
              "bookId": "1b",
              "sectionId": "appendix",
              "pageId": 3
            }
          },
          "preferences": {
            "uiLanguage": "tc",
            "theme": "dark",
            "sidebarState": "collapsed",
            "sidebarWidth": 340,
            "drawerWidth": 460,
            "drawerFontSize": 18,
            "bottomToolbarVisible": false,
            "materialMode": "textbook",
            "selectedViews": ["en-teacher", "tc-teacher"],
            "displayMode": "scrolling",
            "thumbCols": 4,
            "zoomByBucket": {"textbook": 1.35, "past-paper": 1.1},
            "fitModeByBucket": {"textbook": "width"},
            "activeTool": "highlight",
            "activeColorHex": "#3498db",
            "lineWidth": 5,
            "aiLangTab": "zh",
            "searchScopePage": true,
            "searchScopeSection": false,
            "searchWholeWord": true,
            "searchSubjects": ["physics-oup", "biology-oup"],
            "bookmarkSort": "alpha",
            "bookmarkOrder": "asc",
            "bookmarkSubjects": ["physics-oup"]
          }
        }
        """.data(using: .utf8)!

        let resp = try JSONDecoder().decode(UserSelectsResponse.self, from: json)
        XCTAssertEqual(resp.selections?["physics-oup"]?.sectionId, "2")
        XCTAssertEqual(resp.selections?["physics-oup"]?.pageId, "32")
        XCTAssertEqual(resp.selections?["biology-oup"]?.sectionId, "appendix")

        let store = ReaderStore()
        store.applyUserSelectsResponse(resp)

        XCTAssertEqual(store.subjectId, "physics-oup")
        XCTAssertEqual(store.lastStudyAction, .bookmarks)
        XCTAssertEqual(store.uiLang, .tc)
        XCTAssertEqual(store.theme, .dark)
        XCTAssertEqual(store.sidebarState, .collapsed)
        XCTAssertEqual(store.drawerFontSize, 18)
        XCTAssertEqual(store.bottomToolbarVisible, false)
        XCTAssertEqual(store.activeViews, [.enTeacher, .tcTeacher])
        XCTAssertEqual(store.displayMode, .scrolling)
        XCTAssertEqual(store.thumbCols, 4)
        XCTAssertEqual(store.zoomByBucket[.textbook], 1.35)
        XCTAssertEqual(store.fitModeByBucket[.textbook], .width)
        XCTAssertEqual(store.activeTool, .highlight)
        XCTAssertEqual(store.activeColorHex, "#3498db")
        XCTAssertEqual(store.lineWidth, 5)
        XCTAssertEqual(store.aiLangTab, "zh")
        XCTAssertEqual(store.searchWholeWord, true)
        XCTAssertEqual(store.bookmarkSort, "alpha")
        XCTAssertEqual(store.bookmarkOrder, "asc")
        XCTAssertEqual(store.bookmarkSubjects, ["physics-oup"])

        let snap = store.currentPreferencesSnapshot()
        XCTAssertEqual(snap.theme, "dark")
        XCTAssertEqual(snap.displayMode, "scrolling")
        XCTAssertEqual(snap.selectedViews, ["en-teacher", "tc-teacher"])
    }

    func testAnnotationQueueCoalescesUnsentAddWhenDeleted() async {
        let transport = MockAnnotationTransport(initialRemarks: [])
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let queue = AnnotationQueue(apiClient: transport, directory: tmp)
        let stroke = AnnotationRemark(createdAt: "stroke-1", tool: "pen", langId: "en", role: "student", pageId: "1")

        await queue.enqueue(userId: "u1", subjectId: "math", bookId: "1a", sectionId: "1", type: "addRemark", remark: stroke)
        await queue.enqueue(userId: "u1", subjectId: "math", bookId: "1a", sectionId: "1", type: "deleteRemark", remark: stroke)
        await queue.flush()

        let batches = await transport.postedActionTypes
        XCTAssertEqual(batches, [["deleteRemark"]])
        let remaining = await queue.pendingCount
        XCTAssertEqual(remaining, 0)
    }

    func testAnnotationQueueSeparatesAddAndDeleteBatches() async {
        let existing = AnnotationRemark(createdAt: "old-1", tool: "pen", langId: "en", role: "student", pageId: "1")
        let transport = MockAnnotationTransport(initialRemarks: [existing])
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let queue = AnnotationQueue(apiClient: transport, directory: tmp)
        let fresh = AnnotationRemark(createdAt: "new-2", tool: "pen", langId: "en", role: "student", pageId: "1")

        await queue.enqueue(userId: "u1", subjectId: "math", bookId: "1a", sectionId: "1", type: "addRemark", remark: fresh)
        await queue.enqueue(userId: "u1", subjectId: "math", bookId: "1a", sectionId: "1", type: "deleteRemark", remark: existing)
        await queue.flush()

        let batches = await transport.postedActionTypes
        XCTAssertEqual(batches, [["addRemark"], ["deleteRemark"]])
        let dbIds = await transport.storedRemarkIds
        XCTAssertEqual(dbIds, ["new-2"])
    }

    func testAnnotationQueueFallbackDeletesSurvivingRemark() async {
        let legacy = AnnotationRemark(createdAt: "1767306600123", tool: "pen", langId: "tc", role: "teacher", pageId: "2")
        let transport = MockAnnotationTransport(initialRemarks: [legacy], ignorePostDeletes: true)
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let queue = AnnotationQueue(apiClient: transport, directory: tmp)

        await queue.enqueue(userId: "u1", subjectId: "math", bookId: "1a", sectionId: "1", type: "deleteRemark", remark: legacy)
        await queue.flush()

        let fallbackCalls = await transport.fallbackDeleteCount
        XCTAssertGreaterThanOrEqual(fallbackCalls, 1)
        let dbIds = await transport.storedRemarkIds
        XCTAssertEqual(dbIds, [])
        let remaining = await queue.pendingCount
        XCTAssertEqual(remaining, 0)
    }
}

private actor MockAnnotationTransport: AnnotationQueueTransport {
    private var remarks: [AnnotationRemark]
    private let ignorePostDeletes: Bool
    private(set) var postedActionTypes: [[String]] = []
    private(set) var fallbackDeleteCount = 0

    init(initialRemarks: [AnnotationRemark], ignorePostDeletes: Bool = false) {
        self.remarks = initialRemarks
        self.ignorePostDeletes = ignorePostDeletes
    }

    var storedRemarkIds: [String] {
        remarks.map(\.id)
    }

    func postRemarkActions(
        userId: String,
        subjectId: String,
        bookId: String,
        sectionId: String,
        actions: [AnnotationActionPayload]
    ) async throws -> RemarksResponse {
        postedActionTypes.append(actions.map(\.type))
        for action in actions {
            if action.type == "addRemark" {
                remarks.append(action.payload)
            } else if action.type == "deleteRemark", !ignorePostDeletes {
                remarks.removeAll { $0.id == action.payload.id }
            }
        }
        return RemarksResponse(remarks: remarks)
    }

    func deleteSingleRemark(
        userId: String,
        subjectId: String,
        bookId: String,
        sectionId: String,
        pageId: String?,
        langId: String?,
        role: String?,
        createdAt: String
    ) async throws -> RemarksResponse {
        fallbackDeleteCount += 1
        remarks.removeAll { $0.id == createdAt }
        return RemarksResponse(remarks: remarks)
    }
}
