import Foundation
import CryptoKit

/// Disk-backed page image/PDF cache mirroring `src/pageCache.js` (IndexedDB store with key metadata).
public actor PageCache {
    public struct CachedEntryInfo: Codable, Identifiable, Hashable, Sendable {
        public var id: String { key }
        public let key: String
        public let byteCount: Int
        public let savedAt: Date

        public init(key: String, byteCount: Int, savedAt: Date = Date()) {
            self.key = key
            self.byteCount = byteCount
            self.savedAt = savedAt
        }
    }

    public struct CachedGroupInfo: Identifiable, Hashable, Sendable {
        public var id: String { group }
        public let group: String
        public let pages: Int
        public let totalBytes: Int
        public let keys: [String]
        public let savedAt: Date
    }

    private let cacheDir: URL
    private let indexURL: URL
    private var entries: [String: CachedEntryInfo] = [:]

    public init(directory: URL? = nil) {
        let base = directory ?? FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first ?? FileManager.default.temporaryDirectory
        self.cacheDir = base.appendingPathComponent("PDFReaderPageCache", isDirectory: true)
        self.indexURL = cacheDir.appendingPathComponent("index.json")
        try? FileManager.default.createDirectory(at: cacheDir, withIntermediateDirectories: true)
        if let data = try? Data(contentsOf: indexURL),
           let decoded = try? JSONDecoder().decode([String: CachedEntryInfo].self, from: data) {
            self.entries = decoded
        }
    }

    private func fileURL(forKey key: String) -> URL {
        let hash = SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
        return cacheDir.appendingPathComponent(hash)
    }

    private func persistIndex() {
        if let data = try? JSONEncoder().encode(entries) {
            try? data.write(to: indexURL, options: .atomic)
        }
    }

    public func hasKey(_ key: String) -> Bool {
        if entries[key] != nil {
            return FileManager.default.fileExists(atPath: fileURL(forKey: key).path)
        }
        return FileManager.default.fileExists(atPath: fileURL(forKey: key).path)
    }

    public func allKeys() -> Set<String> {
        Set(entries.keys)
    }

    public func allEntries() -> [CachedEntryInfo] {
        Array(entries.values)
    }

    public func getData(forKey key: String) -> Data? {
        guard let data = try? Data(contentsOf: fileURL(forKey: key)) else { return nil }
        if entries[key] == nil {
            entries[key] = CachedEntryInfo(key: key, byteCount: data.count, savedAt: Date())
            persistIndex()
        }
        return data
    }

    public func setData(_ data: Data, forKey key: String) {
        try? data.write(to: fileURL(forKey: key), options: .atomic)
        entries[key] = CachedEntryInfo(key: key, byteCount: data.count, savedAt: Date())
        persistIndex()
    }

    public func deleteData(forKey key: String) {
        try? FileManager.default.removeItem(at: fileURL(forKey: key))
        entries.removeValue(forKey: key)
        persistIndex()
    }

    public func deleteKeys(_ keys: [String]) {
        for key in keys {
            try? FileManager.default.removeItem(at: fileURL(forKey: key))
            entries.removeValue(forKey: key)
        }
        persistIndex()
    }

    public func clearAll() {
        if let files = try? FileManager.default.contentsOfDirectory(at: cacheDir, includingPropertiesForKeys: nil) {
            for f in files {
                try? FileManager.default.removeItem(at: f)
            }
        }
        entries.removeAll()
        persistIndex()
    }

    public func totalStats() -> (count: Int, bytes: Int) {
        if !entries.isEmpty {
            let totalBytes = entries.values.reduce(0) { $0 + $1.byteCount }
            return (entries.count, totalBytes)
        }
        guard let files = try? FileManager.default.contentsOfDirectory(at: cacheDir, includingPropertiesForKeys: [.fileSizeKey]) else {
            return (0, 0)
        }
        var count = 0
        var totalBytes = 0
        for f in files where f.lastPathComponent != "index.json" {
            count += 1
            totalBytes += (try? f.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        }
        return (count, totalBytes)
    }

    /// Groups cached URLs by section (mirroring `parseCacheUrlSection` in `src/App.jsx`).
    public func groupedEntries() -> [CachedGroupInfo] {
        var map: [String: (pages: Int, bytes: Int, keys: [String], savedAt: Date)] = [:]
        for entry in entries.values {
            let group = Self.groupLabel(for: entry.key)
            if var existing = map[group] {
                existing.pages += 1
                existing.bytes += entry.byteCount
                existing.keys.append(entry.key)
                if entry.savedAt > existing.savedAt { existing.savedAt = entry.savedAt }
                map[group] = existing
            } else {
                map[group] = (1, entry.byteCount, [entry.key], entry.savedAt)
            }
        }
        return map.map { group, val in
            CachedGroupInfo(group: group, pages: val.pages, totalBytes: val.bytes, keys: val.keys, savedAt: val.savedAt)
        }.sorted { $0.group.localizedStandardCompare($1.group) == .orderedAscending }
    }

    public static func groupLabel(for urlKey: String) -> String {
        let cleaned = urlKey.components(separatedBy: "?").first ?? urlKey
        // e.g. /pdf-reader/data/textbooks/biology-oup/1a/en/contents/pages/1-1.png
        if let range = cleaned.range(of: "/data/textbooks/") {
            let rest = String(cleaned[range.upperBound...])
            let parts = rest.split(separator: "/")
            if parts.count >= 5 {
                let subject = parts[0]
                let book = parts[1].uppercased()
                let lang = parts[2].uppercased()
                let role = parts[3] == "contents.tn" ? "Teacher" : "Student"
                let file = String(parts.last ?? "")
                let section = file.split(separator: "-").first.map(String.init) ?? ""
                return "\(subject) / \(book) / \(lang) \(role) / §\(section)"
            }
        }
        if let range = cleaned.range(of: "/data/past-papers/") {
            let rest = String(cleaned[range.upperBound...])
            let parts = rest.split(separator: "/").dropLast()
            return "past-papers / " + parts.joined(separator: "/")
        }
        if let range = cleaned.range(of: "/data/other-learning-resources/") {
            let rest = String(cleaned[range.upperBound...])
            let parts = rest.split(separator: "/").dropLast()
            return "resources / " + parts.joined(separator: "/")
        }
        return cleaned.split(separator: "/").dropLast().joined(separator: "/")
    }
}
