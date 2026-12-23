import Foundation

/// What the QR on the computer says.
struct PairingCode: Equatable {
    let pairingId: String
    let secret: String
    let label: String?
    let addresses: [HostAddress]

    private static let maxLength = 16_384

    private struct Body: Decodable {
        let v: Int
        let pairingId: String
        let secret: String
        let label: String?
        let expiresAt: String?
        let candidates: UsableAddresses
    }

    init?(link: String, now: Date = Date()) {
        let link = link.trimmingCharacters(in: .whitespacesAndNewlines)
        guard link.count <= Self.maxLength,
              let parts = URLComponents(string: link), parts.scheme == "openchamber", parts.host == "connect",
              let payload = parts.queryItems?.first(where: { $0.name == "p" })?.value,
              let data = Data(base64URL: payload),
              let body = try? JSONDecoder().decode(Body.self, from: data),
              body.v == 2, !body.pairingId.isEmpty, !body.secret.isEmpty, !body.candidates.addresses.isEmpty else { return nil }
        if let expiresAt = body.expiresAt {
            guard let expiry = Self.date(expiresAt), expiry > now else { return nil }
        }
        pairingId = body.pairingId
        secret = body.secret
        label = body.label
        addresses = body.candidates.addresses
    }

    private static func date(_ text: String) -> Date? {
        (try? Date(text, strategy: .iso8601.time(includingFractionalSeconds: true))) ?? (try? Date(text, strategy: .iso8601))
    }
}
