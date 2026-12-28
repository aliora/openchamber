import Foundation
import Observation

/// What the user wrote to sessions. It outlives their screens, so a message on its way is not lost when one closes.
/// A message keeps its id however often it is sent, and a machine takes an id once.
@MainActor @Observable
final class SessionOutbox {
    private(set) var mail: [SessionMail] = []
    var drafts: [SessionPlace: String]
    /// The files of each session's next message.
    private var files: [SessionPlace: Outbox] = [:]
    /// Sessions whose message waits for its files to arrive.
    private(set) var loading: Set<SessionPlace> = []
    @ObservationIgnored private let upload: Upload.Send
    @ObservationIgnored private let send: (ClientMessage) -> Bool

    init(drafts: [SessionPlace: String] = [:], upload: @escaping Upload.Send = { _ in throw URLError(.notConnectedToInternet) }, send: @escaping (ClientMessage) -> Bool) {
        (self.drafts, self.upload, self.send) = (drafts, upload, send)
    }

    func prepareFiles(for place: SessionPlace) {
        if files[place] == nil { files[place] = newFiles() }
    }

    func newFiles() -> Outbox { Outbox(send: upload) }

    func files(for place: SessionPlace) -> Outbox? { files[place] }

    /// What was written before the session was there.
    func adopt(_ text: String, _ box: Outbox, for place: SessionPlace) { (drafts[place], files[place]) = (text, box) }

    /// Sends the draft with its files, once the server has them all. False when a file could not be sent; everything stays then.
    func sendDraft(to place: SessionPlace) async -> Bool {
        guard loading.insert(place).inserted else { return true }
        defer { loading.remove(place) }
        let box = files[place]
        if let box, !box.isEmpty, await box.arrived() == nil { return false }
        let text = (drafts[place] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let taken = box?.handOver() ?? []
        guard !text.isEmpty || !taken.isEmpty else { return true }
        drafts[place] = nil
        let mail = SessionMail(id: Self.newId(), place: place, text: text, files: taken)
        self.mail.append(mail)
        _ = send(.sendToSession(mail))
        return true
    }

    func sendAgain(_ id: String) {
        setStage(.waiting, of: id)
        if let mail = mail.first(where: { $0.id == id }) { _ = send(.sendToSession(mail)) }
    }

    /// Its words and files go back to the field.
    func takeBack(_ mail: SessionMail) {
        self.mail.removeAll { $0.id == mail.id }
        drafts[mail.place] = [drafts[mail.place] ?? "", mail.text].filter { !$0.isEmpty }.joined(separator: "\n")
        guard !mail.files.isEmpty else { return }
        prepareFiles(for: mail.place)
        files[mail.place]?.takeBack(mail.files)
    }

    /// What the line dropped with may or may not have arrived.
    func lineCameBack() {
        files.values.forEach { $0.cameOnline() }
        for mail in mail where mail.stage == .waiting { _ = send(.sendToSession(mail)) }
    }

    func receive(_ done: SessionDone) {
        guard let id = done.messageId else { return }
        setStage(done.ok ? .sent : .failed(done.message ?? "Mesaj iletilemedi."), of: id)
    }

    /// The session shows these itself now. A message it has under no id of its own goes with the end of its turn.
    func shown(_ messages: [SessionMessage], in place: SessionPlace, isRunning: Bool) {
        let ids = Set(messages.map(\.id))
        remove { $0.place == place && (ids.contains($0.id) || ($0.stage == .sent && !isRunning)) }
    }

    /// The machine keeps these now and shows them among those that wait.
    func queued(_ messages: [QueuedMessage], in place: SessionPlace) {
        let ids = Set(messages.compactMap(\.messageId))
        remove { $0.place == place && ids.contains($0.id) }
    }

    func clear() {
        remove { _ in true }
        files.values.forEach { $0.clear() }
        (drafts, files) = ([:], [:])
    }

    private func remove(_ isDone: (SessionMail) -> Bool) {
        mail.filter(isDone).flatMap(\.files).forEach { $0.discard() }
        mail.removeAll(where: isDone)
    }

    private func setStage(_ stage: SessionMail.Stage, of id: String) {
        if let index = mail.firstIndex(where: { $0.id == id }) { mail[index].stage = stage }
    }

    /// The format every client gives its prompts: time first, because a session breaks a tie in time by id.
    static func newId(at date: Date = .now) -> String {
        let time = String(UInt64(date.timeIntervalSince1970 * 1000) << 12 | 1, radix: 16)
        let letters = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
        return "msg_" + String(repeating: "0", count: max(0, 12 - time.count)) + time.suffix(12) + String((0..<14).map { _ in letters.randomElement()! })
    }
}

/// What a step printed, or what it changed in one file, read a page at a time.
@MainActor @Observable
final class StepPages: Identifiable {
    let step: SessionStep
    /// Nil for the output.
    let file: Int?
    private(set) var text = ""
    private(set) var command: String?
    private(set) var problem: String?
    private(set) var isLoading = false
    private(set) var hasMore = true
    @ObservationIgnored private var next = 0
    @ObservationIgnored private let ask: (Int) -> Bool

