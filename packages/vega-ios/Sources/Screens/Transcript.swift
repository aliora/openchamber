import SwiftUI

/// The lines and the work in time order, then whatever waits for the user. It follows the end until the user scrolls up.
struct Transcript: View {
    let conversation: Conversation
    @State private var position = ScrollPosition(edge: .bottom)
    @State private var isFollowing = true
    @State private var isNearEnd = true
    @State private var isTouched = false
    @State private var visibleHeight: CGFloat = 0
    @State private var openedQuestion: String?
    @State private var settlingQuestion: String?
    @State private var questionTop: CGFloat = 0
    @State private var hasCards = false
    @State private var hasPhoneCards = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.verticalSizeClass) private var height

    private static let endZone: CGFloat = 60
    private static let rows = "rows"

    var body: some View {
        ScrollView {
            // Not lazy: with rows this different in height LazyVStack kept revising its estimate and froze the app.
            // The conversation holds 200 lines at most and a row shows the last few notes of a nap, and heavy content loads only near the screen (`nearScreen`).
            VStack(spacing: 12) {
                ForEach(conversation.chat.entries) { entry in
                    switch entry {
                    case .line(let line):
                        if conversation.chat.isShown(line, waiting: waiting) { LineRow(line: line, conversation: conversation) }
                    case .napNotes(let notes): NapNotesRow(notes: notes, onDelete: conversation.clearNapNotes)
                    case .job(let job): JobRow(job: job, onOpen: conversation.show)
                    case .work(let card): WorkCardView(card: card, onOpen: conversation.canChatWithSessions ? { _ = conversation.openSessionChat($0) } : nil)
                        .transition(.blurReplace)
                    case .phone(let card): PhoneCardView(card: card) { conversation.undo(card) }.transition(.blurReplace)
                    }
                }
                ForEach(conversation.questions) { question in
                    QuestionCard(item: question, isOnline: conversation.isOnline, isSent: conversation.answeredId == question.id) { conversation.answer(question, $0) }
                        .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(Self.rows)) } action: { place(question, at: $0) }
                        .transition(.blurReplace)
                }
                if let permission = conversation.approval.item {
                    PermissionCard(item: permission, approval: conversation.approval, isOnline: conversation.isOnline).id(permission.id)
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .coordinateSpace(.named(Self.rows))
            // The cards of a conversation being opened are simply there; moving them in left the screen empty for a moment.
            .animation(reduceMotion || !hasCards ? nil : .spring(duration: 0.45, bounce: 0.12), value: conversation.chat.cards?.count)
            .animation(reduceMotion ? nil : .spring(duration: 0.45, bounce: 0.12), value: waiting)
            .animation(reduceMotion || !hasPhoneCards ? nil : .spring(duration: 0.45, bounce: 0.12), value: conversation.chat.phoneCards?.count)
        }
        .scrollPosition($position)
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        // A page gets its real height only once it is drawn, after the scroll to the end.
        .defaultScrollAnchor(isFollowing ? .bottom : nil, for: .sizeChanges)
        .scrollDismissesKeyboard(.interactively)
        .onScrollGeometryChange(for: CGFloat.self) { $0.contentSize.height - $0.visibleRect.maxY + $0.contentInsets.bottom } action: { _, distance in
            isNearEnd = distance < Self.endZone
            if settlingQuestion != nil { isFollowing = false } else if distance < Self.endZone { isFollowing = true } else if position.isPositionedByUser { isFollowing = false }
        }
        .onScrollGeometryChange(for: CGFloat.self) { $0.containerSize.height - $0.contentInsets.top - $0.contentInsets.bottom } action: { _, height in visibleHeight = height }
        .onScrollGeometryChange(for: CGSize.self) { CGSize(width: $0.containerSize.height - $0.contentInsets.bottom, height: $0.contentSize.height) } action: { _, _ in
            if isFollowing || settlingQuestion != nil, !isTouched { follow(animated: false) }
        }
        // The finger owns the list: rows measured or added under it never pull it to the end, which is caught up with once it rests.
        .onScrollPhaseChange { _, phase, context in
            isTouched = [.tracking, .interacting, .decelerating].contains(phase)
            if isTouched { settlingQuestion = nil }
            let shape = context.geometry
            if phase == .idle, isFollowing, shape.contentSize.height - shape.visibleRect.maxY + shape.contentInsets.bottom > Self.endZone { follow() }
        }
        .onChange(of: conversation.approval.item?.id ?? conversation.questions.last?.id) { _, waiting in
            guard waiting != nil else { return }
            // An open keyboard would hide the buttons of the card.
            if conversation.approval.item != nil {
                UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            }
            follow()
        }
        .onChange(of: conversation.chat.entries.last(where: \.isFromUser)?.id) { previous, _ in follow(animated: previous != nil) }
        .onChange(of: conversation.chat.cards != nil, initial: true) { _, arrived in hasCards = arrived }
        .onChange(of: conversation.chat.phoneCards != nil, initial: true) { _, arrived in hasPhoneCards = arrived }
        .overlay { if isEmpty { empty } }
        .overlay(alignment: .bottomTrailing) {
            if hasArrow {
                RoundButton(title: "En son mesaja in", symbol: "arrow.down", fill: Color(.systemGray5)) { follow() }
                    .padding(12)
                    .transition(.opacity)
            }
        }
        .animation(.easeInOut(duration: 0.18), value: hasArrow)
    }

    private var hasArrow: Bool { !isFollowing && !isNearEnd && settlingQuestion == nil }

    private var waiting: Set<String> { Set(conversation.questions.map(\.id)) }

    private var isEmpty: Bool {
        conversation.chat.entries.isEmpty && conversation.questions.isEmpty && conversation.approval.item == nil
    }

    private var empty: some View {
        VStack(spacing: 12) {
            // The desk view has a cube of its own, and no text field.
            if height != .compact {
                AvatarView(state: conversation.connection.status == .online ? .listening : .asleep, level: 0).frame(width: 112, height: 112)
            }
            Text("Ne yapalım?").font(.title2.weight(.semibold))
            Text(conversation.isInCall ? "Söylemen yeterli." : height == .compact ? "Dalgaya dokunup konuş." : "Yaz ya da dalgaya dokunup konuş.")
                .font(.subheadline).foregroundStyle(.secondary)
        }
        .padding(.horizontal, 24)
        .multilineTextAlignment(.center)
    }

    /// From its end, a card taller than the screen would hide what it asks, so it opens from its top.
    private func place(_ question: PendingItem, at frame: CGRect) {
        guard question.id == conversation.questions.last?.id, conversation.approval.item == nil else { return }
        questionTop = frame.minY
        guard openedQuestion != question.id else { return }
        openedQuestion = question.id
        guard frame.height > visibleHeight else { return }
        settlingQuestion = question.id
        follow(animated: false)
        Task {
            // The rows around the card are still moving; until they rest, every automatic scroll leads to the card's top.
            try? await Task.sleep(for: .milliseconds(600))
            guard settlingQuestion == question.id else { return }
            follow(animated: false)
            settlingQuestion = nil
            isFollowing = frame.height <= visibleHeight
        }
    }

    private func follow(animated: Bool = true) {
        let opensQuestion = settlingQuestion != nil && settlingQuestion == conversation.questions.last?.id
        isFollowing = !opensQuestion
        withAnimation(reduceMotion || !animated ? nil : .smooth(duration: 0.25)) {
            if opensQuestion { position.scrollTo(y: questionTop) } else { position.scrollTo(edge: .bottom) }
        }
    }
}

