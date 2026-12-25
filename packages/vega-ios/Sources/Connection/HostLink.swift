import Foundation

struct HostRequest {
    var method = "GET"
    let path: String
    var headers: [String: String] = [:]
    var body: Data?
    var limit = Duration.seconds(20)
}

struct HostResponse {
    let status: Int
    let body: Data
    /// By lowercased name.
    var headers: [String: String] = [:]

    func decoded<Body: Decodable>(_ type: Body.Type) throws -> Body {
        try JSONDecoder().decode(type, from: body)
    }
}

enum SocketFrame: Equatable {
    case text(String)
    case binary(Data)
}

protocol HostSocket: AnyObject, Sendable {
    func send(_ frame: SocketFrame) async throws
    func receive() async throws -> SocketFrame
    func ping() async throws
    func close()
}

/// A way to talk to the host, straight over the network or through the relay.
protocol HostLink: Sendable {
    func http(_ request: HostRequest) async throws -> HostResponse
    func openSocket(path: String, query: String) async throws -> HostSocket
    func close() async
}

/// Fails with `URLError.timedOut`; the abandoned work is cancelled.
func withTimeout<Value: Sendable>(_ limit: Duration, _ work: @escaping @Sendable () async throws -> Value) async throws -> Value {
    try await withThrowingTaskGroup(of: Value.self) { group in
        group.addTask(operation: work)
        group.addTask {
            try await Task.sleep(for: limit)
            throw URLError(.timedOut)
        }
        defer { group.cancelAll() }
        return try await group.next()!
    }
}
