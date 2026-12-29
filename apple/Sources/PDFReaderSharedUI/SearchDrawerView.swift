import SwiftUI
import PDFReaderCore

public struct SearchDrawerView: View {
    @ObservedObject var store: ReaderStore

    public init(store: ReaderStore) {
        self.store = store
    }

    private var palette: AppPalette { AppPalette.forTheme(store.theme) }
    private var subjectsDisabled: Bool { store.searchScopePage || store.searchScopeSection }

    public var body: some View {
        VStack(spacing: 0) {
            HStack {
                Image(systemName: "magnifyingglass")
                    .foregroundStyle(palette.accent)
                Text(store.t("search")).font(.headline)
                Spacer()
                FontSizeControlView(fontSize: $store.drawerFontSize)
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
                HStack(spacing: 6) {
                    TextField(store.t("searchPlaceholder"), text: $store.searchQuery)
                        .textFieldStyle(.roundedBorder)
                        .onChange(of: store.searchQuery) { _, _ in
                            store.scheduleSearch()
                        }
                        .onSubmit {
                            Task { await store.runSearch(reset: true) }
                        }
                    if !store.searchQuery.isEmpty {
                        Button {
                            store.searchQuery = ""
                            store.searchResults = []
                            store.searchHasMore = false
                        } label: {
                            Image(systemName: "xmark.circle.fill")
                                .foregroundStyle(.secondary)
                        }
                        .buttonStyle(.plain)
                    }
                    Button(store.t("search")) {
                        Task { await store.runSearch(reset: true) }
                    }
                    .buttonStyle(.borderedProminent)
                }

                // Scope checkboxes (Current Page / Current Section mutually exclusive like web app)
                HStack(spacing: 14) {
                    checkboxButton(
                        label: store.t("currentPage"),
                        checked: store.searchScopePage,
                        disabled: false
                    ) {
                        store.searchScopePage.toggle()
                        if store.searchScopePage { store.searchScopeSection = false }
                        store.scheduleSearch()
                    }
                    checkboxButton(
                        label: store.t("currentSection"),
                        checked: store.searchScopeSection,
                        disabled: false
                    ) {
                        store.searchScopeSection.toggle()
                        if store.searchScopeSection { store.searchScopePage = false }
                        store.scheduleSearch()
                    }
                    checkboxButton(
                        label: store.t("wholeWord"),
                        checked: store.searchWholeWord,
                        disabled: false
                    ) {
                        store.searchWholeWord.toggle()
                        store.scheduleSearch()
                    }
                }

                // Subject filter checkboxes (matches web app)
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 12) {
                        ForEach(SubjectDefinition.allSubjects) { subj in
                            let isChecked = store.searchSubjects.contains(subj.id)
                            checkboxButton(
                                label: store.uiLang == .tc ? subj.tcName : subj.enName,
                                checked: isChecked,
                                disabled: subjectsDisabled
                            ) {
                                if isChecked {
                                    if store.searchSubjects.count > 1 {
                                        store.searchSubjects.remove(subj.id)
                                        store.scheduleSearch()
                                    }
                                } else {
                                    store.searchSubjects.insert(subj.id)
                                    store.scheduleSearch()
                                }
                            }
                        }
                    }
                }
            }
            .padding(12)
            .background(palette.surface)

            Divider()

            ScrollView {
                LazyVStack(alignment: .leading, spacing: 10) {
                    if store.isSearching && store.searchResults.isEmpty {
                        HStack {
                            Spacer()
                            ProgressView().padding(24)
                            Spacer()
                        }
                    } else if !store.searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && store.searchResults.isEmpty {
                        Text(store.t("noSearchResults"))
                            .foregroundStyle(palette.textSecondary)
                            .padding()
                    } else {
                        ForEach(store.searchResults) { item in
                            searchResultRow(item)
                        }

                        if store.searchHasMore {
                            Button {
                                Task { await store.runSearch(reset: false) }
                            } label: {
                                if store.isLoadingMoreSearch {
                                    ProgressView()
                                } else {
                                    Text("Load more")
                                }
                            }
                            .buttonStyle(.bordered)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 8)
                        } else if !store.searchResults.isEmpty {
                            Text("\(store.searchResults.count) results")
                                .font(.caption)
                                .foregroundStyle(palette.textSecondary)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 6)
                        }
                    }
                }
                .padding(12)
            }
        }
    }

    private func searchResultRow(_ item: SearchResultItem) -> some View {
        let sid = item.subjectId ?? ""
        let bid = item.bookId ?? ""
        let secId = item.sectionId ?? ""
        let pid = item.pageId ?? "1"
        let secTitle = store.sectionTitle(subjectId: sid, bookId: bid, sectionId: secId)

        return Button {
            Task {
                await store.navigateToLocation(subjectId: sid, bookId: bid, sectionId: secId, pageId: pid)
            }
        } label: {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 4) {
                    Text("\(store.subjectShortName(sid)) › \(bid.uppercased()) › §\(secId) › p.\(pid)")
                        .font(.system(size: max(12, store.drawerFontSize - 1), weight: .semibold))
                        .foregroundStyle(Color(hex: "#4f46e5"))
                    if item.source == "annotation" {
                        Text(store.t("annotations"))
                            .font(.caption2.bold())
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Color.orange.opacity(0.18))
                            .foregroundStyle(.orange)
                            .clipShape(Capsule())
                    }
                    Spacer()
                }
                if !secTitle.isEmpty {
                    Text(secTitle)
                        .font(.caption.weight(.medium))
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(Color(hex: "#ede9fe"))
                        .foregroundStyle(Color(hex: "#6d28d9"))
                        .clipShape(Capsule())
                }
                let snippet = item.displaySnippet
                if !snippet.isEmpty {
                    Text(highlightedAttributedText(snippet, query: store.searchQuery, wholeWord: store.searchWholeWord))
                        .font(.system(size: store.drawerFontSize - 1))
                        .foregroundStyle(palette.text)
                        .multilineTextAlignment(.leading)
                        .lineLimit(4)
                }
            }
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.surface)
            .clipShape(RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(palette.border, lineWidth: 1))
        }
        .buttonStyle(.plain)
    }

    private func checkboxButton(label: String, checked: Bool, disabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 5) {
                Image(systemName: checked ? "checkmark.square.fill" : "square")
                    .foregroundStyle(checked ? Color(hex: "#4f46e5") : palette.textSecondary)
                Text(label)
                    .font(.caption)
                    .foregroundStyle(palette.text)
                    .lineLimit(1)
            }
            .opacity(disabled ? 0.45 : 1.0)
        }
        .buttonStyle(.plain)
        .disabled(disabled)
    }
}

public func highlightedAttributedText(_ text: String, query: String, wholeWord: Bool = false) -> AttributedString {
    var attr = AttributedString(text)
    let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return attr }

    let escaped = NSRegularExpression.escapedPattern(for: trimmed)
    let hasAscii = trimmed.range(of: "[a-zA-Z0-9]", options: .regularExpression) != nil
    let boundary = (wholeWord && hasAscii) ? "\\b" : ""
    guard let regex = try? NSRegularExpression(pattern: "\(boundary)\(escaped)\(boundary)", options: [.caseInsensitive]) else {
        return attr
    }
    let nsString = text as NSString
    let matches = regex.matches(in: text, range: NSRange(location: 0, length: nsString.length))
    for match in matches {
        if let swiftRange = Range(match.range, in: text),
           let attrRange = Range(swiftRange, in: attr) {
            attr[attrRange].backgroundColor = Color.yellow.opacity(0.45)
            attr[attrRange].foregroundColor = .primary
        }
    }
    return attr
}