struct LineRow: View {
    static let bubble = RectangleCornerRadii(topLeading: 19, bottomLeading: 19, bottomTrailing: 6, topTrailing: 19)

    let line: Line
    let conversation: Conversation

    var body: some View {
        if line.mark == "reset" {
            ResetLine(text: line.text)
        } else if let page = line.page, let html = page.html {
            PageRow(id: line.id, title: line.text, html: html, images: page.images?.items ?? [], conversation: conversation)
        } else {
            VStack(spacing: 10) {
                if !line.words.isEmpty { words }
                if let screen = line.screen { MarkdownView(screen).equatable() }
                if !line.files.isEmpty { MediaRows(items: line.files, isUser: line.isUser, conversation: conversation).opacity(line.napping == true ? 0.55 : 1) }
                if line.napping == true {
                    Text("Vega uyurken gönderildi").font(.caption).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .trailing)
                        .padding(.top, -6)
                }
            }
        }
    }

    @ViewBuilder private var words: some View {
        if line.isUser, let pairs = line.reply?.questions.items, !pairs.isEmpty {
            AnsweredQuestion(pairs: pairs)
        } else if line.isUser {
            Text(line.text)
                .textSelection(.enabled)
                .padding(.horizontal, 14)
                .padding(.vertical, 9)
                .background(Color.accentColor.opacity(0.22), in: UnevenRoundedRectangle(cornerRadii: Self.bubble))
                .frame(maxWidth: .infinity, alignment: .trailing)
                .padding(.leading, 44)
                .accessibilityLabel("Sen: \(line.text)")
                .opacity(line.napping == true ? 0.55 : 1)
        } else {
            Group {
                if conversation.chat.arriving.contains(line.id) {
                    SpokenText(line: line, conversation: conversation)
                } else {
                    Text(line.text).textSelection(.enabled)
                }
            }
            .font(line.role == "narrator" ? .callout : .body)
            .foregroundStyle(line.role == "narrator" || line.source == "ack" ? .secondary : .primary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.trailing, 16)
            .accessibilityLabel("Vega: \(line.text)")
        }
    }
}

