import Foundation

enum WorkStatus: String, Codable {
    case queued, running, waiting, done, error, stopped

    /// A status from a newer server shows as stopped instead of costing the whole list.
    init(from decoder: Decoder) throws {
        self = WorkStatus(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .stopped
    }

    var isActive: Bool { self == .running || self == .waiting }
}

struct WorkStep: Decodable, Equatable, Identifiable {
    let id: String
    let text: String
    let status: WorkStatus
    /// Present on a sub-session, whose own steps these are.
    var steps: [WorkStep]?
    /// Where the sub-session is; an older server does not say.
    var hostId: String?
    var sessionId: String?

    var place: SessionPlace? { SessionPlace(hostId: hostId, sessionId: sessionId) }
    fileprivate var count: Int { 1 + (steps ?? []).reduce(0) { $0 + $1.count } }
}

/// Work Vega handed over: what was asked and what is being done about it.
struct WorkCard: Decodable, Equatable, Identifiable {
    let id: String
    let title: String
    let status: WorkStatus
    /// The server's clock in ms.
    let startedAt: Double
    var endedAt: Double?
    let steps: [WorkStep]
    /// How many of the first steps the server no longer keeps.
    var dropped: Int?
    /// Present when the card is one sub-session.
    var hostId: String?
    var sessionId: String?

    var place: SessionPlace? { SessionPlace(hostId: hostId, sessionId: sessionId) }
    var started: Date { Date(timeIntervalSince1970: startedAt / 1000) }
    var stepCount: Int { steps.reduce(dropped ?? 0) { $0 + $1.count } }

    /// The innermost step that waits for the user, or else the one going on.
    var currentStep: WorkStep? {
        Self.innermost(.waiting, in: steps) ?? Self.innermost(.running, in: steps)
    }

    var duration: String? {
        endedAt.map { Duration.seconds(max(0, (($0 - startedAt) / 1000).rounded(.down))) }.map {
            $0.formatted(.time(pattern: $0 < .seconds(3600) ? .minuteSecond : .hourMinuteSecond))
        }
    }

    private static func innermost(_ status: WorkStatus, in steps: [WorkStep]) -> WorkStep? {
        for step in steps.reversed() {
            if let inner = innermost(status, in: step.steps ?? []) { return inner }
            if step.status == status { return step }
        }
        return nil
    }
}

struct SessionRow: Codable, Equatable, Identifiable {
    let id: String
    var title: String
    var status: WorkStatus
    var parentID: String?
    /// What it waits for, `approval` or `answer`.
    var asks: String?
    var step: String?
    /// `read`, `write`, `command`, `search`, `web`, `agent` or `other`.
    var stepKind: String?
    var updatedAt: Double
    /// From here on only in the list of every session.
    var project: String?
    var model: String?
    var muted: Bool?
    var unread: Bool?
}

/// One machine and its sessions: the recent ones, none while it is unreachable, or in `SessionDirectory` all of them.
struct SessionHost: Codable, Equatable, Identifiable {
    let id: String
    var label: String
    /// The picture its owner chose in OpenChamber: `icon:<name>`, `letter`, `dot:<color>` or `default`.
    var logo: String?
    var online: Bool
    var sessions: [SessionRow]
    /// When the machine itself last gave the list, in ms of the server's clock.
    var readAt: Double?
    /// The server's name for exactly this list.
    var revision: String?

    var roots: [SessionRow] {
        let ids = Set(sessions.map(\.id))
        return sessions.filter { $0.parentID.map { !ids.contains($0) } ?? true }
    }
}

/// Where a session runs, which is all it takes to open it.
struct SessionPlace: Codable, Hashable {
    let hostId: String
    let sessionId: String
}

extension SessionPlace {
    init?(hostId: String?, sessionId: String?) {
        guard let hostId, let sessionId else { return nil }
        self.init(hostId: hostId, sessionId: sessionId)
    }
}

/// One session as its own machine tells it.
struct SessionDetail: Decodable, Equatable {
    struct Answer: Decodable, Equatable {
        enum Result: String, Decodable { case sent, gone, failed }

