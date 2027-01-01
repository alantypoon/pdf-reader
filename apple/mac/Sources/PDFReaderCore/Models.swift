import Foundation

// MARK: - Lossy Decoding Helpers

public extension KeyedDecodingContainer {
    func decodeLossyStringIfPresent(forKey key: Key) -> String? {
        if let str = try? decodeIfPresent(String.self, forKey: key) {
            return str
        }
        if let intVal = try? decodeIfPresent(Int.self, forKey: key) {
            return String(intVal)
        }
        if let doubleVal = try? decodeIfPresent(Double.self, forKey: key) {
            if doubleVal.rounded(.towardZero) == doubleVal {
                return String(Int(doubleVal))
            }
            return String(doubleVal)
        }
        return nil
    }
}

// MARK: - Platform Device Family

public enum AppleDeviceFormFactor: String, Sendable {
    case mac
    case iphone
    case ipad
}

// MARK: - UI Language & Theme

public enum UILanguage: String, Codable, CaseIterable, Sendable {
    case en
    case tc

    public var label: String {
        switch self {
        case .en: return "EN"
        case .tc: return "中文"
        }
    }

    public var shortBadge: String {
        switch self {
        case .en: return "EN"
        case .tc: return "繁"
        }
    }
}

public enum AppThemeMode: String, Codable, CaseIterable, Sendable {
    case light
    case dark
}

public enum DisplayMode: String, Codable, CaseIterable, Sendable {
    case pagination
    case scrolling
    case thumbnails
}

public enum MaterialMode: String, Codable, CaseIterable, Sendable {
    case textbook
    case inDepth
    case papersByTopics
    case papersByYears
}

public enum SidebarState: String, Codable, Sendable {
    case expanded
    case collapsed
    case hidden
}

public enum RightDrawerKind: String, Codable, CaseIterable, Sendable {
    case resources
    case ai
    case search
    case bookmarks
}

public enum StudyAction: String, Codable, CaseIterable, Sendable {
    case resources
    case ai
    case search
    case bookmarks
}

// MARK: - Subjects & Views

public struct SubjectDefinition: Identifiable, Hashable, Sendable {
    public let id: String
    public let shortCode: String
    public let enName: String
    public let tcName: String
    public let hasInDepth: Bool
    public let inDepthLabelKey: String

    public init(
        id: String,
        shortCode: String,
        enName: String,
        tcName: String,
        hasInDepth: Bool = false,
        inDepthLabelKey: String = "inDepth"
    ) {
        self.id = id
        self.shortCode = shortCode
        self.enName = enName
        self.tcName = tcName
        self.hasInDepth = hasInDepth
        self.inDepthLabelKey = inDepthLabelKey
    }

    public static let allSubjects: [SubjectDefinition] = [
        SubjectDefinition(id: "biology-oup", shortCode: "BIO", enName: "Biology", tcName: "生物"),
        SubjectDefinition(id: "chemistry-aristo", shortCode: "CHEM", enName: "Chemistry", tcName: "化學", hasInDepth: true, inDepthLabelKey: "intensive"),
        SubjectDefinition(id: "math-oup", shortCode: "MATH", enName: "Math", tcName: "數學"),
        SubjectDefinition(id: "physics-oup", shortCode: "PHY", enName: "Physics", tcName: "物理"),
        SubjectDefinition(id: "bafs-a-nss", shortCode: "BAFS-A", enName: "BAFS (Compulsory)", tcName: "企會財 (必修)"),
        SubjectDefinition(id: "bafs-b-nss", shortCode: "BAFS-B", enName: "BAFS (Accounting)", tcName: "企會財 (會計)")
    ]
}

public enum ViewPaneKind: String, Codable, CaseIterable, Identifiable, Sendable {
    case enStudent = "en-student"
    case tcStudent = "tc-student"
    case enTeacher = "en-teacher"
    case tcTeacher = "tc-teacher"
    case pastPaper = "past-paper"
    case ppRelated = "pp-related"
    case questions = "questions"
    case answers = "answers"
    case misc = "misc"
    case myPaper = "my-paper"

    public var id: String { rawValue }

    public var isTextbookPane: Bool {
        switch self {
        case .enStudent, .tcStudent, .enTeacher, .tcTeacher:
            return true
        default:
            return false
        }
    }

    public var annotationLangId: String {
        switch self {
        case .tcStudent, .tcTeacher:
            return "tc"
        case .myPaper:
            return "my-paper"
        case .pastPaper, .ppRelated, .questions, .answers, .misc:
            return "past-paper"
        default:
            return "en"
        }
    }

    public var annotationRole: String {
        switch self {
        case .enTeacher, .tcTeacher:
            return "teacher"
        default:
            return "student"
        }
    }

    public var zoomBucket: ZoomBucket {
        switch self {
        case .pastPaper, .ppRelated:
            return .pastPaper
        case .myPaper:
            return .myPaper
        default:
            return .textbook
        }
    }
}

public enum ZoomBucket: String, Codable, CaseIterable, Sendable {
    case textbook = "textbook"
    case pastPaper = "past-paper"
    case myPaper = "my-paper"
}

public enum ZoomFitMode: String, Codable, Sendable {
    case none
    case width
    case height
}

// MARK: - Catalog & Pages

public struct CatalogResponse: Codable, Sendable {
    public let activeBookId: String?
    public let books: [String]?
    public let chapters: [CatalogChapter]?
    public let availableLanguages: [String]?
    public let availableAudiences: [String: [String]]?
}

public struct CatalogChapter: Codable, Identifiable, Hashable, Sendable {
    public let id: String
    public let name: String?
    public let nameEn: String?
    public let nameZh: String?
    public let availableLanguages: [String]?
    public let availableAudiences: [String: [String]]?
    public let contents: [CatalogSection]?

