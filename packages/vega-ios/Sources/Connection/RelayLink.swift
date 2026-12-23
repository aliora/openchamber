import CryptoKit
import Foundation

/// Requests and sockets over one end-to-end encrypted channel through the relay.
actor RelayLink: HostLink {
    private enum StreamEvent: Sendable {
        case response(ResponseHead)
        case body(Data)
        case opened
        case frame(SocketFrame)
        case end
    }

    private struct Hello: Encodable {
        let t = "hello"
        let v = 1
        let clientPubJwk: HostKey
        let nonce: String
    }

    private struct PlainMessage: Decodable {
        let t: String?
        let type: String?
        let code: Int?
    }

    private struct RequestHead: Encodable {
        let method: String
        let path: String
        let query: String
        let headers: [String: String]
        let hasBody: Bool
    }

    private struct ResponseHead: Decodable {
        let status: Int
        var headers: [String: String]?
    }


    private struct SocketHead: Encodable { let path: String, query: String }
    private struct SocketEnd: Codable { var code: Int?, reason: String? }

    private static let handshakeLimit = Duration.seconds(30)
    private static let helloInterval = Duration.seconds(1)
    private static let requestLimit = Duration.seconds(20)
    private static let idleBeforePing = Duration.seconds(30)
    private static let pongLimit = Duration.seconds(15)
    private static let maxSocketMessage = 16 << 20

    private let task: URLSessionWebSocketTask
    private let session: URLSession
    private var cipher: RelayCipher
    private var streams: [UInt32: AsyncThrowingStream<StreamEvent, Error>.Continuation] = [:]
    private var fragments: [UInt32: Data] = [:]
    private var nextStream: UInt32 = 1
    private var outgoing: Task<Void, Error> = Task {}
    private var lastHeard = ContinuousClock.now
    private var failure: Error?

    static func connect(to relay: RelayAddress) async throws -> RelayLink {
        guard let hostKey = relay.hostEncPubJwk.publicKey else { throw RelayError.untrustedFrame }
        var parts = URLComponents(url: relay.relayUrl, resolvingAgainstBaseURL: false)!
        var query = [
            URLQueryItem(name: "v", value: "1"), URLQueryItem(name: "role", value: "client"),
            URLQueryItem(name: "serverId", value: relay.serverId), URLQueryItem(name: "appId", value: AppIdentity.bundleId),
            URLQueryItem(name: "appVersion", value: AppIdentity.version), URLQueryItem(name: "platform", value: "ios"),
        ]
        if let grant = relay.grant { query.append(URLQueryItem(name: "grant", value: grant)) }
        parts.queryItems = (parts.queryItems ?? []) + query

        let session = URLSession(configuration: .ephemeral)
        let task = session.webSocketTask(with: parts.url!)
        task.maximumMessageSize = 1 << 20
        task.resume()
        do {
            let own = P256.KeyAgreement.PrivateKey()
            let nonce = Data((0..<16).map { _ in UInt8.random(in: .min ... .max) })
            let hello = String(decoding: try JSONEncoder().encode(Hello(clientPubJwk: HostKey(own.publicKey), nonce: nonce.base64URL)), as: UTF8.self)
            try await withTimeout(handshakeLimit) { try await shakeHands(task, hello: hello) }
            let link = RelayLink(task: task, session: session, cipher: try RelayCipher(own: own, host: hostKey, nonce: nonce))
            await link.listen()
            return link
        } catch {
            let code = task.closeCode.rawValue
            session.invalidateAndCancel()
            throw code > 0 ? RelayError.closed(code: code) : error
        }
    }

    private static func shakeHands(_ task: URLSessionWebSocketTask, hello: String) async throws {
        // The host may join the relay after this phone does, so the greeting is repeated until it answers.
        let greeting = Task {
            while !Task.isCancelled {
                try await task.send(.string(hello))
                try await Task.sleep(for: helloInterval)
            }
        }
        defer { greeting.cancel() }
        while true {
            guard case .string(let text) = try await task.receive() else { throw RelayError.untrustedFrame }
            let message = try JSONDecoder().decode(PlainMessage.self, from: Data(text.utf8))
            if message.type == "relay-retire" { throw RelayError.closed(code: message.code ?? 1012) }
            if message.t == "ready" { return }
        }
    }

    private init(task: URLSessionWebSocketTask, session: URLSession, cipher: RelayCipher) {
        self.task = task
        self.session = session
        self.cipher = cipher
    }

    private func listen() {
        Task {
            do {
                while true { try take(try await task.receive()) }
            } catch {
                let code = task.closeCode.rawValue
                fail(code > 0 ? RelayError.closed(code: code) : error)
            }
        }
        Task {
            while failure == nil {
                try await Task.sleep(for: .seconds(5))
                let quiet = ContinuousClock.now - lastHeard
                if quiet > Self.idleBeforePing + Self.pongLimit { return fail(URLError(.timedOut)) }
                if quiet > Self.idleBeforePing { try? await send([TunnelFrame(.ping, stream: 0)]) }
            }
        }
    }

    private func take(_ message: URLSessionWebSocketTask.Message) throws {
        lastHeard = .now
        switch message {
        case .string(let text):
            let plain = try JSONDecoder().decode(PlainMessage.self, from: Data(text.utf8))
            if plain.type == "relay-retire" { throw RelayError.closed(code: plain.code ?? 1012) }
            // The host answers every repeated greeting; anything else unsealed is not from the host.
            guard plain.t == "ready" else { throw RelayError.untrustedFrame }
        case .data(let data):
            handle(try TunnelFrame(decoding: cipher.open(data)))
        @unknown default:
            throw RelayError.brokenFrame
        }
    }

    private func handle(_ frame: TunnelFrame) {
        guard frame.kind != .ping else {
            Task { try? await send([TunnelFrame(.pong, stream: frame.stream, payload: frame.payload)]) }
            return
        }
        guard let stream = streams[frame.stream] else { return }
        switch frame.kind {
        case .httpResponse:
            guard let head = try? JSONDecoder().decode(ResponseHead.self, from: frame.payload) else {
                return drop(frame.stream, RelayError.brokenFrame)
            }
            stream.yield(.response(head))
        case .httpBody:
            stream.yield(.body(frame.payload))
        case .wsOpened:
            stream.yield(.opened)
        case .wsText, .wsBinary:
            let whole = fragments[frame.stream, default: Data()] + frame.payload
            guard whole.count <= Self.maxSocketMessage else { return drop(frame.stream, RelayError.tooLarge) }
            fragments[frame.stream] = frame.more ? whole : nil
            guard !frame.more else { return }
            stream.yield(.frame(frame.kind == .wsText ? .text(String(decoding: whole, as: UTF8.self)) : .binary(whole)))
        case .streamEnd:
            stream.yield(.end)
        case .streamAbort:
            drop(frame.stream, URLError(.networkConnectionLost))
        case .wsClose:
            drop(frame.stream, RelayError.closed(code: (try? JSONDecoder().decode(SocketEnd.self, from: frame.payload))?.code ?? 1005))
        default:
            break
        }
    }

    private func drop(_ id: UInt32, _ error: Error? = nil) {
        streams.removeValue(forKey: id)?.finish(throwing: error)
        fragments[id] = nil
    }

    private func fail(_ error: Error) {
        guard failure == nil else { return }
        failure = error
        for id in streams.keys { drop(id, error) }
        session.invalidateAndCancel()
    }

    /// Frames leave in the order they were sealed; the host refuses a counter that goes back.
    private func send(_ frames: [TunnelFrame]) async throws {
        if let failure { throw failure }
        let sealed = try frames.map { try cipher.seal($0.encoded) }
        let before = outgoing
        let task = task
        let sending = Task {
            _ = await before.result
            for frame in sealed { try await task.send(.data(frame)) }
        }
        outgoing = sending
        try await sending.value
    }

    private func openStream() -> (UInt32, AsyncThrowingStream<StreamEvent, Error>) {
        let id = nextStream
        nextStream += 2
        let (events, continuation) = AsyncThrowingStream<StreamEvent, Error>.makeStream()
        streams[id] = continuation
        return (id, events)
    }

    nonisolated func http(_ request: HostRequest) async throws -> HostResponse {
        try await withTimeout(request.limit) { try await self.exchange(request) }
    }

    private func exchange(_ request: HostRequest) async throws -> HostResponse {
        let (id, events) = openStream()
        defer { drop(id) }
        let target = request.path.split(separator: "?", maxSplits: 1)
        let head = RequestHead(method: request.method, path: String(target[0]), query: target.count > 1 ? String(target[1]) : "",
                               headers: request.headers, hasBody: request.body != nil)
        var frames = [TunnelFrame(.httpRequest, stream: id, payload: try JSONEncoder().encode(head))]
        if let body = request.body { frames += TunnelFrame.split(.httpBody, stream: id, payload: body) }
        try await send(frames + [TunnelFrame(.streamEnd, stream: id)])
        var answer = ResponseHead(status: 0)
        var body = Data()
        for try await event in events {
            switch event {
            case .response(let head): answer = head
            case .body(let part): body += part
            case .end:
                let headers = Dictionary((answer.headers ?? [:]).map { ($0.key.lowercased(), $0.value) }) { $1 }
                return HostResponse(status: answer.status, body: body, headers: headers)
            default: break
            }
        }
        throw URLError(.networkConnectionLost)
    }

    nonisolated func openSocket(path: String, query: String) async throws -> HostSocket {
        try await withTimeout(Self.requestLimit) { try await self.open(path: path, query: query) }
    }

    private func open(path: String, query: String) async throws -> HostSocket {
        let (id, events) = openStream()
        let frames = AsyncThrowingStream<SocketFrame, Error>.makeStream()
        do {
            try await send([TunnelFrame(.wsOpen, stream: id, payload: try JSONEncoder().encode(SocketHead(path: path, query: query)))])
            var iterator = events.makeAsyncIterator()
            guard case .opened? = try await iterator.next() else { throw URLError(.cannotConnectToHost) }
        } catch {
            drop(id)
            throw error
        }
        Task {
            do {
                for try await event in events {
                    if case .frame(let frame) = event { frames.continuation.yield(frame) }
                }
                frames.continuation.finish(throwing: URLError(.networkConnectionLost))
            } catch {
                frames.continuation.finish(throwing: error)
            }
        }
        return RelaySocket(link: self, stream: id, frames: frames.stream)
    }

    fileprivate func send(_ frame: SocketFrame, on id: UInt32) async throws {
        guard streams[id] != nil else { throw failure ?? URLError(.networkConnectionLost) }
        switch frame {
        case .text(let text): try await send(TunnelFrame.split(.wsText, stream: id, payload: Data(text.utf8)))
        case .binary(let data): try await send(TunnelFrame.split(.wsBinary, stream: id, payload: data))
        }
    }

    fileprivate func closeSocket(_ id: UInt32) async {
        guard streams[id] != nil else { return }
        let end = (try? JSONEncoder().encode(SocketEnd(code: 1000, reason: ""))) ?? Data()
        try? await send([TunnelFrame(.wsClose, stream: id, payload: end)])
        drop(id, URLError(.cancelled))
    }

    /// Any frame counts as a sign of life, so this only has to notice a dead channel quickly.
    fileprivate func checkAlive() async throws {
        let before = lastHeard
        try await send([TunnelFrame(.ping, stream: 0)])
        while lastHeard == before {
            try Task.checkCancellation()
            try await Task.sleep(for: .milliseconds(50))
        }
    }

    func close() async {
        fail(URLError(.cancelled))
    }
}

private final class RelaySocket: HostSocket, @unchecked Sendable {
    private let link: RelayLink
    private let stream: UInt32
    private let frames: AsyncThrowingStream<SocketFrame, Error>

    init(link: RelayLink, stream: UInt32, frames: AsyncThrowingStream<SocketFrame, Error>) {
        self.link = link
        self.stream = stream
        self.frames = frames
    }

    func send(_ frame: SocketFrame) async throws { try await link.send(frame, on: stream) }

    func receive() async throws -> SocketFrame {
        var iterator = frames.makeAsyncIterator()
        guard let frame = try await iterator.next() else { throw URLError(.networkConnectionLost) }
        return frame
    }

    func ping() async throws { try await link.checkAlive() }

    func close() {
        Task { [link, stream] in await link.closeSocket(stream) }
    }
}
