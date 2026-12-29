import SwiftUI
import PDFReaderCore

public struct ActionLogsView: View {
    @ObservedObject var store: ReaderStore
    @Environment(\.dismiss) private var dismiss
    @State private var searchText: String = ""
    @State private var sortField: String = "datetime"
    @State private var sortDirection: String = "desc"

    public init(store: ReaderStore) {
        self.store = store
    }

    public var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(store.t("actionLogs")).font(.headline)
                Spacer()
                TextField("Search logs…", text: $searchText)
                    .textFieldStyle(.roundedBorder)
                    .frame(maxWidth: 220)
                    .onSubmit {
                        Task { await store.loadActionLogs(search: searchText, sort: sortField, direction: sortDirection) }
                    }
                Picker("Sort", selection: $sortField) {
                    Text("Time").tag("datetime")
                    Text("Book").tag("bookName")
                    Text("Section").tag("sectionName")
                }
                .frame(width: 120)
                .onChange(of: sortField) { _, _ in
                    Task { await store.loadActionLogs(search: searchText, sort: sortField, direction: sortDirection) }
                }
                Button(store.t("close")) { dismiss() }
            }
            .padding(14)

            Divider()

            List(store.actionLogs) { item in
                HStack {
                    VStack(alignment: .leading, spacing: 3) {
                        Text("\(item.actionType ?? "view") • \(item.bookName ?? item.subjectId ?? "")")
                            .font(.subheadline.bold())
                        Text("\(item.sectionName ?? "")  P.\(item.page ?? "-")")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    Text(item.datetime ?? "")
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(.secondary)
                }
            }
        }
        .frame(minWidth: 520, minHeight: 420)
    }
}
