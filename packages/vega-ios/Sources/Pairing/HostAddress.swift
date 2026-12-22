import CryptoKit
import Foundation

struct HostKey: Codable, Equatable {
    let kty: String
    let crv: String
    let x: String
    let y: String

    init(_ key: P256.KeyAgreement.PublicKey) {
        let raw = key.rawRepresentation
        kty = "EC"
        crv = "P-256"
        x = raw.prefix(32).base64URL
        y = raw.suffix(32).base64URL
    }

    var publicKey: P256.KeyAgreement.PublicKey? {
        guard kty == "EC", crv == "P-256", let x = Data(base64URL: x), let y = Data(base64URL: y) else { return nil }
        return try? P256.KeyAgreement.PublicKey(rawRepresentation: x + y)
    }
}

struct RelayAddress: Codable, Equatable {
    let relayUrl: URL
    let serverId: String
    let hostEncPubJwk: HostKey
    var grant: String?
}

/// One way to reach the computer.
enum HostAddress: Codable, Equatable {
    case direct(URL)
    case relay(RelayAddress)

    private enum CodingKeys: String, CodingKey { case type, url }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        switch try container.decode(String.self, forKey: .type) {
        case "lan", "tunnel":
            let url = try container.decode(URL.self, forKey: .url)
            guard ["http", "https"].contains(url.scheme), url.host() != nil else {
                throw DecodingError.dataCorruptedError(forKey: .url, in: container, debugDescription: "not a web address")
            }
            self = .direct(url)
        case "relay":
            let relay = try RelayAddress(from: decoder)
            guard ["ws", "wss"].contains(relay.relayUrl.scheme), relay.hostEncPubJwk.publicKey != nil else {
                throw DecodingError.dataCorruptedError(forKey: .type, in: container, debugDescription: "unusable relay")
            }
            self = .relay(relay)
        default:
            throw DecodingError.dataCorruptedError(forKey: .type, in: container, debugDescription: "unknown address")
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .direct(let url):
            try container.encode("lan", forKey: .type)
            try container.encode(url, forKey: .url)
        case .relay(let relay):
            try container.encode("relay", forKey: .type)
            try relay.encode(to: encoder)
        }
    }
}

/// An address this build cannot use is skipped, so a newer server still pairs through the others.
struct UsableAddresses: Decodable {
    let addresses: [HostAddress]

    private struct Entry: Decodable {
        let address: HostAddress?
        init(from decoder: Decoder) { address = try? HostAddress(from: decoder) }
    }

    init(from decoder: Decoder) throws {
        addresses = try [Entry](from: decoder).compactMap(\.address)
    }
}
