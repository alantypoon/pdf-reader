import SwiftUI
import PDFReaderCore

public struct FontSizeControlView: View {
    @Binding var fontSize: Double

    public init(fontSize: Binding<Double>) {
        self._fontSize = fontSize
    }

    public var body: some View {
        HStack(spacing: 4) {
            Button("−") { fontSize = max(10, fontSize - 1) }
                .buttonStyle(.bordered)
                .font(.caption.bold())
            Text("\(Int(fontSize))")
                .font(.caption.monospacedDigit())
                .frame(width: 22)
            Button("+") { fontSize = min(28, fontSize + 1) }
                .buttonStyle(.bordered)
                .font(.caption.bold())
        }
    }
}

public struct AIDrawerView: View {
    @ObservedObject var store: ReaderStore
    @State private var showRegenSheet = false
    @State private var regenExtraction = true
    @State private var regenSummary = true
    @State private var regenFlashcards = true
    @State private var regenQuiz = true

    public init(store: ReaderStore) {
        self.store = store
    }

    private var palette: AppPalette { AppPalette.forTheme(store.theme) }

    public var body: some View {
        VStack(spacing: 0) {
            header
            Divider()
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if store.isGeneratingAI {
                        VStack(spacing: 12) {
                            ProgressView()
                            Text(store.t("generatingMsg"))
                                .font(.headline)
                            Text(store.t("generatingTime"))
                                .font(.caption)
                                .foregroundStyle(palette.textSecondary)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 40)
                    } else if store.isLoadingAI {
                        VStack(spacing: 12) {
                            ProgressView()
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 40)
                    } else if let err = store.aiError {
                        VStack(spacing: 10) {
                            Text(err).foregroundStyle(.red)
                            Button(store.t("retry")) {
                                Task { await store.loadAIContent() }
                            }
                            .buttonStyle(.borderedProminent)
                        }
                        .padding()
                    } else if let content = currentLangContent, content.hasDisplayableContent {
                        summarySection(content)
                        flashCardsSection(content)
                        quizSection(content)
                        if let raw = content.raw, !raw.isEmpty, content.flashcards.isEmpty, content.mcq.isEmpty {
                            Text(raw)
                                .font(.system(size: store.drawerFontSize, design: .monospaced))
                                .padding(12)
                                .background(palette.surface)
                                .clipShape(RoundedRectangle(cornerRadius: 8))
                        }
                    } else {
                        VStack(spacing: 12) {
                            Image(systemName: "sparkles")
                                .font(.largeTitle)
                                .foregroundStyle(palette.accent)
                            Text(store.t("aiEmptyPrompt"))
                                .foregroundStyle(palette.textSecondary)
                            Button(store.t("aiGenerate")) {
                                Task { await store.generateAIContent() }
                            }
                            .buttonStyle(.borderedProminent)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 40)
                    }
                }
                .padding(16)
            }
        }
        .sheet(isPresented: $showRegenSheet) {
            regenSheet
        }
    }

    private var currentLangContent: AIStudyLanguageContent? {
        if store.aiLangTab == "zh" {
            if let zh = store.aiContent?.zh, zh.hasDisplayableContent { return zh }
            return store.aiContent?.en
        } else {
            if let en = store.aiContent?.en, en.hasDisplayableContent { return en }
            return store.aiContent?.zh
        }
    }

    private var header: some View {
        HStack(spacing: 8) {
            Image(systemName: "sparkles")
                .foregroundStyle(palette.accent)
            Text(store.t("aiStudyMaterials"))
                .font(.headline)
                .lineLimit(1)
            Spacer()
            Picker("", selection: $store.aiLangTab) {
                Text("EN").tag("en")
                Text("中文").tag("zh")
            }
            .pickerStyle(.segmented)
            .frame(width: 96)

            FontSizeControlView(fontSize: $store.drawerFontSize)

            Button {
                showRegenSheet = true
            } label: {
                Image(systemName: "arrow.clockwise")
            }
            .buttonStyle(.bordered)
            .help(store.t("regenerate"))

            Button {
                store.activeDrawer = nil
            } label: {
                Image(systemName: "xmark")
            }
            .buttonStyle(.bordered)
        }
        .padding(12)
        .background(palette.sidebarBg)
    }

    @ViewBuilder
    private func summarySection(_ content: AIStudyLanguageContent) -> some View {
        if !content.summary.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                Label(store.t("summary"), systemImage: "info.circle")
                    .font(.title3.bold())
                    .foregroundStyle(palette.accent)
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(content.summary.enumerated()), id: \.offset) { _, point in
                        HStack(alignment: .top, spacing: 8) {
                            Text("•")
                                .font(.system(size: store.drawerFontSize, weight: .bold))
                                .foregroundStyle(palette.accent)
                            Text(MathFormatter.format(point))
                                .font(.system(size: store.drawerFontSize))
                                .foregroundStyle(palette.text)
                                .textSelection(.enabled)
                        }
                    }
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.surface)
            .clipShape(RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1))
        }
    }

    @ViewBuilder
    private func flashCardsSection(_ content: AIStudyLanguageContent) -> some View {
        if !content.flashcards.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                Label("\(store.t("flashCards")) (\(content.flashcards.count))", systemImage: "rectangle.on.rectangle")
                    .font(.title3.bold())
                    .foregroundStyle(palette.accent)
                ForEach(Array(content.flashcards.enumerated()), id: \.offset) { idx, card in
                    let cardKey = "\(idx)-\(card.id)"
                    let isFlipped = store.flippedCards.contains(cardKey)
                    Button {
                        if isFlipped {
                            store.flippedCards.remove(cardKey)
                        } else {
                            store.flippedCards.insert(cardKey)
                        }
                    } label: {
                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                Text(isFlipped ? "A\(idx + 1)" : "Q\(idx + 1)")
                                    .font(.caption.bold())
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 2)
                                    .background(isFlipped ? Color.green.opacity(0.2) : palette.accent.opacity(0.18))
                                    .foregroundStyle(isFlipped ? .green : palette.accent)
                                    .clipShape(Capsule())
                                Spacer()
                                if !isFlipped {
                                    Text(store.t("clickToReveal"))
                                        .font(.caption2)
                                        .foregroundStyle(palette.textSecondary)
                                }
                            }
                            Text(MathFormatter.format(isFlipped ? card.answer : card.question))
                                .font(.system(size: store.drawerFontSize, weight: isFlipped ? .regular : .semibold))
                                .foregroundStyle(palette.text)
                                .multilineTextAlignment(.leading)
                        }
                        .padding(12)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(isFlipped ? Color.green.opacity(0.06) : palette.surface)
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                        .overlay(RoundedRectangle(cornerRadius: 10).stroke(isFlipped ? Color.green.opacity(0.4) : palette.border, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    @ViewBuilder
    private func quizSection(_ content: AIStudyLanguageContent) -> some View {
        if !content.mcq.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Label("\(store.t("mcqQuiz")) (\(content.mcq.count))", systemImage: "questionmark.circle")
                        .font(.title3.bold())
                        .foregroundStyle(palette.accent)
                    Spacer()
                    Button(store.t("resetAnswers")) {
                        store.quizSelections.removeAll()
                    }
                    .font(.caption)
                    .buttonStyle(.bordered)
                }

                ForEach(Array(content.mcq.enumerated()), id: \.offset) { idx, q in
                    let qKey = "\(idx)-\(q.id)"
                    let selected = store.quizSelections[qKey]
                    let correctIdx = q.resolvedCorrectIndex
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Q\(idx + 1). \(MathFormatter.format(q.question))")
                            .font(.system(size: store.drawerFontSize, weight: .semibold))
                            .foregroundStyle(palette.text)

                        ForEach(Array(q.options.enumerated()), id: \.offset) { optIdx, opt in
                            let isChosen = selected == optIdx
                            let isCorrectOption = correctIdx == optIdx
                            let showResult = selected != nil
                            let letter = String(UnicodeScalar(65 + optIdx)!)
                            let displayOpt = hasLetterPrefix(opt) ? opt : "\(letter). \(opt)"
                            Button {
                                if selected == nil {
                                    store.quizSelections[qKey] = optIdx
                                }
                            } label: {
                                HStack(alignment: .top) {
                                    Text(MathFormatter.format(displayOpt))
                                        .font(.system(size: store.drawerFontSize - 1))
                                        .foregroundStyle(palette.text)
                                        .multilineTextAlignment(.leading)
                                    Spacer()
                                    if showResult && isCorrectOption {
                                        Image(systemName: "checkmark.circle.fill")
                                            .foregroundStyle(.green)
                                    } else if showResult && isChosen && !isCorrectOption {
                                        Image(systemName: "xmark.circle.fill")
                                            .foregroundStyle(.red)
                                    }
                                }
                                .padding(8)
                                .background(optionBg(showResult: showResult, isChosen: isChosen, isCorrect: isCorrectOption))
                                .clipShape(RoundedRectangle(cornerRadius: 8))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 8)
                                        .stroke(optionBorder(showResult: showResult, isChosen: isChosen, isCorrect: isCorrectOption), lineWidth: 1)
                                )
                            }
                            .buttonStyle(.plain)
                        }

                        if let selected, let correctIdx {
                            let isRight = selected == correctIdx
                            VStack(alignment: .leading, spacing: 4) {
                                Text(isRight ? store.t("correct") : store.t("incorrect"))
                                    .font(.caption.bold())
                                    .foregroundStyle(isRight ? .green : .red)
                                if let exp = q.explanation, !exp.isEmpty {
                                    Text(MathFormatter.format(exp))
                                        .font(.system(size: store.drawerFontSize - 1))
                                        .foregroundStyle(palette.textSecondary)
                                }
                            }
                            .padding(8)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(isRight ? Color.green.opacity(0.08) : Color.red.opacity(0.08))
                            .clipShape(RoundedRectangle(cornerRadius: 8))
                        }
                    }
                    .padding(12)
                    .background(palette.surface)
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1))
                }
            }
        }
    }

    private func hasLetterPrefix(_ text: String) -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespaces)
        guard trimmed.count >= 2 else { return false }
        let chars = Array(trimmed)
        return chars[0].isLetter && (chars[1] == "." || chars[1] == ")")
    }

    private func optionBg(showResult: Bool, isChosen: Bool, isCorrect: Bool) -> Color {
        guard showResult else { return palette.iconBtnBg }
        if isCorrect { return Color.green.opacity(0.16) }
        if isChosen { return Color.red.opacity(0.16) }
        return palette.iconBtnBg
    }

    private func optionBorder(showResult: Bool, isChosen: Bool, isCorrect: Bool) -> Color {
        guard showResult else { return palette.border }
        if isCorrect { return Color.green.opacity(0.6) }
        if isChosen { return Color.red.opacity(0.6) }
        return palette.border
    }

    private var regenSheet: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(store.t("regenerate")).font(.headline)
            Toggle("Text extraction", isOn: $regenExtraction)
            Toggle(store.t("summary"), isOn: $regenSummary)
            Toggle(store.t("flashCards"), isOn: $regenFlashcards)
            Toggle(store.t("mcqQuiz"), isOn: $regenQuiz)
            HStack {
                Spacer()
                Button(store.t("close")) { showRegenSheet = false }
                Button(store.t("regenerate")) {
                    showRegenSheet = false
                    Task {
                        await store.generateAIContent(
                            force: true,
                            skipExtraction: !regenExtraction,
                            skipSummary: !regenSummary,
                            skipFlashcards: !regenFlashcards,
                            skipQuiz: !regenQuiz
                        )
                    }
                }
                .buttonStyle(.borderedProminent)
            }
        }
        .padding(20)
        .frame(minWidth: 300)
    }
}
