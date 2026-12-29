import SwiftUI
import UniformTypeIdentifiers
import AVKit
import WebKit
import PDFReaderCore

public struct ZipFileDocument: FileDocument {
    public static var readableContentTypes: [UTType] { [.zip] }
    public var data: Data

    public init(data: Data) {
        self.data = data
    }

    public init(configuration: ReadConfiguration) throws {
        self.data = configuration.file.regularFileContents ?? Data()
    }

    public func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: data)
    }
}

public struct ServerSettingsModalView: View {
    @ObservedObject var store: ReaderStore
    @Environment(\.dismiss) private var dismiss
    @State private var showServerOptions = false

    public init(store: ReaderStore) {
        self.store = store
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 10) {
                Image(systemName: "lock.shield.fill")
                    .font(.title2)
                    .foregroundStyle(Color(hex: "#ea580c"))
                VStack(alignment: .leading, spacing: 2) {
                    Text(store.t("dseLogin"))
                        .font(.title3.bold())
                    Text(store.t("signInSubtitle"))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer()
            }

            if store.isAuthenticated && !store.userId.isEmpty {
                HStack {
                    Label(store.userId, systemImage: "checkmark.seal.fill")
                        .font(.subheadline.bold())
                        .foregroundStyle(.green)
                    Spacer()
                    Button(store.t("logout"), role: .destructive) {
                        Task {
                            await store.logoutWithAuthLogin()
                        }
                    }
                    .buttonStyle(.bordered)
                }
                .padding(10)
                .background(Color.green.opacity(0.08))
                .clipShape(RoundedRectangle(cornerRadius: 8))
            }

            VStack(alignment: .leading, spacing: 6) {
                Text(store.t("username"))
                    .font(.caption.bold())
                    .foregroundStyle(.secondary)
                TextField(store.t("username"), text: $store.username)
                    .textFieldStyle(.roundedBorder)
                    .autocorrectionDisabled()
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    .textContentType(.username)
                    #endif
            }

            VStack(alignment: .leading, spacing: 6) {
                Text(store.t("password"))
                    .font(.caption.bold())
                    .foregroundStyle(.secondary)
                SecureField(store.t("password"), text: $store.password)
                    .textFieldStyle(.roundedBorder)
                    #if os(iOS)
                    .textContentType(.password)
                    #endif
                    .onSubmit {
                        submitLogin()
                    }
            }

            if let err = store.connectionError, !err.isEmpty {
                HStack(spacing: 8) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .foregroundStyle(.red)
                    Text(err)
                        .font(.caption)
                        .foregroundStyle(.red)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.red.opacity(0.1))
                .clipShape(RoundedRectangle(cornerRadius: 8))
            }

            DisclosureGroup(store.t("serverURL"), isExpanded: $showServerOptions) {
                VStack(alignment: .leading, spacing: 8) {
                    TextField("https://ai-edu.dedyn.io/pdf-reader/", text: $store.serverURLString)
                        .textFieldStyle(.roundedBorder)
                        .autocorrectionDisabled()
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        .keyboardType(.URL)
                        #endif
                    HStack(spacing: 8) {
                        Button("ai-edu.dedyn.io") {
                            store.serverURLString = APIClient.defaultBaseURL.absoluteString
                        }
                        .font(.caption)
                        .buttonStyle(.bordered)
                    }
                }
                .padding(.top, 6)
            }
            .font(.caption)
            .foregroundStyle(.secondary)

            HStack {
                Spacer()
                Button(store.t("close")) { dismiss() }
                    .disabled(store.isLoggingIn)
                Button {
                    submitLogin()
                } label: {
                    if store.isLoggingIn {
                        ProgressView()
                            .controlSize(.small)
                            .padding(.horizontal, 8)
                    } else {
                        Text(store.t("login"))
                    }
                }
                .buttonStyle(.borderedProminent)
                .tint(Color(hex: "#ea580c"))
                .disabled(store.isLoggingIn || store.username.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || store.password.isEmpty)
            }
        }
        .padding(24)
        .frame(minWidth: 360, maxWidth: 440)
    }

    private func submitLogin() {
        Task {
            let ok = await store.loginWithAuthLogin()
            if ok {
                dismiss()
            }
        }
    }
}

