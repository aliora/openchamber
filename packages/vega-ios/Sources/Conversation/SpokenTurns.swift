import Foundation

/// The sentences heard on this phone, on their way to the host. A finished one is kept until the host shows it, so a
/// dropped connection loses nothing, and its id keeps it from being answered twice.
struct SpokenTurns {
    private(set) var undelivered: [Utterance] = []
    private var current: Utterance?
    /// The host was told that somebody speaks, so it has to learn how that ended.
    private var isAnnounced = false

    /// The host decides what a sentence goes on with, so it must know at once, long before there are words.
    mutating func began(id: String, at date: Date) -> ClientMessage {
        let utterance = Utterance(id: id, text: "", startedAt: date)
        current = utterance
        isAnnounced = true
        return .utterance(utterance, final: false)
    }

    mutating func heard(_ text: String, id: String) -> ClientMessage? {
        guard var utterance = current, utterance.id == id else { return nil }
        utterance.text = text
        current = utterance
        isAnnounced = true
        return .utterance(utterance, final: false)
    }

    /// Nobody spoke so far; the host may go on with what it held back.
    mutating func silent(id: String) -> ClientMessage? {
        guard var utterance = current, utterance.id == id, isAnnounced else { return nil }
        utterance.text = ""
        isAnnounced = false
        return .utterance(utterance, final: true)
    }

    mutating func ended(_ text: String, id: String) -> ClientMessage? {
        guard var utterance = current, utterance.id == id else { return nil }
        guard !text.isEmpty else {
            let message = silent(id: id)
            current = nil
            return message
        }
        utterance.text = text
        current = nil
        undelivered.append(utterance)
        return .utterance(utterance, final: true)
    }

    /// A sentence that another one went on with is withdrawn, which shows that it arrived too.
    mutating func received(_ line: Line) {
        guard line.isUser, line.final else { return }
        undelivered.removeAll { line.id == "said-\($0.id)" }
    }
}
