import SwiftUI

/// One session, read and written to like any chat. It follows the end until the user scrolls up.
struct SessionChatScreen: View {
    @Bindable var chat: SessionChat
    let conversation: Conversation
    /// Nil on a sub-session, which has the way back instead.
    let onMenu: (() -> Void)?
    @State private var elsewhere: String?
    @State private var question: SessionQuestion?
    @State private var choosing: ChoiceKind?
    @State private var position = ScrollPosition(edge: .bottom)
    @State private var isFollowing = true
    @State private var isNearEnd = true
    @State private var isNearStart = false

    private static let endZone: CGFloat = 60

    /// Wants the messages before the first one: again after each answer, for as long as the start is near.
    private struct Reach: Equatable {
        let isNear: Bool
        let isOnline: Bool
        let first: String?
        let canLoad: Bool
        let isLoading: Bool
    }

    private var isOnline: Bool { conversation.isOnline }
    private var detail: SessionDetail? { chat.panel.detail }
    /// Only videos are here, and no session.
    private var isLoose: Bool { chat.place == .videos }

    /// Its videos by the message that told the session of the decision. Under nil are those at the end: what waits and what was just decided.
    private var videos: [String?: [ReviewItem]] {
        let messages = chat.messages ?? []
        let items = (conversation.reviews.board?.items(in: chat.place) ?? []).map { (message: $0.message(in: messages), item: $0) }
        return Dictionary(grouping: items.filter { $0.message != nil || $0.item.isRecent() }, by: \.message).mapValues { $0.map(\.item) }
    }