public struct CacheManagerModalView: View {
    @ObservedObject var store: ReaderStore
    @Environment(\.dismiss) private var dismiss
    @State private var groups: [PageCache.CachedGroupInfo] = []
    @State private var isLoading = true
    @State private var deletingGroup: String? = nil

    public init(store: ReaderStore) {
        self.store = store
    }

    private var totalPages: Int { groups.reduce(0) { $0 + $1.pages } }
    private var totalBytes: Int { groups.reduce(0) { $0 + $1.totalBytes } }

    public var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Label(store.t("cacheManager"), systemImage: "tray.and.arrow.down.fill")
                    .font(.headline)
                Spacer()
                Button {
                    dismiss()
                } label: {
                    Image(systemName: "xmark")
                }
                .buttonStyle(.bordered)
            }

            // Subject Cache Action
            VStack(alignment: .leading, spacing: 8) {
                cacheScopeButton(
                    scope: .subject,
                    title: store.t("cacheSubject"),
                    subtitle: store.uiLang == .tc ? store.currentSubject.tcName : store.currentSubject.enName,
                    disabled: store.catalogChapters.isEmpty
                )

                if let prog = store.cacheProgress {
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text("Caching \(prog.label)… \(prog.done)/\(max(1, prog.total))")
                                .font(.caption.bold())
                            Spacer()
                            Button(store.t("cancel")) {
                                store.cancelCaching()
                            }
                            .font(.caption)
                            .buttonStyle(.bordered)
                        }
                        if prog.total > 0 {
                            ProgressView(value: Double(prog.done), total: Double(prog.total))
                        } else {
                            ProgressView()
                        }
                    }
                    .padding(10)
                    .background(Color.accentColor.opacity(0.08))
                    .clipShape(RoundedRectangle(cornerRadius: 8))
                }
            }

            Divider()

            // Summary + Grouped Cache Table
            if isLoading {
                HStack {
                    Spacer()
                    ProgressView().padding(20)
                    Spacer()
                }
            } else if groups.isEmpty {
                Text("No cached pages yet.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .center)
                    .padding(.vertical, 24)
            } else {
                Text("\(groups.count) sections • \(totalPages) pages • \(ByteCountFormatter.string(fromByteCount: Int64(totalBytes), countStyle: .file))")
                    .font(.caption.bold())
                    .foregroundStyle(.secondary)

                ScrollView {
                    LazyVStack(spacing: 8) {
                        ForEach(groups) { g in
                            HStack(spacing: 10) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(g.group)
                                        .font(.caption.bold())
                                        .lineLimit(1)
                                    Text("\(g.pages) pages • \(ByteCountFormatter.string(fromByteCount: Int64(g.totalBytes), countStyle: .file))")
                                        .font(.caption2)
                                        .foregroundStyle(.secondary)
                                }
                                Spacer()
                                Button(role: .destructive) {
                                    deletingGroup = g.group
                                    Task {
                                        await store.pageCache.deleteKeys(g.keys)
                                        await store.recomputeCacheStatuses()
                                        await reloadGroups()
                                        deletingGroup = nil
                                    }
                                } label: {
                                    if deletingGroup == g.group {
                                        ProgressView().controlSize(.mini)
                                    } else {
                                        Image(systemName: "trash")
                                            .font(.caption)
                                    }
                                }
                                .buttonStyle(.bordered)
                            }
                            .padding(8)
                            .background(Color.secondary.opacity(0.07))
                            .clipShape(RoundedRectangle(cornerRadius: 8))
                        }
                    }
                }
                .frame(minHeight: 140, maxHeight: 280)
            }

            HStack {
                if !groups.isEmpty {
                    Button(store.t("clearAllCache"), role: .destructive) {
                        Task {
                            await store.pageCache.clearAll()
                            await store.recomputeCacheStatuses()
                            await reloadGroups()
                        }
                    }
                    .buttonStyle(.bordered)
                }
                Spacer()
                Button(store.t("close")) { dismiss() }
                    .buttonStyle(.borderedProminent)
            }
        }
        .padding(20)
        .frame(minWidth: 420, maxWidth: 560)
        .task {
            await reloadGroups()
        }
        .onChange(of: store.cacheProgress == nil) { _, isDone in
            if isDone {
                Task { await reloadGroups() }
            }
        }
    }

    private func cacheScopeButton(scope: ActionScope, title: String, subtitle: String, disabled: Bool) -> some View {
        let isHighlighted = store.cacheManagerInitialScope == scope
        let isBusy = store.cacheProgress != nil
        return Button {
            store.startCaching(scope: scope)
        } label: {
            VStack(spacing: 3) {
                Text(title)
                    .font(.caption.bold())
                    .multilineTextAlignment(.center)
                    .lineLimit(2)
                Text(subtitle)
                    .font(.caption2)
                    .opacity(0.8)
            }
            .frame(maxWidth: .infinity, minHeight: 46)
            .padding(.horizontal, 6)
            .padding(.vertical, 6)
        }
        .buttonStyle(.borderedProminent)
        .tint(isHighlighted ? Color(hex: "#1f4d6c") : Color.secondary.opacity(0.65))
        .disabled(disabled || isBusy)
    }

    private func reloadGroups() async {
        isLoading = true
        groups = await store.pageCache.groupedEntries()
        isLoading = false
    }
}

