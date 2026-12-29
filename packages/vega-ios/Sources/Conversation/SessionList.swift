import Foundation

/// The sessions of every machine as one list: what waits for the user, what runs, then the rest by day.
struct SessionList: Equatable {
    enum Group: CaseIterable { case waiting, running, today, yesterday, week, older }

    struct Line: Equatable, Identifiable {
        /// The short text under the title: what the session does or how it ended.
        struct Note: Equatable {
            let text: String
            let symbol: String
        }

        let place: SessionPlace
        let machine: SessionMachine
        let isOnline: Bool
        let row: SessionRow
        /// Sub-sessions under it that run.
        var running = 0
        /// A sub-session under it waits for the user, on a row of its own.
        var hasWaiting = false

        var id: SessionPlace { place }

        var note: Note? {
            if running > 0 { return Note(text: "\(running) alt iş sürüyor", symbol: "arrow.triangle.branch") }
            if hasWaiting { return Note(text: "Alt iş seni bekliyor", symbol: "arrow.triangle.branch") }
            switch row.status {
            case .waiting: return row.request
            case .running: return Note(text: row.step ?? "Çalışıyor", symbol: row.stepSymbol)
            case .error: return Note(text: "Yarım kaldı", symbol: "exclamationmark.circle")
            case .queued: return Note(text: "Sırada", symbol: "clock")
            case .stopped: return Note(text: "Durdu", symbol: "stop.circle")
            case .done: return nil
            }
        }
    }

    struct Part: Equatable, Identifiable {
        let group: Group
        let lines: [Line]

        var id: Group { group }
    }

    /// The groups that have a session, in their order.
    let parts: [Part]
    /// Sessions older than a week that are not among the lines.
    let hidden: Int

    var isEmpty: Bool { parts.isEmpty && hidden == 0 }

    /// `machine` leaves the others out. Of what is older than a week only the newest `older` are among the lines.
    init(_ hosts: [SessionHost], machine: String? = nil, search: String = "", older: Int = 0, now: Date = .now, calendar: Calendar = .current) {
        let search = search.trimmingCharacters(in: .whitespaces).searchable
        let days = Days(now, calendar)
        var groups: [Group: [Line]] = [:]
        for host in hosts where machine == nil || host.id == machine {
            for (group, line) in Self.lines(of: host, search, days) { groups[group, default: []].append(line) }
        }
        for group in groups.keys { groups[group]?.sort { $0.row.updatedAt > $1.row.updatedAt } }
        let old = groups[.older] ?? []
        groups[.older] = Array(old.prefix(older))
        hidden = old.count - min(older, old.count)
        parts = Group.allCases.compactMap { group in
            guard let lines = groups[group], !lines.isEmpty else { return nil }
            return Part(group: group, lines: lines)
        }
    }

    func lines(_ group: Group) -> [Line] { parts.first { $0.group == group }?.lines ?? [] }

    /// The last used sessions that do not wait.
    func recent(_ count: Int) -> [Line] {
        Array(parts.filter { $0.group != .waiting }.flatMap(\.lines).sorted { $0.row.updatedAt > $1.row.updatedAt }.prefix(count))
    }

    /// The first moments of the days, in the clock of the rows.
    private struct Days {
        let today: Double, yesterday: Double, week: Double

        init(_ now: Date, _ calendar: Calendar) {
            let today = calendar.startOfDay(for: now)
            func start(_ daysAgo: Int) -> Double { (calendar.date(byAdding: .day, value: -daysAgo, to: today) ?? today).timeIntervalSince1970 * 1000 }
            (self.today, yesterday, week) = (start(0), start(1), start(6))
        }

        func group(_ time: Double) -> Group { time >= today ? .today : time >= yesterday ? .yesterday : time >= week ? .week : .older }
    }

