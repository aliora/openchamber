import Foundation

enum WorkStatus: String, Decodable {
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

struct SessionRow: Decodable, Equatable, Identifiable {
    let id: String
    let title: String
    let status: WorkStatus
    var parentID: String?
    var step: String?
    let updatedAt: Double
}

/// One machine and its recent sessions; an unreachable one has none.
struct SessionHost: Decodable, Equatable, Identifiable {
    struct Place: Equatable, Identifiable {
        let row: SessionRow
        let depth: Int
        var id: String { row.id }
    }

    let id: String
    let label: String
    let online: Bool
    let sessions: [SessionRow]

    var roots: [SessionRow] {
        let ids = Set(sessions.map(\.id))
        return sessions.filter { $0.parentID.map { !ids.contains($0) } ?? true }
    }

    /// Every session with its sub-sessions right under it.
    var tree: [Place] {
        let children = Dictionary(grouping: sessions) { $0.parentID ?? "" }
        func places(_ row: SessionRow, _ depth: Int) -> [Place] {
            [Place(row: row, depth: depth)] + (children[row.id] ?? []).flatMap { places($0, depth + 1) }
        }
        return roots.flatMap { places($0, 0) }
    }
}

/// Where a session runs, which is all it takes to open it.
struct SessionPlace: Codable, Hashable {
    let hostId: String
    let sessionId: String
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
    /// Why there is nothing to show; `missing` when the session is gone.
    var failed: String?
    var message: String?
    /// What became of the answer this phone sent.
    var answer: Answer?

    var place: SessionPlace { SessionPlace(hostId: hostId, sessionId: sessionId) }
}

extension [SessionHost] {
    /// The only session that waits, or nil when there is none or a choice. A session that waits for its sub-session is not one.
    var onlyWaiting: SessionPlace? {
        let waiting = flatMap { host in
            let rows = host.sessions.filter { $0.status == .waiting }
            let parents = Set(rows.compactMap(\.parentID))
            return rows.filter { !parents.contains($0.id) }.map { SessionPlace(hostId: host.id, sessionId: $0.id) }
        }
        return waiting.count == 1 ? waiting[0] : nil
    }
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
