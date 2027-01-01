import Foundation

/// Offline-first annotation queue mirroring `src/annotationQueue.js`.
/// Persists pending actions to disk and flushes in batches of up to 20 after 300ms idle.
public actor AnnotationQueue {
    public struct QueuedAction: Codable, Sendable {
        public let scopeKey: String
        public let userId: String
        public let subjectId: String
        public let bookId: String
        public let sectionId: String
        public let action: AnnotationActionPayload
        public var retries: Int
    }

    private let storageURL: URL
    private var queue: [QueuedAction] = []
    private var flushTask: Task<Void, Never>?
    private let apiClient: APIClient
    private let maxBatch = 20
    private let maxRetries = 3

    public init(apiClient: APIClient, directory: URL? = nil) {
        self.apiClient = apiClient
        let baseDir = directory ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first ?? FileManager.default.temporaryDirectory
        self.storageURL = baseDir.appendingPathComponent("pdfReaderAnnotationQueue.json")
        if let data = try? Data(contentsOf: storageURL),
           let decoded = try? JSONDecoder().decode([QueuedAction].self, from: data) {
            self.queue = decoded
        }
    }

    public var pendingCount: Int {
        queue.count
    }

    public func enqueue(
        userId: String,
        subjectId: String,
        bookId: String,
        sectionId: String,
        type: String,
        remark: AnnotationRemark
    ) {
        let scopeKey = "\(userId)|\(subjectId)|\(bookId)|\(sectionId)"
        let item = QueuedAction(
            scopeKey: scopeKey,
            userId: userId,
            subjectId: subjectId,
            bookId: bookId,
            sectionId: sectionId,
            action: AnnotationActionPayload(type: type, clientId: UUID().uuidString, payload: remark),
            retries: 0
        )
        queue.append(item)
        persist()
        scheduleFlush()
    }

    private func persist() {
        let dir = storageURL.deletingLastPathComponent()
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        if let data = try? JSONEncoder().encode(queue) {
            try? data.write(to: storageURL, options: .atomic)
        }
    }

    private func scheduleFlush() {
        flushTask?.cancel()
        flushTask = Task {
            try? await Task.sleep(nanoseconds: 300_000_000)
            guard !Task.isCancelled else { return }
            await flush()
        }
    }

    public func flush() async {
        guard !queue.isEmpty else { return }
        let first = queue[0]
        let sameScope = queue.prefix(maxBatch).filter { $0.scopeKey == first.scopeKey }
        guard !sameScope.isEmpty else { return }

        do {
            _ = try await apiClient.postRemarkActions(
                userId: first.userId,
                subjectId: first.subjectId,
                bookId: first.bookId,
                sectionId: first.sectionId,
                actions: sameScope.map { $0.action }
            )
            let sentIds = Set(sameScope.map { $0.action.clientId })
            queue.removeAll { sentIds.contains($0.action.clientId) }
            persist()
            if !queue.isEmpty {
                await flush()
            }
        } catch {
            for i in queue.indices where sameScope.contains(where: { $0.action.clientId == queue[i].action.clientId }) {
                queue[i].retries += 1
            }
            queue.removeAll { $0.retries >= maxRetries }
            persist()
        }
    }
}
