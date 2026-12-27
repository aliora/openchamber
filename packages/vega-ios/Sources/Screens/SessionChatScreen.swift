import SwiftUI

/// One session, read and written to like any chat. It follows the end until the user scrolls up.
struct SessionChatScreen: View {
    @Bindable var chat: SessionChat
    let conversation: Conversation
    /// Nil on a sub-session, which has the way back instead.
    let onMenu: (() -> Void)?
    @State private var elsewhere: String?
    @State private var question: SessionQuestion?
    @State private var position = ScrollPosition(edge: .bottom)
    @State private var isFollowing = true
    @State private var isNearEnd = true

    private static let endZone: CGFloat = 60

    private var isOnline: Bool { conversation.isOnline }
    private var detail: SessionDetail? { chat.panel.detail }

    var body: some View {
        ScrollView {
            // Not lazy, for the reason the transcript is not; a session brings 30 messages at most.
            VStack(alignment: .leading, spacing: 12) {
                if chat.hasOlder {
                    Text("Daha eski mesajlar burada görünmüyor").font(.caption).foregroundStyle(.secondary).frame(maxWidth: .infinity)
                }
                ForEach(chat.messages ?? []) { message in
                    let isLive = chat.isRunning && message.id == chat.messages?.last?.id
                    SessionMessageRow(message: message, isLive: isLive, chat: chat, conversation: conversation).equatable()
                }
                ForEach(chat.mail) { mail in
                    MailRow(mail: mail, isOnline: isOnline) { chat.sendAgain(mail) } onTakeBack: { chat.takeBack(mail) }
                }
                if chat.panel.status == .running, isOnline, detail?.failed == nil {
                    Label { Text("Çalışıyor") } icon: { ProgressView().controlSize(.small) }.font(.footnote).foregroundStyle(.secondary)
                }
                request
                if let notice = chat.panel.notice { note(notice, symbol: "info.circle") }
                if let problem = chat.problem { note(problem, symbol: "exclamationmark.triangle") }
                if let stale { note(stale, symbol: chat.isGone ? "questionmark.folder" : "wifi.slash") }
                if isOnline, detail?.failed != nil, !chat.isGone {
                    Button("Yeniden dene", action: chat.panel.refresh).buttonStyle(WideButton(fill: .accentColor.opacity(0.16), ink: .primary))
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
        }
        .scrollPosition($position)
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .defaultScrollAnchor(isFollowing ? .bottom : nil, for: .sizeChanges)
        .scrollDismissesKeyboard(.interactively)
        .onScrollGeometryChange(for: CGFloat.self) { $0.contentSize.height - $0.visibleRect.maxY + $0.contentInsets.bottom } action: { _, distance in
            isNearEnd = distance < Self.endZone
            if isNearEnd { isFollowing = true } else if position.isPositionedByUser { isFollowing = false }
        }
        .onChange(of: chat.mail.last?.id) { _, id in if id != nil { follow() } }
        .overlay { if chat.messages == nil, chat.mail.isEmpty, isOnline, detail?.failed == nil { ProgressView() } }
        .overlay(alignment: .bottomTrailing) {
            if !isFollowing, !isNearEnd {
                RoundButton(title: "En son mesaja in", symbol: "arrow.down", fill: Color(.systemGray5)) { follow() }.padding(12)
            }
        }
        // The title is text on the messages, which a soft edge leaves readable under it.
        .scrollEdgeEffectStyle(.hard, for: .top)
        .safeAreaBar(edge: .bottom, spacing: 0) {
            SessionComposer(chat: chat, isOnline: isOnline).padding(.horizontal, 12).padding(.bottom, 8)
        }
        .safeAreaInset(edge: .top, spacing: 0) { CallMark(conversation: conversation) }
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(onMenu != nil)
        .toolbar {
            if let onMenu { ToolbarItem(placement: .topBarLeading) { Button("Menü", systemImage: "line.3.horizontal", action: onMenu) } }
            ToolbarItem(placement: .principal) { title }
            ToolbarItem(placement: .topBarTrailing) { menu }
        }
        // Whether it is silenced and what its sub-sessions are stand in the whole list.
        .onAppear(perform: conversation.directory.appeared)
        .onDisappear(perform: conversation.directory.disappeared)
        .opensInOpenChamber($elsewhere)
        .asksAboutSession($question, conversation: conversation)
        .sheet(item: $chat.pages) { StepSheet(pages: $0) }
        .onChange(of: chat.panel.notice ?? chat.problem) { _, notice in
            if let notice { AccessibilityNotification.Announcement(notice).post() }
        }
    }

    private func follow() {
        isFollowing = true
        withAnimation(.easeOut(duration: 0.25)) { position.scrollTo(edge: .bottom) }
    }

    private var title: some View {
        VStack(spacing: 1) {
            Text(chat.panel.title).font(.subheadline.weight(.semibold)).lineLimit(1)
            HStack(spacing: 5) {
                if isOnline, let detail, detail.failed == nil { Circle().fill(.green).frame(width: 6, height: 6).accessibilityHidden(true) }
                Text([detail?.hostLabel, chat.project].compactMap { $0 }.joined(separator: " · ")).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    private var menu: some View {
        Menu("Seçenekler", systemImage: "ellipsis") {
            if conversation.directory.hasEverySession {
                Button("Yeniden adlandır", systemImage: "pencil") { question = .rename(chat.place, chat.panel.title) }
            }
            if conversation.canMute {
                let isMuted = conversation.isMuted(chat.place)
                Button(isMuted ? "Bildirimleri aç" : "Bildirimleri sustur", systemImage: isMuted ? "bell" : "bell.slash") {
                    conversation.mute(chat.place, !isMuted)
                }
            }
            let children = conversation.children(of: chat.place)
            if !children.isEmpty {
                Menu("Alt oturumlar", systemImage: "arrow.turn.down.right") {
                    ForEach(children) { child in
                        Button(child.title) { _ = conversation.openSessionChat(SessionPlace(hostId: chat.place.hostId, sessionId: child.id), onTop: true) }
                    }
                }
            }
            Button("Vega'ya sor", systemImage: "waveform") { conversation.askVega(about: chat.panel.title) }
            Button("OpenChamber'da aç", systemImage: "arrow.up.right") { elsewhere = chat.place.sessionId }
        }
    }

    @ViewBuilder private var request: some View {
        let panel = chat.panel
        if let question = panel.question {
            QuestionCard(item: question, isSent: panel.answeredId == question.id) { conversation.answerInPanel(question, $0) }.id(question.id)
        } else if let permission = panel.approval.item {
            PermissionCard(item: permission, approval: panel.approval, asker: permission.jobId == "vega" ? "Vega" : "Bu oturum").id(permission.id)
        } else if let pending = detail?.pending, panel.answeredId == pending.id {
            Label { Text("Cevabın iletiliyor") } icon: { ProgressView() }.font(.callout).foregroundStyle(.secondary)
        }
    }

    /// Why what is on the screen may be behind the session.
    private var stale: String? {
        let since = chat.readAt.map { ", son hâli \($0.formatted(.dateTime.hour(.twoDigits(amPM: .omitted)).minute()))" } ?? ""
        if !isOnline { return "Bağlantı yok\(since)" }
        guard let detail, detail.failed != nil else { return nil }
        if chat.isGone { return "Bu oturum artık yok." }
        return "\(detail.hostLabel ?? "Bu makine") şu an ulaşılamıyor\(since)"
    }

    private func note(_ text: String, symbol: String) -> some View {
        Label(text, systemImage: symbol).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
    }
}

private struct SessionMessageRow: View, Equatable {
    let message: SessionMessage
    /// It is still being written.
    let isLive: Bool
    let chat: SessionChat
    let conversation: Conversation

    nonisolated static func == (lhs: Self, rhs: Self) -> Bool { lhs.message == rhs.message && lhs.isLive == rhs.isLive }

    var body: some View {
        if message.isUser {
            VStack(alignment: .trailing, spacing: 4) {
                if let text = message.text, !text.isEmpty { UserBubble(text: text) }
                ForEach(Array((message.files ?? []).enumerated()), id: \.offset) { index, name in
                    if message.images?.items.contains(where: { $0.n == index }) == true {
                        picture(name, of: message.id, index)
                    } else {
                        Label(name, systemImage: "paperclip").font(.footnote).foregroundStyle(.secondary).lineLimit(1)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
            .padding(.leading, 44)
        } else {
            VStack(alignment: .leading, spacing: 10) {
                let parts = message.parts?.items ?? []
                ForEach(Array(parts.enumerated()), id: \.offset) { index, part in row(part, isLast: index == parts.count - 1) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func picture(_ name: String, of messageId: String, _ n: Int) -> some View {
        SessionPicture(name: name, image: SessionImage(messageId: messageId, n: n), isUser: message.isUser, chat: chat, conversation: conversation)
    }

    @ViewBuilder private func row(_ part: SessionMessage.Part, isLast: Bool) -> some View {
        switch part.type {
        case "text":
            MarkdownView(part.text ?? "").equatable()
        case "steps":
            StepGroup(part: part, isLive: isLive && isLast, onLook: chat.look) {
                _ = conversation.openSessionChat(SessionPlace(hostId: chat.place.hostId, sessionId: $0), onTop: true)
            }
        case "image":
            if let messageId = part.messageId, let n = part.n { picture(part.name ?? "Görsel", of: messageId, n) }
        case "failure":
            Label(part.text ?? "Oturum hata verdi.", systemImage: "xmark.circle.fill").font(.callout).foregroundStyle(.red)
        case "stopped":
            Label("Durduruldu", systemImage: "stop.circle").font(.footnote).foregroundStyle(.secondary)
        default:
            EmptyView()
        }
    }
}

private struct UserBubble: View {
    let text: String

    var body: some View {
        Text(text)
            .textSelection(.enabled)
            .padding(.horizontal, 14)
            .padding(.vertical, 9)
            .background(Color.accentColor.opacity(0.22), in: UnevenRoundedRectangle(cornerRadii: LineRow.bubble))
            .accessibilityLabel("Sen: \(text)")
    }
}

/// A message the session does not show itself yet.
private struct MailRow: View {
    let mail: SessionMail
    let isOnline: Bool
    let onRetry: () -> Void
    let onTakeBack: () -> Void

    var body: some View {
        VStack(alignment: .trailing, spacing: 4) {
            UserBubble(text: mail.text).opacity(mail.stage == .sent ? 1 : 0.6)
            switch mail.stage {
            case .waiting: Text(isOnline ? "Gönderiliyor" : "Bağlantı gelince gidecek").font(.caption).foregroundStyle(.secondary)
            case .sent: EmptyView()
            case .failed(let problem):
                Text(problem).font(.caption).foregroundStyle(.red).multilineTextAlignment(.trailing)
                HStack(spacing: 16) {
                    Button("Düzenle", action: onTakeBack)
                    Button("Yeniden dene", action: onRetry)
                }
                .font(.footnote.weight(.semibold))
                .frame(minHeight: 44)
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 44)
    }
}

/// A view of its own, so typing does not draw the messages again.
private struct SessionComposer: View {
    @Bindable var chat: SessionChat
    let isOnline: Bool

    private var hasText: Bool { !chat.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    /// A long title would not fit in the field.
    private var placeholder: String {
        chat.isGone ? "Bu oturum artık yok" : chat.panel.title.count <= 18 ? "\(chat.panel.title) oturumuna yaz" : "Bu oturuma yaz"
    }

    var body: some View {
        HStack(alignment: .bottom, spacing: 8) {
            TextField(placeholder, text: $chat.draft, axis: .vertical)
                .lineLimit(1...6)
                .accessibilityIdentifier("session-composer")
                .padding(.leading, 12)
                .padding(.vertical, 11)
            if chat.isRunning, !hasText {
                RoundButton(title: "Oturumu durdur", symbol: "stop.fill", fill: .red, ink: .white, action: chat.stop)
                    .disabled(!isOnline || chat.isStopping)
                    .opacity(!isOnline || chat.isStopping ? 0.4 : 1)
            } else {
                SendButton(isSending: false, action: chat.write).disabled(!hasText).opacity(hasText ? 1 : 0.4)
            }
        }
        .padding(8)
        .glassEffect(.regular, in: .rect(cornerRadius: 32))
        .disabled(chat.isGone)
    }
}
