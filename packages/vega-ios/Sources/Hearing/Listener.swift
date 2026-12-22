import Foundation

/// Cuts the microphone's stream into sentences and has each one written down.
@MainActor
final class Listener {
    enum Event: Equatable {
        case began(id: String, startedAt: Date)
        case words(id: String, text: String)
        case noise(id: String)
        /// Without a text nobody spoke.
        case ended(id: String, text: String)
        /// Follows an end without a text when it sounded like a sentence.
        case missed
    }

    private struct Sentence {
        let id: String
        let dictation: Dictation
    }

    /// The first syllable is quieter than what reveals it.
    private static let preRoll: TimeInterval = 0.5
    /// Anything shorter may well have been a cough or a door.
    private static let sentenceLength: TimeInterval = 1

    var onEvent: (Event) -> Void = { _ in }
    /// Names the recogniser should expect.
    var names: [String] = [] {
        didSet { if names != oldValue { warmUp() } }
    }

    private var cutter = SentenceCutter()
    private var recent: [AudioChunk] = []
    private var next: Dictation?
    private var sentence: Sentence?
    private var isFinishing = false

    func start() {
        if next == nil { warmUp() }
    }

    /// Drops an unfinished sentence.
    func stop() {
        if let sentence {
            self.sentence = nil
            sentence.dictation.cancel()
            onEvent(.ended(id: sentence.id, text: ""))
        }
        next?.cancel()
        next = nil
        cutter.reset()
        recent = []
    }

    func feed(_ chunk: AudioChunk, vegaAudible: Bool) {
        // A sentence takes a moment to settle; what is said meanwhile waits for the next one.
        guard !isFinishing else { return recent.append(chunk) }
        let event = cutter.hear(level: chunk.level, seconds: chunk.seconds, vegaAudible: vegaAudible)
        if let sentence { sentence.dictation.feed(chunk.buffer) } else { remember(chunk) }
        switch event {
        case .began: begin()
        case .noise: if let sentence { onEvent(.noise(id: sentence.id)) }
        case .ended(let loudSeconds): finish(mayBeSentence: loudSeconds >= Self.sentenceLength && !vegaAudible)
        case nil: break
        }
    }

    private func remember(_ chunk: AudioChunk) {
        recent.append(chunk)
        var length = recent.reduce(0) { $0 + $1.seconds }
        while length > Self.preRoll {
            length -= recent.removeFirst().seconds
        }
    }

    private func warmUp() {
        next?.cancel()
        next = Dictation(names: names)
    }

    private func begin() {
        let dictation = next ?? Dictation(names: names)
        next = nil
        let id = UUID().uuidString.lowercased()
        sentence = Sentence(id: id, dictation: dictation)
        dictation.onText = { [weak self] text in self?.read(text, id: id) }
        for chunk in recent { dictation.feed(chunk.buffer) }
        recent = []
        onEvent(.began(id: id, startedAt: Date()))
        warmUp()
    }

    private func read(_ text: String, id: String) {
        guard sentence?.id == id, !text.isEmpty else { return }
        cutter.wordsChanged()
        onEvent(.words(id: id, text: text))
    }

    private func finish(mayBeSentence: Bool) {
        guard let sentence else { return }
        isFinishing = true
        Task {
            let text = await sentence.dictation.finish()
            isFinishing = false
            if self.sentence?.id == sentence.id {
                self.sentence = nil
                onEvent(.ended(id: sentence.id, text: text))
                if text.isEmpty, mayBeSentence { onEvent(.missed) }
            }
            let waiting = recent
            recent = []
            for chunk in waiting { feed(chunk, vegaAudible: false) }
        }
    }
}
