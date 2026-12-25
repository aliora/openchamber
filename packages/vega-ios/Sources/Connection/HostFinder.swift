import Foundation

/// Picks the way to the host: the home network when the right computer answers there, the relay otherwise.
enum HostFinder {
    private static let probeLimit = Duration.milliseconds(1500)

    private struct Health: Decodable {
        let status: String
        let serverId: String?
    }

    static func link(to addresses: [HostAddress], serverId: String?) async throws -> HostLink {
        if let direct = await firstReachable(addresses, serverId: serverId) { return direct }
        var lastError: Error = URLError(.cannotConnectToHost)
        for case .relay(let relay) in addresses {
            do { return try await RelayLink.connect(to: relay) } catch { lastError = error }
        }
        throw lastError
    }

    /// Another device may hold the address now, so the token is sent only after the host named itself.
    private static func firstReachable(_ addresses: [HostAddress], serverId: String?) async -> DirectLink? {
        await withTaskGroup(of: DirectLink?.self) { group in
            for case .direct(let url) in addresses {
                group.addTask {
                    let link = DirectLink(base: url)
                    let health = try? await withTimeout(probeLimit) { try await link.http(HostRequest(path: "/health")).decoded(Health.self) }
                    guard let health, health.status == "ok", serverId == nil || health.serverId == serverId else {
                        await link.close()
                        return nil
                    }
                    return link
                }
            }
            for await link in group {
                if let link {
                    group.cancelAll()
                    return link
                }
            }
            return nil
        }
    }
}