    public func displayName(lang: UILanguage) -> String {
        switch lang {
        case .en:
            if let name, !name.isEmpty { return name }
            if let nameEn, !nameEn.isEmpty { return "\(id.uppercased()) - \(nameEn)" }
            return id.uppercased()
        case .tc:
            if let nameZh, !nameZh.isEmpty { return "\(id.uppercased()) - \(nameZh)" }
            if let name, !name.isEmpty { return name }
            return id.uppercased()
        }
    }
}

public struct LocalizedSectionInfo: Codable, Hashable, Sendable {
    public let name: String?
    public let resources: [SectionResource]?
}

public struct CatalogSection: Codable, Identifiable, Hashable, Sendable {
    public let section: String
    public let page: String?
    public let paper: String?
    public let year: String?
    public let lang: String?
    public let en: LocalizedSectionInfo?
    public let tc: LocalizedSectionInfo?

    public var id: String {
        if let year, !year.isEmpty {
            return "\(year)-\(lang ?? "")-\(section)"
        }
        if let paper, !paper.isEmpty {
            return "\(paper)-\(lang ?? "")-\(section)"
        }
        return "\(section)::\(page ?? "")"
    }

    /// Value passed as `page=` query param to `/api/page`.
    public var fileKey: String {
        if let page, !page.isEmpty { return page }
        return section
    }

    public func displayName(lang: UILanguage) -> String {
        let preferred = lang == .tc ? (tc?.name ?? en?.name) : (en?.name ?? tc?.name)
        let title = (preferred ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if title.isEmpty {
            return section
        }
        return "\(section) - \(title)"
    }

    public var allResources: [SectionResource] {
        var result: [SectionResource] = []
        if let enRes = en?.resources {
            result.append(contentsOf: enRes.map { $0.withLanguage("en") })
        }
        if let tcRes = tc?.resources {
            result.append(contentsOf: tcRes.map { $0.withLanguage("tc") })
        }
        return result
    }

    enum CodingKeys: String, CodingKey {
        case section, page, paper, year, lang, en, tc
    }

    public init(
        section: String,
        page: String? = nil,
        paper: String? = nil,
        year: String? = nil,
        lang: String? = nil,
        en: LocalizedSectionInfo? = nil,
        tc: LocalizedSectionInfo? = nil
    ) {
        self.section = section
        self.page = page
        self.paper = paper
        self.year = year
        self.lang = lang
        self.en = en
        self.tc = tc
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.section = c.decodeLossyStringIfPresent(forKey: .section) ?? ""
        self.page = c.decodeLossyStringIfPresent(forKey: .page)
        self.paper = c.decodeLossyStringIfPresent(forKey: .paper)
        self.year = c.decodeLossyStringIfPresent(forKey: .year)
        self.lang = c.decodeLossyStringIfPresent(forKey: .lang)
        self.en = try? c.decodeIfPresent(LocalizedSectionInfo.self, forKey: .en)
        self.tc = try? c.decodeIfPresent(LocalizedSectionInfo.self, forKey: .tc)
    }
}

public struct SectionResource: Codable, Identifiable, Hashable, Sendable {
    public var id: String { "\(displayTitle)-\(url ?? "")-\(page ?? "")-\(language ?? "")" }
    public let name: String?
    public let title: String?
    public let page: String?
    public let url: String?
    public let urlOrig: String?
    public let type: String?
    public let language: String?

    public var displayTitle: String {
        if let name, !name.isEmpty { return name }
        if let title, !title.isEmpty { return title }
        return url ?? "Resource"
    }

    public func withLanguage(_ lang: String) -> SectionResource {
        SectionResource(
            name: name,
            title: title,
            page: page,
            url: url,
            urlOrig: urlOrig,
            type: type,
            language: language ?? lang
        )
    }

    enum CodingKeys: String, CodingKey {
        case name, title, page, url, type, language
        case urlOrig = "url-orig"
    }

    public init(
        name: String? = nil,
        title: String? = nil,
        page: String? = nil,
        url: String? = nil,
        urlOrig: String? = nil,
        type: String? = nil,
        language: String? = nil
    ) {
        self.name = name
        self.title = title
        self.page = page
        self.url = url
        self.urlOrig = urlOrig
        self.type = type
        self.language = language
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.name = try? c.decodeIfPresent(String.self, forKey: .name)
        self.title = try? c.decodeIfPresent(String.self, forKey: .title)
        self.page = c.decodeLossyStringIfPresent(forKey: .page)
        self.url = try? c.decodeIfPresent(String.self, forKey: .url)
        self.urlOrig = try? c.decodeIfPresent(String.self, forKey: .urlOrig)
        self.type = try? c.decodeIfPresent(String.self, forKey: .type)
        self.language = try? c.decodeIfPresent(String.self, forKey: .language)
    }
}

public struct PageImageItem: Codable, Hashable, Identifiable, Sendable {
    public var id: String { url }
    public let url: String
    public let w: Double?
    public let h: Double?

    public init(url: String, w: Double? = nil, h: Double? = nil) {
        self.url = url
        self.w = w
        self.h = h
    }

    enum CodingKeys: String, CodingKey {
        case url, w, h
    }

    public init(from decoder: Decoder) throws {
        if let single = try? decoder.singleValueContainer(), let str = try? single.decode(String.self) {
            self.url = str
            self.w = nil
            self.h = nil
            return
        }
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.url = try c.decode(String.self, forKey: .url)
        self.w = try? c.decodeIfPresent(Double.self, forKey: .w)
        self.h = try? c.decodeIfPresent(Double.self, forKey: .h)
    }
}

public struct PageImagesResponse: Codable, Sendable {
    public let images: [PageImageItem]?
    public let url: String?
    public let pdfUrl: String?
    public let availableTypes: [String]?

