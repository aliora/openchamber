import Foundation
import Observation

/// What the last session was started with, for the next one.
struct LastStart: Codable, Equatable {
    let hostId: String
    let directory: String
    let isSeparate: Bool
    let engine: String?
    let model: SessionModel
    var effort: String?
    var mode: String?
    var account: String?

    private static let key = "lastStarts"

    /// One for each machine.
    static func load() -> [String: LastStart] {
        UserDefaults.standard.data(forKey: key).flatMap { try? JSONDecoder().decode([String: LastStart].self, from: $0) } ?? [:]
    }

    static func save(_ start: LastStart?) {
        guard let start else { return }
        UserDefaults.standard.set(try? JSONEncoder().encode(load().merging([start.hostId: start]) { $1 }), forKey: key)
    }

    static func forget() { UserDefaults.standard.removeObject(forKey: key) }
}

/// A session the user puts together before it is there. What the user has not chosen is filled from the last session
/// started on that machine, then from what the machine itself starts with.
@MainActor @Observable
final class NewSession: Identifiable {
    private(set) var setup = SessionSetup(hostId: "", sessionId: NewSession.newId(), queue: Lossy([]))
    private(set) var project: SessionPlaces.Project?
    var isSeparate = false
    var text = ""
    let files: Outbox
    private(set) var isCreating = false
    private(set) var problem: String?
    @ObservationIgnored private let offers: SessionOffers
    @ObservationIgnored private let approval: Approval
    @ObservationIgnored private let last: [String: LastStart]
    @ObservationIgnored private let patience: Duration
    @ObservationIgnored private let send: (ClientMessage) -> Bool
    /// The risky permission the owner has confirmed since the sheet opened.
    @ObservationIgnored private var confirmed: String?
    /// What was asked for last while nobody knows whether the machine made it.
    @ObservationIgnored private var unanswered: NewSessionOrder?
    @ObservationIgnored private var waiting: Task<Void, Never>?

    init(offers: SessionOffers, approval: Approval, last: [String: LastStart], files: Outbox, patience: Duration = .seconds(90), send: @escaping (ClientMessage) -> Bool) {
        (self.offers, self.approval, self.last, self.files, self.patience, self.send) = (offers, approval, last, files, patience, send)
    }