    init(step: SessionStep, file: Int?, ask: @escaping (Int) -> Bool) {
        (self.step, self.file, self.ask) = (step, file, ask)
        load()
    }

    func load() {
        guard hasMore, !isLoading else { return }
        isLoading = ask(next)
        problem = isLoading ? nil : "Bağlantı yok."
    }

    func lineCameBack() {
        guard isLoading || problem != nil else { return }
        isLoading = false
        load()
    }

    func receive(_ answer: StepAnswer) {
        guard isLoading, answer.messageId == step.messageId, answer.stepId == step.id, answer.part == (file == nil ? "output" : "diff"),
              file == nil || answer.file == file, answer.from == next else { return }
        isLoading = false
        guard answer.ok else { return problem = answer.message ?? "Okunamadı." }
        text += answer.text ?? ""
        if let command = answer.command, !command.isEmpty { self.command = command }
        hasMore = answer.next != nil
        next = answer.next ?? next
    }
}

/// A session opened as a full screen: both sides of its talk, and what the user writes to it. None of it is Vega's chat.
@MainActor @Observable
final class SessionChat {
    /// What it waits for is decided as in the panel.
    let panel: SessionPanel
    /// Stays through a drop and an unreachable machine.
    private(set) var messages: [SessionMessage]?
    /// What the user scrolled up to, and what has left `messages` since. The phone does not keep it.
    private(set) var older: [ChatChunk] = []
    private(set) var isLoadingOlder = false
    private(set) var olderProblem: String?
    /// Grows whenever an answer changes what stands above the messages shown.
    private(set) var olderReads = 0
    /// Where the messages before all of these begin.
    private var olderFrom: String?
    private(set) var project: String?
    private(set) var hasOlder = false
    private(set) var readAt: Date?
    /// Its machine has not told yet what came since `readAt`.
    private(set) var isBehind = true
    private(set) var isStopping = false
    private(set) var problem: String?
    /// Nil until the machine has told it, and with a server that does not tell.
    private(set) var setup: SessionSetup?
    /// What the user changed and the machine has not answered yet.
    private var choices: [String: SessionChoice] = [:]
    /// Waiting messages being deleted or sent ahead, by the id of the order.
    private var queueOrders: [String: String] = [:]
    /// The step the user looks into.
    var pages: StepPages?
    private(set) var images: [SessionImage: Result<MediaItem, ImageProblem>] = [:]
    @ObservationIgnored private var askedImages: Set<SessionImage> = []
    @ObservationIgnored private let outbox: SessionOutbox
    @ObservationIgnored private let store: StoredChats
    @ObservationIgnored private let stored: StoredChat?
    /// A change came after the last save.
    @ObservationIgnored private var isUnsaved = false
    @ObservationIgnored private let send: (ClientMessage) -> Bool

    /// Shows what the phone kept of it until its machine answers.
    init(place: SessionPlace, row: SessionRow?, approval: Approval, outbox: SessionOutbox, store: StoredChats, send: @escaping (ClientMessage) -> Bool) {
        (self.outbox, self.store, self.send) = (outbox, store, send)
        stored = store.load(place)
        panel = SessionPanel(place: place, row: row, approval: approval, watches: true, send: send)
        if let stored { (messages, project, hasOlder, readAt) = (stored.messages, stored.project, stored.hasOlder, stored.readAt) }
    }