    /// A sub-session is a row only when it waits, or when the search finds it.
    private static func lines(of host: SessionHost, _ search: String, _ days: Days) -> [(Group, Line)] {
        let waiting = Set(host.waiting.map(\.id))
        let parents = Dictionary(host.sessions.compactMap { row in row.parentID.map { (row.id, $0) } }) { $1 }
        var running: [String: Int] = [:]
        var waitsBelow: Set<String> = []
        for row in host.sessions where row.status.isActive && row.parentID != nil {
            var (id, seen) = (row.id, Set([row.id]))
            while let parent = parents[id], seen.insert(parent).inserted {
                if row.status == .running { running[parent, default: 0] += 1 } else if waiting.contains(row.id) { waitsBelow.insert(parent) }
                id = parent
            }
        }
        let roots = Set(host.roots.map(\.id))
        let rows = host.sessions.filter { search.isEmpty ? roots.contains($0.id) || waiting.contains($0.id) : $0.searched.contains(search) }
        return rows.map { row in
            var line = Line(place: SessionPlace(hostId: host.id, sessionId: row.id), machine: host.machine, isOnline: host.online, row: row)
            guard !waiting.contains(row.id) else { return (.waiting, line) }
            line.running = running[row.id] ?? 0
            line.hasWaiting = waitsBelow.contains(row.id)
            return (row.status.isActive || line.running > 0 || line.hasWaiting ? .running : days.group(row.updatedAt), line)
        }
    }
}

extension SessionRow {
    fileprivate var searched: String { "\(title)\n\(project ?? "")\n\(model ?? "")".searchable }

    /// An older server does not say what it waits for.
    fileprivate var request: SessionList.Line.Note {
        switch asks {
        case "approval": .init(text: "Onayını bekliyor", symbol: "checkmark.shield")
        case "video": .init(text: "Videosu onayını bekliyor", symbol: "play.rectangle")
        case "answer": .init(text: "Cevabını bekliyor", symbol: "questionmark.bubble")
        default: .init(text: "Seni bekliyor", symbol: "hand.raised")
        }
    }

    fileprivate var stepSymbol: String {
        switch stepKind {
        case "command": "terminal"
        case "read": "doc.text"
        case "write": "square.and.pencil"
        case "search": "magnifyingglass"
        case "web": "globe"
        case "agent": "arrow.triangle.branch"
        default: "gearshape"
        }
    }
}

extension SessionHost {
    var machine: SessionMachine { SessionMachine(id: id, label: label, logo: logo) }

    /// A session that waits for its sub-session is not one of them, unless its own video waits too.
    var waiting: [SessionRow] {
        let rows = sessions.filter { $0.status == .waiting }
        let parents = Set(rows.compactMap(\.parentID))
        return rows.filter { !parents.contains($0.id) || $0.asks == "video" }
    }
}

extension WorkCount {
    /// A card's sub-session is also in the list of its machine, so the two are never added up.
    init(cards: [WorkCard], hosts: [SessionHost]) {
        self.init(active: max(cards.count { $0.status.isActive }, hosts.flatMap(\.roots).count { $0.status.isActive }),
                  waiting: max(cards.count { $0.status == .waiting }, hosts.flatMap(\.waiting).count))
    }
}

extension [SessionHost] {
    /// The only session that waits, or nil when there is none or a choice.
    var onlyWaiting: SessionPlace? {
        let waiting = flatMap { host in host.waiting.map { SessionPlace(hostId: host.id, sessionId: $0.id) } }
        return waiting.count == 1 ? waiting[0] : nil
    }

    /// The recent sessions come at once and with their last step. A machine whose whole list is still on its way shows those alone.
    func withSteps(of recent: [SessionHost]) -> [SessionHost] {
        let recent = Dictionary(recent.map { ($0.id, $0) }) { $1 }
        return map { machine in
            guard machine.online, let now = recent[machine.id], now.online else { return machine }
            var machine = machine
            if machine.revision == nil { machine.sessions = now.sessions }
            let rows = Dictionary(now.sessions.map { ($0.id, $0) }) { $1 }
            for (index, row) in machine.sessions.enumerated() {
                guard let now = rows[row.id] else { continue }
                (machine.sessions[index].status, machine.sessions[index].asks) = (now.status, now.asks)
                (machine.sessions[index].step, machine.sessions[index].stepKind) = (now.step, now.stepKind)
                machine.sessions[index].updatedAt = Swift.max(row.updatedAt, now.updatedAt)
            }
            return machine
        }
    }
}

extension String {
    /// "İzin", "ışık" and "IŞIK" are found by what a keyboard without Turkish letters types.
    var searchable: String {
        lowercased(with: Locale(identifier: "tr")).folding(options: .diacriticInsensitive, locale: nil).replacingOccurrences(of: "ı", with: "i")
    }
}