    var hostId: String { setup.hostId }
    var place: SessionPlace { setup.place }
    var projects: [SessionPlaces.Project]? { offers.places[hostId]?.projects?.items }
    var canBeSeparate: Bool { project.map { offers.repositories[hostId]?[$0.path] == true } ?? false }
    var isWorthKeeping: Bool { isCreating || !files.isEmpty || !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    private var engine: SessionOptions.Engine? { offers.options[hostId]?.engine(setup.engine) }
    private var accounts: [SessionAccounts.Account]? { offers.accounts(hostId, engine: setup.engine) }
    var hasAccounts: Bool { accounts?.isEmpty == false }
    var hasEfforts: Bool { offers.options[hostId]?.model(setup.model)?.efforts?.items.isEmpty == false }
    /// Every choice is on the screen before the session is made; nothing is left for the machine to pick unseen.
    var isReady: Bool {
        guard let project, setup.model != nil, let engine, let accounts else { return false }
        // A separate copy that was meant must not turn into the project itself while the machine has not answered.
        if isSeparate, offers.repositories[hostId]?[project.path] == nil { return false }
        return (setup.mode != nil || engine.modes.items.isEmpty) && (setup.account != nil || accounts.isEmpty)
    }

    /// Why the lists of the machine are not there.
    var listProblem: String? { offers.placesProblem(hostId) ?? offers.problems[hostId] ?? offers.accountsProblem(hostId, engine: setup.engine) }

    func open(on hostId: String) {
        guard !isCreating else { return }
        (problem, confirmed) = (nil, nil)
        if hostId != self.hostId { choose(host: hostId) } else { ask() }
    }

    func choose(host hostId: String) {
        guard !isCreating, hostId != self.hostId else { return }
        (setup, project, isSeparate, problem, confirmed) = (SessionSetup(hostId: hostId, sessionId: setup.sessionId, queue: Lossy([])), nil, last[hostId]?.isSeparate == true, nil, nil)
        fill()
        ask()
    }

    func choose(project: SessionPlaces.Project) {
        (self.project, isSeparate) = (project, false)
        offers.ask(hostId, directory: project.path)
    }

    /// Nothing is chosen before the owner is confirmed, so a cancelled check leaves the old permission.
    func choose(_ choice: SessionChoice) async {
        guard !isCreating else { return }
        problem = nil
        if case .mode(let mode) = choice, mode.isRisky, await !confirms(mode, "izin değişmedi") { return }
        let engine = setup.engine
        choice.apply(to: &setup)
        guard case .model(let model) = choice else { return }
        setup.engine = Self.engine(of: model.key, in: offers.options[hostId])
        if setup.engine != engine { (setup.effort, setup.mode, setup.account) = (nil, nil, nil) }
        if model.efforts?.items.contains(where: { $0.id == setup.effort?.id }) != true { setup.effort = nil }
        fill()
        askAccounts()
    }

    func ask() {
        offers.askPlaces(hostId)
        offers.ask(hostId, directory: project?.path)
        askAccounts()
    }

    /// Completes what is still open with what is known by now. A choice the user made stays.
    func fill() {
        let last = last[hostId]
        if project == nil, let projects {
            project = projects.first { $0.path == last?.directory } ?? (projects.count == 1 ? projects.first : nil)
            if let project { offers.ask(hostId, directory: project.path) }
        }
        guard let options = offers.options[hostId] else { return }
        if setup.model == nil {
            let usable = [last?.model, offers.places[hostId]?.model].compactMap { $0 }.first { key in
                options.engine(Self.engine(of: key, in: options))?.isUsable == true
            }
            // The machine's own model comes with its places.
            guard let usable else { return }
            (setup.model, setup.engine) = (usable, Self.engine(of: usable, in: options))
            askAccounts()
        }
        guard let engine else { return }
        // What was chosen for another engine says nothing about this one.
        let same = last?.engine == engine.id ? last : nil
        let efforts = options.model(setup.model)?.efforts?.items ?? []
        if setup.effort == nil { setup.effort = efforts.first { $0.id == same?.effort } ?? efforts.first { $0.id == engine.defaultEffort } }
        if setup.mode == nil { setup.mode = engine.modes.items.first { $0.id == same?.mode } ?? engine.modes.items.first { $0.id == engine.defaultMode } }
        if setup.account == nil, let accounts {
            // An account that is gone is not replaced by another one unseen.
            let account = same?.account.map { id in accounts.first { $0.id == id } } ?? accounts.first { $0.isDefault == true }
            setup.account = account.map { Named(id: $0.id, label: $0.label) }
        }
    }

    func create() async {
        guard !isCreating, isReady, let project, let model = setup.model else { return }
        (isCreating, problem) = (true, nil)
        // A permission that came from the last session or from the machine has not been confirmed yet.
        if let mode = setup.mode, mode.isRisky, confirmed != mode.id, await !confirms(mode, "oturum açılmadı") { return isCreating = false }
        var order = NewSessionOrder(place: place, directory: project.path, isSeparate: isSeparate && canBeSeparate, model: model,
                                    effort: setup.effort?.id, mode: setup.mode, accountId: setup.account?.id)
        // The one asked for before may be there already, and it would answer for a different one.
        if let unanswered, unanswered != order {
            setup = renamed(setup)
            order.place = place
        }
        guard send(.createSession(order)) else { return (isCreating, problem) = (false, "Bağlantı yok, oturum açılmadı.") }
        unanswered = order
        waiting = Task { [patience] in
            try? await Task.sleep(for: patience)
            if !Task.isCancelled { (isCreating, problem) = (false, "Makineden cevap gelmedi. Yeniden denersen ikinci bir oturum açılmaz.") }
        }
    }

    /// What the line dropped with may or may not have arrived; the same name brings the same session.
    func lineCameBack() {
        files.cameOnline()
        if isCreating, let unanswered { _ = send(.createSession(unanswered)) } else if !isCreating { ask() }
    }

    /// True when the session is there.
    func receive(_ done: SessionDone) -> Bool {
        guard done.action == "create", let unanswered, done.hostId == unanswered.place.hostId, done.sessionId == unanswered.place.sessionId else { return false }
        waiting?.cancel()
        (isCreating, self.unanswered) = (false, nil)
        guard !done.ok else { return true }
        problem = done.message ?? "Oturum açılamadı."
        return false
    }

    var remembered: LastStart? {
        guard let project, let model = setup.model else { return nil }
        return LastStart(hostId: hostId, directory: project.path, isSeparate: isSeparate, engine: setup.engine, model: model,
                         effort: setup.effort?.id, mode: setup.mode?.id, account: setup.account?.id)
    }

    private func askAccounts() {
        if let engine = setup.engine { offers.askAccounts(hostId, engine: engine) }
    }

    private func confirms(_ mode: SessionMode, _ outcome: String) async -> Bool {
        confirmed = nil
        switch await approval.confirmsOwner("Yeni oturum: \(mode.label)") {
        case .confirmed: confirmed = mode.id
        case .refused: problem = "Face ID onaylanmadı, \(outcome)."
        case .unprotected: problem = "Bu izin için iPhone'da parola ve Face ID açık olmalı."
        }
        return confirmed == mode.id
    }

    private func renamed(_ old: SessionSetup) -> SessionSetup {
        SessionSetup(hostId: old.hostId, sessionId: Self.newId(), engine: old.engine, model: old.model, effort: old.effort, mode: old.mode, account: old.account, queue: old.queue)
    }

    private static func engine(of model: SessionModel, in options: SessionOptions?) -> String? {
        options?.engines?.items.first { $0.models.items.contains { $0.key == model } }?.id
    }

    private static func newId() -> String { UUID().uuidString.lowercased() }
}