    public var resolvedPdfURL: String? {
        if let url, !url.isEmpty { return url }
        if let pdfUrl, !pdfUrl.isEmpty { return pdfUrl }
        return nil
    }
}

// MARK: - Past Papers & Other Resources

public struct PastPaperSectionGroup: Codable, Sendable {
    public let chapter: String?
    public let contents: [CatalogSection]?
    public let availableTypesByYear: [String: [String]]?
}

public struct PastPapersCatalogResponse: Codable, Sendable {
    public let byTopics: PastPaperSectionGroup?
    public let byYears: PastPaperSectionGroup?
}

public struct PpVideoSection: Codable, Identifiable, Sendable {
    public var id: String { section }
    public let section: String
    public let label: String?
    public let questions: [PpVideoQuestion]
}

public struct PpVideoQuestion: Codable, Identifiable, Sendable {
    public var id: String { "\(question)-\(file)" }
    public let question: String
    public let file: String
    public let url: String
}

public struct PpVideosResponse: Codable, Sendable {
    public let sections: [PpVideoSection]
}

public struct OtherResourceEntry: Codable, Identifiable, Hashable, Sendable {
    public let id: String
    public let name: String?
    public let chapter: String?
    public let source: [String]?
    public let pdfUrl: String?

    enum CodingKeys: String, CodingKey {
        case id, name, chapter, source, pdfUrl
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = c.decodeLossyStringIfPresent(forKey: .id) ?? UUID().uuidString
        self.name = try? c.decodeIfPresent(String.self, forKey: .name)
        self.chapter = c.decodeLossyStringIfPresent(forKey: .chapter)
        if let arr = try? c.decodeIfPresent([String].self, forKey: .source) {
            self.source = arr
        } else if let str = try? c.decodeIfPresent(String.self, forKey: .source) {
            self.source = [str]
        } else {
            self.source = nil
        }
        self.pdfUrl = try? c.decodeIfPresent(String.self, forKey: .pdfUrl)
    }
}

public struct OtherLearningResourcesResponse: Codable, Sendable {
    public let questions: [OtherResourceEntry]?
    public let answers: [OtherResourceEntry]?
    public let misc: [OtherResourceEntry]?

    public init(questions: [OtherResourceEntry]? = nil, answers: [OtherResourceEntry]? = nil, misc: [OtherResourceEntry]? = nil) {
        self.questions = questions
        self.answers = answers
        self.misc = misc
    }
}

// MARK: - Annotations

public enum AnnotationTool: String, Codable, CaseIterable, Identifiable, Sendable {
    case highlight
    case pen
    case text
    case eraser
    case move
    case hand

    public var id: String { rawValue }

    public var supportsColor: Bool {
        self == .pen || self == .highlight || self == .text
    }
}

public struct NormalizedPoint: Codable, Hashable, Sendable {
    public var x: Double
    public var y: Double

    public init(x: Double, y: Double) {
        self.x = x
        self.y = y
    }

    /// Web remarks store page coordinates in 0...100. Apple strokes use 0...1.
    public var usesPercentScale: Bool { x > 1 || y > 1 }

    public var unitX: Double { usesPercentScale ? x / 100 : x }
    public var unitY: Double { usesPercentScale ? y / 100 : y }
}

public enum AnnotationClock {
    private static let lock = NSLock()
    private static var lastStamp = ""
    private static var sequence = 0

    /// Unique Hong Kong timestamp with milliseconds, matching the web reader.
    public static func stamp(now: Date = Date()) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        formatter.timeZone = TimeZone(secondsFromGMT: 8 * 3600)
        var value = formatter.string(from: now)
        lock.lock()
        if value == lastStamp {
            sequence += 1
            value = "\(value)-\(sequence)"
        } else {
            lastStamp = value
            sequence = 0
        }
        lock.unlock()
        return value
    }
}

public struct AnnotationRemark: Codable, Identifiable, Hashable, Sendable {
    public var id: String { createdAt }
    public let createdAt: String
    public var tool: String
    public var color: String?
    public var lineWidth: Double?
    public var points: [NormalizedPoint]?
    public var x: Double?
    public var y: Double?
    public var width: Double?
    public var height: Double?
    public var fontSize: Double?
    public var text: String?
    public var html: String?
    public var langId: String?
    public var role: String?
    public var pageId: String?
    public var sectionId: String?
    public var bookId: String?
    public var subjectId: String?

    public init(
        createdAt: String,
        tool: String,
        color: String? = nil,
        lineWidth: Double? = nil,
        points: [NormalizedPoint]? = nil,
        x: Double? = nil,
        y: Double? = nil,
        width: Double? = nil,
        height: Double? = nil,
        fontSize: Double? = nil,
        text: String? = nil,
        html: String? = nil,
        langId: String? = nil,
        role: String? = nil,
        pageId: String? = nil,
        sectionId: String? = nil,
        bookId: String? = nil,
        subjectId: String? = nil
    ) {
        self.createdAt = createdAt
        self.tool = tool
        self.color = color
        self.lineWidth = lineWidth
        self.points = points
        self.x = x
        self.y = y
        self.width = width
        self.height = height
        self.fontSize = fontSize
        self.text = text
        self.html = html
        self.langId = langId
        self.role = role
        self.pageId = pageId
        self.sectionId = sectionId
        self.bookId = bookId
        self.subjectId = subjectId
    }

