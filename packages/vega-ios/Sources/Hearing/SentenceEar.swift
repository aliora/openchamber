import Foundation

/// A service that hears one sentence. `onEnd` runs once: with its words after `finish`, or whenever it fails.
@MainActor
protocol SentenceEar: AnyObject {
    var onEnd: (Result<String, HearingProblem>) -> Void { get set }
    func feed(_ sound: Data)
    func finish()
    /// Nothing more is sent and `onEnd` does not run.
    func cancel()
}

/// ElevenLabs Scribe, straight from the phone. The address works once, so every sentence has a connection of its own.
@MainActor
final class ScribeEar: SentenceEar {
    private struct Answer: Decodable {
        let type: String
        let text: String?

        private enum CodingKeys: String, CodingKey { case type = "message_type", text }
    }

    private static let connectLimit = Duration.seconds(2)
    private static let session = URLSession(configuration: .ephemeral)

    var onEnd: (Result<String, HearingProblem>) -> Void = { _ in }
    private var socket: URLSessionWebSocketTask?
    private var work: Task<Void, Never>?
    private var watchdog: Task<Void, Error>?
    /// What was said before the connection was ready.
    private var waiting: [String] = []
    private var isReady = false

    init(address: @escaping () async throws -> URL) {
        work = Task { [weak self] in
            do {
                // A nap may have begun before this ran; not even an address is fetched then.
                try Task.checkCancellation()
                let url = try await address()
                try Task.checkCancellation()
                let socket = Self.session.webSocketTask(with: url)
                self?.socket = socket
                socket.resume()
                while !Task.isCancelled {
                    guard case .string(let text) = try await socket.receive() else { continue }
                    self?.read(text)
                }
            } catch {
                self?.end(.failure(error as? HearingProblem ?? .noAnswer(.elevenLabs)))
            }
        }
        watchdog = Task { [weak self] in
            try await Task.sleep(for: Self.connectLimit)
            self?.end(.failure(.noAnswer(.elevenLabs)))
        }
    }

    func feed(_ sound: Data) { send(sound, commit: false) }
    func finish() { send(Data(), commit: true) }

    func cancel() {
        onEnd = { _ in }
        work?.cancel()
        watchdog?.cancel()
        socket?.cancel(with: .normalClosure, reason: nil)
        (socket, waiting) = (nil, [])
    }

    private func send(_ sound: Data, commit: Bool) {
        let line = #"{"message_type":"input_audio_chunk","audio_base_64":"\#(sound.base64EncodedString())","commit":\#(commit),"sample_rate":16000}"#
        if isReady { transmit(line) } else { waiting.append(line) }
    }

    /// A broken connection shows up where the answers are read.
    private func transmit(_ line: String) {
        socket?.send(.string(line)) { _ in }
    }

    private func read(_ text: String) {
        guard let answer = try? JSONDecoder().decode(Answer.self, from: Data(text.utf8)) else { return }
        switch answer.type {
        case "session_started":
            watchdog?.cancel()
            isReady = true
            waiting.forEach(transmit)
            waiting = []
        case "committed_transcript", "insufficient_audio_activity":
            end(.success((answer.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)))
        case "quota_exceeded":
            end(.failure(HearingProblem(account: true, reason: "ElevenLabs kotası bitti")))
        case "unaccepted_terms":
            end(.failure(HearingProblem(account: true, reason: "ElevenLabs anahtarı kabul edilmedi")))
        // A refused address is used up or too old; the host finds out about a refused key when it asks for the next one.
        case let type where type.hasSuffix("error") || Self.failures.contains(type):
            end(.failure(.noAnswer(.elevenLabs)))
        default:
            break
        }
    }

    private static let failures: Set = ["commit_throttled", "rate_limited", "queue_overflow", "resource_exhausted", "session_time_limit_exceeded",
                                        "invalid_request", "chunk_size_exceeded"]

    private func end(_ result: Result<String, HearingProblem>) {
        let onEnd = onEnd
        cancel()
        onEnd(result)
    }
}

/// Google, through the host, which has the key. The host answers with `hearing.text`.
@MainActor
final class HostEar: SentenceEar {
    var onEnd: (Result<String, HearingProblem>) -> Void = { _ in }
    let id: String
    private let send: (SocketFrame) -> Bool

    init(id: String, send: @escaping (SocketFrame) -> Bool) {
        self.id = id
        self.send = send
        deliver(.text(ClientMessage.hearingStart(id: id).json))
    }

    func feed(_ sound: Data) { deliver(.binary(sound)) }
    func finish() { deliver(.text(ClientMessage.hearingEnd(id: id).json)) }

    func cancel() {
        onEnd = { _ in }
        _ = send(.text(ClientMessage.hearingCancel(id: id).json))
    }

    func receive(_ answer: HearingAnswer) {
        guard answer.id == id else { return }
        end(answer.error.map(Result.failure) ?? .success(answer.text ?? ""))
    }

    private func deliver(_ frame: SocketFrame) {
        // Not at once: whoever opened this ear is not listening to it yet.
        if !send(frame) { Task { end(.failure(.noAnswer(.google))) } }
    }

    private func end(_ result: Result<String, HearingProblem>) {
        let onEnd = onEnd
        self.onEnd = { _ in }
        onEnd(result)
    }
}

extension HearingProblem {
    static func noAnswer(_ stage: HearingStages.Stage) -> HearingProblem {
        HearingProblem(account: false, reason: "\(stage.label) cevap vermiyor")
    }
}
