import Foundation

public protocol AnnotationQueueTransport: Sendable {
    func postRemarkActions(
        userId: String,
        subjectId: String,
        bookId: String,
        sectionId: String,
        actions: [AnnotationActionPayload]
    ) async throws -> RemarksResponse

    func deleteSingleRemark(
        userId: String,
        subjectId: String,
        bookId: String,
        sectionId: String,
        pageId: String?,
        langId: String?,
        role: String?,
        createdAt: String
    ) async throws -> RemarksResponse
}

extension APIClient: AnnotationQueueTransport {}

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
    private var activeFlushTask: Task<Void, Never>?
    private let transport: AnnotationQueueTransport
    private let maxBatch = 20
    private let maxRetries = 10

    public init(apiClient: AnnotationQueueTransport, directory: URL? = nil) {
        self.transport = apiClient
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

    public func pendingChanges(
        userId: String,
        subjectId: String,
        bookId: String,
        sectionId: String?
    ) -> (added: [AnnotationRemark], deletedIds: Set<String>) {
        let prefix = "\(userId)|\(subjectId)|\(bookId)|"
        var addedById: [String: AnnotationRemark] = [:]
        var deletedIds = Set<String>()
        for item in queue {
            if let sectionId {
                guard item.scopeKey == "\(prefix)\(sectionId)" else { continue }
            } else {
                guard item.scopeKey.hasPrefix(prefix) else { continue }
            }
            let remark = item.action.payload
            if item.action.type == "deleteRemark" {
                addedById.removeValue(forKey: remark.id)
                deletedIds.insert(remark.id)
            } else if item.action.type == "addRemark" {
                deletedIds.remove(remark.id)
                addedById[remark.id] = remark
            }
        }
        return (Array(addedById.values), deletedIds)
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
        if type == "deleteRemark" {
            // If an unsent addRemark for the exact same stroke is still queued locally,
            // drop it so it is never pushed to the database. Keep the deleteRemark as well
            // in case an earlier copy already reached the server.
            queue.removeAll {
                $0.scopeKey == scopeKey
                    && $0.action.type == "addRemark"
                    && $0.action.payload.id == remark.id
            }
        }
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
        flushTask?.cancel()
        flushTask = nil
        if let activeFlushTask {
            await activeFlushTask.value
            if queue.isEmpty { return }
        }
        let task = Task {
            await self.performFlush()
        }
        activeFlushTask = task
        await task.value
        activeFlushTask = nil
    }

    private func performFlush() async {
        while !queue.isEmpty {
            let first = queue[0]
            // Take a contiguous prefix matching BOTH scopeKey and action.type so that
            // addRemark and deleteRemark are never mixed in the same HTTP batch
            // (older servers executed adds and deletes in parallel via Promise.all).
            var batch: [QueuedAction] = []
            for item in queue {
                guard batch.count < maxBatch,
                      item.scopeKey == first.scopeKey,
                      item.action.type == first.action.type else {
                    break
                }
                batch.append(item)
            }
            guard !batch.isEmpty else { return }

            do {
                let resp = try await transport.postRemarkActions(
                    userId: first.userId,
                    subjectId: first.subjectId,
                    bookId: first.bookId,
                    sectionId: first.sectionId,
                    actions: batch.map { $0.action }
                )

                var confirmedClientIds = Set<String>()
                if first.action.type == "deleteRemark" {
                    let remainingById = Dictionary(resp.remarks.map { ($0.id, $0) }, uniquingKeysWith: { firstVal, _ in firstVal })
                    for item in batch {
                        let targetId = item.action.payload.id
                        if let surviving = remainingById[targetId] {
                            // POST /api/remarks/actions returned 200 OK but the stroke is still in MongoDB
                            // (e.g. numeric createdAt or mismatched pageId/langId/role on the server).
                            // Fall back to DELETE /api/remarks which matches String(createdAt) across roles/langs.
                            let removed = await fallbackDeleteSingleRemark(item: item, serverRemark: surviving)
                            if removed {
                                confirmedClientIds.insert(item.action.clientId)
                            }
                        } else {
                            confirmedClientIds.insert(item.action.clientId)
                        }
                    }
                } else {
                    confirmedClientIds = Set(batch.map { $0.action.clientId })
                }

                queue.removeAll { confirmedClientIds.contains($0.action.clientId) }
                let unconfirmedIds = Set(batch.map { $0.action.clientId }).subtracting(confirmedClientIds)
                if !unconfirmedIds.isEmpty {
                    for i in queue.indices where unconfirmedIds.contains(queue[i].action.clientId) {
                        queue[i].retries += 1
                    }
                    queue.removeAll { $0.retries >= maxRetries }
                    persist()
                    return
                }
                persist()
            } catch {
                for i in queue.indices where batch.contains(where: { $0.action.clientId == queue[i].action.clientId }) {
                    queue[i].retries += 1
                }
                queue.removeAll { $0.retries >= maxRetries }
                persist()
                return
            }
        }
    }

    /// Fallback deletion via `DELETE /api/remarks?...&createdAt=...` when `POST /api/remarks/actions`
    /// left the stroke in MongoDB. Returns true once the server response no longer contains `createdAt`.
    private func fallbackDeleteSingleRemark(item: QueuedAction, serverRemark: AnnotationRemark) async -> Bool {
        let payload = item.action.payload
        let targetId = payload.id
        let resolvedPageId = serverRemark.pageId ?? payload.pageId
        let resolvedLangId = serverRemark.langId ?? payload.langId
        let resolvedRole = serverRemark.role ?? payload.role

        let attempts: [(pageId: String?, langId: String?, role: String?)] = [
            (resolvedPageId, resolvedLangId, resolvedRole),
            (resolvedPageId, nil, "student"),
            (resolvedPageId, nil, "teacher"),
            (nil, nil, "student"),
            (nil, nil, "teacher"),
            (nil, nil, nil)
        ]

        for attempt in attempts {
            if let resp = try? await transport.deleteSingleRemark(
                userId: item.userId,
                subjectId: item.subjectId,
                bookId: item.bookId,
                sectionId: item.sectionId,
                pageId: attempt.pageId,
                langId: attempt.langId,
                role: attempt.role,
                createdAt: targetId
            ) {
                if !resp.remarks.contains(where: { $0.id == targetId }) {
                    return true
                }
            }
        }
        return false
    }
}
