import AVFoundation
import Speech

/// The recogniser on the phone. It writes one sentence and is thrown away.
@MainActor
final class Dictation {
    private static let finishLimit = Duration.seconds(3)

    var onText: (String) -> Void = { _ in }
    private(set) var text = ""
    private let transcriber = Dictation.makeTranscriber()
    private let analyzer: SpeechAnalyzer
    private let input: AsyncStream<AnalyzerInput>.Continuation
    private var starting: Task<Void, Error>?
    private var reading: Task<Void, Error>?

    /// Starts warming up at once and accepts audio meanwhile, so the next sentence never waits for it.
    init(names: [String]) {
        let (stream, input) = AsyncStream<AnalyzerInput>.makeStream()
        self.input = input
        analyzer = SpeechAnalyzer(modules: [transcriber])
        starting = Task { [analyzer] in
            let context = AnalysisContext()
            context.contextualStrings[.general] = names
            try await analyzer.setContext(context)
            try await analyzer.prepareToAnalyze(in: AudioChunker.format)
            try await analyzer.start(inputSequence: stream)
        }
        reading = Task { [weak self, transcriber] in
            var settled = ""
            for try await result in transcriber.results {
                let piece = String(result.text.characters)
                if result.isFinal { settled += piece }
                self?.read(result.isFinal ? settled : settled + piece)
            }
        }
    }

    func feed(_ buffer: AVAudioPCMBuffer) {
        input.yield(AnalyzerInput(buffer: buffer))
    }

    func finish() async -> String {
        input.finish()
        let watchdog = Task {
            try await Task.sleep(for: Self.finishLimit)
            cancel()
        }
        defer { watchdog.cancel() }
        do {
            try await starting?.value
            try await analyzer.finalizeAndFinishThroughEndOfInput()
            try await reading?.value
        } catch {
            cancel()
        }
        return text
    }

    func cancel() {
        input.finish()
        starting?.cancel()
        reading?.cancel()
        Task { [analyzer] in await analyzer.cancelAndFinishNow() }
    }

    private func read(_ heard: String) {
        let heard = heard.trimmingCharacters(in: .whitespacesAndNewlines)
        guard heard != text else { return }
        text = heard
        onText(heard)
    }

    nonisolated static func makeTranscriber() -> DictationTranscriber {
        DictationTranscriber(locale: Locale(identifier: "tr_TR"), preset: .progressiveShortDictation)
    }
}
