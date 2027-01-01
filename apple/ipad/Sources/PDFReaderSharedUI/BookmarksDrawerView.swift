import SwiftUI
import PDFReaderCore

public struct BookmarksDrawerView: View {
    @ObservedObject var store: ReaderStore
    @State private var copiedId: String? = nil

    public init(store: ReaderStore) {
        self.store = store
    }

    private var palette: AppPalette { AppPalette.forTheme(store.theme) }

    private var filteredBookmarks: [BookmarkItem] {
        let q = store.bookmarkFilterText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return store.bookmarks.filter { item in
            if !store.bookmarkSubjects.isEmpty {
                let subjMatch = store.bookmarkSubjects.contains(item.subjectId)
                    || (store.bookmarkSubjects.contains("chemistry-aristo") && (item.subjectId == "chemistry-winter" || item.subjectId == "chemistry-winter2"))
                if !subjMatch { return false }
            }
            if q.isEmpty { return true }
            let secTitle = store.sectionTitle(subjectId: item.subjectId, bookId: item.bookId, sectionId: item.sectionId)
            let extractKey = store.textExtractKey(subjectId: item.subjectId, bookId: item.bookId, sectionId: item.sectionId, pageId: item.pageId)
            let extract = store.bookmarkTextExtracts[extractKey] ?? item.textExtract ?? ""
            let haystack = [
                item.subjectId,
                item.bookId,
                item.sectionId,
                item.pageId,
                secTitle,
                extract
            ].joined(separator: " ").lowercased()
            return haystack.contains(q)
        }
    }