/// Where Vega's memory of the chat begins again.
private struct ResetLine: View {
    let text: String

    var body: some View {
        HStack(spacing: 12) {
            rule
            Text(text).font(.footnote.weight(.medium)).foregroundStyle(.secondary).multilineTextAlignment(.center).layoutPriority(1)
            rule
        }
        .padding(.vertical, 10)
        .accessibilityElement(children: .combine)
    }

    private var rule: some View { Rectangle().fill(.quaternary).frame(minWidth: 16, maxWidth: .infinity, maxHeight: 1) }
}

/// One line per job. A tap opens its session, in the OpenChamber app when the computer cannot show it here.
private struct JobRow: View {
    let job: Job
    let onOpen: (SessionPlace) -> Bool
    @State private var elsewhere: String?
    @ScaledMetric(relativeTo: .footnote) private var symbolWidth = 18
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        // The largest texts have no room for both on one line, so what it does goes under its name.
        let isLarge = typeSize.isAccessibilitySize
        let line = isLarge ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(spacing: 8))
        Button(action: open) {
            HStack(alignment: isLarge ? .firstTextBaseline : .center, spacing: 8) {
                symbol.frame(width: symbolWidth)
                line {
                    Text(job.title).lineLimit(isLarge ? 2 : 1).layoutPriority(1)
                    Text(status).foregroundStyle(.secondary).lineLimit(isLarge ? 3 : 1)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).foregroundStyle(.tertiary)
            }
            .font(.footnote)
            .multilineTextAlignment(.leading)
            .padding(.horizontal, 14)
            .padding(.vertical, isLarge ? 6 : 0)
            .frame(minHeight: 44)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityHint("Oturumu açar")
        .opensInOpenChamber($elsewhere)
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
        if let hostId = job.hostId, onOpen(SessionPlace(hostId: hostId, sessionId: job.sessionId)) { return }
        elsewhere = job.sessionId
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