    var title: String { panel.detail?.title ?? panel.row?.title ?? stored?.title ?? "Oturum" }
    var hostLabel: String? { panel.detail?.hostLabel ?? stored?.hostLabel }

    var place: SessionPlace { panel.place }
    var isRunning: Bool { panel.status?.isActive == true }
    var isGone: Bool { panel.detail?.failed == "missing" }
    var mail: [SessionMail] { outbox.mail.filter { $0.place == place } }
    var isChoosing: Bool { !choices.isEmpty }
    var canLoadOlder: Bool { olderFrom != nil }
    var isLoadingFiles: Bool { outbox.loading.contains(place) }
    /// The files of the next message; nil until the machine has told its choices.
    var files: Outbox? { outbox.files(for: place) }
    var draft: String {
        get { outbox.drafts[place] ?? "" }
        set { outbox.drafts[place] = newValue }
    }

    @discardableResult
    func write() -> Task<Void, Never> {
        problem = nil
        return Task {
            if await !outbox.sendDraft(to: place) { problem = "Bir dosya gönderilemedi. Yeniden dene ya da kaldır." }
        }
    }

    /// Nothing leaves the phone before the owner is confirmed, so a cancelled check leaves the old permission.
    func choose(_ choice: SessionChoice) async {
        problem = nil
        if case .mode(let mode) = choice, mode.isRisky {
            switch await panel.approval.confirmsOwner("\(title): \(mode.label)") {
            case .confirmed: break
            case .refused: return problem = "Face ID onaylanmadı, izin değişmedi."
            case .unprotected: return problem = "Bu izin için iPhone'da parola ve Face ID açık olmalı."
            }
        }
        let id = UUID().uuidString
        guard send(.choose(choice, place, messageId: id)) else { return problem = "Bağlantı yok, değişmedi." }
        choices[id] = choice
    }

    func isBusy(_ message: QueuedMessage) -> Bool { message.isSending == true || queueOrders.values.contains(message.id) }

    func delete(_ message: QueuedMessage) { order(message) { .unqueue(message, place, messageId: $0) } }

    func sendNow(_ message: QueuedMessage) { order(message) { .sendQueuedNow(message, place, messageId: $0) } }

    private func order(_ message: QueuedMessage, _ order: (String) -> ClientMessage) {
        guard !isBusy(message) else { return }
        let id = UUID().uuidString
        problem = send(order(id)) ? nil : "Bağlantı yok."
        if problem == nil { queueOrders[id] = message.id }
    }

    func sendAgain(_ mail: SessionMail) { outbox.sendAgain(mail.id) }

    func takeBack(_ mail: SessionMail) { outbox.takeBack(mail) }

    func stop() {
        guard !isStopping else { return }
        problem = nil
        isStopping = send(.stopSession(place))
    }

    /// The messages before the first one shown.
    func loadOlder() {
        guard let olderFrom, !isLoadingOlder else { return }
        olderProblem = nil
        isLoadingOlder = send(.readOlder(place, from: olderFrom))
    }

    func receive(_ answer: OlderAnswer) {
        guard isLoadingOlder, answer.hostId == place.hostId, answer.sessionId == place.sessionId, answer.from == olderFrom else { return }
        isLoadingOlder = false
        guard answer.ok else { return olderProblem = answer.message ?? "Eski mesajlar okunamadı." }
        let messages = answer.messages?.items ?? []
        older.insert(contentsOf: ChatChunk.split(messages), at: 0)
        (olderFrom, hasOlder) = (answer.older, answer.older != nil)
        // A stretch of the history that shows nothing changes nothing, unless it was the last.
        if messages.isEmpty, canLoadOlder { loadOlder() } else { olderReads += 1 }
    }

    /// The end of the session as its machine tells it now. What it no longer brings stays above it when the two meet;
    /// otherwise nobody knows what is between them, and the history is read again from here.
    private func show(_ next: [SessionMessage], hasOlder: Bool, from: String?) {
        let before = older.flatMap(\.messages).count
        let shown = older.flatMap(\.messages) + (messages ?? [])
        // A server or a copy without a place cannot tell what is before the first one shown.
        let isRooted = olderFrom != nil || !self.hasOlder
        if isRooted, let first = next.first, let meets = shown.firstIndex(where: { $0.id == first.id }) {
            if meets > before { older += ChatChunk.split(Array(shown[before..<meets])) }
            if meets < before { older = ChatChunk.split(Array(shown[..<meets])) }
        } else {
            (older, olderFrom, self.hasOlder, isLoadingOlder, olderProblem) = ([], from, hasOlder, false, nil)
        }
        messages = next
    }

