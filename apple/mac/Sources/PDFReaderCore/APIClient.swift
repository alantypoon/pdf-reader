import Foundation

public enum APIError: LocalizedError, Equatable, Sendable {
    case invalidURL(String)
    case authenticationRequired
    case loginFailed(String)
    case httpError(Int, String)
    case decodingError(String)

    public var errorDescription: String? {
        switch self {
        case .invalidURL(let url): return "Invalid URL: \(url)"
        case .authenticationRequired: return "Authentication required. Please sign in."
        case .loginFailed(let msg): return msg
        case .httpError(let code, let body): return "HTTP \(code): \(body)"
        case .decodingError(let msg): return "Decoding error: \(msg)"
        }
    }
}

/// Prevents URLSession from silently following nginx `302 -> /dse-login.php` redirects
/// so API calls can detect unauthenticated sessions cleanly and `POST /dse-login.php`
/// can capture `Set-Cookie: dse_auth=...` directly.
private final class NoRedirectDelegate: NSObject, URLSessionTaskDelegate, Sendable {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

public actor APIClient {
    public static let defaultBaseURL = URL(string: "https://ai-edu.dedyn.io/pdf-reader/")!

    public private(set) var baseURL: URL
    private let session: URLSession
    private let noRedirectDelegate = NoRedirectDelegate()

    public init(baseURL: URL = APIClient.defaultBaseURL) {
        self.baseURL = Self.normalizeBaseURL(baseURL)
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 180
        config.timeoutIntervalForResource = 180
        config.httpCookieStorage = HTTPCookieStorage.shared
        config.httpShouldSetCookies = true
        config.httpCookieAcceptPolicy = .always
        self.session = URLSession(configuration: config, delegate: noRedirectDelegate, delegateQueue: nil)
    }

    private static func normalizeBaseURL(_ url: URL) -> URL {
        var str = url.absoluteString.trimmingCharacters(in: .whitespacesAndNewlines)
        if !str.hasSuffix("/") {
            str += "/"
        }
        return URL(string: str) ?? url
    }

    public func configure(baseURL: URL) {
        self.baseURL = Self.normalizeBaseURL(baseURL)
    }

    public func resolveURL(_ pathOrURL: String) -> URL? {
        if pathOrURL.hasPrefix("http://") || pathOrURL.hasPrefix("https://") {
            return URL(string: pathOrURL)
        }
        if let rel = URL(string: pathOrURL, relativeTo: baseURL)?.absoluteURL {
            return rel
        }
        let encoded = pathOrURL.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? pathOrURL
        return URL(string: encoded, relativeTo: baseURL)?.absoluteURL
    }

    public func loginEndpointURL() -> URL? {
        URL(string: "/dse-login.php", relativeTo: baseURL)?.absoluteURL
    }

    public func logoutEndpointURL() -> URL? {
        URL(string: "/dse-logout.php", relativeTo: baseURL)?.absoluteURL
    }

    public func nextPath() -> String {
        let p = baseURL.path
        if p.isEmpty || p == "/" { return "/pdf-reader/" }
        return p.hasSuffix("/") ? p : p + "/"
    }

    // MARK: - Auth-Login (dse_auth cookie)

    public static func formURLEncode(_ fields: [(String, String)]) -> Data {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        let body = fields.map { key, value in
            let k = key.addingPercentEncoding(withAllowedCharacters: allowed) ?? key
            let v = value.addingPercentEncoding(withAllowedCharacters: allowed) ?? value
            return "\(k)=\(v)"
        }.joined(separator: "&")
        return Data(body.utf8)
    }

    public static func extractLoginErrorMessage(from html: String) -> String? {
        guard let range = html.range(of: #"<div class="error">([\s\S]*?)</div>"#, options: .regularExpression) else {
            return nil
        }
        let inner = String(html[range])
            .replacingOccurrences(of: #"<[^>]+>"#, with: "", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return inner.isEmpty ? nil : inner
    }

    public func hasPersistedAuthCookie() -> Bool {
        guard let originURL = loginEndpointURL(),
              let cookies = HTTPCookieStorage.shared.cookies(for: originURL) else {
            return false
        }
        return cookies.contains { $0.name == "dse_auth" && !$0.value.isEmpty }
    }

    public func clearAuthCookies() {
        guard let host = baseURL.host?.lowercased(),
              let allCookies = HTTPCookieStorage.shared.cookies else {
            return
        }
        for cookie in allCookies where cookie.domain.lowercased().hasSuffix(host) && cookie.name == "dse_auth" {
            HTTPCookieStorage.shared.deleteCookie(cookie)
        }
    }

    /// Authenticates directly against the web app's `/dse-login.php` endpoint.
    /// Stores the returned 1-year HMAC-signed `dse_auth` cookie in `HTTPCookieStorage.shared`
    /// and verifies the session via `GET api/session-user`.
    public func loginWithAuthLogin(username: String, password: String) async throws -> String {
        let trimmedUser = username.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedUser.isEmpty, !password.isEmpty else {
            throw APIError.loginFailed("Please enter both username and password.")
        }
        guard let loginURL = loginEndpointURL() else {
            throw APIError.invalidURL("/dse-login.php")
        }

        var req = URLRequest(url: loginURL)
        req.httpMethod = "POST"
        req.setValue("application/x-www-form-urlencoded; charset=utf-8", forHTTPHeaderField: "Content-Type")
        req.httpBody = Self.formURLEncode([
            ("username", trimmedUser),
            ("password", password),
            ("next", nextPath())
        ])

        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else {
            throw APIError.loginFailed("Invalid response from login server.")
        }

        // Persist any Set-Cookie headers explicitly in shared cookie storage
        if let headers = http.allHeaderFields as? [String: String] {
            let cookies = HTTPCookie.cookies(withResponseHeaderFields: headers, for: loginURL)
            for cookie in cookies {
                HTTPCookieStorage.shared.setCookie(cookie)
            }
        }

        if (300..<400).contains(http.statusCode) {
            // Confirm cookie works with backend session-user
            let sessionResp = try await fetchSessionUser()
            let confirmed = (sessionResp.userId ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if !confirmed.isEmpty {
                return confirmed
            }
            if hasPersistedAuthCookie() {
                return trimmedUser
            }
            throw APIError.loginFailed("Sign in succeeded, but session cookie was not accepted by the server.")
        }

        if http.statusCode == 404 {
            throw APIError.loginFailed("auth-login (/dse-login.php) not found at \(loginURL.absoluteString). Point Server URL to the nginx endpoint (e.g. https://ai-edu.dedyn.io/pdf-reader/).")
        }

        let html = String(data: data, encoding: .utf8) ?? ""
        if let extracted = Self.extractLoginErrorMessage(from: html) {
            throw APIError.loginFailed(extracted)
        }
        throw APIError.loginFailed("Sign in failed (HTTP \(http.statusCode)).")
    }

    /// Logs out using the web app's `/api/user-actions/logout` + `/dse-logout.php` flow
    /// and removes the persisted `dse_auth` cookie.
    public func logoutWithAuthLogin(subjectId: String?) async {
        try? await logout(subjectId: subjectId)
        if let logoutURL = logoutEndpointURL() {
            var req = URLRequest(url: logoutURL)
            req.httpMethod = "GET"
            _ = try? await session.data(for: req)
        }
        clearAuthCookies()
    }

    // MARK: - Request Helpers

    private func makeRequest(
        path: String,
        query: [URLQueryItem] = [],
        method: String = "GET",
        body: Data? = nil,
        extraHeaders: [String: String] = [:]
    ) throws -> URLRequest {
        guard var components = URLComponents(url: baseURL.appendingPathComponent(path), resolvingAgainstBaseURL: false) else {
            throw APIError.invalidURL(path)
        }
        if !query.isEmpty {
            components.queryItems = query
        }
        guard let url = components.url else {
            throw APIError.invalidURL(path)
        }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.httpShouldHandleCookies = true
        if body != nil {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = body
        }
        for (k, v) in extraHeaders {
            req.setValue(v, forHTTPHeaderField: k)
        }
        return req
    }

    private func validateHTTPResponse(_ response: URLResponse, data: Data) throws {
        guard let http = response as? HTTPURLResponse else {
            throw APIError.httpError(0, "Invalid response")
        }
        // Nginx auth_request returns 302 -> /dse-login.php when unauthenticated
        if (300..<400).contains(http.statusCode) {
            let location = (http.value(forHTTPHeaderField: "Location") ?? "").lowercased()
            if location.contains("dse-login.php") {
                throw APIError.authenticationRequired
            }
            throw APIError.httpError(http.statusCode, "Unexpected redirect to \(location)")
        }
        if http.statusCode == 401 || http.statusCode == 403 {
            throw APIError.authenticationRequired
        }
        guard (200..<300).contains(http.statusCode) else {
            let msg = String(data: data, encoding: .utf8) ?? ""
            throw APIError.httpError(http.statusCode, msg)
        }
    }

    private func send<T: Decodable>(_ req: URLRequest, as type: T.Type) async throws -> T {
        let (data, response) = try await session.data(for: req)
        try validateHTTPResponse(response, data: data)
        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            throw APIError.decodingError(error.localizedDescription)
        }
    }

    private func sendVoid(_ req: URLRequest) async throws {
        let (data, response) = try await session.data(for: req)
        try validateHTTPResponse(response, data: data)
    }

    // MARK: - Session & User

    public func fetchSessionUser() async throws -> SessionUserResponse {
        let req = try makeRequest(path: "api/session-user")
        return try await send(req, as: SessionUserResponse.self)
    }

    public func fetchUserSelects(userId: String) async throws -> UserSelectsResponse {
        let req = try makeRequest(path: "api/user-selects", query: [URLQueryItem(name: "userId", value: userId)])
        return try await send(req, as: UserSelectsResponse.self)
    }

    public func saveUserSelects(_ payload: SaveUserSelectsPayload) async throws {
        let data = try JSONEncoder().encode(payload)
        let req = try makeRequest(path: "api/user-selects", method: "POST", body: data)
        try await sendVoid(req)
    }

    public func logUserAction(actionType: String, subjectId: String? = nil, chapter: String? = nil, section: String? = nil, page: String? = nil, language: String? = nil) async throws {
        var body: [String: String] = ["actionType": actionType]
        if let subjectId { body["subjectId"] = subjectId }
        if let chapter { body["chapter"] = chapter }
        if let section { body["section"] = section }
        if let page { body["page"] = page }
        if let language { body["language"] = language }
        let data = try JSONEncoder().encode(body)
        let req = try makeRequest(path: "api/user-actions", method: "POST", body: data)
        try await sendVoid(req)
    }

    public func logout(subjectId: String?) async throws {
        let body: [String: String] = subjectId.map { ["subjectId": $0] } ?? [:]
        let data = try JSONEncoder().encode(body)
        let req = try makeRequest(path: "api/user-actions/logout", method: "POST", body: data)
        try await sendVoid(req)
    }

    public func fetchUserActions(userId: String?, search: String = "", sort: String = "datetime", direction: String = "desc", cursor: String? = nil, limit: Int = 30) async throws -> UserActionsResponse {
        let path = userId.map { "api/user-actions/\($0)" } ?? "api/user-actions"
        var query = [
            URLQueryItem(name: "search", value: search),
            URLQueryItem(name: "sort", value: sort),
            URLQueryItem(name: "direction", value: direction),
            URLQueryItem(name: "limit", value: String(limit))
        ]
        if let cursor { query.append(URLQueryItem(name: "cursor", value: cursor)) }
        let req = try makeRequest(path: path, query: query)
        return try await send(req, as: UserActionsResponse.self)
    }

    // MARK: - Catalog & Pages

    public func fetchCatalog(subjectId: String) async throws -> CatalogResponse {
        let req = try makeRequest(path: "api/catalog", query: [URLQueryItem(name: "book", value: subjectId)])
        return try await send(req, as: CatalogResponse.self)
    }

    public func fetchPage(book: String, chapter: String, language: String, page: String, role: String) async throws -> PageImagesResponse {
        let query = [
            URLQueryItem(name: "book", value: book),
            URLQueryItem(name: "chapter", value: chapter),
            URLQueryItem(name: "language", value: language),
            URLQueryItem(name: "page", value: page),
            URLQueryItem(name: "role", value: role)
        ]
        let req = try makeRequest(path: "api/page", query: query)
        return try await send(req, as: PageImagesResponse.self)
    }

    public func fetchOtherLearningResources() async throws -> OtherLearningResourcesResponse {
        let req = try makeRequest(path: "api/other-learning-resources")
        return try await send(req, as: OtherLearningResourcesResponse.self)
    }

    public func fetchPastPapersCatalog(subjectId: String) async throws -> PastPapersCatalogResponse {
        let req = try makeRequest(path: "api/past-papers/catalog", query: [URLQueryItem(name: "subject", value: subjectId)])
        return try await send(req, as: PastPapersCatalogResponse.self)
    }

    public func fetchPastPaperPages(subjectId: String, mode: String, lang: String, paper: String? = nil, topic: String? = nil, year: String? = nil, type: String? = nil) async throws -> PageImagesResponse {
        var query = [
            URLQueryItem(name: "subject", value: subjectId),
            URLQueryItem(name: "mode", value: mode),
            URLQueryItem(name: "lang", value: lang)
        ]
        if let paper { query.append(URLQueryItem(name: "paper", value: paper)) }
        if let topic { query.append(URLQueryItem(name: "topic", value: topic)) }
        if let year { query.append(URLQueryItem(name: "year", value: year)) }
        if let type { query.append(URLQueryItem(name: "type", value: type)) }
        let req = try makeRequest(path: "api/past-papers/pages", query: query)
        return try await send(req, as: PageImagesResponse.self)
    }

    public func fetchPpVideos(subjectId: String, year: String) async throws -> PpVideosResponse {
        let query = [
            URLQueryItem(name: "subject", value: subjectId),
            URLQueryItem(name: "year", value: year)
        ]
        let req = try makeRequest(path: "api/past-papers/pp-videos", query: query)
        return try await send(req, as: PpVideosResponse.self)
    }

    // MARK: - Remarks & Annotations

    public func fetchRemarks(userId: String, subjectId: String, bookId: String, sectionId: String? = nil, pageId: String? = nil, langId: String? = nil, role: String? = nil) async throws -> RemarksResponse {
        var query = [
            URLQueryItem(name: "userId", value: userId),
            URLQueryItem(name: "subjectId", value: subjectId),
            URLQueryItem(name: "bookId", value: bookId)
        ]
        if let sectionId { query.append(URLQueryItem(name: "sectionId", value: sectionId)) }
        if let pageId { query.append(URLQueryItem(name: "pageId", value: pageId)) }
        if let langId { query.append(URLQueryItem(name: "langId", value: langId)) }
        if let role { query.append(URLQueryItem(name: "role", value: role)) }
        let req = try makeRequest(path: "api/remarks", query: query)
        return try await send(req, as: RemarksResponse.self)
    }

    public func postRemarkActions(userId: String, subjectId: String, bookId: String, sectionId: String, actions: [AnnotationActionPayload]) async throws -> RemarksResponse {
        struct Body: Encodable {
            let userId: String
            let subjectId: String
            let bookId: String
            let sectionId: String
            let actions: [AnnotationActionPayload]
        }
        let data = try JSONEncoder().encode(Body(userId: userId, subjectId: subjectId, bookId: bookId, sectionId: sectionId, actions: actions))
        let req = try makeRequest(path: "api/remarks/actions", method: "POST", body: data)
        return try await send(req, as: RemarksResponse.self)
    }

    public func eraseRemarks(subjectId: String, bookId: String, sectionId: String? = nil, pageId: String? = nil) async throws {
        var query = [
            URLQueryItem(name: "subjectId", value: subjectId),
            URLQueryItem(name: "bookId", value: bookId)
        ]
        if let sectionId { query.append(URLQueryItem(name: "sectionId", value: sectionId)) }
        if let pageId { query.append(URLQueryItem(name: "pageId", value: pageId)) }
        let req = try makeRequest(path: "api/remarks", query: query, method: "DELETE")
        try await sendVoid(req)
    }

    public func deleteSingleRemark(
        userId: String,
        subjectId: String,
        bookId: String,
        sectionId: String,
        pageId: String? = nil,
        langId: String? = nil,
        role: String? = nil,
        createdAt: String
    ) async throws -> RemarksResponse {
        var query = [
            URLQueryItem(name: "userId", value: userId),
            URLQueryItem(name: "subjectId", value: subjectId),
            URLQueryItem(name: "bookId", value: bookId),
            URLQueryItem(name: "sectionId", value: sectionId),
            URLQueryItem(name: "createdAt", value: createdAt)
        ]
        if let pageId, !pageId.isEmpty { query.append(URLQueryItem(name: "pageId", value: pageId)) }
        if let langId, !langId.isEmpty { query.append(URLQueryItem(name: "langId", value: langId)) }
        if let role, !role.isEmpty { query.append(URLQueryItem(name: "role", value: role)) }
        let req = try makeRequest(path: "api/remarks", query: query, method: "DELETE")
        return try await send(req, as: RemarksResponse.self)
    }

    public func fetchRedoActions(userId: String, subjectId: String, bookId: String, sectionId: String, pageId: String) async throws -> [RedoPayload] {
        let query = [
            URLQueryItem(name: "userId", value: userId),
            URLQueryItem(name: "subjectId", value: subjectId),
            URLQueryItem(name: "bookId", value: bookId),
            URLQueryItem(name: "sectionId", value: sectionId),
            URLQueryItem(name: "pageId", value: pageId)
        ]
        let req = try makeRequest(path: "api/annotations-redo", query: query)
        return try await send(req, as: RedoListResponse.self).actions
    }

    public func pushRedoAction(userId: String, subjectId: String, bookId: String, sectionId: String, pageId: String, remark: AnnotationRemark) async throws {
        struct Action: Encodable {
            let type: String
            let remark: AnnotationRemark
        }
        struct Body: Encodable {
            let userId: String
            let subjectId: String
            let bookId: String
            let sectionId: String
            let pageId: String
            let action: Action
        }
        let data = try JSONEncoder().encode(Body(
            userId: userId,
            subjectId: subjectId,
            bookId: bookId,
            sectionId: sectionId,
            pageId: pageId,
            action: Action(type: "add", remark: remark)
        ))
        let req = try makeRequest(path: "api/annotations-redo", method: "POST", body: data)
        try await sendVoid(req)
    }

    public func pushRedoRestore(userId: String, subjectId: String, bookId: String, sectionId: String, pageId: String, remarks: [AnnotationRemark]) async throws {
        struct Action: Encodable {
            let type: String
            let remarks: [AnnotationRemark]
        }
        struct Body: Encodable {
            let userId: String
            let subjectId: String
            let bookId: String
            let sectionId: String
            let pageId: String
            let action: Action
        }
        let data = try JSONEncoder().encode(Body(
            userId: userId,
            subjectId: subjectId,
            bookId: bookId,
            sectionId: sectionId,
            pageId: pageId,
            action: Action(type: "restore-page", remarks: remarks)
        ))
        let req = try makeRequest(path: "api/annotations-redo", method: "POST", body: data)
        try await sendVoid(req)
    }

    public func popLastRedoAction(userId: String, subjectId: String, bookId: String, sectionId: String, pageId: String) async throws -> RedoAction {
        let query = [
            URLQueryItem(name: "userId", value: userId),
            URLQueryItem(name: "subjectId", value: subjectId),
            URLQueryItem(name: "bookId", value: bookId),
            URLQueryItem(name: "sectionId", value: sectionId),
            URLQueryItem(name: "pageId", value: pageId)
        ]
        let req = try makeRequest(path: "api/annotations-redo/last", query: query, method: "DELETE")
        return try await send(req, as: RedoAction.self)
    }

    public func clearRedoActions(userId: String, subjectId: String, bookId: String, sectionId: String, pageId: String) async throws {
        let query = [
            URLQueryItem(name: "userId", value: userId),
            URLQueryItem(name: "subjectId", value: subjectId),
            URLQueryItem(name: "bookId", value: bookId),
            URLQueryItem(name: "sectionId", value: sectionId),
            URLQueryItem(name: "pageId", value: pageId)
        ]
        let req = try makeRequest(path: "api/annotations-redo", query: query, method: "DELETE")
        try await sendVoid(req)
    }

    // MARK: - AI Study Materials

    public func fetchAIContent(subjectId: String, bookId: String, sectionId: String, pageId: String) async throws -> AIContentResponse {
        let query = [
            URLQueryItem(name: "subjectId", value: subjectId),
            URLQueryItem(name: "bookId", value: bookId),
            URLQueryItem(name: "sectionId", value: sectionId),
            URLQueryItem(name: "pageId", value: pageId)
        ]
        let req = try makeRequest(path: "api/ai-content", query: query)
        return try await send(req, as: AIContentResponse.self)
    }

    public func fetchPageTextExtract(subjectId: String, bookId: String, sectionId: String, pageId: String, language: String) async throws -> String {
        struct ExtractResp: Decodable {
            let textExtract: String?
        }
        let query = [
            URLQueryItem(name: "subjectId", value: subjectId),
            URLQueryItem(name: "bookId", value: bookId),
            URLQueryItem(name: "sectionId", value: sectionId),
            URLQueryItem(name: "pageId", value: pageId),
            URLQueryItem(name: "language", value: language)
        ]
        let req = try makeRequest(path: "api/ai-content", query: query)
        return (try await send(req, as: ExtractResp.self)).textExtract ?? ""
    }

    public func generateAIContent(
        subjectId: String,
        bookId: String,
        sectionId: String,
        pageId: String,
        sectionName: String,
        userId: String,
        force: Bool = false,
        skipExtraction: Bool = false,
        skipSummary: Bool = false,
        skipFlashcards: Bool = false,
        skipQuiz: Bool = false
    ) async throws -> AIContentResponse {
        struct Body: Encodable {
            let subjectId: String
            let bookId: String
            let sectionId: String
            let pageId: String
            let sectionName: String
            let userId: String
            let force: Bool
            let skipExtraction: Bool
            let skipSummary: Bool
            let skipFlashcards: Bool
            let skipQuiz: Bool
        }
        let body = Body(
            subjectId: subjectId,
            bookId: bookId,
            sectionId: sectionId,
            pageId: pageId,
            sectionName: sectionName,
            userId: userId,
            force: force,
            skipExtraction: skipExtraction,
            skipSummary: skipSummary,
            skipFlashcards: skipFlashcards,
            skipQuiz: skipQuiz
        )
        let data = try JSONEncoder().encode(body)
        let req = try makeRequest(path: "api/ai-generate", method: "POST", body: data)
        let (respData, response) = try await session.data(for: req)
        try validateHTTPResponse(response, data: respData)
        // Trim keep-alive leading whitespace before decoding JSON
        let trimmed = (String(data: respData, encoding: .utf8) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard let jsonData = trimmed.data(using: .utf8) else {
            throw APIError.decodingError("Empty AI response")
        }
        return try JSONDecoder().decode(AIContentResponse.self, from: jsonData)
    }

    // MARK: - Search & Bookmarks & QR

    public func search(
        query q: String,
        subjectIds: [String] = [],
        bookId: String? = nil,
        sectionId: String? = nil,
        pageId: String? = nil,
        wholeWord: Bool = false,
        includeAnnotations: Bool = true,
        offset: Int = 0,
        limit: Int = 50,
        language: String = "en"
    ) async throws -> SearchResponse {
        var items = [
            URLQueryItem(name: "q", value: q),
            URLQueryItem(name: "offset", value: String(offset)),
            URLQueryItem(name: "limit", value: String(limit)),
            URLQueryItem(name: "language", value: language)
        ]
        for sid in subjectIds where !sid.isEmpty {
            items.append(URLQueryItem(name: "subjectId", value: sid))
        }
        if let bookId, !bookId.isEmpty { items.append(URLQueryItem(name: "bookId", value: bookId)) }
        if let sectionId, !sectionId.isEmpty { items.append(URLQueryItem(name: "sectionId", value: sectionId)) }
        if let pageId, !pageId.isEmpty { items.append(URLQueryItem(name: "pageId", value: pageId)) }
        if includeAnnotations { items.append(URLQueryItem(name: "includeAnnotations", value: "1")) }
        if wholeWord { items.append(URLQueryItem(name: "wholeWord", value: "1")) }
        let req = try makeRequest(path: "api/search", query: items)
        return try await send(req, as: SearchResponse.self)
    }

    public func fetchBookmarks(userId: String, offset: Int = 0, limit: Int = 20, sort: String = "time", order: String = "desc", subjects: [String] = []) async throws -> BookmarksResponse {
        var items = [
            URLQueryItem(name: "userId", value: userId),
            URLQueryItem(name: "offset", value: String(offset)),
            URLQueryItem(name: "limit", value: String(limit)),
            URLQueryItem(name: "sort", value: sort),
            URLQueryItem(name: "order", value: order)
        ]
        if !subjects.isEmpty {
            items.append(URLQueryItem(name: "subjects", value: subjects.joined(separator: ",")))
        }
        let req = try makeRequest(path: "api/bookmarks", query: items)
        return try await send(req, as: BookmarksResponse.self)
    }

    public func addBookmark(subjectId: String, bookId: String, sectionId: String, pageId: String, scrollTop: Double, scrollLeft: Double) async throws {
        struct Body: Encodable {
            let subjectId: String
            let bookId: String
            let sectionId: String
            let pageId: String
            let scrollTop: Double
            let scrollLeft: Double
        }
        let data = try JSONEncoder().encode(Body(subjectId: subjectId, bookId: bookId, sectionId: sectionId, pageId: pageId, scrollTop: scrollTop, scrollLeft: scrollLeft))
        let req = try makeRequest(path: "api/bookmarks", method: "POST", body: data)
        try await sendVoid(req)
    }

    public func deleteBookmark(id: String, userId: String) async throws {
        let req = try makeRequest(path: "api/bookmarks/\(id)", method: "DELETE", extraHeaders: ["X-User-Id": userId])
        try await sendVoid(req)
    }

    public func decodeQR(base64PNG: String) async throws -> String? {
        struct Body: Encodable { let image: String }
        struct Resp: Decodable { let data: String? }
        let data = try JSONEncoder().encode(Body(image: base64PNG))
        let req = try makeRequest(path: "api/qr-decode", method: "POST", body: data)
        return try await send(req, as: Resp.self).data
    }

    public func downloadData(from url: URL) async throws -> Data {
        var req = URLRequest(url: url)
        req.httpShouldHandleCookies = true
        let (data, response) = try await session.data(for: req)
        try validateHTTPResponse(response, data: data)
        return data
    }

    public func downloadSectionPdfsZip(
        book: String,
        chapter: String?,
        section: String?,
        views: [String],
        ppMode: String? = nil,
        ppLang: String? = nil,
        ppPaper: String? = nil,
        ppTopic: String? = nil,
        ppYear: String? = nil,
        ppType: String? = nil,
        resourceIds: [String] = []
    ) async throws -> (data: Data, suggestedFilename: String) {
        var query: [URLQueryItem] = [URLQueryItem(name: "book", value: book)]
        if !views.isEmpty {
            if let chapter { query.append(URLQueryItem(name: "chapter", value: chapter)) }
            if let section { query.append(URLQueryItem(name: "section", value: section)) }
            query.append(URLQueryItem(name: "views", value: views.joined(separator: ",")))
        }
        if let ppMode {
            query.append(URLQueryItem(name: "pp", value: "1"))
            query.append(URLQueryItem(name: "ppSubject", value: book))
            query.append(URLQueryItem(name: "ppMode", value: ppMode))
            query.append(URLQueryItem(name: "ppLang", value: ppLang ?? "en"))
            if ppMode == "by-topics" {
                if let ppPaper, !ppPaper.isEmpty { query.append(URLQueryItem(name: "ppPaper", value: ppPaper)) }
                if let ppTopic, !ppTopic.isEmpty { query.append(URLQueryItem(name: "ppTopic", value: ppTopic)) }
            } else {
                if let ppYear, !ppYear.isEmpty { query.append(URLQueryItem(name: "ppYear", value: ppYear)) }
                query.append(URLQueryItem(name: "ppType", value: ppType ?? "p1"))
            }
        }
        for rid in resourceIds where !rid.isEmpty {
            query.append(URLQueryItem(name: "resource", value: rid))
        }

        let req = try makeRequest(path: "api/section-pdfs.zip", query: query)
        let (data, response) = try await session.data(for: req)
        try validateHTTPResponse(response, data: data)

        var filename = "\(chapter ?? book)-\(section ?? "all")-pdfs.zip"
        if let http = response as? HTTPURLResponse,
           let disp = http.value(forHTTPHeaderField: "Content-Disposition"),
           let range = disp.range(of: #"filename="([^"]+)""#, options: .regularExpression) {
            let match = String(disp[range])
            filename = match
                .replacingOccurrences(of: "filename=\"", with: "")
                .replacingOccurrences(of: "\"", with: "")
        }
        return (data, filename)
    }
}
