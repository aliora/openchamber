import SwiftUI

/// What a session did between two texts. The last ones show while it works; afterwards it is one line that opens on a tap.
struct StepGroup: View {
    let part: SessionMessage.Part
    /// The session is still at it.
    let isLive: Bool
    /// Shows what a step printed, or what it changed in one of its files.
    let onLook: (SessionStep, Int?) -> Void
    let onOpen: (String) -> Void
    @State private var isOpenByUser: Bool?
    @State private var limit: Int?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private static let liveSteps = 6
    /// Every row is laid out at once, so a long work opens piece by piece.
    private static let pageOfSteps = 30

    private var steps: [SessionStep] { part.steps?.items ?? [] }
    private var isOpen: Bool { !steps.isEmpty && (isOpenByUser ?? isLive) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button { isOpenByUser = !isOpen } label: { header }
                .buttonStyle(.plain)
                .disabled(steps.isEmpty)
                .accessibilityHint(steps.isEmpty ? "" : isOpen ? "Adımları gizler" : "Adımları gösterir")
            if isOpen { rows.transition(.opacity) }
        }
        .padding(.horizontal, 12)
        .background(Color.primary.opacity(0.06), in: .rect(cornerRadius: 14))
        .clipShape(.rect(cornerRadius: 14))
        .animation(reduceMotion ? .easeInOut(duration: 0.2) : .spring(duration: 0.4, bounce: 0.1), value: isOpen)
    }

    private var header: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            StatusMark(status: isLive ? .running : .done)
            Text(part.summary).font(.footnote).foregroundStyle(.secondary)
            if !steps.isEmpty {
                Image(systemName: "chevron.down")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.tertiary)
                    .rotationEffect(.degrees(isOpen ? 180 : 0))
                    .accessibilityHidden(true)
            }
        }
        .frame(minHeight: 36)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }

    private var rows: some View {
        let limit = limit ?? (isOpenByUser == true ? Self.pageOfSteps : Self.liveSteps)
        let hidden = max(0, steps.count - limit)
        return VStack(alignment: .leading, spacing: 6) {
            if hidden > 0 {
                Button("Önceki \(hidden) adım") { self.limit = limit + Self.pageOfSteps }
                    .font(.footnote)
                    .frame(minHeight: 32)
            }
            ForEach(steps.suffix(limit)) { SessionStepRow(step: $0, onLook: onLook, onOpen: onOpen) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.bottom, 10)
    }
}

private struct SessionStepRow: View {
    let step: SessionStep
    let onLook: (SessionStep, Int?) -> Void
    let onOpen: (String) -> Void

    private var hint: String? { step.child != nil ? "Alt oturumu açar" : step.hasOutput == true ? "Çıktıyı gösterir" : nil }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let hint {
                Button { if let child = step.child { onOpen(child) } else { onLook(step, nil) } } label: { line(opens: true) }
                    .buttonStyle(.plain)
                    .accessibilityHint(hint)
            } else {
                line(opens: false)
            }
            ForEach(Array((step.diffs?.items ?? []).enumerated()), id: \.offset) { index, diff in
                DiffPreview(diff: diff) { onLook(step, index) }
            }
        }
    }

    private func line(opens: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            StatusMark(status: step.status)
            VStack(alignment: .leading, spacing: 2) {
                Text(step.text).foregroundStyle(step.status.isActive ? .primary : .secondary).multilineTextAlignment(.leading)
                if let note = step.note { Text(note).font(.caption).foregroundStyle(.secondary).lineLimit(2) }
            }
            Spacer(minLength: 0)
            if let seconds = step.seconds, seconds >= 1 {
                Text(Duration.seconds(seconds).formatted(.time(pattern: seconds < 3600 ? .minuteSecond : .hourMinuteSecond)))
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.tertiary)
            }
            if opens { Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).foregroundStyle(.tertiary).accessibilityHidden(true) }
        }
        .font(.footnote)
        .frame(minHeight: 32)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
        .accessibilityValue(step.status.label)
    }
}

/// The first lines of a change; a tap shows all of it.
private struct DiffPreview: View {
    let diff: SessionStep.Diff
    let onOpen: () -> Void

    var body: some View {
        Button(action: onOpen) {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 8) {
                    Text(diff.file).lineLimit(1).truncationMode(.middle)
                    Spacer(minLength: 0)
                    if diff.additions > 0 { Text("+\(diff.additions)").foregroundStyle(.green) }
                    if diff.deletions > 0 { Text("−\(diff.deletions)").foregroundStyle(.red) }
                }
                .font(.caption.weight(.semibold))
                .padding(.horizontal, 10)
                .frame(minHeight: 32)
                if !diff.lines.isEmpty {
                    DiffLines(lines: diff.lines)
                        .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
                        .clipped()
                }
                if diff.count > diff.lines.count {
                    Text("\(diff.count - diff.lines.count) satır daha").font(.caption).foregroundStyle(.secondary).padding(.horizontal, 10).frame(minHeight: 28)
                }
            }
            .background(Color(.systemBackground).opacity(0.6))
            .clipShape(.rect(cornerRadius: 10))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isButton)
        .accessibilityLabel("\(diff.file) farkı, \(diff.additions) satır eklendi, \(diff.deletions) satır silindi")
        .accessibilityHint("Tamamını gösterir")
        .accessibilityAction(.default, onOpen)
    }
}

/// Lines of a change as one text, never wrapped, each with its colour across the whole width.
private struct DiffLines: View {
    let lines: [String]

