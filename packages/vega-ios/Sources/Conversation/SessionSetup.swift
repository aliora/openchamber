import Foundation
import Observation

/// Something to pick, in the server's words.
struct Named: Codable, Hashable {
    let id: String
    let label: String
}

struct SessionMode: Codable, Hashable, Identifiable {
    let id: String
    let label: String
    var detail: String?
    /// It asks nobody before anything, so choosing it takes Face ID.
    let isRisky: Bool
}

struct SessionModel: Codable, Hashable {
    let providerID: String
    let id: String
}

/// What a session works with and which messages wait there, as its own machine has it.
struct SessionSetup: Decodable, Equatable {
    let hostId: String
    let sessionId: String
    var engine: String?
    var model: SessionModel?
    var effort: Named?
    var mode: SessionMode?
    var account: Named?
    var queue: Lossy<QueuedMessage>

    var place: SessionPlace { SessionPlace(hostId: hostId, sessionId: sessionId) }
}

/// A message that waits on the machine for the turn to end.
struct QueuedMessage: Codable, Equatable, Identifiable {
    let id: String
    var messageId: String?
    let text: String
    var files: [String]?
    var isSending: Bool?
}

/// What a machine offers for a session.
struct SessionOptions: Decodable, Equatable {
    struct Model: Codable, Equatable {
        let id: String
        let providerID: String
        let name: String
        var efforts: Lossy<Named>?

        var key: SessionModel { SessionModel(providerID: providerID, id: id) }
    }

    struct Engine: Codable, Equatable, Identifiable {
        let id: String
        let label: String
        var state: String?
        var defaultMode: String?
        var defaultEffort: String?
        let modes: Lossy<SessionMode>
        let models: Lossy<Model>
    }

    let hostId: String
    let ok: Bool
    var engines: Lossy<Engine>?
    var message: String?

    func engine(_ id: String?) -> Engine? { engines?.items.first { $0.id == id } }
    func model(_ key: SessionModel?) -> Model? { engines?.items.lazy.flatMap(\.models.items).first { $0.key == key } }
}

struct SessionAccounts: Decodable, Equatable {
    struct Account: Codable, Equatable, Identifiable {
        let id: String
        let label: String
        var isDefault: Bool?
        /// Nil when the machine could not tell.
        var isSignedIn: Bool?
    }

    let hostId: String
    let engine: String
    let ok: Bool
    var accounts: Lossy<Account>?
    var message: String?
}

/// One change the user makes to a session.
enum SessionChoice: Equatable {
    case model(SessionOptions.Model), effort(Named), mode(SessionMode), account(Named)

    var body: [String: Any] {
        switch self {
        case .model(let model): ["model": ["providerID": model.providerID, "id": model.id]]
        case .effort(let effort): ["effort": effort.id]
        // It is sent only after the owner was confirmed.
        case .mode(let mode): ["permissionMode": mode.id].merging(mode.isRisky ? ["method": "faceid"] : [:]) { $1 }
        case .account(let account): ["accountId": account.id]
        }
    }

    /// The machine took it; its own word comes a moment later.
    func apply(to setup: inout SessionSetup) {
        switch self {
        case .model(let model): setup.model = model.key
        case .effort(let effort): setup.effort = effort
        case .mode(let mode): setup.mode = mode
        case .account(let account): setup.account = account
        }
    }
}

/// What each machine offers, kept while the app runs so that a list opens at once and renews itself.
@MainActor @Observable
final class SessionOffers {
    private(set) var options: [String: SessionOptions] = [:]
    private(set) var accounts: [String: SessionAccounts] = [:]
    /// Why the last question brought nothing, by machine.
    private(set) var problems: [String: String] = [:]
    @ObservationIgnored private let send: (ClientMessage) -> Bool

    init(send: @escaping (ClientMessage) -> Bool) { self.send = send }

    func ask(_ hostId: String) {
        problems[hostId] = send(.sessionOptions(hostId: hostId)) ? nil : "Bağlantı yok."
    }

    func askAccounts(_ hostId: String, engine: String) {
        problems[hostId] = send(.sessionAccounts(hostId: hostId, engine: engine)) ? nil : "Bağlantı yok."
    }

    func accounts(_ hostId: String, engine: String?) -> [SessionAccounts.Account]? {
        engine.flatMap { accounts["\(hostId) \($0)"]?.accounts?.items }
    }

    func receive(_ answer: SessionOptions) {
        guard answer.ok else { return problems[answer.hostId] = answer.message ?? "Seçenekler okunamadı." }
        (options[answer.hostId], problems[answer.hostId]) = (answer, nil)
    }

    func receive(_ answer: SessionAccounts) {
        guard answer.ok else { return problems[answer.hostId] = answer.message ?? "Hesaplar okunamadı." }
        (accounts["\(answer.hostId) \(answer.engine)"], problems[answer.hostId]) = (answer, nil)
    }

    func clear() { (options, accounts, problems) = ([:], [:], [:]) }
}

/// What the user wrote to sessions and has not sent, kept over a restart of the app.
enum DraftStore {
    private struct Draft: Codable {
        let place: SessionPlace
        let text: String
    }

    private static let file = URL.applicationSupportDirectory.appending(path: "drafts.json")

    static func load() -> [SessionPlace: String] {
        guard let data = try? Data(contentsOf: file), let drafts = try? JSONDecoder().decode([Draft].self, from: data) else { return [:] }
        return Dictionary(drafts.map { ($0.place, $0.text) }) { $1 }
    }

    static func save(_ drafts: [SessionPlace: String]) {
        let kept = drafts.filter { !$0.value.isEmpty }.map { Draft(place: $0.key, text: $0.value) }
        guard !kept.isEmpty else { return forget() }
        guard let data = try? JSONEncoder().encode(kept) else { return }
        try? FileManager.default.createDirectory(at: .applicationSupportDirectory, withIntermediateDirectories: true)
        try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    static func forget() { try? FileManager.default.removeItem(at: file) }
}
