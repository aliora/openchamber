import Foundation

/// The list as it is drawn: what waits for the user, then each machine with its sessions.
struct SessionList: Equatable {
    struct Line: Equatable, Identifiable {
        let place: SessionPlace
        let machine: String
        let row: SessionRow
        let depth: Int
        /// Finished sub-sessions under it, which stay closed until asked for.
        var finished = 0

        var id: SessionPlace { place }
    }

    struct Machine: Equatable, Identifiable {
        let host: SessionHost
        let lines: [Line]
        /// Sessions without the sub-sessions, as OpenChamber's own list counts them.
        let count: Int

        var id: String { host.id }
    }

    let waiting: [Line]
    let machines: [Machine]

    /// `opened` are the sessions whose finished sub-sessions are shown. A search leaves out the machines without a match.
    init(_ hosts: [SessionHost], opened: Set<SessionPlace> = [], search: String = "") {
        let search = search.trimmingCharacters(in: .whitespaces).searchable
        let hosts = search.isEmpty ? hosts : hosts.map { $0.matching(search) }
        let rows = hosts.map { search.isEmpty ? Self.tree($0, opened) : Self.flat($0) }
        waiting = rows.flatMap(\.waiting)
        machines = zip(hosts, rows).map { Machine(host: $0, lines: $1.rest, count: $0.roots.count) }
            .filter { search.isEmpty || !$0.host.sessions.isEmpty }
    }

    var isEmpty: Bool { waiting.isEmpty && machines.isEmpty }

    private typealias Rows = (waiting: [Line], rest: [Line])

    private static func flat(_ host: SessionHost) -> Rows {
        let waiting = host.waiting
        let ids = Set(waiting.map(\.id))
        let rest = host.sessions.filter { !ids.contains($0.id) }.sorted(by: SessionRow.comesFirst)
        return (waiting.map { line(host, $0, 0) }, rest.map { line(host, $0, 0) })
    }

    /// Every session with its sub-sessions right under it. What waits stands above the machines, with its own.
    private static func tree(_ host: SessionHost, _ opened: Set<SessionPlace>) -> Rows {
        let waiting = host.waiting
        let ids = Set(waiting.map(\.id))
        let children = Dictionary(grouping: host.sessions) { $0.parentID ?? "" }
        func lines(_ row: SessionRow, _ depth: Int) -> [Line] {
            var line = line(host, row, depth)
            let below = (children[row.id] ?? []).filter { !ids.contains($0.id) }.sorted(by: SessionRow.comesFirst)
            line.finished = below.count { !$0.status.isActive }
            let shown = opened.contains(line.place) ? below : below.filter(\.status.isActive)
            return [line] + shown.flatMap { lines($0, depth + 1) }
        }
        let rest = host.roots.filter { !ids.contains($0.id) }.sorted(by: SessionRow.comesFirst)
        return (waiting.flatMap { lines($0, 0) }, rest.flatMap { lines($0, 0) })
    }

    private static func line(_ host: SessionHost, _ row: SessionRow, _ depth: Int) -> Line {
        Line(place: SessionPlace(hostId: host.id, sessionId: row.id), machine: host.label, row: row, depth: depth)
    }
}

extension SessionRow {
    /// What runs, then the newest.
    fileprivate static func comesFirst(_ left: SessionRow, _ right: SessionRow) -> Bool {
        left.status.isActive == right.status.isActive ? left.updatedAt > right.updatedAt : left.status.isActive
    }
}

extension SessionHost {
    /// A session that waits for its sub-session is not one of them.
    var waiting: [SessionRow] {
        let rows = sessions.filter { $0.status == .waiting }
        let parents = Set(rows.compactMap(\.parentID))
        return rows.filter { !parents.contains($0.id) }.sorted(by: SessionRow.comesFirst)
    }

    fileprivate func matching(_ search: String) -> SessionHost {
        var host = self
        host.sessions = sessions.filter { "\($0.title)\n\($0.project ?? "")".searchable.contains(search) }
        return host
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
                (machine.sessions[index].status, machine.sessions[index].step) = (now.status, now.step)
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