    func lineCameBack() {
        // Whether these arrived is seen in what the machine tells next.
        (isStopping, choices, queueOrders, isBehind, isLoadingOlder) = (false, [:], [:], true, false)
        panel.lineCameBack()
        pages?.lineCameBack()
        for image in askedImages { _ = send(.showImage(place, image)) }
    }

    func close() {
        _ = send(.unwatchSession)
        if isUnsaved { save() }
    }

    private func save() {
        guard let messages, let readAt, !isGone else { return }
        store.save(StoredChat(place: place, title: title, hostLabel: hostLabel, project: project, messages: messages, hasOlder: hasOlder || !older.isEmpty, readAt: readAt))
        isUnsaved = false
    }

    func look(into step: SessionStep, file: Int? = nil) {
        pages = StepPages(step: step, file: file) { [send, place] in send(.readStep(place, step, file: file, from: $0)) }
    }

    func load(_ image: SessionImage) {
        guard images[image] == nil, askedImages.insert(image).inserted else { return }
        _ = send(.showImage(place, image))
    }

    func receive(_ detail: SessionDetail) {
        guard detail.place == place else { return }
        panel.receive(detail)
        if let project = detail.project { self.project = project }
        if !isRunning { isStopping = false }
        if detail.failed != nil { isBehind = false }
        if isGone { store.remove(place) }
        // An answer's own message and a failure bring none; what is shown stays.
        guard let messages = detail.messages?.items else { return }
        show(messages, hasOlder: detail.hasOlder == true, from: detail.older)
        (readAt, isBehind) = (.now, false)
        save()
        outbox.shown(messages, in: place, isRunning: isRunning)
    }

    func receive(_ setup: SessionSetup) {
        guard setup.place == place else { return }
        self.setup = setup
        outbox.prepareFiles(for: place)
        outbox.queued(setup.queue.items, in: place)
    }

    func receive(_ patch: SessionPatch) {
        guard patch.place == place, let messages else { return }
        guard let next = messages.applying(patch) else { return panel.refresh() }
        (self.messages, readAt, isUnsaved) = (next, .now, true)
    }

    func receive(_ answer: StepAnswer) {
        if answer.hostId == place.hostId, answer.sessionId == place.sessionId { pages?.receive(answer) }
    }

    func receive(_ answer: ImageAnswer) {
        guard answer.hostId == place.hostId, answer.sessionId == place.sessionId else { return }
        let image = SessionImage(messageId: answer.messageId, n: answer.n)
        askedImages.remove(image)
        images[image] = answer.item.map { .success($0) } ?? .failure(ImageProblem(text: answer.message ?? "Görsel açılamadı."))
    }

    func receive(_ done: SessionDone) {
        guard done.hostId == place.hostId, done.sessionId == place.sessionId else { return }
        if let id = done.messageId, let choice = choices.removeValue(forKey: id) {
            if done.ok {
                if var next = setup {
                    choice.apply(to: &next)
                    setup = next
                }
            } else { problem = done.message ?? "Seçim değiştirilemedi." }
        } else if let id = done.messageId, let itemId = queueOrders.removeValue(forKey: id) {
            if done.ok { setup?.queue.items.removeAll { $0.id == itemId } } else { problem = done.message ?? "Sıradaki mesaj değiştirilemedi." }
        } else if done.action == "stop", !done.ok {
            (isStopping, problem) = (false, done.message ?? "Oturum durdurulamadı.")
        }
    }
}

struct ImageProblem: Error, Equatable {
    let text: String
}

/// Each opening is its own screen.
extension SessionChat: Hashable {
    nonisolated static func == (lhs: SessionChat, rhs: SessionChat) -> Bool { lhs === rhs }
    nonisolated func hash(into hasher: inout Hasher) { hasher.combine(ObjectIdentifier(self)) }
}