    enum CodingKeys: String, CodingKey {
        case createdAt, tool, color, lineWidth, points, x, y, width, height, fontSize, text, html, langId, role, pageId, page, sectionId, bookId, subjectId
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.createdAt = c.decodeLossyStringIfPresent(forKey: .createdAt) ?? UUID().uuidString
        self.tool = (try? c.decode(String.self, forKey: .tool)) ?? "pen"
        self.color = try? c.decodeIfPresent(String.self, forKey: .color)
        self.lineWidth = try? c.decodeIfPresent(Double.self, forKey: .lineWidth)
        self.points = try? c.decodeIfPresent([NormalizedPoint].self, forKey: .points)
        self.x = try? c.decodeIfPresent(Double.self, forKey: .x)
        self.y = try? c.decodeIfPresent(Double.self, forKey: .y)
        self.width = try? c.decodeIfPresent(Double.self, forKey: .width)
        self.height = try? c.decodeIfPresent(Double.self, forKey: .height)
        self.fontSize = try? c.decodeIfPresent(Double.self, forKey: .fontSize)
        self.text = try? c.decodeIfPresent(String.self, forKey: .text)
        self.html = try? c.decodeIfPresent(String.self, forKey: .html)
        self.langId = c.decodeLossyStringIfPresent(forKey: .langId)
        self.role = c.decodeLossyStringIfPresent(forKey: .role)
        self.pageId = c.decodeLossyStringIfPresent(forKey: .pageId) ?? c.decodeLossyStringIfPresent(forKey: .page)
        self.sectionId = c.decodeLossyStringIfPresent(forKey: .sectionId)
        self.bookId = c.decodeLossyStringIfPresent(forKey: .bookId)
        self.subjectId = c.decodeLossyStringIfPresent(forKey: .subjectId)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(createdAt, forKey: .createdAt)
        try c.encode(tool, forKey: .tool)
        try c.encodeIfPresent(color, forKey: .color)
        try c.encodeIfPresent(lineWidth, forKey: .lineWidth)
        try c.encodeIfPresent(points, forKey: .points)
        try c.encodeIfPresent(x, forKey: .x)
        try c.encodeIfPresent(y, forKey: .y)
        try c.encodeIfPresent(width, forKey: .width)
        try c.encodeIfPresent(height, forKey: .height)
        try c.encodeIfPresent(fontSize, forKey: .fontSize)
        try c.encodeIfPresent(text, forKey: .text)
        try c.encodeIfPresent(html, forKey: .html)
        try c.encodeIfPresent(langId, forKey: .langId)
        try c.encodeIfPresent(role, forKey: .role)
        try c.encodeIfPresent(pageId, forKey: .pageId)
        try c.encodeIfPresent(pageId, forKey: .page)
        try c.encodeIfPresent(sectionId, forKey: .sectionId)
        try c.encodeIfPresent(bookId, forKey: .bookId)
        try c.encodeIfPresent(subjectId, forKey: .subjectId)
    }
}

public struct RemarksResponse: Codable, Sendable {
    public let remarks: [AnnotationRemark]
}

public struct AnnotationActionPayload: Codable, Sendable {
    public let type: String // "addRemark" | "deleteRemark"
    public let clientId: String
    public let payload: AnnotationRemark
}

public struct RedoEntry: Sendable, Equatable {
    public var remarks: [AnnotationRemark]

    public init(remarks: [AnnotationRemark]) {
        self.remarks = remarks
    }
}

public struct RedoListResponse: Codable, Sendable {
    public let actions: [RedoPayload]
}

/// One redo-stack item. Accepts a raw remark, the web `{ type, remark }` form,
/// and the web `{ type: "restore-page", remarks }` form.
public struct RedoPayload: Codable, Sendable {
    public let type: String?
    public let remark: AnnotationRemark?
    public let remarks: [AnnotationRemark]?

    public var entry: RedoEntry? {
        if let remarks, !remarks.isEmpty {
            return RedoEntry(remarks: remarks)
        }
        if let remark, !remark.createdAt.isEmpty {
            return RedoEntry(remarks: [remark])
        }
        return nil
    }

    enum CodingKeys: String, CodingKey {
        case type, remark, remarks, createdAt
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.type = try? c.decodeIfPresent(String.self, forKey: .type)
        self.remarks = try? c.decodeIfPresent([AnnotationRemark].self, forKey: .remarks)
        if let nested = try? c.decodeIfPresent(AnnotationRemark.self, forKey: .remark) {
            self.remark = nested
        } else if c.decodeLossyStringIfPresent(forKey: .createdAt) != nil {
            self.remark = try? AnnotationRemark(from: decoder)
        } else {
            self.remark = nil
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(type, forKey: .type)
        try c.encodeIfPresent(remark, forKey: .remark)
        try c.encodeIfPresent(remarks, forKey: .remarks)
    }
}

public struct RedoAction: Codable, Sendable {
    public let action: RedoPayload?

    public var entry: RedoEntry? { action?.entry }
}

public enum HexColor {
    public static func rgb(_ hex: String) -> (r: Double, g: Double, b: Double) {
        let cleaned = hex.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "#", with: "")
        var value: UInt64 = 0
        Scanner(string: cleaned).scanHexInt64(&value)
        return (
            Double((value >> 16) & 0xFF) / 255.0,
            Double((value >> 8) & 0xFF) / 255.0,
            Double(value & 0xFF) / 255.0
        )
    }
}

public enum PopularColors {
    public static let defaultHex = "#9acd32"
    public static let palette: [String] = [
        "#9acd32", "#000000", "#e74c3c", "#e67e22", "#f1c40f",
        "#2ecc71", "#1abc9c", "#3498db", "#2980b9", "#9b59b6",
        "#e91e63", "#795548", "#95a5a6"
    ]
}

