import Foundation

struct PairedHost: Codable, Equatable {
    var label: String
    var serverId: String?
    var addresses: [HostAddress]
    let token: String

    var authorization: [String: String] { ["Authorization": "Bearer \(token)"] }
}

/// The host and its token live in the Keychain, readable once the phone was unlocked after a restart: a call goes on
/// behind the lock screen.
enum PairedHostStore {
    private static let item = KeychainItem(account: "host")

    static func load() -> PairedHost? { item.load().flatMap { try? JSONDecoder().decode(PairedHost.self, from: $0) } }
    static func save(_ host: PairedHost) throws { try item.save(JSONEncoder().encode(host)) }
    static func forget() { item.forget() }
}
