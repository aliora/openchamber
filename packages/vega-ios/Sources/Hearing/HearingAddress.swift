import Foundation

/// Keeps one address of ElevenLabs ready, so a sentence does not wait for the host to fetch it.
@MainActor
final class HearingAddress {
    /// They last 15 minutes.
    private static let lifetime = Duration.seconds(10 * 60)
    private static let answerLimit = Duration.seconds(3)

    private let request: (String) -> Bool
    private var waiting: [String: AsyncStream<HearingAnswer>.Continuation] = [:]
    private var next: (id: String, address: Task<URL, Error>)?
    private var renewal: Task<Void, Error>?

    /// `request` asks the host and is false without a line to it.
    init(request: @escaping (String) -> Bool) {
        self.request = request
    }

    /// Fetches a fresh one; the old one may be spent, or lack a name the recogniser should expect.
    func renew() {
        next = ask()
        renewal?.cancel()
        renewal = Task { [weak self] in
            try await Task.sleep(for: Self.lifetime)
            self?.renew()
        }
    }

    func stop() {
        renewal?.cancel()
        next?.address.cancel()
        next = nil
    }

    /// Each address opens one connection, so the next one is fetched right away.
    func spend() async throws -> URL {
        let address = next ?? ask()
        renew()
        return try await address.address.value
    }

    func receive(_ answer: HearingAnswer) {
        waiting.removeValue(forKey: answer.id)?.yield(answer)
    }

    private func ask() -> (id: String, address: Task<URL, Error>) {
        let id = UUID().uuidString.lowercased()
        let (answers, continuation) = AsyncStream<HearingAnswer>.makeStream()
        waiting[id] = continuation
        let asked = request(id)
        return (id, Task {
            defer { waiting[id] = nil }
            do {
                return try await address(from: answers, asked: asked)
            } catch {
                // The next sentence asks again.
                if next?.id == id { next = nil }
                throw error
            }
        })
    }

    private func address(from answers: AsyncStream<HearingAnswer>, asked: Bool) async throws -> URL {
        guard asked else { throw HearingProblem.noAnswer(.elevenLabs) }
        let answer = try await withTimeout(Self.answerLimit) {
            for await answer in answers { return answer }
            throw CancellationError()
        }
        if let problem = answer.error { throw problem }
        guard let url = answer.url else { throw HearingProblem.noAnswer(.elevenLabs) }
        return url
    }
}
