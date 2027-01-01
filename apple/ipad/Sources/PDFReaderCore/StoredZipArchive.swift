import Foundation

/// Pure-Swift ZIP STORE (uncompressed) reader & writer matching `buildStoredZip` in `server/index.js`.
/// Allows merging multiple `/api/section-pdfs.zip` archives client-side for Book-level and Subject-level downloads.
public enum StoredZipArchive {
    public struct Entry: Sendable {
        public let name: String
        public let data: Data

        public init(name: String, data: Data) {
            self.name = name
            self.data = data
        }
    }

    private static let crc32Table: [UInt32] = {
        (0..<256).map { i -> UInt32 in
            var c = UInt32(i)
            for _ in 0..<8 {
                c = (c & 1) != 0 ? (0xEDB88320 ^ (c >> 1)) : (c >> 1)
            }
            return c
        }
    }()

    public static func crc32(_ data: Data) -> UInt32 {
        var crc: UInt32 = 0xFFFFFFFF
        for byte in data {
            let idx = Int((crc ^ UInt32(byte)) & 0xFF)
            crc = crc32Table[idx] ^ (crc >> 8)
        }
        return crc ^ 0xFFFFFFFF
    }

    /// Builds a valid uncompressed (STORE) ZIP archive from entries.
    public static func buildStoredZip(entries: [Entry]) -> Data {
        var output = Data()
        var centralDir = Data()
        var offset: UInt32 = 0

        for entry in entries {
            let nameData = Data(entry.name.utf8)
            let checksum = crc32(entry.data)
            let size = UInt32(entry.data.count)
            let nameLen = UInt16(nameData.count)

            // Local file header (30 bytes + name)
            var local = Data()
            local.appendUInt32LE(0x04034b50) // signature
            local.appendUInt16LE(20)         // version needed
            local.appendUInt16LE(0x0800)     // UTF-8 flag
            local.appendUInt16LE(0)          // compression: STORE
            local.appendUInt16LE(0)          // mod time
            local.appendUInt16LE(0)          // mod date
            local.appendUInt32LE(checksum)
            local.appendUInt32LE(size)       // compressed size
            local.appendUInt32LE(size)       // uncompressed size
            local.appendUInt16LE(nameLen)
            local.appendUInt16LE(0)          // extra length
            local.append(nameData)

            output.append(local)
            output.append(entry.data)

            // Central directory header (46 bytes + name)
            centralDir.appendUInt32LE(0x02014b50)
            centralDir.appendUInt16LE(20)    // version made by
            centralDir.appendUInt16LE(20)    // version needed
            centralDir.appendUInt16LE(0x0800)// UTF-8 flag
            centralDir.appendUInt16LE(0)     // compression: STORE
            centralDir.appendUInt16LE(0)     // mod time
            centralDir.appendUInt16LE(0)     // mod date
            centralDir.appendUInt32LE(checksum)
            centralDir.appendUInt32LE(size)
            centralDir.appendUInt32LE(size)
            centralDir.appendUInt16LE(nameLen)
            centralDir.appendUInt16LE(0)     // extra length
            centralDir.appendUInt16LE(0)     // comment length
            centralDir.appendUInt16LE(0)     // disk start
            centralDir.appendUInt16LE(0)     // internal attrs
            centralDir.appendUInt32LE(0)     // external attrs
            centralDir.appendUInt32LE(offset)
            centralDir.append(nameData)

            offset = UInt32(output.count)
        }

        let cdOffset = UInt32(output.count)
        let cdSize = UInt32(centralDir.count)
        output.append(centralDir)

        // End of central directory record (22 bytes)
        output.appendUInt32LE(0x06054b50)
        output.appendUInt16LE(0)                      // disk number
        output.appendUInt16LE(0)                      // cd disk
        output.appendUInt16LE(UInt16(entries.count))  // entries on disk
        output.appendUInt16LE(UInt16(entries.count))  // total entries
        output.appendUInt32LE(cdSize)
        output.appendUInt32LE(cdOffset)
        output.appendUInt16LE(0)                      // comment length

        return output
    }

    /// Extracts uncompressed (STORE) entries from a ZIP archive via its Central Directory.
    public static func extractStoredEntries(from zipData: Data) -> [Entry] {
        guard zipData.count >= 22 else { return [] }
        // Locate End of Central Directory (0x06054b50) scanning backwards
        let minPos = max(0, zipData.count - 65557)
        var eocdOffset: Int?
        var pos = zipData.count - 22
        while pos >= minPos {
            if zipData.readUInt32LE(at: pos) == 0x06054b50 {
                eocdOffset = pos
                break
            }
            pos -= 1
        }
        guard let eocd = eocdOffset else { return [] }
        let entryCount = Int(zipData.readUInt16LE(at: eocd + 10))
        var cdPos = Int(zipData.readUInt32LE(at: eocd + 16))

        var result: [Entry] = []
        for _ in 0..<entryCount {
            guard cdPos + 46 <= zipData.count,
                  zipData.readUInt32LE(at: cdPos) == 0x02014b50 else { break }
            let method = zipData.readUInt16LE(at: cdPos + 10)
            let compSize = Int(zipData.readUInt32LE(at: cdPos + 20))
            let nameLen = Int(zipData.readUInt16LE(at: cdPos + 28))
            let extraLen = Int(zipData.readUInt16LE(at: cdPos + 30))
            let commentLen = Int(zipData.readUInt16LE(at: cdPos + 32))
            let localOffset = Int(zipData.readUInt32LE(at: cdPos + 42))

            let nameStart = cdPos + 46
            let nameEnd = nameStart + nameLen
            guard nameEnd <= zipData.count else { break }
            let name = String(data: zipData[nameStart..<nameEnd], encoding: .utf8) ?? "file.pdf"

            if method == 0, localOffset + 30 <= zipData.count,
               zipData.readUInt32LE(at: localOffset) == 0x04034b50 {
                let localNameLen = Int(zipData.readUInt16LE(at: localOffset + 26))
                let localExtraLen = Int(zipData.readUInt16LE(at: localOffset + 28))
                let dataStart = localOffset + 30 + localNameLen + localExtraLen
                let dataEnd = dataStart + compSize
                if dataEnd <= zipData.count {
                    result.append(Entry(name: name, data: Data(zipData[dataStart..<dataEnd])))
                }
            }

            cdPos = nameEnd + extraLen + commentLen
        }
        return result
    }
}

private extension Data {
    mutating func appendUInt16LE(_ v: UInt16) {
        var le = v.littleEndian
        Swift.withUnsafeBytes(of: &le) { append(contentsOf: $0) }
    }

    mutating func appendUInt32LE(_ v: UInt32) {
        var le = v.littleEndian
        Swift.withUnsafeBytes(of: &le) { append(contentsOf: $0) }
    }

    func readUInt16LE(at offset: Int) -> UInt16 {
        UInt16(self[offset]) | (UInt16(self[offset + 1]) << 8)
    }

    func readUInt32LE(at offset: Int) -> UInt32 {
        UInt32(self[offset])
            | (UInt32(self[offset + 1]) << 8)
            | (UInt32(self[offset + 2]) << 16)
            | (UInt32(self[offset + 3]) << 24)
    }
}
