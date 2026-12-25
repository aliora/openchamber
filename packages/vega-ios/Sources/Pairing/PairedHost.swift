import Foundation
import Security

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
    private static let query: [CFString: Any] = [
        kSecClass: kSecClassGenericPassword, kSecAttrService: "com.agft.vega", kSecAttrAccount: "host",
    ]

    static func load() -> PairedHost? {
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query.merging([kSecReturnData: true]) { $1 } as CFDictionary, &result)
        guard status == errSecSuccess, let data = result as? Data else { return nil }
        return try? JSONDecoder().decode(PairedHost.self, from: data)
    }

    static func save(_ host: PairedHost) throws {
        let value: [CFString: Any] = [
            kSecValueData: try JSONEncoder().encode(host), kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        var status = SecItemUpdate(query as CFDictionary, value as CFDictionary)
        if status == errSecItemNotFound { status = SecItemAdd(query.merging(value) { $1 } as CFDictionary, nil) }
        guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
    }

    static func forget() {
        SecItemDelete(query as CFDictionary)
    }
}