    var body: some View {
        Text(words)
            .font(.caption.monospaced())
            .fixedSize()
            .padding(.horizontal, 10)
            .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
            .background {
                Canvas { context, size in
                    let height = size.height / CGFloat(max(1, lines.count))
                    for (index, line) in lines.enumerated() {
                        guard let tint = Self.tint(line) else { continue }
                        context.fill(Path(CGRect(x: 0, y: CGFloat(index) * height, width: size.width, height: height)), with: .color(tint.opacity(0.16)))
                    }
                }
            }
    }

    private var words: AttributedString {
        var words = AttributedString()
        for (index, line) in lines.enumerated() {
            var run = AttributedString((index > 0 ? "\n" : "") + (line.isEmpty ? "⋯" : line.replacingOccurrences(of: "\t", with: "    ")))
            if line.isEmpty { run.foregroundColor = .secondary }
            words += run
        }
        return words
    }

    private static func tint(_ line: String) -> Color? {
        line.hasPrefix("+") ? .green : line.hasPrefix("-") ? .red : nil
    }
}

/// All of what a step printed or changed, page by page.
struct StepSheet: View {
    let pages: StepPages
    @Environment(\.dismiss) private var dismiss

    private var diff: SessionStep.Diff? {
        guard let file = pages.file, let diffs = pages.step.diffs?.items, diffs.indices.contains(file) else { return nil }
        return diffs[file]
    }

    var body: some View {
        NavigationStack {
            Group {
                if pages.file != nil { DiffText(text: pages.text) } else { OutputText(text: output) }
            }
            .overlay {
                if pages.text.isEmpty {
                    if pages.isLoading { ProgressView() } else if pages.problem == nil {
                        Text(pages.step.status.isActive ? "Henüz çıktı yok" : "Çıktı yok").font(.callout).foregroundStyle(.secondary)
                    }
                }
            }
            .safeAreaBar(edge: .bottom, spacing: 0) { footer }
            .navigationTitle(diff?.file ?? pages.step.text)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("Kapat", systemImage: "xmark") { dismiss() } } }
        }
    }

    private var output: String { [pages.command.map { "$ \($0)\n" }, pages.text].compactMap { $0 }.joined(separator: "\n") }

    @ViewBuilder private var footer: some View {
        if let problem = pages.problem {
            VStack(spacing: 8) {
                Text(problem).font(.footnote).foregroundStyle(.secondary)
                Button("Yeniden dene", action: pages.load).buttonStyle(.glass)
            }
            .padding(.bottom, 8)
        } else if pages.hasMore, !pages.text.isEmpty {
            Button(action: pages.load) {
                if pages.isLoading { ProgressView() } else { Text("Devamını yükle") }
            }
            .buttonStyle(.glass)
            .disabled(pages.isLoading)
            .padding(.bottom, 8)
        }
    }
}

/// A long change, scrolled both ways. Every piece but the last has the same height, which keeps the lazy stack steady.
private struct DiffText: View {
    let text: String
    @ScaledMetric(relativeTo: .caption) private var letter = 7.6

    private static let pieceLines = 40

    var body: some View {
        let lines = text.isEmpty ? [] : (text.hasSuffix("\n") ? String(text.dropLast()) : text).components(separatedBy: "\n")
        let widest = lines.reduce(0) { max($0, $1.count + 3 * $1.count { $0 == "\t" }) }
        GeometryReader { screen in
            ScrollView([.horizontal, .vertical]) {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(stride(from: 0, to: lines.count, by: Self.pieceLines)), id: \.self) { first in
                        DiffLines(lines: Array(lines[first..<min(first + Self.pieceLines, lines.count)]))
                    }
                }
                .frame(width: max(screen.size.width, CGFloat(widest) * letter + 20), alignment: .leading)
                .padding(.vertical, 8)
            }
            .defaultScrollAnchor(.topLeading)
        }
    }
}

/// UIKit's text view lays out only what is on the screen, which a megabyte of output needs.
private struct OutputText: UIViewRepresentable {
    let text: String

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false
        view.alwaysBounceVertical = true
        view.backgroundColor = .clear
        view.textContainerInset = UIEdgeInsets(top: 12, left: 12, bottom: 24, right: 12)
        view.adjustsFontForContentSizeCategory = true
        view.font = UIFontMetrics(forTextStyle: .caption1).scaledFont(for: .monospacedSystemFont(ofSize: 12, weight: .regular))
        view.textColor = .label
        view.accessibilityIdentifier = "step-output"
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        guard view.text != text else { return }
        let offset = view.contentOffset
        let isFirst = view.text.isEmpty
        view.text = text
        if !isFirst { view.setContentOffset(offset, animated: false) }
    }
}

/// A picture of the session, asked for once it comes near the screen.
struct SessionPicture: View {
    let name: String
    let image: SessionImage
    let isUser: Bool
    let chat: SessionChat
    let conversation: Conversation

    private static let size = CGSize(width: 220, height: 165)

    var body: some View {
        switch chat.images[image] {
        case .success(let item):
            MediaRows(items: [item], isUser: false, conversation: conversation).frame(width: Self.size.width)
        case .failure(let problem):
            Label("\(name): \(problem.text)", systemImage: "photo").font(.footnote).foregroundStyle(.secondary)
        case nil:
            RoundedRectangle(cornerRadius: 14)
                .fill(Color.primary.opacity(0.06))
                .frame(width: Self.size.width, height: Self.size.height)
                .overlay {
                    if conversation.isOnline { ProgressView() } else { Image(systemName: "photo").font(.title2).foregroundStyle(.secondary) }
                }
                .accessibilityLabel(conversation.isOnline ? "Görsel yükleniyor: \(name)" : "Görsel bağlantı gelince yüklenecek: \(name)")
                .nearScreen { if $0 { chat.load(image) } }
        }
    }
}