    var body: some View {
        ScrollView {
            // Not lazy, for the reason the transcript is not; older messages far from the screen only keep their place.
            VStack(alignment: .leading, spacing: 12) {
                if chat.hasOlder { start }
                ForEach(chat.older) { ChunkRow(chunk: $0, chat: chat, conversation: conversation).equatable() }
                let videos = videos
                ForEach(chat.messages ?? []) { message in
                    ForEach(videos[message.id] ?? []) { ReviewBlock(item: $0, isTold: true, conversation: conversation) }
                    let isLive = isOnline && chat.isRunning && message.id == chat.messages?.last?.id
                    SessionMessageRow(message: message, isLive: isLive, chat: chat, conversation: conversation).equatable()
                }
                ForEach(chat.mail) { mail in
                    MailRow(mail: mail, isOnline: isOnline) { chat.sendAgain(mail) } onTakeBack: { chat.takeBack(mail) }
                }
                if chat.panel.status == .running, isOnline, detail?.failed == nil {
                    Label { Text("Çalışıyor") } icon: { ProgressView().controlSize(.small) }.font(.footnote).foregroundStyle(.secondary)
                }
                request
                ForEach(videos[nil] ?? []) { ReviewBlock(item: $0, isTold: false, conversation: conversation) }
                if let notice = chat.panel.notice { note(notice, symbol: "info.circle") }
                if let problem = chat.problem { note(problem, symbol: "exclamationmark.triangle") }
                if let stale { note(stale, symbol: chat.isGone ? "questionmark.folder" : "wifi.slash") }
                if isOnline, detail?.failed != nil, !chat.isGone, !isLoose {
                    Button("Yeniden dene", action: chat.panel.refresh).buttonStyle(WideButton(fill: .accentColor.opacity(0.16), ink: .primary))
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .background { PlaceKeeper(chat: chat) }
        }
        .scrollPosition($position)
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .defaultScrollAnchor(isFollowing ? .bottom : nil, for: .sizeChanges)
        .scrollDismissesKeyboard(.interactively)
        .onScrollGeometryChange(for: CGFloat.self) { $0.contentSize.height - $0.visibleRect.maxY + $0.contentInsets.bottom } action: { _, distance in
            isNearEnd = distance < Self.endZone
            if isNearEnd { isFollowing = true } else if position.isPositionedByUser { isFollowing = false }
        }
        .onScrollGeometryChange(for: Bool.self) { $0.visibleRect.minY < $0.containerSize.height } action: { _, isNear in isNearStart = isNear }
        .task(id: Reach(isNear: isNearStart, isOnline: isOnline, first: chat.older.first?.id, canLoad: chat.canLoadOlder, isLoading: chat.isLoadingOlder)) {
            // An opening chat is at its start for a moment, before it is at its end.
            guard (try? await Task.sleep(for: .milliseconds(100))) != nil, isNearStart, isOnline, chat.olderProblem == nil else { return }
            chat.loadOlder()
        }
        .onChange(of: chat.mail.last?.id) { _, id in if id != nil { follow() } }
        // A video can be here first and fill the screen; the messages that come in above it would leave it far below.
        .onChange(of: chat.messages == nil) { if isFollowing { position.scrollTo(edge: .bottom) } }
        // The first offset of a chat that is already loaded leaves out the composer, which would cover the last buttons.
        .onScrollGeometryChange(for: CGFloat.self, of: \.contentInsets.bottom) { _, _ in
            if isFollowing, !position.isPositionedByUser { position.scrollTo(edge: .bottom) }
        }
        .overlay { if chat.messages == nil, chat.mail.isEmpty, videos.isEmpty, !isLoose, isOnline, detail?.failed == nil { ProgressView() } }
        .overlay(alignment: .bottomTrailing) {
            if !isFollowing, !isNearEnd {
                RoundButton(title: "En son mesaja in", symbol: "arrow.down", fill: Color(.systemGray5)) { follow() }.padding(12)
            }
        }
        // The title is text on the messages, which a soft edge leaves readable under it.
        .scrollEdgeEffectStyle(.hard, for: .top)
        .safeAreaBar(edge: .bottom, spacing: 0) {
            if !isLoose { SessionComposer(chat: chat, conversation: conversation).padding(.horizontal, 12).padding(.bottom, 8) }
        }
        .safeAreaInset(edge: .top, spacing: 0) { CallMark(conversation: conversation) }
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(onMenu != nil)
        .toolbar {
            if let onMenu { ToolbarItem(placement: .topBarLeading) { Button("Menü", systemImage: "line.3.horizontal", action: onMenu) } }
            ToolbarItem(placement: .principal) { title }
            if !isLoose { ToolbarItem(placement: .topBarTrailing) { menu } }
        }
        // Whether it is silenced and what its sub-sessions are stand in the whole list.
        .onAppear(perform: conversation.directory.appeared)
        .onDisappear(perform: conversation.directory.disappeared)
        .task(id: isOnline) { if isOnline, conversation.reviews.board != nil { await conversation.reviews.refresh() } }
        .onDisappear(perform: conversation.reviews.dropRefusal)
        .opensInOpenChamber($elsewhere)
        .asksAboutSession($question, conversation: conversation)
        .choosesForSession($choosing, chat: chat, conversation: conversation)
        .sheet(item: $chat.pages) { StepSheet(pages: $0) }
        .onChange(of: chat.panel.notice ?? chat.problem) { _, notice in
            if let notice { AccessibilityNotification.Announcement(notice).post() }
        }
    }

    @ViewBuilder private var start: some View {
        Group {
            if let problem = chat.olderProblem {
                VStack(spacing: 4) {
                    note(problem, symbol: "exclamationmark.triangle")
                    Button("Eski mesajları yeniden dene", action: chat.loadOlder).font(.footnote.weight(.semibold)).frame(minHeight: 44)
                }
            } else if !chat.canLoadOlder || !isOnline {
                Text("Daha eski mesajlar burada görünmüyor").font(.caption).foregroundStyle(.secondary)
            } else {
                ProgressView().accessibilityLabel("Eski mesajlar yükleniyor")
            }
        }
        .frame(maxWidth: .infinity)
    }

    private func follow() {
        isFollowing = true
        withAnimation(.easeOut(duration: 0.25)) { position.scrollTo(edge: .bottom) }
    }

    private var title: some View {
        VStack(spacing: 1) {
            Text(chat.title).font(.subheadline.weight(.semibold)).lineLimit(1)
            HStack(spacing: 5) {
                if isOnline, let detail, detail.failed == nil { Circle().fill(.green).frame(width: 6, height: 6).accessibilityHidden(true) }
                if let machine = conversation.machine(chat.place.hostId, label: chat.hostLabel) { MachineMark(machine, size: 13, relativeTo: .caption2).foregroundStyle(.secondary) }
                Text([chat.hostLabel, chat.project].compactMap { $0 }.joined(separator: " · ")).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    private var menu: some View {
        Menu("Seçenekler", systemImage: "ellipsis") {
            if conversation.directory.hasEverySession {
                Button("Yeniden adlandır", systemImage: "pencil") { question = .rename(chat.place, chat.title) }
            }
            if conversation.canMute {
                let isMuted = conversation.isMuted(chat.place)
                Button(isMuted ? "Bildirimleri aç" : "Bildirimleri sustur", systemImage: isMuted ? "bell" : "bell.slash") {
                    conversation.mute(chat.place, !isMuted)
                }
            }
            if chat.setup != nil { Button(chat.setup?.account.map { "Hesap: \($0.label)" } ?? "Hesap", systemImage: "person.crop.circle") { choosing = .account }.disabled(!isOnline) }
            let children = conversation.children(of: chat.place)
            if !children.isEmpty {
                Menu("Alt oturumlar", systemImage: "arrow.turn.down.right") {
                    ForEach(children) { child in
                        Button(child.title) { _ = conversation.openSessionChat(SessionPlace(hostId: chat.place.hostId, sessionId: child.id), onTop: true) }
                    }
                }
            }
            Button("Vega'ya sor", systemImage: "waveform") { conversation.askVega(about: chat.title) }
            Button("OpenChamber'da aç", systemImage: "arrow.up.right") { elsewhere = chat.place.sessionId }
        }
    }

    @ViewBuilder private var request: some View {
        let panel = chat.panel
        if let question = panel.question {
            QuestionCard(item: question, isOnline: isOnline, isSent: panel.answeredId == question.id) { conversation.answerInPanel(question, $0) }.id(question.id)
        } else if let permission = panel.approval.item {
            PermissionCard(item: permission, approval: panel.approval, isOnline: isOnline, asker: permission.jobId == "vega" ? "Vega" : "Bu oturum").id(permission.id)
        } else if let pending = detail?.pending, panel.answeredId == pending.id {
            Label { Text("Cevabın iletiliyor") } icon: { ProgressView() }.font(.callout).foregroundStyle(.secondary)
        }
    }

    /// Why what is on the screen may be behind the session.
    private var stale: String? {
        if isLoose { return isOnline ? nil : "Bağlantı yok." }
        if chat.isGone { return "Bu oturum artık yok." }
        guard let readAt = chat.readAt else {
            if !isOnline { return "Bağlantı yok. Bu oturum telefonda saklı değil, bağlantı gelince açılacak." }
            return detail?.failed == nil ? nil : "\(chat.hostLabel ?? "Bu makine") şu an ulaşılamıyor"
        }
        let since = ", son hâli \(readAt.readTime)"
        if !isOnline { return "Bağlantı yok\(since)" }
        if detail?.failed != nil { return "\(chat.hostLabel ?? "Bu makine") şu an ulaşılamıyor\(since)" }
        return chat.isBehind ? "Yenileniyor\(since)" : nil
    }

    private func note(_ text: String, symbol: String) -> some View {
        Label(text, systemImage: symbol).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
    }
}

/// Leaves what is read where it is when older messages come in above it.
private struct PlaceKeeper: UIViewRepresentable {
    let chat: SessionChat

    func makeUIView(context: Context) -> Keeper { Keeper(chat: chat) }
    func updateUIView(_ view: Keeper, context: Context) { view.follow(chat) }

    final class Keeper: UIView {
        private var chat: SessionChat
        private var allowedFor: Int
        private var watch: NSKeyValueObservation?

        init(chat: SessionChat) {
            (self.chat, allowedFor) = (chat, chat.olderReads)
            super.init(frame: .zero)
            isUserInteractionEnabled = false
        }

        @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

        func follow(_ next: SessionChat) {
            if next !== chat { (chat, allowedFor) = (next, next.olderReads) }
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            var above = superview
            while let view = above, !(view is UIScrollView) { above = view.superview }
            guard window != nil, let list = above as? UIScrollView else { return watch = nil }
            watch = list.observe(\.contentSize, options: [.old, .new]) { [weak self] list, change in
                MainActor.assumeIsolated {
                    guard let self, let old = change.oldValue, let new = change.newValue, old.height != new.height, self.allowedFor != self.chat.olderReads else { return }
                    self.allowedFor = self.chat.olderReads
                    list.contentOffset.y += new.height - old.height
                }
            }
        }
    }
}

/// Older messages, drawn while they are within a screen of what is seen. Elsewhere only their height stays.
private struct ChunkRow: View, Equatable {
    let chunk: ChatChunk
    let chat: SessionChat
    let conversation: Conversation
    @State private var height: CGFloat?
    @State private var isNear = true

    nonisolated static func == (lhs: Self, rhs: Self) -> Bool { lhs.chunk.id == rhs.chunk.id }

    var body: some View {
        Group {
            if let height, !isNear {
                Color.clear.frame(height: height).accessibilityHidden(true)
            } else {
                VStack(alignment: .leading, spacing: 12) {
                    ForEach(chunk.messages) { SessionMessageRow(message: $0, isLive: false, chat: chat, conversation: conversation).equatable() }
                }
                .onGeometryChange(for: CGFloat.self, of: \.size.height) { height = $0 }
            }
        }
        .onGeometryChange(for: Bool.self) { proxy in
            guard let seen = proxy.bounds(of: .scrollView(axis: .vertical)) else { return true }
            return seen.insetBy(dx: 0, dy: -seen.height).intersects(CGRect(origin: .zero, size: proxy.size))
        } action: { isNear = $0 }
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
            Group {
                if !mail.text.isEmpty { UserBubble(text: mail.text) }
                ForEach(mail.files) { file in
                    Label(file.name, systemImage: "paperclip").font(.footnote).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            .opacity(mail.stage == .sent ? 1 : 0.6)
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
