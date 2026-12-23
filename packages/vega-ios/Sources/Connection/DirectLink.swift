import Foundation

struct DirectLink: HostLink {
    let base: URL
    private let session: URLSession

    init(base: URL) {
        self.base = base
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 20
        configuration.httpCookieStorage = nil
        session = URLSession(configuration: configuration)
    }

    func http(_ request: HostRequest) async throws -> HostResponse {
        var url = URLRequest(url: address(request.path))
        url.httpMethod = request.method
        url.httpBody = request.body
        url.timeoutInterval = TimeInterval(request.limit.components.seconds)
        for (name, value) in request.headers { url.setValue(value, forHTTPHeaderField: name) }
        let (body, response) = try await session.data(for: url)
        let head = response as? HTTPURLResponse
        let headers = (head?.allHeaderFields ?? [:]).reduce(into: [String: String]()) { headers, field in
            if let name = field.key as? String, let value = field.value as? String { headers[name.lowercased()] = value }
        }
        return HostResponse(status: head?.statusCode ?? 0, body: body, headers: headers)
    }

    func openSocket(path: String, query: String) async throws -> HostSocket {
        var parts = URLComponents(url: address(path), resolvingAgainstBaseURL: false)!
        parts.scheme = base.scheme == "https" ? "wss" : "ws"
        parts.percentEncodedQuery = query
        var request = URLRequest(url: parts.url!)
        request.setValue(origin, forHTTPHeaderField: "Origin")
        let task = session.webSocketTask(with: request)
        task.maximumMessageSize = 16 << 20
        task.resume()
        return DirectSocket(task: task)
    }

    func close() async {
        session.invalidateAndCancel()
    }

    private func address(_ path: String) -> URL { URL(string: path, relativeTo: base)!.absoluteURL }

    private var origin: String {
        var parts = URLComponents(url: base, resolvingAgainstBaseURL: false)!
        (parts.path, parts.query, parts.fragment) = ("", nil, nil)
        return parts.string!
    }
}

private final class DirectSocket: HostSocket {
    private let task: URLSessionWebSocketTask

    init(task: URLSessionWebSocketTask) { self.task = task }

    func send(_ frame: SocketFrame) async throws {
        switch frame {
        case .text(let text): try await task.send(.string(text))
        case .binary(let data): try await task.send(.data(data))
        }
    }

    func receive() async throws -> SocketFrame {
        switch try await task.receive() {
        case .string(let text): return .text(text)
        case .data(let data): return .binary(data)
        @unknown default: throw URLError(.cannotParseResponse)
        }
    }

    func ping() async throws {
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, Error>) in
                // A cancelled task may report the same ping twice.
                let once = OnlyOnce()
                task.sendPing { error in
                    guard once.claim() else { return }
                    if let error { done.resume(throwing: error) } else { done.resume() }
                }
            }
        } onCancel: {
            task.cancel()
        }
    }

    func close() { task.cancel(with: .goingAway, reason: nil) }
}

private final class OnlyOnce: @unchecked Sendable {
    private let lock = NSLock()
    private var used = false

    func claim() -> Bool {
        lock.withLock {
            defer { used = true }
            return !used
        }
    }
}