    public var body: some View {
        VStack(spacing: 0) {
            HStack {
                Image(systemName: "bookmark.fill")
                    .foregroundStyle(Color(hex: "#4f46e5"))
                Text(store.t("bookmarks")).font(.headline)
                Spacer()
                FontSizeControlView(fontSize: $store.drawerFontSize)
                Button {
                    Task { await store.addCurrentBookmark() }
                } label: {
                    Image(systemName: "plus")
                }
                .buttonStyle(.bordered)
                .help(store.t("addBookmark"))
                Button {
                    store.activeDrawer = nil
                } label: {
                    Image(systemName: "xmark")
                }
                .buttonStyle(.bordered)
            }
            .padding(12)
            .background(palette.sidebarBg)

            Divider()

            VStack(alignment: .leading, spacing: 10) {
                TextField("Filter bookmarks…", text: $store.bookmarkFilterText)
                    .textFieldStyle(.roundedBorder)

                // Subject filter checkboxes (matches web app)
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 12) {
                        ForEach(SubjectDefinition.allSubjects) { subj in
                            let isChecked = store.bookmarkSubjects.contains(subj.id)
                            Button {
                                if isChecked {
                                    if store.bookmarkSubjects.count > 1 {
                                        store.bookmarkSubjects.remove(subj.id)
                                        Task { await store.loadBookmarks(reset: true) }
                                    }
                                } else {
                                    store.bookmarkSubjects.insert(subj.id)
                                    Task { await store.loadBookmarks(reset: true) }
                                }
                            } label: {
                                HStack(spacing: 5) {
                                    Image(systemName: isChecked ? "checkmark.square.fill" : "square")
                                        .foregroundStyle(isChecked ? Color(hex: "#4f46e5") : palette.textSecondary)
                                    Text(store.uiLang == .tc ? subj.tcName : subj.enName)
                                        .font(.caption)
                                        .foregroundStyle(palette.text)
                                        .lineLimit(1)
                                }
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }

                HStack(spacing: 6) {
                    Text("Sort:")
                        .font(.caption)
                        .foregroundStyle(palette.textSecondary)
                    sortButton("time", label: store.t("sortTime"))
                    sortButton("alpha", label: store.t("sortAZ"))
                    sortButton("section", label: store.t("sortSection"))
                    Spacer()
                }
            }
            .padding(12)
            .background(palette.surface)

            Divider()

            ScrollView {
                LazyVStack(spacing: 10) {
                    if store.isLoadingBookmarks && store.bookmarks.isEmpty {
                        ProgressView().padding(24)
                    } else if filteredBookmarks.isEmpty {
                        Text(store.t("noBookmarks"))
                            .foregroundStyle(palette.textSecondary)
                            .padding()
                    } else {
                        ForEach(filteredBookmarks) { item in
                            bookmarkCard(item)
                        }

                        if store.bookmarks.count < store.bookmarksTotal {
                            Button {
                                Task { await store.loadBookmarks(reset: false) }
                            } label: {
                                if store.isLoadingMoreBookmarks {
                                    ProgressView()
                                } else {
                                    Text("Load more (\(store.bookmarks.count)/\(store.bookmarksTotal))")
                                }
                            }
                            .buttonStyle(.bordered)
                            .padding(.vertical, 8)
                        }
                    }
                }
                .padding(12)
            }
        }
        .onChange(of: store.uiLang) { _, _ in
            Task { await store.fetchBookmarkTextExtracts(for: store.bookmarks) }
        }
    }

    private func bookmarkCard(_ item: BookmarkItem) -> some View {
        let secTitle = store.sectionTitle(subjectId: item.subjectId, bookId: item.bookId, sectionId: item.sectionId)
        let extractKey = store.textExtractKey(subjectId: item.subjectId, bookId: item.bookId, sectionId: item.sectionId, pageId: item.pageId)
        let fullExtract = (store.bookmarkTextExtracts[extractKey] ?? item.textExtract ?? "")
            .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let snippet = buildInlineSnippet(fullExtract, query: store.bookmarkFilterText, maxChars: 180)
        let dateStr = formatBookmarkDate(item.updatedAt ?? item.createdAt)

        return HStack(alignment: .top, spacing: 8) {
            Button {
                Task { await store.navigateToBookmark(item) }
            } label: {
                VStack(alignment: .leading, spacing: 5) {
                    // Top breadcrumb + date
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text("\(store.subjectShortName(item.subjectId)) › \(item.bookId.uppercased()) › §\(item.sectionId) › p.\(item.pageId)")
                            .font(.system(size: max(12, store.drawerFontSize - 1), weight: .semibold))
                            .foregroundStyle(Color(hex: "#4f46e5"))
                        Spacer()
                        if !dateStr.isEmpty {
                            Text(dateStr)
                                .font(.caption2)
                                .foregroundStyle(palette.textSecondary)
                        }
                    }

                    // Section title badge (matching web app purple pill)
                    if !secTitle.isEmpty {
                        Text(secTitle)
                            .font(.caption.weight(.medium))
                            .padding(.horizontal, 8)
                            .padding(.vertical, 2)
                            .background(Color(hex: "#ede9fe"))
                            .foregroundStyle(Color(hex: "#6d28d9"))
                            .clipShape(Capsule())
                    }

                    // AI summary / text extract snippet
                    if !snippet.isEmpty {
                        Text(highlightedAttributedText(snippet, query: store.bookmarkFilterText))
                            .font(.system(size: store.drawerFontSize - 1))
                            .foregroundStyle(palette.textSecondary)
                            .multilineTextAlignment(.leading)
                            .lineLimit(3)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .buttonStyle(.plain)

            VStack(spacing: 10) {
                Button {
                    copyShareURL(item)
                } label: {
                    Image(systemName: copiedId == item.id ? "checkmark" : "square.and.arrow.up")
                        .font(.caption)
                        .foregroundStyle(copiedId == item.id ? .green : palette.textSecondary)
                }
                .buttonStyle(.borderless)
                .help("Copy share link")

                Button(role: .destructive) {
                    Task { await store.deleteBookmark(item) }
                } label: {
                    Image(systemName: "trash")
                        .font(.caption)
                }
                .buttonStyle(.borderless)
            }
        }
        .padding(10)
        .background(palette.surface)
        .clipShape(RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).stroke(palette.border, lineWidth: 1))
    }

    private func copyShareURL(_ item: BookmarkItem) {
        let url = store.shareURL(for: item)
        #if canImport(AppKit)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(url, forType: .string)
        #elseif canImport(UIKit)
        UIPasteboard.general.string = url
        #endif
        copiedId = item.id
        store.showToast("Link copied ✓")
        Task {
            try? await Task.sleep(nanoseconds: 2_000_000_000)
            if copiedId == item.id { copiedId = nil }
        }
    }

    private func buildInlineSnippet(_ text: String, query: String, maxChars: Int) -> String {
        guard !text.isEmpty else { return "" }
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if !q.isEmpty, let range = text.range(of: q, options: .caseInsensitive) {
            let matchStart = text.distance(from: text.startIndex, to: range.lowerBound)
            let radius = max(40, (maxChars - q.count) / 2)
            let startOffset = max(0, matchStart - radius)
            let endOffset = min(text.count, matchStart + q.count + radius)
            let sIdx = text.index(text.startIndex, offsetBy: startOffset)
            let eIdx = text.index(text.startIndex, offsetBy: endOffset)
            var out = String(text[sIdx..<eIdx])
            if startOffset > 0 { out = "…" + out }
            if endOffset < text.count { out += "…" }
            return out
        }
        if text.count <= maxChars { return text }
        let endIdx = text.index(text.startIndex, offsetBy: maxChars)
        return String(text[..<endIdx]).trimmingCharacters(in: .whitespaces) + "…"
    }

    private func formatBookmarkDate(_ iso: String?) -> String {
        guard let iso, !iso.isEmpty else { return "" }
        let isoFmt = ISO8601DateFormatter()
        isoFmt.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let date = isoFmt.date(from: iso) ?? ISO8601DateFormatter().date(from: iso)
        guard let date else { return "" }
        let display = DateFormatter()
        display.dateFormat = "MMM d, hh:mm a"
        return display.string(from: date)
    }

    private func sortButton(_ key: String, label: String) -> some View {
        let isActive = store.bookmarkSort == key
        return Button {
            if isActive {
                store.bookmarkOrder = store.bookmarkOrder == "asc" ? "desc" : "asc"
            } else {
                store.bookmarkSort = key
                store.bookmarkOrder = "desc"
            }
            Task { await store.loadBookmarks(reset: true) }
        } label: {
            HStack(spacing: 3) {
                Text(label)
                if isActive {
                    Image(systemName: store.bookmarkOrder == "asc" ? "arrow.up" : "arrow.down")
                }
            }
            .font(.caption.weight(.medium))
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(isActive ? Color(hex: "#4f46e5") : palette.iconBtnBg)
            .foregroundStyle(isActive ? .white : palette.text)
            .clipShape(Capsule())
            .overlay(Capsule().stroke(isActive ? Color.clear : palette.border, lineWidth: 1))
        }
        .buttonStyle(.plain)
    }
}
