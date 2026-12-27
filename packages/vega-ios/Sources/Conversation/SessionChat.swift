import Foundation
import Observation

/// What the user wrote to sessions. It outlives their screens, so a message on its way is not lost when one closes.
/// A message keeps its id however often it is sent, and a machine takes an id once.
@MainActor @Observable
final class SessionOutbox {
    private(set) var mail: [SessionMail] = []
    var drafts: [SessionPlace: String] = [:]
    @ObservationIgnored private let send: (ClientMessage) -> Bool

    init(send: @escaping (ClientMessage) -> Bool) { self.send = send }

    func write(_ text: String, to place: SessionPlace) {
        let mail = SessionMail(id: Self.newId(), place: place, text: text)
        self.mail.append(mail)
        _ = send(.sendToSession(mail))
    }

    func sendAgain(_ id: String) {
        setStage(.waiting, of: id)
        if let mail = mail.first(where: { $0.id == id }) { _ = send(.sendToSession(mail)) }
    }

    func discard(_ id: String) { mail.removeAll { $0.id == id } }

    /// What the line dropped with may or may not have arrived.
    func lineCameBack() {
        for mail in mail where mail.stage == .waiting { _ = send(.sendToSession(mail)) }
    }

    func receive(_ done: SessionDone) {
        guard let id = done.messageId else { return }
        setStage(done.ok ? .sent : .failed(done.message ?? "Mesaj iletilemedi."), of: id)
    }

    /// The session shows these itself now. A message it has under no id of its own goes with the end of its turn.
    func shown(_ messages: [SessionMessage], in place: SessionPlace, isRunning: Bool) {
        let ids = Set(messages.map(\.id))
        mail.removeAll { $0.place == place && (ids.contains($0.id) || ($0.stage == .sent && !isRunning)) }
    }

    func clear() { (mail, drafts) = ([], [:]) }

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
    private(set) var project: String?
    private(set) var hasOlder = false
    private(set) var readAt: Date?
    private(set) var isStopping = false
    private(set) var problem: String?
    var cameFromList = false
    /// The step the user looks into.
    var pages: StepPages?
    private(set) var images: [SessionImage: Result<MediaItem, ImageProblem>] = [:]
    @ObservationIgnored private var askedImages: Set<SessionImage> = []
    @ObservationIgnored private let outbox: SessionOutbox
    @ObservationIgnored private let send: (ClientMessage) -> Bool

    init(place: SessionPlace, row: SessionRow?, approval: Approval, outbox: SessionOutbox, send: @escaping (ClientMessage) -> Bool) {
        (self.outbox, self.send) = (outbox, send)
        panel = SessionPanel(place: place, row: row, approval: approval, watches: true, send: send)
    }

    var place: SessionPlace { panel.place }
    var isRunning: Bool { panel.status?.isActive == true }
    var isGone: Bool { panel.detail?.failed == "missing" }
    var mail: [SessionMail] { outbox.mail.filter { $0.place == place } }
    var draft: String {
        get { outbox.drafts[place] ?? "" }
        set { outbox.drafts[place] = newValue }
    }

    func write() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        draft = ""
        outbox.write(text, to: place)
    }

    func sendAgain(_ mail: SessionMail) { outbox.sendAgain(mail.id) }

    /// Its words go back to the field.
    func takeBack(_ mail: SessionMail) {
        outbox.discard(mail.id)
        draft = [draft, mail.text].filter { !$0.isEmpty }.joined(separator: "\n")
    }

    func stop() {
        guard !isStopping else { return }
        problem = nil
        isStopping = send(.stopSession(place))
    }

    func lineCameBack() {
        isStopping = false
        panel.lineCameBack()
        pages?.lineCameBack()
        for image in askedImages { _ = send(.showImage(place, image)) }
    }

    func close() { _ = send(.unwatchSession) }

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
        // An answer's own message and a failure bring none; what is shown stays.
        guard let messages = detail.messages?.items else { return }
        (self.messages, hasOlder, readAt) = (messages, detail.hasOlder == true, .now)
        outbox.shown(messages, in: place, isRunning: isRunning)
    }

    func receive(_ patch: SessionPatch) {
        guard patch.place == place, let messages else { return }
        guard let next = messages.applying(patch) else { return panel.refresh() }
        (self.messages, readAt) = (next, .now)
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
        guard done.action == "stop", done.hostId == place.hostId, done.sessionId == place.sessionId, !done.ok else { return }
        (isStopping, problem) = (false, done.message ?? "Oturum durdurulamadı.")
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
