import SwiftUI

/// The lines and jobs in time order, then whatever waits for the user. It follows the end until the user scrolls up.
struct Transcript: View {
    let conversation: Conversation
    @State private var position = ScrollPosition(edge: .bottom)
    @State private var isFollowing = true
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private static let endZone: CGFloat = 60

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 8) {
                ForEach(conversation.chat.entries) { entry in
                    switch entry {
                    case .line(let line): LineRow(line: line)
                    case .job(let job): JobRow(job: job)
                    }
                }
                if let question = conversation.question {
                    QuestionCard(item: question) { conversation.answer(question, text: $0) }.id(question.id)
                }
                if let permission = conversation.approval.item {
                    PermissionCard(item: permission, approval: conversation.approval).id(permission.id)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 12)
        }
        .scrollPosition($position)
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .scrollDismissesKeyboard(.interactively)
        .onScrollGeometryChange(for: CGFloat.self) { $0.contentSize.height - $0.visibleRect.maxY + $0.contentInsets.bottom } action: { _, distance in
            if distance < Self.endZone { isFollowing = true } else if position.isPositionedByUser { isFollowing = false }
        }
        .onScrollGeometryChange(for: CGSize.self) { CGSize(width: $0.containerSize.height - $0.contentInsets.bottom, height: $0.contentSize.height) } action: { _, _ in
            if isFollowing { scrollToEnd() }
        }
        .onChange(of: conversation.approval.item?.id ?? conversation.question?.id) { _, waiting in
            if waiting != nil { scrollToEnd() }
        }
        .overlay { if isEmpty { empty } }
        .overlay(alignment: .bottomTrailing) {
            if !isFollowing {
                RoundButton(title: "En son mesaja in", symbol: "arrow.down", fill: Color(.systemGray5), action: scrollToEnd)
                    .padding(12)
                    .transition(.opacity)
            }
        }
        .animation(.easeInOut(duration: 0.18), value: isFollowing)
    }

    private var isEmpty: Bool {
        conversation.chat.entries.isEmpty && conversation.question == nil && conversation.approval.item == nil
    }

    private var empty: some View {
        ContentUnavailableView("Vega hazır", systemImage: "waveform", description: Text("Bir şey yaz ya da konuşmaya başla."))
    }

    private func scrollToEnd() {
        isFollowing = true
        withAnimation(reduceMotion ? nil : .smooth(duration: 0.25)) { position.scrollTo(edge: .bottom) }
    }
}

private struct LineRow: View {
    let line: Line

    var body: some View {
        if let html = line.page?.html {
            PageRow(id: line.id, title: line.text, html: html)
        } else {
            Text(line.text)
                .font(line.role == "narrator" ? .callout : .body)
                .foregroundStyle(line.role == "narrator" || line.source == "ack" ? .secondary : .primary)
                .textSelection(.enabled)
                .padding(.horizontal, 14)
                .padding(.vertical, 9)
                .background(line.isUser ? Color.accentColor.opacity(0.18) : Color(.secondarySystemBackground), in: .rect(cornerRadius: 18))
                .frame(maxWidth: .infinity, alignment: line.isUser ? .trailing : .leading)
                .padding(line.isUser ? .leading : .trailing, 44)
                .accessibilityLabel("\(line.isUser ? "Sen" : "Vega"): \(line.text)")
        }
    }
}

/// One line per job. Its session opens in the OpenChamber app.
private struct JobRow: View {
    let job: Job
    @State private var isMissingApp = false
    @Environment(\.openURL) private var openURL

    var body: some View {
        Button(action: open) {
            HStack(spacing: 8) {
                symbol.frame(width: 18)
                Text(job.title).lineLimit(1).layoutPriority(1)
                Text(status).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).foregroundStyle(.tertiary)
            }
            .font(.footnote)
            .padding(.horizontal, 14)
            .frame(minHeight: 44)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityHint("Oturumu OpenChamber'da açar")
        .alert("OpenChamber bu telefonda kurulu değil.", isPresented: $isMissingApp) {}
    }

    @ViewBuilder private var symbol: some View {
        switch job.status {
        case "done": Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
        case "error": Image(systemName: "xmark.circle.fill").foregroundStyle(.red)
        case "waiting": Image(systemName: "hand.raised.fill").foregroundStyle(.orange)
        default: ProgressView().controlSize(.small)
        }
    }

    private var status: String {
        switch job.status {
        case "waiting": "seni bekliyor"
        case "done": "bitti"
        case "error": "hata"
        default: job.step?.label ?? "çalışıyor"
        }
    }

    private func open() {
        guard let session = URL(string: "openchamber://session/\(job.sessionId)") else { return }
        openURL(session) { opened in isMissingApp = !opened }
    }
}

private extension JobStep {
    var label: String? {
        switch kind {
        case "read": "\(detail) okunuyor"
        case "write": "\(detail) düzenleniyor"
        case "command": "\(detail) çalıştırılıyor"
        case "test": "testler koşuyor"
        case "search": "\(detail) aranıyor"
        case "web": "\(detail) açılıyor"
        case "agent": "alt ajan: \(detail)"
        case "other": "\(detail) kullanılıyor"
        default: nil
        }
    }
}