// MARK: - AI Study Materials

public struct AIStudyLanguageContent: Codable, Sendable {
    public let summary: [String]
    public let flashcards: [AIFlashCard]
    public let mcq: [AIMCQQuestion]
    public let textExtract: String?
    public let raw: String?
    public let error: String?

    public var hasDisplayableContent: Bool {
        !summary.isEmpty || !flashcards.isEmpty || !mcq.isEmpty || (raw?.isEmpty == false)
    }

    enum CodingKeys: String, CodingKey {
        case summary, flashcards, flashCards, mcq, quiz, textExtract, raw, error
    }

    public init(
        summary: [String] = [],
        flashcards: [AIFlashCard] = [],
        mcq: [AIMCQQuestion] = [],
        textExtract: String? = nil,
        raw: String? = nil,
        error: String? = nil
    ) {
        self.summary = summary
        self.flashcards = flashcards
        self.mcq = mcq
        self.textExtract = textExtract
        self.raw = raw
        self.error = error
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)

        // summary can be [String], single String, or [{text/summary: String}]
        if let arr = try? c.decodeIfPresent([String].self, forKey: .summary) {
            self.summary = arr.filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        } else if let str = try? c.decodeIfPresent(String.self, forKey: .summary), !str.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            self.summary = [str]
        } else if let objs = try? c.decodeIfPresent([[String: String]].self, forKey: .summary) {
            self.summary = objs.compactMap { $0["text"] ?? $0["summary"] }.filter { !$0.isEmpty }
        } else {
            self.summary = []
        }

        // flashcards or flashCards
        if let cards = try? c.decodeIfPresent([AIFlashCard].self, forKey: .flashcards) {
            self.flashcards = cards
        } else if let cards = try? c.decodeIfPresent([AIFlashCard].self, forKey: .flashCards) {
            self.flashcards = cards
        } else {
            self.flashcards = []
        }

        // mcq or quiz
        if let questions = try? c.decodeIfPresent([AIMCQQuestion].self, forKey: .mcq) {
            self.mcq = questions
        } else if let questions = try? c.decodeIfPresent([AIMCQQuestion].self, forKey: .quiz) {
            self.mcq = questions
        } else {
            self.mcq = []
        }

        self.textExtract = try? c.decodeIfPresent(String.self, forKey: .textExtract)
        self.raw = try? c.decodeIfPresent(String.self, forKey: .raw)
        self.error = try? c.decodeIfPresent(String.self, forKey: .error)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(summary, forKey: .summary)
        try c.encode(flashcards, forKey: .flashcards)
        try c.encode(mcq, forKey: .mcq)
        try c.encodeIfPresent(textExtract, forKey: .textExtract)
        try c.encodeIfPresent(raw, forKey: .raw)
        try c.encodeIfPresent(error, forKey: .error)
    }
}

public struct AIFlashCard: Codable, Identifiable, Hashable, Sendable {
    public var id: String { "\(question)-\(answer)" }
    public let question: String
    public let answer: String

    // Compatibility aliases
    public var front: String { question }
    public var back: String { answer }

    enum CodingKeys: String, CodingKey {
        case question, answer, front, back
    }

    public init(question: String, answer: String) {
        self.question = question
        self.answer = answer
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.question = (try? c.decodeIfPresent(String.self, forKey: .question))
            ?? (try? c.decodeIfPresent(String.self, forKey: .front))
            ?? ""
        self.answer = (try? c.decodeIfPresent(String.self, forKey: .answer))
            ?? (try? c.decodeIfPresent(String.self, forKey: .back))
            ?? ""
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(question, forKey: .question)
        try c.encode(answer, forKey: .answer)
    }
}

public struct AIMCQQuestion: Codable, Identifiable, Hashable, Sendable {
    public var id: String { question }
    public let question: String
    public let options: [String]
    public let correct: String?
    public let answerIndex: Int?
    public let correctIndex: Int?
    public let answer: String?
    public let explanation: String?

    public var resolvedCorrectIndex: Int? {
        if let correct = correct?.trimmingCharacters(in: .whitespacesAndNewlines), !correct.isEmpty {
            let upper = correct.uppercased()
            // Match single letter "A", "B", "C", "D", ...
            if upper.count == 1, let scalar = upper.unicodeScalars.first, scalar.value >= 65 && scalar.value <= 90 {
                let letterIdx = Int(scalar.value - 65)
                if letterIdx >= 0 && letterIdx < options.count {
                    return letterIdx
                }
            }
            // Match option starting with "<correct>." or "<correct>)"
            if let idx = options.firstIndex(where: { $0.uppercased().hasPrefix(upper + ".") || $0.uppercased().hasPrefix(upper + ")") || $0.uppercased().hasPrefix(upper + " ") }) {
                return idx
            }
            if let idx = Int(correct), idx >= 0 && idx < options.count {
                return idx
            }
            if let idx = options.firstIndex(of: correct) {
                return idx
            }
        }
        if let answerIndex { return answerIndex }
        if let correctIndex { return correctIndex }
        if let answer, let idx = options.firstIndex(of: answer) { return idx }
        return nil
    }

    enum CodingKeys: String, CodingKey {
        case question, options, correct, answerIndex, correctIndex, answer, explanation
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.question = (try? c.decodeIfPresent(String.self, forKey: .question)) ?? ""
        self.options = (try? c.decodeIfPresent([String].self, forKey: .options)) ?? []
        self.correct = c.decodeLossyStringIfPresent(forKey: .correct)
        self.answerIndex = try? c.decodeIfPresent(Int.self, forKey: .answerIndex)
        self.correctIndex = try? c.decodeIfPresent(Int.self, forKey: .correctIndex)
        self.answer = try? c.decodeIfPresent(String.self, forKey: .answer)
        self.explanation = try? c.decodeIfPresent(String.self, forKey: .explanation)
    }
}