public struct DownloadConfirmModalView: View {
    @ObservedObject var store: ReaderStore
    let scope: ActionScope
    @Environment(\.dismiss) private var dismiss

    public init(store: ReaderStore, scope: ActionScope) {
        self.store = store
        self.scope = scope
    }

    private var subjectDisplayName: String {
        store.uiLang == .tc ? store.currentSubject.tcName : store.currentSubject.enName
    }

    private var sectionCount: Int {
        switch scope {
        case .subject:
            return store.catalogChapters.reduce(0) { sum, ch in
                let unique = Set((ch.contents ?? []).map(\.fileKey).filter { !$0.isEmpty })
                return sum + unique.count
            }
        case .book:
            return Set(store.currentSections.map(\.fileKey).filter { !$0.isEmpty }).count
        case .section:
            return 1
        }
    }

    private var targetSummary: String {
        switch scope {
        case .subject:
            return "\(subjectDisplayName) (\(store.catalogChapters.count) \(store.t("book")), \(sectionCount) \(store.t("section")))"
        case .book:
            return "\(subjectDisplayName) • \(store.selectedChapterId.uppercased()) (\(sectionCount) \(store.t("section")))"
        case .section:
            return "\(subjectDisplayName) • \(store.selectedChapterId.uppercased()) §\(store.currentSection?.fileKey ?? "1")"
        }
    }

    private var scopeTitle: String {
        switch scope {
        case .subject: return store.t("downloadSubject")
        case .book: return store.t("downloadBook")
        case .section: return store.t("downloadSection")
        }
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 10) {
                Image(systemName: "arrow.down.circle.fill")
                    .font(.title2)
                    .foregroundStyle(Color(hex: "#1f4d6c"))
                VStack(alignment: .leading, spacing: 2) {
                    Text(store.t("confirmDownloadTitle"))
                        .font(.headline)
                    Text(scopeTitle)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer()
            }

            VStack(alignment: .leading, spacing: 8) {
                Text(targetSummary)
                    .font(.subheadline.bold())
                Text("\(store.t("view")): \(store.activeTextbookViewIds.joined(separator: ", "))")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Text(store.t("confirmDownloadWarning"))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.secondary.opacity(0.08))
            .clipShape(RoundedRectangle(cornerRadius: 10))

            HStack {
                Spacer()
                Button(store.t("cancel")) {
                    store.pendingDownloadConfirmScope = nil
                    dismiss()
                }
                .buttonStyle(.bordered)

                Button(store.t("confirmDownloadButton")) {
                    let chosen = scope
                    store.pendingDownloadConfirmScope = nil
                    dismiss()
                    store.startDownloadingPDFs(scope: chosen)
                }
                .buttonStyle(.borderedProminent)
                .tint(Color(hex: "#1f4d6c"))
            }
        }
        .padding(22)
        .frame(minWidth: 340, maxWidth: 440)
    }
}

public struct EraseAnnotationsModalView: View {
    @ObservedObject var store: ReaderStore
    @Environment(\.dismiss) private var dismiss

