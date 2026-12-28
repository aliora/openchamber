import Foundation
import Observation

struct SessionMachine: Decodable, Equatable {
    let id: String
    let label: String
    /// The picture its owner chose in OpenChamber; absent from an older server.
    var logo: String?
}

/// A part of one machine's whole list, the newest sessions first.
struct SessionPage: Decodable, Equatable {
    let hostId: String
    let label: String
    let online: Bool
    var readAt: Double?
    var revision: String?
    let from: Int
    let total: Int
    let sessions: [SessionRow]
}

/// What changed in one machine's list. Without a revision the server has never read that machine.
struct SessionChange: Decodable, Equatable {
    let hostId: String
    let label: String
    let online: Bool
    var readAt: Double?
    var revision: String?
    let sessions: [SessionRow]
    let gone: [String]
}

/// What the user can do to a session from the list.
enum SessionOrder: Equatable {
    case rename(String), markUnread, mute(Bool), archive, delete

    var body: [String: Any] {
        switch self {
        case .rename(let title): ["type": "session.rename", "title": title]
        case .markUnread: ["type": "session.unread"]
        case .mute(let isMuted): ["type": "session.mute", "muted": isMuted]
        case .archive: ["type": "session.archive"]
        case .delete: ["type": "session.delete", "confirmed": true]
        }
    }

    var failure: String {
        switch self {
        case .rename: "Oturumun adı değiştirilemedi."
        case .markUnread: "Oturum okunmadı yapılamadı."
        case .mute: "Oturumun bildirimleri değiştirilemedi."
        case .archive: "Oturum arşivlenemedi."
        case .delete: "Oturum silinemedi."
        }
    }
}

/// Every session of every machine. A machine's last list stays, also on the disk, while it cannot be reached.
@MainActor @Observable
final class SessionDirectory {
    /// The whole lists, with a machine that never answered still empty.
    private(set) var machines: [SessionHost]
    /// False with a server that sends only the recent sessions.
    private(set) var hasEverySession: Bool
    /// What the user asked for; the row changes when the machine has done it.
    @ObservationIgnored private var orders: [String: (SessionPlace, SessionOrder)] = [:]
    @ObservationIgnored private var pages: [String: [SessionRow]] = [:]
    /// How many views show the list right now.
    @ObservationIgnored private var viewers = 0
    @ObservationIgnored private var isInForeground = true
    /// A new line knows nothing of what the last one was asked.
    @ObservationIgnored private var isAsked = false
    @ObservationIgnored private let send: (ClientMessage) -> Bool
    @ObservationIgnored private let tell: (String) -> Void
    @ObservationIgnored var onDelete: (SessionPlace) -> Void = { _ in }

    init(stored: [SessionHost], send: @escaping (ClientMessage) -> Bool, tell: @escaping (String) -> Void) {
        machines = stored
        hasEverySession = !stored.isEmpty
        (self.send, self.tell) = (send, tell)
    }

    // MARK: - Showing the list

    func appeared() {
        viewers += 1
        askOrEnd()
    }

    func disappeared() {
        viewers -= 1
        askOrEnd()
    }

    func enteredForeground() {
        isInForeground = true
        askOrEnd()
    }

    func enteredBackground() {
        isInForeground = false
        askOrEnd()
    }

    func lineOpened() { (isAsked, orders, pages) = (false, [:], [:]) }

    /// Comes with every state of the server.
    func serverSends(everySession: Bool) {
        if hasEverySession != everySession { hasEverySession = everySession }
        askOrEnd()
    }

    /// The server reads the machines only while someone looks.
    private func askOrEnd() {
        let isWanted = viewers > 0 && isInForeground && hasEverySession
        guard isWanted != isAsked else { return }
        let have = Dictionary(uniqueKeysWithValues: machines.compactMap { machine in machine.revision.map { (machine.id, $0) } })
        if send(isWanted ? .listSessions(have: have) : .endSessionList) { isAsked = isWanted }
    }

    // MARK: - What the server says

    func receive(_ named: [SessionMachine]) {
        let known = Dictionary(uniqueKeysWithValues: machines.map { ($0.id, $0) })
        machines = named.map { machine in
            var host = known[machine.id] ?? SessionHost(id: machine.id, label: machine.label, online: true, sessions: [])
            (host.label, host.logo) = (machine.label, machine.logo)
            return host
        }
    }

    /// The old list stays until the new one is whole.
    func receive(_ page: SessionPage) {
        guard let index = machines.firstIndex(where: { $0.id == page.hostId }) else { return }
        let rows = (page.from == 0 ? [] : pages[page.hostId] ?? []) + page.sessions
        guard rows.count >= page.total else { return pages[page.hostId] = rows }
        pages[page.hostId] = nil
        machines[index] = SessionHost(id: page.hostId, label: page.label, logo: machines[index].logo, online: page.online, sessions: rows, readAt: page.readAt, revision: page.revision)
    }

    func receive(_ change: SessionChange) {
        guard let index = machines.firstIndex(where: { $0.id == change.hostId }) else { return }
        var machine = machines[index]
        (machine.label, machine.online) = (change.label, change.online)
        if let revision = change.revision {
            (machine.revision, machine.readAt) = (revision, change.readAt)
            let changed = Dictionary(change.sessions.map { ($0.id, $0) }) { $1 }
            let known = Set(machine.sessions.map(\.id))
            machine.sessions.removeAll { change.gone.contains($0.id) }
            machine.sessions = machine.sessions.map { changed[$0.id] ?? $0 } + change.sessions.filter { !known.contains($0.id) }
        }
        machines[index] = machine
    }

    // MARK: - What the user does

    func order(_ order: SessionOrder, _ place: SessionPlace) {
        let id = UUID().uuidString
        guard send(.order(order, place, messageId: id)) else { return tell("Bağlantı yok, gönderilemedi.") }
        orders[id] = (place, order)
    }

    func receive(_ done: SessionDone) {
        guard let id = done.messageId, let (place, order) = orders.removeValue(forKey: id) else { return }
        guard done.ok else { return tell(done.message ?? order.failure) }
        apply(order, to: place)
        if order == .delete { onDelete(place) }
    }

    /// The server says so too, a moment later.
    private func apply(_ order: SessionOrder, to place: SessionPlace) {
        guard let machine = machines.firstIndex(where: { $0.id == place.hostId }) else { return }
        switch order {
        case .archive, .delete:
            machines[machine].sessions.removeAll { $0.id == place.sessionId || $0.parentID == place.sessionId }
        case .rename(let title): change(place, in: machine) { $0.title = title }
        case .markUnread: change(place, in: machine) { $0.unread = true }
        case .mute(let isMuted): change(place, in: machine) { $0.muted = isMuted }
        }
    }

    private func change(_ place: SessionPlace, in machine: Int, _ edit: (inout SessionRow) -> Void) {
        if let row = machines[machine].sessions.firstIndex(where: { $0.id == place.sessionId }) { edit(&machines[machine].sessions[row]) }
    }
}

/// The last known lists, so a machine that is off still shows what it had.
enum SessionStore {
    private static let file = URL.applicationSupportDirectory.appending(path: "sessions.json")

    static func load() -> [SessionHost] {
        guard let data = try? Data(contentsOf: file) else { return [] }
        return (try? JSONDecoder().decode([SessionHost].self, from: data)) ?? []
    }

    static func save(_ machines: [SessionHost]) {
        guard let data = try? JSONEncoder().encode(machines) else { return }
        try? FileManager.default.createDirectory(at: .applicationSupportDirectory, withIntermediateDirectories: true)
        try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    static func forget() { try? FileManager.default.removeItem(at: file) }
}