public struct AIContentEnvelope: Codable, Sendable {
    public let en: AIStudyLanguageContent?
    public let zh: AIStudyLanguageContent?

    enum CodingKeys: String, CodingKey {
        case en, zh, tc
    }

    public init(en: AIStudyLanguageContent?, zh: AIStudyLanguageContent?) {
        self.en = en
        self.zh = zh
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.en = try? c.decodeIfPresent(AIStudyLanguageContent.self, forKey: .en)
        self.zh = (try? c.decodeIfPresent(AIStudyLanguageContent.self, forKey: .zh))
            ?? (try? c.decodeIfPresent(AIStudyLanguageContent.self, forKey: .tc))
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(en, forKey: .en)
        try c.encodeIfPresent(zh, forKey: .zh)
    }
}

public struct AIContentResponse: Codable, Sendable {
    public let content: AIContentEnvelope?
    public let textExtract: String?
    public let textExtracts: [String: String]?
    public let updatedAt: String?

    enum CodingKeys: String, CodingKey {
        case content, textExtract, textExtracts, updatedAt
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.content = try? c.decodeIfPresent(AIContentEnvelope.self, forKey: .content)
        self.textExtract = try? c.decodeIfPresent(String.self, forKey: .textExtract)
        self.textExtracts = try? c.decodeIfPresent([String: String].self, forKey: .textExtracts)
        self.updatedAt = try? c.decodeIfPresent(String.self, forKey: .updatedAt)
    }
}

// MARK: - Search & Bookmarks & Logs

public struct SearchResultItem: Codable, Identifiable, Hashable, Sendable {
    public let id: String
    public let subjectId: String?
    public let bookId: String?
    public let bookName: String?
    public let sectionId: String?
    public let sectionName: String?
    public let pageId: String?
    public let snippet: String?
    public let inlineText: String?
    public let fullText: String?
    public let source: String?
    public let langId: String?
    public let updatedAt: String?

    public var displaySnippet: String {
        if let inlineText, !inlineText.isEmpty { return inlineText }
        if let snippet, !snippet.isEmpty { return snippet }
        return fullText ?? ""
    }

    enum CodingKeys: String, CodingKey {
        case _id, id, subjectId, bookId, bookName, sectionId, sectionName, pageId, snippet, inlineText, fullText, source, langId, updatedAt
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.subjectId = c.decodeLossyStringIfPresent(forKey: .subjectId)
        self.bookId = c.decodeLossyStringIfPresent(forKey: .bookId)
        self.bookName = try? c.decodeIfPresent(String.self, forKey: .bookName)
        self.sectionId = c.decodeLossyStringIfPresent(forKey: .sectionId)
        self.sectionName = try? c.decodeIfPresent(String.self, forKey: .sectionName)
        self.pageId = c.decodeLossyStringIfPresent(forKey: .pageId)
        self.snippet = try? c.decodeIfPresent(String.self, forKey: .snippet)
        self.inlineText = try? c.decodeIfPresent(String.self, forKey: .inlineText)
        self.fullText = try? c.decodeIfPresent(String.self, forKey: .fullText)
        self.source = try? c.decodeIfPresent(String.self, forKey: .source)
        self.langId = try? c.decodeIfPresent(String.self, forKey: .langId)
        self.updatedAt = try? c.decodeIfPresent(String.self, forKey: .updatedAt)
        self.id = c.decodeLossyStringIfPresent(forKey: ._id)
            ?? c.decodeLossyStringIfPresent(forKey: .id)
            ?? "\(self.source ?? "")-\(self.subjectId ?? "")-\(self.bookId ?? "")-\(self.sectionId ?? "")-\(self.pageId ?? "")-\(self.snippet ?? "")"
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encodeIfPresent(subjectId, forKey: .subjectId)
        try c.encodeIfPresent(bookId, forKey: .bookId)
        try c.encodeIfPresent(bookName, forKey: .bookName)
        try c.encodeIfPresent(sectionId, forKey: .sectionId)
        try c.encodeIfPresent(sectionName, forKey: .sectionName)
        try c.encodeIfPresent(pageId, forKey: .pageId)
        try c.encodeIfPresent(snippet, forKey: .snippet)
        try c.encodeIfPresent(inlineText, forKey: .inlineText)
        try c.encodeIfPresent(fullText, forKey: .fullText)
        try c.encodeIfPresent(source, forKey: .source)
        try c.encodeIfPresent(langId, forKey: .langId)
        try c.encodeIfPresent(updatedAt, forKey: .updatedAt)
    }
}

public struct SearchResponse: Codable, Sendable {
    public let results: [SearchResultItem]
    public let hasMore: Bool?
}

public struct BookmarkItem: Codable, Identifiable, Hashable, Sendable {
    public let id: String
    public let subjectId: String
    public let bookId: String
    public let sectionId: String
    public let pageId: String
    public let bookName: String?
    public let sectionName: String?
    public let scrollTop: Double?
    public let scrollLeft: Double?
    public let createdAt: String?
    public let updatedAt: String?
    public let textExtract: String?