        let itemId: String
        let result: Result
        var message: String?
    }

    let hostId: String
    let sessionId: String
    var hostLabel: String?
    var title: String?
    var status: WorkStatus?
    var pending: PendingItem?
    var lines: [String]?
    /// Only on a watched session, together with `messages` and `hasOlder`.
    var project: String?
    var messages: Lossy<SessionMessage>?
    var hasOlder: Bool?
    /// Where the messages before these begin, only to be handed back; an older server does not tell.
    var older: String?
    /// Why there is nothing to show; `missing` when the session is gone.
    var failed: String?
    var message: String?
    /// What became of the answer this phone sent.
    var answer: Answer?

    var place: SessionPlace { SessionPlace(hostId: hostId, sessionId: sessionId) }
}

struct WorkCount: Equatable {
    let active: Int
    let waiting: Int

    var label: String? {
        if waiting > 0 { return "\(waiting) iş seni bekliyor" }
        return active > 0 ? "\(active) iş çalışıyor" : nil
    }

    var napLabel: String? { waiting > 0 ? label : active > 0 ? "\(active) iş sürüyor" : nil }
}

extension WorkCount {
    /// A card's sub-session is also in the list of its machine, so the two are never added up.
    init(cards: [WorkCard], hosts: [SessionHost]) {
        let roots = hosts.flatMap(\.roots)
        func count(_ matches: (WorkStatus) -> Bool) -> Int {
            max(cards.count { matches($0.status) }, roots.count { matches($0.status) })
        }
        self.init(active: count(\.isActive), waiting: count { $0 == .waiting })
    }
}

/// One message of a session: a prompt, or everything the session said until the next one.
struct SessionMessage: Codable, Equatable, Identifiable {
    /// `text`, `steps`, `image`, `failure` or `stopped`; one from a newer server is not shown.
    struct Part: Codable, Equatable {
        let type: String
        var text: String?
        var count: Int?
        var seconds: Double?
        /// Absent from a server that only counts them.
        var steps: Lossy<SessionStep>?
        /// Where the picture of an `image` is.
        var name: String?
        var messageId: String?
        var n: Int?

        /// "12 adım · 0:48"
        var summary: String {
            let time = seconds.flatMap { $0 < 1 ? nil : Duration.seconds($0).formatted(.time(pattern: $0 < 3600 ? .minuteSecond : .hourMinuteSecond)) }
            return ["\(count ?? 1) adım", time].compactMap { $0 }.joined(separator: " · ")
        }
    }

    /// One of the files of a prompt that can be shown; `n` is its place among them.
    struct Image: Codable, Equatable {
        let n: Int
        let name: String
    }

    let id: String
    let role: String
    var text: String?
    var files: [String]?
    var images: Lossy<Image>?
    var parts: Lossy<Part>?

    var isUser: Bool { role == "user" }
}

/// One thing a session did on its way to an answer.
struct SessionStep: Codable, Equatable, Identifiable {
    /// What it changed in one file: the first lines, each with its `+`, `-` or space; an empty one parts two places.
    struct Diff: Codable, Equatable {
        let file: String
        let additions: Int
        let deletions: Int
        let lines: [String]
        /// How many lines there are in all.
        let count: Int
    }

    let id: String
    let messageId: String
    let text: String
    let status: WorkStatus
    var seconds: Double?
    var hasOutput: Bool?
    var diffs: Lossy<Diff>?
    /// The session it started, on the same machine.
    var child: String?
    /// What it does right now.
    var note: String?
}

/// What was added to the last answer of the watched session since the phone last heard of it.
struct SessionPatch: Decodable, Equatable {
    struct Steps: Decodable, Equatable {
        let count: Int
        var seconds: Double?
        let keep: Int
        let steps: Lossy<SessionStep>
    }

