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
    }

    func close() { _ = send(.unwatchSession) }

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

    func receive(_ done: SessionDone) {
        guard done.action == "stop", done.hostId == place.hostId, done.sessionId == place.sessionId, !done.ok else { return }
        (isStopping, problem) = (false, done.message ?? "Oturum durdurulamadı.")
    }
}

/// Each opening is its own screen.
extension SessionChat: Hashable {
    nonisolated static func == (lhs: SessionChat, rhs: SessionChat) -> Bool { lhs === rhs }
    nonisolated func hash(into hasher: inout Hasher) { hasher.combine(ObjectIdentifier(self)) }
}