    enum CodingKeys: String, CodingKey {
        case id, _id, subjectId, bookId, sectionId, pageId, bookName, sectionName, scrollTop, scrollLeft, createdAt, updatedAt, textExtract
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = c.decodeLossyStringIfPresent(forKey: .id)
            ?? c.decodeLossyStringIfPresent(forKey: ._id)
            ?? UUID().uuidString
        self.subjectId = c.decodeLossyStringIfPresent(forKey: .subjectId) ?? ""
        self.bookId = c.decodeLossyStringIfPresent(forKey: .bookId) ?? ""
        self.sectionId = c.decodeLossyStringIfPresent(forKey: .sectionId) ?? ""
        self.pageId = c.decodeLossyStringIfPresent(forKey: .pageId) ?? "1"
        self.bookName = try? c.decodeIfPresent(String.self, forKey: .bookName)
        self.sectionName = try? c.decodeIfPresent(String.self, forKey: .sectionName)
        self.scrollTop = try? c.decodeIfPresent(Double.self, forKey: .scrollTop)
        self.scrollLeft = try? c.decodeIfPresent(Double.self, forKey: .scrollLeft)
        self.createdAt = try? c.decodeIfPresent(String.self, forKey: .createdAt)
        self.updatedAt = try? c.decodeIfPresent(String.self, forKey: .updatedAt)
        self.textExtract = try? c.decodeIfPresent(String.self, forKey: .textExtract)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(subjectId, forKey: .subjectId)
        try c.encode(bookId, forKey: .bookId)
        try c.encode(sectionId, forKey: .sectionId)
        try c.encode(pageId, forKey: .pageId)
        try c.encodeIfPresent(bookName, forKey: .bookName)
        try c.encodeIfPresent(sectionName, forKey: .sectionName)
        try c.encodeIfPresent(scrollTop, forKey: .scrollTop)
        try c.encodeIfPresent(scrollLeft, forKey: .scrollLeft)
        try c.encodeIfPresent(createdAt, forKey: .createdAt)
        try c.encodeIfPresent(updatedAt, forKey: .updatedAt)
        try c.encodeIfPresent(textExtract, forKey: .textExtract)
    }
}

public struct BookmarksResponse: Codable, Sendable {
    public let items: [BookmarkItem]
    public let total: Int?
    public let offset: Int?
    public let limit: Int?
}

public struct UserActionLogItem: Codable, Identifiable, Hashable, Sendable {
    public var id: String { "\(datetime ?? "")-\(actionType ?? "")-\(page ?? "")" }
    public let datetime: String?
    public let actionType: String?
    public let subjectId: String?
    public let bookName: String?
    public let sectionName: String?
    public let page: String?
    public let language: String?
    public let durationMs: Int?

    enum CodingKeys: String, CodingKey {
        case datetime, actionType, subjectId, bookName, sectionName, page, language, durationMs
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.datetime = try? c.decodeIfPresent(String.self, forKey: .datetime)
        self.actionType = try? c.decodeIfPresent(String.self, forKey: .actionType)
        self.subjectId = c.decodeLossyStringIfPresent(forKey: .subjectId)
        self.bookName = try? c.decodeIfPresent(String.self, forKey: .bookName)
        self.sectionName = try? c.decodeIfPresent(String.self, forKey: .sectionName)
        self.page = c.decodeLossyStringIfPresent(forKey: .page)
        self.language = try? c.decodeIfPresent(String.self, forKey: .language)
        self.durationMs = try? c.decodeIfPresent(Int.self, forKey: .durationMs)
    }
}

public struct UserActionsResponse: Codable, Sendable {
    public let userId: String?
    public let items: [UserActionLogItem]
    public let nextCursor: String?
}

public struct SessionUserResponse: Codable, Sendable {
    public let userId: String?
}

public struct UserPreferencesState: Codable, Equatable, Sendable {
    public var uiLanguage: String?
    public var theme: String?
    public var sidebarState: String?
    public var sidebarWidth: Double?
    public var drawerWidth: Double?
    public var drawerFontSize: Double?
    public var bottomToolbarVisible: Bool?
    public var materialMode: String?
    public var selectedViews: [String]?
    public var displayMode: String?
    public var thumbCols: Int?
    public var zoomByBucket: [String: Double]?
    public var fitModeByBucket: [String: String]?
    public var activeTool: String?
    public var activeColorHex: String?
    public var lineWidth: Double?
    public var aiLangTab: String?
    public var searchScopePage: Bool?
    public var searchScopeSection: Bool?
    public var searchWholeWord: Bool?
    public var searchSubjects: [String]?
    public var bookmarkSort: String?
    public var bookmarkOrder: String?
    public var bookmarkSubjects: [String]?

    public init(
        uiLanguage: String? = nil,
        theme: String? = nil,
        sidebarState: String? = nil,
        sidebarWidth: Double? = nil,
        drawerWidth: Double? = nil,
        drawerFontSize: Double? = nil,
        bottomToolbarVisible: Bool? = nil,
        materialMode: String? = nil,
        selectedViews: [String]? = nil,
        displayMode: String? = nil,
        thumbCols: Int? = nil,
        zoomByBucket: [String: Double]? = nil,
        fitModeByBucket: [String: String]? = nil,
        activeTool: String? = nil,
        activeColorHex: String? = nil,
        lineWidth: Double? = nil,
        aiLangTab: String? = nil,
        searchScopePage: Bool? = nil,
        searchScopeSection: Bool? = nil,
        searchWholeWord: Bool? = nil,
        searchSubjects: [String]? = nil,
        bookmarkSort: String? = nil,
        bookmarkOrder: String? = nil,
        bookmarkSubjects: [String]? = nil
    ) {
        self.uiLanguage = uiLanguage
        self.theme = theme
        self.sidebarState = sidebarState
        self.sidebarWidth = sidebarWidth
        self.drawerWidth = drawerWidth
        self.drawerFontSize = drawerFontSize
        self.bottomToolbarVisible = bottomToolbarVisible
        self.materialMode = materialMode
        self.selectedViews = selectedViews
        self.displayMode = displayMode
        self.thumbCols = thumbCols
        self.zoomByBucket = zoomByBucket
        self.fitModeByBucket = fitModeByBucket
        self.activeTool = activeTool
        self.activeColorHex = activeColorHex
        self.lineWidth = lineWidth
        self.aiLangTab = aiLangTab
        self.searchScopePage = searchScopePage
        self.searchScopeSection = searchScopeSection
        self.searchWholeWord = searchWholeWord
        self.searchSubjects = searchSubjects
        self.bookmarkSort = bookmarkSort
        self.bookmarkOrder = bookmarkOrder
        self.bookmarkSubjects = bookmarkSubjects
    }
}

