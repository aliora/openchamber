import CryptoKit
import Foundation

/// A notice whose words and target Apple and the relay carry but cannot read.
struct SealedNotice: Decodable, Equatable {
    struct Target: Decodable, Equatable {
        let kind: String
        var hostId: String?
        var sessionId: String?
        var itemId: String?
        /// The question is one that a single typed line answers.
        var canReply: Bool?
        /// The words of a job that never reached its machine.
        var draft: String?
        /// The video that waits for the owner.
        var story: String?
        var sha: String?
    }

    /// What the lock screen offers under a notice.
    enum Buttons: String {
        case permission, question
    }

    let title: String
    let body: String
    let data: Target

    var buttons: Buttons? {
        guard data.itemId != nil else { return nil }
        return switch data.kind {
        case "permission": .permission
        case "question" where data.canReply == true: .question
        default: nil
        }
    }

    /// Nil for anything that this phone's key does not open.
    init?(_ userInfo: [AnyHashable: Any], key: Data?) {
        guard let key, let sealed = userInfo["enc"] as? String, sealed.hasPrefix("v1."),
              let bytes = Data(base64Encoded: String(sealed.dropFirst(3))),
              let box = try? AES.GCM.SealedBox(combined: bytes),
              let json = try? AES.GCM.open(box, using: SymmetricKey(data: key)),
              let notice = try? JSONDecoder().decode(Self.self, from: json) else { return nil }
        self = notice
    }
}

/// The key that only this phone and the paired computer have. A new pairing gets a new one.
enum PushKeyStore {
    private static let item = KeychainItem(account: "push-key")
    private static let length = 32

    static func load() -> Data? { item.load() }
    static func forget() { item.forget() }

    static func loadOrMake() throws -> Data {
        if let known = load() { return known }
        let fresh = SymmetricKey(size: .init(bitCount: length * 8)).withUnsafeBytes { Data($0) }
        try item.save(fresh)
        return fresh
    }
}
