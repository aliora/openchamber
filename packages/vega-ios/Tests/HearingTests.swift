import Foundation
import Testing
@testable import Vega

struct SentenceCutterTests {
    private var cutter = SentenceCutter()

    private mutating func play(_ level: Float, for seconds: Double, vega: Bool = false, words: Bool = false) -> [SentenceCutter.Event] {
        (0..<Int((seconds / 0.05).rounded())).compactMap { _ in
            if words { cutter.wordsChanged() }
            return cutter.hear(level: level, seconds: 0.05, vegaAudible: vega)
        }
    }

    @Test mutating func cutsAfterTheSilence() {
        #expect(play(0.002, for: 1).isEmpty)
        #expect(play(0.1, for: 1, words: true) == [.began])
        #expect(play(0.002, for: 0.6).isEmpty)
        #expect(play(0.1, for: 0.5, words: true).isEmpty)
        let end = play(0.002, for: 0.75)
        #expect(end.count == 1)
        guard case .ended(let loud)? = end.first else { Issue.record("not ended"); return }
        #expect(abs(loud - 1.5) < 0.11)
    }

    @Test mutating func aClickIsNoSentence() {
        #expect(play(0.1, for: 0.05).isEmpty)
        #expect(play(0.002, for: 1).isEmpty)
    }

    @Test mutating func wordlessSoundIsNoiseButStaysOpen() {
        #expect(play(0.1, for: 1.7) == [.began, .noise])
        #expect(play(0.1, for: 0.5, words: true).isEmpty)
        #expect(play(0.002, for: 0.75).count == 1)
    }

    @Test mutating func noiseDoesNotHideTheEnd() {
        #expect(play(0.1, for: 1, words: true) == [.began])
        guard case .ended? = play(0.1, for: 2.1).first else { Issue.record("not ended"); return }
    }

    @Test mutating func whatTheEchoCancellerLeavesDoesNotCutVegaOff() {
        #expect(play(0.025, for: 2, vega: true).isEmpty)
        #expect(play(0.1, for: 0.2, vega: true) == [.began])
    }
}
