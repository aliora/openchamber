import UIKit

/// One answer given on a notice, from the open request to what became of it.
struct NoticeReply {
    enum Answer: Equatable {
        case deny
        case words(String)
    }

    enum Step {
        case wait
        case send(ClientMessage)
        /// Nil when it arrived, otherwise what the owner should know.
        case done(String?)
    }

    static let uncertain = "Cevabının ulaşıp ulaşmadığı belli değil. Oturuma bak."

    let place: SessionPlace
    let itemId: String
    let answer: Answer
    private(set) var isSent = false
    private var isUncertain = false

    init(place: SessionPlace, itemId: String, answer: Answer) {
        (self.place, self.itemId, self.answer) = (place, itemId, answer)
    }

    /// An answer sent before the line dropped may never have arrived.
    mutating func lineCameBack() {
        isUncertain = isUncertain || isSent
        isSent = false
    }

    mutating func next(_ detail: SessionDetail) -> Step {
        guard detail.place == place else { return .wait }
        if let given = detail.answer, given.itemId == itemId {
            return switch given.result {
            case .sent: .done(nil)
            case .gone: .done(isUncertain ? Self.uncertain : SessionPanel.gone)
            case .failed: .done(given.message ?? "İstek hâlâ bekliyor. Oturumda tekrar dene.")
            }
        }
        guard !isSent else { return .wait }
        guard detail.failed == nil else { return .done("Oturumun makinesine ulaşılamadı.") }
        guard let item = detail.pending, item.id == itemId else { return .done(isUncertain ? Self.uncertain : SessionPanel.gone) }
        guard let message = message(for: item) else { return .done("Bu soru böyle cevaplanamıyor. Oturumda cevapla.") }
        isSent = true
        return .send(.replyInSession(place, message))
    }

    private func message(for item: PendingItem) -> ClientMessage? {
        switch answer {
        case .deny:
            return item.isPermission ? .deny(item) : nil
        case .words(let words):
            guard !item.isPermission, item.asked.count == 1 else { return nil }
            var answers = QuestionAnswers()
            answers.write(words.trimmingCharacters(in: .whitespacesAndNewlines), for: item.asked[0])
            return answers.isComplete(for: item.asked) ? .answer(item, answers) : nil
        }
    }
}

/// Carries an answer from the lock screen over a short line of its own, because the app's is closed then.
@MainActor
enum NoticeCourier {
    /// iOS gives an app that a button woke about half a minute.
    private static let limit = Duration.seconds(22)

    /// Nil when it arrived.
    static func deliver(_ answer: NoticeReply.Answer, to target: SealedNotice.Target) async -> String? {
        guard let hostId = target.hostId, let sessionId = target.sessionId, let itemId = target.itemId, let host = PairedHostStore.load() else {
            return "Cevap için oturumu aç."
        }
        let time = UIApplication.shared.beginBackgroundTask()
        defer { UIApplication.shared.endBackgroundTask(time) }
        let connection = Connection(host: host, capabilities: ["questions"])
        defer { connection.stop() }
        var reply = NoticeReply(place: SessionPlace(hostId: hostId, sessionId: sessionId), itemId: itemId, answer: answer)
        let (outcomes, outcome) = AsyncStream.makeStream(of: String?.self)
        connection.onOpen = {
            reply.lineCameBack()
            connection.send(.openSession(reply.place))
        }
        connection.onFrame = { frame in
            guard case .text(let json) = frame, case .session(let detail)? = ServerMessage(json) else { return }
            switch reply.next(detail) {
            case .wait: break
            case .send(let message): connection.send(message)
            case .done(let problem): outcome.yield(problem)
            }
        }
        connection.start()
        let clock = Task {
            try await Task.sleep(for: limit)
            outcome.yield(reply.isSent ? NoticeReply.uncertain : "Bilgisayara ulaşılamadı.")
        }
        defer { clock.cancel() }
        for await problem in outcomes { return problem }
        return NoticeReply.uncertain
    }
}
