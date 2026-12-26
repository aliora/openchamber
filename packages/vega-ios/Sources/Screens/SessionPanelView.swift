import SwiftUI

/// One session in the sheet of sessions: what it waits for first, then its last words, and the way to the rest.
struct SessionPanelView: View {
    let panel: SessionPanel
    let isOnline: Bool
    let onAnswer: (PendingItem, QuestionAnswers) -> Void
    /// Opens the whole session; nil with a host that cannot show it, where OpenChamber is the way to the rest.
    let onChat: (() -> Void)?
    let onOpenChamber: () -> Void

    private var detail: SessionDetail? { panel.detail }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                header
                if !isOnline {
                    note("Bilgisayara bağlantı yok. Gelince burası kendiliğinden yenilenir.", symbol: "wifi.slash")
                } else if let detail, detail.failed != nil {
                    note(failure(detail), symbol: detail.failed == "missing" ? "questionmark.folder" : "wifi.slash")
                    Button("Yeniden dene", action: panel.refresh).buttonStyle(WideButton(fill: .accentColor.opacity(0.16), ink: .primary))
                }
                if let notice = panel.notice { note(notice, symbol: "info.circle") }
                request
                if let lines = detail?.lines, !lines.isEmpty { lastWords(lines) }
                if detail == nil, isOnline { ProgressView().frame(maxWidth: .infinity).padding(.vertical, 24) }
                Group {
                    if let onChat {
                        Button("Sohbeti aç", systemImage: "text.bubble", action: onChat)
                    } else {
                        Button("OpenChamber'da aç", systemImage: "arrow.up.right", action: onOpenChamber)
                    }
                }
                .buttonStyle(WideButton(fill: .primary.opacity(0.08), ink: .primary))
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
        }
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle("")
        .navigationBarTitleDisplayMode(.inline)
        .animation(.easeInOut(duration: 0.2), value: detail)
        .animation(.easeInOut(duration: 0.2), value: panel.notice)
        .onChange(of: panel.notice) { _, notice in
            if let notice { AccessibilityNotification.Announcement(notice).post() }
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(panel.title).font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                if let status = panel.status { StatusMark(status: status) }
                Text([panel.status?.label, detail?.hostLabel].compactMap { $0 }.joined(separator: " · "))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            .accessibilityElement(children: .combine)
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private var request: some View {
        if let question = panel.question {
            QuestionCard(item: question, isSent: panel.answeredId == question.id) { onAnswer(question, $0) }.id(question.id)
        } else if let permission = panel.approval.item {
            PermissionCard(item: permission, approval: panel.approval, asker: permission.jobId == "vega" ? "Vega" : "Bu oturum").id(permission.id)
        } else if let pending = detail?.pending, panel.answeredId == pending.id {
            Label { Text("Cevabın iletiliyor") } icon: { ProgressView() }.font(.callout).foregroundStyle(.secondary)
        }
    }

    private func lastWords(_ lines: [String]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(lines.count == 1 ? "Son yazdığı" : "Son yazdıkları").font(.footnote.weight(.semibold)).foregroundStyle(.secondary).accessibilityAddTraits(.isHeader)
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                MarkdownView(line).equatable().font(.subheadline)
            }
        }
        .padding(14)
        .background(Color.primary.opacity(0.06), in: .rect(cornerRadius: 20))
    }

    private func note(_ text: String, symbol: String) -> some View {
        Label(text, systemImage: symbol).font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
    }

    private func failure(_ detail: SessionDetail) -> String {
        if detail.failed == "missing" { return "Bu oturum artık yok." }
        return detail.message ?? "\(detail.hostLabel ?? "Bu makineye") şu an ulaşılamıyor."
    }
}

extension View {
    /// Opens the session in the OpenChamber app, or says that the phone does not have it.
    func opensInOpenChamber(_ sessionId: Binding<String?>) -> some View { modifier(OpenChamberLink(sessionId: sessionId)) }
}

private struct OpenChamberLink: ViewModifier {
    @Binding var sessionId: String?
    @State private var isMissingApp = false
    @Environment(\.openURL) private var openURL

    func body(content: Content) -> some View {
        content
            .onChange(of: sessionId) { _, id in
                guard let id, let session = URL(string: "openchamber://session/\(id)") else { return }
                sessionId = nil
                openURL(session) { opened in isMissingApp = !opened }
            }
            .alert("OpenChamber bu telefonda kurulu değil.", isPresented: $isMissingApp) {}
    }
}
