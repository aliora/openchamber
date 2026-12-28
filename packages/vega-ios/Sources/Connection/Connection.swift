import Foundation
import Network
import Observation

/// Keeps one live line to Vega on the host and opens a new one whenever it breaks.
@MainActor @Observable
final class Connection {
    enum Status: Equatable {
        case offline, connecting, online
        /// The host no longer knows this phone; it has to be paired again.
        case rejected
    }

    private struct UrlToken: Decodable { let token: String }
    private struct Addresses: Decodable {
        let label: String?
        let serverId: String?
        let candidates: UsableAddresses
    }

    private struct Rejected: Error {}

    private static let connectLimit = Duration.seconds(40)
    private static let pingInterval = Duration.seconds(10)
    private static let pongLimit = Duration.seconds(5)
    private static let firstRetry = 0.5
    private static let lastRetry = 8.0
    /// The relay refuses these for good: not allowed, connected twice, over the limit. Only the user can help.
    private static let hopelessCloseCodes = [4010, 4002, 4029]

    private(set) var status = Status.offline
    private(set) var host: PairedHost
    @ObservationIgnored var onOpen: () -> Void = {}
    /// The line is gone although the app wanted to keep it.
    @ObservationIgnored var onDrop: () -> Void = {}
    @ObservationIgnored var onFrame: (SocketFrame) -> Void = { _ in }

    @ObservationIgnored private var socket: HostSocket?
    @ObservationIgnored private var link: HostLink?
    @ObservationIgnored private var loop: Task<Void, Never>?
    @ObservationIgnored private var outgoing: Task<Void, Never>?
    @ObservationIgnored private var monitor: NWPathMonitor?
    @ObservationIgnored private var network: [String]?

    /// What this side of the app can do with the host's messages.
    @ObservationIgnored private let capabilities: [String]

    init(host: PairedHost, capabilities: [String] = ClientMessage.capabilities) {
        self.host = host
        self.capabilities = capabilities
    }

    func start() {
        guard loop == nil, status != .rejected else { return }
        watchNetwork()
        loop = Task { await run() }
    }

    func stop() {
        loop?.cancel()
        loop = nil
        monitor?.cancel()
        (monitor, network) = (nil, nil)
        socket?.close()
        (socket, link) = (nil, nil)
        if status != .rejected { status = .offline }
    }

    /// Drops the current line and dials at once instead of waiting for it to time out.
    func reconnect() {
        guard loop != nil else { return }
        if status == .online { onDrop() }
        stop()
        start()
    }

    /// False when there is no line; the message is lost then.
    @discardableResult
    func send(_ message: ClientMessage) -> Bool { send(.text(message.json)) }

    /// Sound and messages arrive in the order they were sent.
    @discardableResult
    func send(_ frame: SocketFrame) -> Bool {
        guard status == .online, let socket else { return false }
        let before = outgoing
        outgoing = Task {
            await before?.value
            try? await socket.send(frame)
        }
        return true
    }

    /// A request over the line that is open now, as this phone.
    func http(_ request: HostRequest) async throws -> HostResponse {
        guard status == .online, let link else { throw URLError(.notConnectedToInternet) }
        var request = request
        request.headers.merge(host.authorization) { $1 }
        return try await link.http(request)
    }

    private func run() async {
        var failures = 0
        while !Task.isCancelled {
            status = .connecting
            do {
                try await serve { failures = 0 }
            } catch is Rejected {
                status = .rejected
                return
            } catch RelayError.closed(let code) where Self.hopelessCloseCodes.contains(code) {
                if !Task.isCancelled { (status, loop) = (.offline, nil) }
                return
            } catch {
                if Task.isCancelled { return }
            }
            status = .offline
            let wait = min(Self.lastRetry, Self.firstRetry * pow(2, Double(failures)))
            failures += 1
            try? await Task.sleep(for: .seconds(wait))
        }
    }

    private func serve(opened: () -> Void) async throws {
        let host = host
        let link = try await withTimeout(Self.connectLimit) { try await HostFinder.link(to: host.addresses, serverId: host.serverId) }
        defer { Task { await link.close() } }
        let pass = try await link.http(HostRequest(method: "POST", path: "/auth/url-token", headers: host.authorization))
        if pass.status == 401 || pass.status == 403 { throw Rejected() }
        let token = try pass.decoded(UrlToken.self).token
        let socket = try await link.openSocket(path: "/api/vega/ws", query: "oc_url_token=\(token)")
        defer { socket.close() }
        try Task.checkCancellation()
        try await socket.send(.text(ClientMessage.hello(clientId: AppIdentity.deviceId, device: AppIdentity.deviceName, capabilities: capabilities).json))
        (self.socket, self.link, outgoing) = (socket, link, nil)
        var isOpen = false
        defer { if isOpen, !Task.isCancelled { onDrop() } }
        let heartbeat = Task {
            while !Task.isCancelled {
                try await Task.sleep(for: Self.pingInterval)
                do { try await withTimeout(Self.pongLimit) { try await socket.ping() } } catch { return socket.close() }
            }
        }
        defer { heartbeat.cancel() }
        while true {
            let frame = try await socket.receive()
            try Task.checkCancellation()
            if !isOpen {
                isOpen = true
                status = .online
                opened()
                onOpen()
                Task { await learnAddresses(link) }
            }
            onFrame(frame)
        }
    }

    /// The host's addresses change with its network; the next connection should know them.
    private func learnAddresses(_ link: HostLink) async {
        guard let fresh = try? await link.http(HostRequest(path: "/api/client-auth/connection/candidates", headers: host.authorization))
            .decoded(Addresses.self), !fresh.candidates.addresses.isEmpty else { return }
        var updated = host
        updated.addresses = fresh.candidates.addresses
        updated.serverId = fresh.serverId ?? host.serverId
        updated.label = fresh.label ?? host.label
        guard updated != host else { return }
        host = updated
        try? PairedHostStore.save(updated)
    }

    /// A phone leaving the house keeps a dead socket for a while, so a new network means a new line.
    private func watchNetwork() {
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { [weak self] path in
            let network = path.status == .satisfied ? path.availableInterfaces.map(\.name) + path.gateways.map { "\($0)" } : []
            Task { @MainActor in self?.networkChanged(to: network) }
        }
        monitor.start(queue: .main)
        self.monitor = monitor
    }

    private func networkChanged(to network: [String]) {
        defer { self.network = network }
        guard let before = self.network, before != network, !network.isEmpty else { return }
        reconnect()
    }
}