    public init(store: ReaderStore) {
        self.store = store
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(store.t("erase")).font(.headline)
            Text(store.t("eraseTargetPrompt")).font(.subheadline)

            VStack(spacing: 8) {
                Button(store.t("erasePage"), role: .destructive) {
                    Task { await store.eraseAnnotations(scope: "page"); dismiss() }
                }
                .frame(maxWidth: .infinity)

                Button(store.t("eraseSection"), role: .destructive) {
                    Task { await store.eraseAnnotations(scope: "section"); dismiss() }
                }
                .frame(maxWidth: .infinity)

                Button(store.t("eraseBook"), role: .destructive) {
                    Task { await store.eraseAnnotations(scope: "book"); dismiss() }
                }
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)

            HStack {
                Spacer()
                Button(store.t("close")) { dismiss() }
            }
        }
        .padding(20)
        .frame(minWidth: 300)
    }
}

public struct CopyDialogModalView: View {
    @ObservedObject var store: ReaderStore
    @Environment(\.dismiss) private var dismiss
    @State private var includePage = true
    @State private var includeAnnotations = true

    public init(store: ReaderStore) {
        self.store = store
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(store.t("copyToClipboard")).font(.headline)
            Toggle(store.t("pageContents"), isOn: $includePage)
            Toggle(store.t("annotations"), isOn: $includeAnnotations)
            HStack {
                Spacer()
                Button(store.t("close")) { dismiss() }
                Button(store.t("copy")) {
                    let summary = "[\(store.subjectId)] \(store.selectedSectionId) P.\(store.selectedPageId)"
                    #if canImport(AppKit)
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(summary, forType: .string)
                    #elseif canImport(UIKit)
                    UIPasteboard.general.string = summary
                    #endif
                    store.showToast(store.t("copy") + " ✓")
                    dismiss()
                }
                .buttonStyle(.borderedProminent)
            }
        }
        .padding(20)
        .frame(minWidth: 280)
    }
}

public struct FloatingAudioPlayerView: View {
    let url: URL
    let title: String
    let onClose: () -> Void
    @State private var player: AVPlayer?

    public init(url: URL, title: String, onClose: @escaping () -> Void) {
        self.url = url
        self.title = title
        self.onClose = onClose
    }

    public var body: some View {
        VStack(spacing: 0) {
            HStack {
                Image(systemName: "waveform")
                Text(title).font(.caption.bold()).lineLimit(1)
                Spacer()
                Button(action: onClose) {
                    Image(systemName: "xmark")
                        .font(.caption)
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(Color(hex: "#1f4d6c"))
            .foregroundStyle(.white)

            if let player {
                VideoPlayer(player: player)
                    .frame(width: 280, height: 48)
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: 10))
        .shadow(radius: 8)
        .onAppear {
            let p = AVPlayer(url: url)
            self.player = p
            p.play()
        }
        .onDisappear {
            player?.pause()
        }
    }
}

public struct ResourceWebModalView: View {
    let url: URL
    let title: String
    let onClose: () -> Void

    public init(url: URL, title: String, onClose: @escaping () -> Void) {
        self.url = url
        self.title = title
        self.onClose = onClose
    }

    public var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(title).font(.headline)
                Spacer()
                Button(action: onClose) {
                    Image(systemName: "xmark.circle.fill")
                        .font(.title3)
                        .foregroundStyle(.red)
                }
                .buttonStyle(.plain)
            }
            .padding(12)
            Divider()
            WebViewRepresentable(url: url)
        }
        .frame(minWidth: 500, minHeight: 420)
    }
}

#if canImport(AppKit)
struct WebViewRepresentable: NSViewRepresentable {
    let url: URL
    func makeNSView(context: Context) -> WKWebView { WKWebView() }
    func updateNSView(_ nsView: WKWebView, context: Context) {
        if nsView.url != url { nsView.load(URLRequest(url: url)) }
    }
}
#elseif canImport(UIKit)
struct WebViewRepresentable: UIViewRepresentable {
    let url: URL
    func makeUIView(context: Context) -> WKWebView { WKWebView() }
    func updateUIView(_ uiView: WKWebView, context: Context) {
        if uiView.url != url { uiView.load(URLRequest(url: url)) }
    }
}
#endif