public struct UserSelectsResponse: Codable, Sendable {
    public let userId: String?
    public let lastSubjectId: String?
    public let lastStudyAction: String?
    public let selections: [String: SubjectSelectionState]?
    public let preferences: UserPreferencesState?
}

public struct SubjectSelectionState: Codable, Equatable, Sendable {
    public var bookId: String?
    public var sectionId: String?
    public var pageId: String?
    public var physicsChapterId: String?
    public var pastPaperYear: String?
    public var pastPaperLanguage: String?
    public var pastPaperYearType: String?
    public var pastPaperPaperType: String?
    public var pastPaperTopicId: String?
    public var scrollFractionY: Double?
    public var scrollFractionX: Double?

    public init(
        bookId: String? = nil,
        sectionId: String? = nil,
        pageId: String? = nil,
        physicsChapterId: String? = nil,
        pastPaperYear: String? = nil,
        pastPaperLanguage: String? = nil,
        pastPaperYearType: String? = nil,
        pastPaperPaperType: String? = nil,
        pastPaperTopicId: String? = nil,
        scrollFractionY: Double? = nil,
        scrollFractionX: Double? = nil
    ) {
        self.bookId = bookId
        self.sectionId = sectionId
        self.pageId = pageId
        self.physicsChapterId = physicsChapterId
        self.pastPaperYear = pastPaperYear
        self.pastPaperLanguage = pastPaperLanguage
        self.pastPaperYearType = pastPaperYearType
        self.pastPaperPaperType = pastPaperPaperType
        self.pastPaperTopicId = pastPaperTopicId
        self.scrollFractionY = scrollFractionY
        self.scrollFractionX = scrollFractionX
    }

    enum CodingKeys: String, CodingKey {
        case bookId, sectionId, pageId, physicsChapterId, pastPaperYear, pastPaperLanguage, pastPaperYearType, pastPaperPaperType, pastPaperTopicId, scrollFractionY, scrollFractionX
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.bookId = c.decodeLossyStringIfPresent(forKey: .bookId)
        self.sectionId = c.decodeLossyStringIfPresent(forKey: .sectionId)
        self.pageId = c.decodeLossyStringIfPresent(forKey: .pageId)
        self.physicsChapterId = c.decodeLossyStringIfPresent(forKey: .physicsChapterId)
        self.pastPaperYear = c.decodeLossyStringIfPresent(forKey: .pastPaperYear)
        self.pastPaperLanguage = c.decodeLossyStringIfPresent(forKey: .pastPaperLanguage)
        self.pastPaperYearType = c.decodeLossyStringIfPresent(forKey: .pastPaperYearType)
        self.pastPaperPaperType = c.decodeLossyStringIfPresent(forKey: .pastPaperPaperType)
        self.pastPaperTopicId = c.decodeLossyStringIfPresent(forKey: .pastPaperTopicId)
        self.scrollFractionY = try? c.decodeIfPresent(Double.self, forKey: .scrollFractionY)
        self.scrollFractionX = try? c.decodeIfPresent(Double.self, forKey: .scrollFractionX)
    }
}

public struct SaveUserSelectsPayload: Encodable, Sendable {
    public let userId: String
    public let lastSubjectId: String
    public let subjectId: String
    public let bookId: String
    public let sectionId: String
    public let pageId: String
    public let physicsChapterId: String?
    public let pastPaperYear: String?
    public let pastPaperLanguage: String?
    public let pastPaperYearType: String?
    public let pastPaperPaperType: String?
    public let pastPaperTopicId: String?
    public let scrollFractionY: Double?
    public let scrollFractionX: Double?
    public let lastStudyAction: String?
    public let preferences: UserPreferencesState

    public init(
        userId: String,
        lastSubjectId: String,
        subjectId: String,
        bookId: String,
        sectionId: String,
        pageId: String,
        physicsChapterId: String? = nil,
        pastPaperYear: String? = nil,
        pastPaperLanguage: String? = nil,
        pastPaperYearType: String? = nil,
        pastPaperPaperType: String? = nil,
        pastPaperTopicId: String? = nil,
        scrollFractionY: Double? = nil,
        scrollFractionX: Double? = nil,
        lastStudyAction: String? = nil,
        preferences: UserPreferencesState
    ) {
        self.userId = userId
        self.lastSubjectId = lastSubjectId
        self.subjectId = subjectId
        self.bookId = bookId
        self.sectionId = sectionId
        self.pageId = pageId
        self.physicsChapterId = physicsChapterId
        self.pastPaperYear = pastPaperYear
        self.pastPaperLanguage = pastPaperLanguage
        self.pastPaperYearType = pastPaperYearType
        self.pastPaperPaperType = pastPaperPaperType
        self.pastPaperTopicId = pastPaperTopicId
        self.scrollFractionY = scrollFractionY
        self.scrollFractionX = scrollFractionX
        self.lastStudyAction = lastStudyAction
        self.preferences = preferences
    }
}
