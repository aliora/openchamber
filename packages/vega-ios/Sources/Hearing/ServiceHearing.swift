import Foundation

/// Has a sentence heard by the first service that works. One that fails while the user still speaks hands the sound
/// to the next; after that the phone's own text is the fastest way out.
@MainActor
final class ServiceHearing {
    private struct Sentence {
        let id: String
        /// Everything said so far, for the service that takes over.
        var sound: [Data] = []
        /// Sound stays on the phone until somebody speaks: a cough costs nothing.
        var isSpeech = false
        var tried: Set<HearingStages.Stage> = []
        var current: (stage: HearingStages.Stage, ear: SentenceEar)?
        var answer: CheckedContinuation<String?, Never>?
    }

    /// How long the user waits after the last word before the phone's own text goes out.
    private let answerLimit: Duration
    /// False without a line to the host or while Vega naps.
    private let isAllowed: () -> Bool
    private let open: (HearingStages.Stage, String) -> SentenceEar
    private(set) var stages = HearingStages() {
        didSet { if stages.note != oldValue.note { onNote(stages.note) } }
    }
    private var sentence: Sentence?
    var onNote: (String?) -> Void = { _ in }

    init(answerLimit: Duration = .milliseconds(1200), isAllowed: @escaping () -> Bool, open: @escaping (HearingStages.Stage, String) -> SentenceEar) {
        self.answerLimit = answerLimit
        self.isAllowed = isAllowed
        self.open = open
    }

    func forgetAccountProblems() { stages.forgetAccountProblems() }

    func begin(id: String) {
        cancel()
        guard isAllowed() else { return }
        sentence = Sentence(id: id)
        openNext()
    }

    func feed(_ sound: Data) {
        sentence?.sound.append(sound)
        if let sentence, sentence.isSpeech { sentence.current?.ear.feed(sound) }
    }

    func somebodySpeaks() {
        guard let sentence, !sentence.isSpeech else { return }
        self.sentence?.isSpeech = true
        sentence.sound.forEach { sentence.current?.ear.feed($0) }
    }

    /// Nil when no service answered in time.
    func finish() async -> String? {
        guard let sentence, sentence.isSpeech, let current = sentence.current else {
            cancel()
            return nil
        }
        current.ear.finish()
        let deadline = Task { [weak self] in
            try await Task.sleep(for: self?.answerLimit ?? .zero)
            // One that took over in the middle had to catch up first.
            self?.ended(sentence.id, current.stage, .failure(.noAnswer(current.stage)), counts: sentence.tried.count == 1)
        }
        defer { deadline.cancel() }
        return await withCheckedContinuation { self.sentence?.answer = $0 }
    }

    /// Nothing more of this sentence leaves the phone.
    func cancel() {
        let dropped = sentence
        sentence = nil
        dropped?.current?.ear.cancel()
        dropped?.answer?.resume(returning: nil)
    }

    func receive(_ answer: HearingAnswer) {
        (sentence?.current?.ear as? HostEar)?.receive(answer)
    }

    private func openNext() {
        guard let sentence, let stage = stages.pick(leavingOut: sentence.tried, at: Date()) else {
            self.sentence?.current = nil
            return
        }
        let ear = open(stage, sentence.id)
        ear.onEnd = { [weak self] in self?.ended(sentence.id, stage, $0, counts: true) }
        self.sentence?.tried.insert(stage)
        self.sentence?.current = (stage, ear)
        if sentence.isSpeech { sentence.sound.forEach(ear.feed) }
    }

    private func ended(_ id: String, _ stage: HearingStages.Stage, _ result: Result<String, HearingProblem>, counts: Bool) {
        guard let sentence, sentence.id == id, sentence.current?.stage == stage else { return }
        switch result {
        case .success: stages.worked(stage)
        // Without a line to the host it is not the service that failed.
        case .failure(let problem): if counts, isAllowed() { stages.failed(stage, problem, at: Date()) }
        }
        if let answer = sentence.answer {
            self.sentence = nil
            sentence.current?.ear.cancel()
            answer.resume(returning: try? result.get())
        } else if isAllowed() {
            openNext()
        } else {
            cancel()
        }
    }
}
