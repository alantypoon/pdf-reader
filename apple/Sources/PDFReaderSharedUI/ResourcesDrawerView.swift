import SwiftUI
import PDFReaderCore

public struct ResourcesDrawerView: View {
    @ObservedObject var store: ReaderStore

    public init(store: ReaderStore) {
        self.store = store
    }

    private var palette: AppPalette { AppPalette.forTheme(store.theme) }

    public var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(store.t("resources")).font(.headline)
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

            let resources = store.currentSection?.allResources ?? []
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 10) {
                    if resources.isEmpty {
                        Text(store.t("noResources"))
                            .foregroundStyle(palette.textSecondary)
                            .padding()
                    } else {
                        ForEach(resources) { res in
                            Button {
                                openResource(res)
                            } label: {
                                HStack(spacing: 10) {
                                    Image(systemName: isAudio(res) ? "waveform.circle.fill" : "link.circle.fill")
                                        .font(.title3)
                                        .foregroundStyle(palette.accent)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(res.displayTitle)
                                            .font(.system(size: store.drawerFontSize, weight: .medium))
                                            .foregroundStyle(palette.text)
                                        if let lang = res.language {
                                            Text(lang.uppercased())
                                                .font(.caption2)
                                                .foregroundStyle(palette.textSecondary)
                                        }
                                    }
                                    Spacer()
                                }
                                .padding(10)
                                .background(palette.surface)
                                .clipShape(RoundedRectangle(cornerRadius: 8))
                                .overlay(RoundedRectangle(cornerRadius: 8).stroke(palette.border, lineWidth: 1))
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                .padding(12)
            }
        }
    }

    private func isAudio(_ res: SectionResource) -> Bool {
        let u = (res.url ?? "").lowercased()
        return u.hasSuffix(".mp3") || u.hasSuffix(".m4a") || u.hasSuffix(".wav") || res.type == "audio"
    }

    private func openResource(_ res: SectionResource) {
        guard let raw = res.url else { return }
        Task {
            guard let url = await store.api.resolveURL(raw) else { return }
            if isAudio(res) {
                store.floatingAudioTitle = res.displayTitle
                store.floatingAudioURL = url
            } else {
                store.resourceModalTitle = res.displayTitle
                store.resourceModalURL = url
            }
        }
    }
}