    let hostId: String
    let sessionId: String
    let messageId: String
    /// How many of the message's first parts stay.
    let keep: Int
    /// Goes on with the text of the last one that stays.
    var append: String?
    /// The rows of the last one that stays, after its own first `keep`.
    var steps: Steps?
    var parts: Lossy<SessionMessage.Part>?

    var place: SessionPlace { SessionPlace(hostId: hostId, sessionId: sessionId) }
}

extension [SessionMessage] {
    /// Nil when something before it was missed, and the session has to be read again.
    func applying(_ patch: SessionPatch) -> [SessionMessage]? {
        let isNew = last?.id != patch.messageId
        let shown = isNew ? [] : last?.parts?.items ?? []
        guard patch.keep >= 0, patch.keep <= shown.count else { return nil }
        var parts = Array<SessionMessage.Part>(shown.prefix(patch.keep))
        if let text = patch.append {
            guard let old = parts.last?.text else { return nil }
            parts[parts.count - 1].text = old + text
        }
        if let change = patch.steps {
            guard let old = parts.last?.steps?.items, change.keep >= 0, change.keep <= old.count else { return nil }
            parts[parts.count - 1].count = change.count
            parts[parts.count - 1].seconds = change.seconds
            parts[parts.count - 1].steps = Lossy(old.prefix(change.keep) + change.steps.items)
        }
        parts += patch.parts?.items ?? []
        let message = SessionMessage(id: patch.messageId, role: "assistant", parts: Lossy(parts))
        return (isNew ? self : dropLast()) + [message]
    }
}

/// The messages before the ones the phone has. It may bring none and still tell where to go on.
struct OlderAnswer: Decodable, Equatable {
    let hostId: String
    let sessionId: String
    let from: String
    let ok: Bool
    var messages: Lossy<SessionMessage>?
    /// Nil at the start of the session.
    var older: String?
    var message: String?
}

/// Neighbouring messages that are drawn, and left out, as one. It never changes, so neither does its height.
struct ChatChunk: Equatable, Identifiable {
    static let size = 10

    let messages: [SessionMessage]

    var id: String { "\(messages.first?.id ?? "")-\(messages.count)" }

    /// Full ones at the end, next to what is already shown.
    static func split(_ messages: [SessionMessage]) -> [ChatChunk] {
        stride(from: messages.count, to: 0, by: -size).map { ChatChunk(messages: Array(messages[max(0, $0 - size)..<$0])) }.reversed()
    }
}

/// One page of what a step printed or changed.
struct StepAnswer: Decodable, Equatable {
    let hostId: String
    let sessionId: String
    let messageId: String
    let stepId: String
    let part: String
    var file: Int?
    var from: Int?
    let ok: Bool
    var text: String?
    /// Where the next page begins; nil on the last one.
    var next: Int?
    var command: String?
    var path: String?
    var message: String?
}

/// Where a picture of a session is; its bytes come on request.
struct SessionImage: Hashable {
    let messageId: String
    let n: Int
}

/// A picture of a session, now a file of Vega's own.
struct ImageAnswer: Decodable, Equatable {
    let hostId: String
    let sessionId: String
    let messageId: String
    let n: Int
    let ok: Bool
    var item: MediaItem?
    var message: String?
}

/// A message written to a session, kept until its machine has it.
struct SessionMail: Equatable, Identifiable {
    enum Stage: Equatable {
        case waiting
        /// The machine has it; the session's own copy is on its way.
        case sent
        case failed(String)
    }

    let id: String
    let place: SessionPlace
    let text: String
    /// They stay on the phone until the session shows the message, so it can be taken back.
    var files: [Attachment] = []
    var stage = Stage.waiting
}

/// What became of a message or a stop.
struct SessionDone: Decodable, Equatable {
    let hostId: String
    let sessionId: String
    let action: String
    var messageId: String?
    let ok: Bool
    var message: String?
}
