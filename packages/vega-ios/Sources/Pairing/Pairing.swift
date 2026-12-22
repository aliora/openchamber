import UIKit

enum PairingError: LocalizedError {
    case unreadable, rejected, unreachable

    var errorDescription: String? {
        switch self {
        case .unreadable: "Bu kod okunamadı ya da süresi doldu. Bilgisayarda yeni bir kod aç."
        case .rejected: "Kod artık geçerli değil. Bilgisayarda yeni bir kod aç."
        case .unreachable: "Bilgisayara ulaşılamadı. İnternet bağlantını kontrol edip tekrar dene."
        }
    }
}

enum Pairing {
    private struct Redeem: Encodable {
        let pairingId: String
        let secret: String
        let clientLabel: String
        let clientKind = "mobile"
        let deviceName: String
        let devicePlatform = "ios"
        let deviceModel: String
        let appVersion = AppIdentity.version
        let dedupeKey = AppIdentity.deviceId
    }

    private struct Redeemed: Decodable {
        struct Server: Decodable { let label: String? }
        let server: Server?
        let clientToken: String
    }

    @MainActor
    static func redeem(_ text: String) async throws -> PairedHost {
        guard let code = PairingCode(link: text) else { throw PairingError.unreadable }
        let device = UIDevice.current
        let request = Redeem(pairingId: code.pairingId, secret: code.secret, clientLabel: "Vega (\(device.name))",
                             deviceName: device.name, deviceModel: device.model)
        let relayServerId = code.addresses.compactMap { if case .relay(let relay) = $0 { relay.serverId } else { nil } }.first
        let response: HostResponse
        do {
            let link = try await HostFinder.link(to: code.addresses, serverId: relayServerId)
            response = try await link.http(HostRequest(method: "POST", path: "/api/client-auth/pairing/redeem",
                                                       headers: ["Content-Type": "application/json"], body: JSONEncoder().encode(request)))
            await link.close()
        } catch {
            throw PairingError.unreachable
        }
        guard response.status == 200, let redeemed = try? response.decoded(Redeemed.self) else { throw PairingError.rejected }
        return PairedHost(label: redeemed.server?.label ?? code.label ?? "Bilgisayar", serverId: relayServerId,
                          addresses: code.addresses, token: redeemed.clientToken)
    }
}
