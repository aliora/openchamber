import Foundation

/// The sentences heard on this phone, on their way to the host. A finished one is kept until the host shows it, so a
/// dropped connection loses nothing, and its id keeps it from being answered twice.
struct SpokenTurns {
    private struct Unanswered {
        let id: String
        let since: Date
    }

    /// The host keeps a turn open only while its answer was not heard; after this long it certainly was, or it failed.
    private static let continuationLimit: TimeInterval = 10

    private(set) var undelivered: [Utterance] = []
    private var current: Utterance?
    /// Something about the current sentence reached the host, so its end has to as well.
    private var isAnnounced = false
    private var latest: Unanswered?
    private var isAnswered = false

    /// The user spoke again before an answer came. The host must know at once, long before there are words.
    mutating func began(id: String, at date: Date) -> ClientMessage? {
        current = Utterance(id: id, text: "", startedAt: date, continues: continued(at: date))
        isAnnounced = current?.continues != nil
        return isAnnounced ? current.map { .utterance($0, final: false) } : nil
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

    mutating func ended(_ text: String, id: String, at date: Date = Date()) -> ClientMessage? {
        guard var utterance = current, utterance.id == id else { return nil }
        guard !text.isEmpty else {
            let message = silent(id: id)
            current = nil
            return message
        }
        utterance.text = text
        current = nil
        undelivered.append(utterance)
        latest = Unanswered(id: id, since: date)
        isAnswered = false
        return .utterance(utterance, final: true)
    }

    mutating func received(_ line: Line) {
        if line.isUser {
            guard line.final else { return }
            delivered(line.id)
        } else if line.source != "ack", line.turn == latest?.id {
            // An answer that is withdrawn was not heard.
            isAnswered = !(line.final && line.text.isEmpty)
        }
    }

    /// A sentence that went on with an earlier one carries its words, so the earlier one arrived too.
    private mutating func delivered(_ lineId: String) {
        guard let index = undelivered.firstIndex(where: { lineId == "said-\($0.id)" }) else { return }
        let earlier = undelivered.remove(at: index).continues
        if let earlier { delivered("said-\(earlier)") }
    }

    private func continued(at date: Date) -> String? {
        guard let latest, !isAnswered, date.timeIntervalSince(latest.since) < Self.continuationLimit else { return nil }
        return latest.id
    }
}
