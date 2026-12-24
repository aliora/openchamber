import AVFoundation
import Foundation
import Testing
@testable import Vega

struct NapEarTests {
    private var ear = NapEar()
    private let now = Date()

    @Test mutating func nothingSaidDuringANapLeavesThePhone() {
        ear.isNapping = true
        #expect(ear.hear(.began(id: "a", startedAt: now)) == .keptHere)
        #expect(ear.hear(.words(id: "a", text: "Akşama ne yesek")) == .keptHere)
        #expect(ear.hear(.noise(id: "a")) == .keptHere)
        #expect(ear.hear(.ended(id: "a", text: "Akşama ne yesek?")) == .keptHere)
        #expect(ear.hear(.ended(id: "b", text: "")) == .keptHere)
        #expect(ear.hear(.missed) == .keptHere)
    }

    @Test mutating func theOrderWakesAndTheNextSentenceIsForVega() {
        ear.isNapping = true
        _ = ear.hear(.began(id: "a", startedAt: now))
        #expect(ear.hear(.ended(id: "a", text: "Vega, uyan.")) == .wakes)
        ear.isNapping = false
        #expect(ear.hear(.began(id: "b", startedAt: now)) == .forVega)
        #expect(ear.hear(.ended(id: "b", text: "Vega, uyan.")) == .forVega)
    }

    @Test mutating func aSentenceTheNapOnlyTouchedStaysToo() {
        _ = ear.hear(.began(id: "a", startedAt: now))
        ear.isNapping = true
        #expect(ear.hear(.words(id: "a", text: "Bir de şunu")) == .keptHere)
        #expect(ear.hear(.ended(id: "a", text: "Bir de şunu")) == .keptHere)
        _ = ear.hear(.began(id: "b", startedAt: now))
        ear.isNapping = false
        #expect(ear.hear(.ended(id: "b", text: "evde konuşulan")) == .keptHere)
    }

    /// A state that left the host before the order still says that Vega is awake.
    @Test mutating func anOrderedNapHoldsUntilTheHostConfirmsIt() {
        ear.isOrdered = true
        ear.isNapping = false
        #expect(!ear.isAwake)
        #expect(ear.hear(.began(id: "a", startedAt: Date())) == .keptHere)
        #expect(ear.hear(.ended(id: "a", text: "Bunu kimse duymasın")) == .keptHere)
        ear.isNapping = true
        #expect(!ear.isAwake)
        ear.isNapping = false
        #expect(ear.isAwake)
    }

    /// The sentences of `nap-words.test.js`.
    @Test(arguments: [
        "Uyan", "uyan.", "UYAN!", "Vega uyan", "Vega, uyan.", "Uyan Vega", "Hey Vega uyan", "Hadi uyan", "Hadi uyan artık Vega", "Uyan uyan",
        "Uyanabilirsin", "Vega uyanabilirsin artık", "Uyansana", "Uyanır mısın?", "Uykudan uyan", "Uyku modundan çık", "Uyku modunu kapat",
        "Veka uyan", "Vegas uyan", "U yan", "Vega uyar", "Vega oyan", "Wega, uyan", "Mega uyan", "Okay Vega uyan bilirsin",
    ])
    func hearsTheOrder(_ sentence: String) { #expect(WakeWord.isHeard(in: sentence)) }

    @Test(arguments: [
        "Sabah erken uyandım.", "Çocuk uyandı mı?", "Uyanma", "Vega uyanma", "Uyanınca beni ara", "Yarın yedide uyan dedi", "Annem uyan diye bağırdı", "Uyan deyince cevap verecek",
        "Vega uyan deyince uyanıyor", "Vega uyuyor", "Uyanık ol", "Uyar", "Beni uyar", "Uyarı geldi", "Oyan", "Duyan var mı?", "Vega", "Vega orada mısın?", "Uyu", "Saat kaç?",
        "Telefon uyandı mı?", "Beni yedide uyandır", "", "Uyku modu",
    ])
    func leavesOtherSentencesAlone(_ sentence: String) { #expect(!WakeWord.isHeard(in: sentence)) }
}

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

@MainActor
struct ListenerTests {
    private func chunk(_ level: Float) -> AudioChunk {
        let buffer = AVAudioPCMBuffer(pcmFormat: AudioChunker.format, frameCapacity: 800)!
        buffer.frameLength = 800
        return AudioChunk(buffer: buffer, level: level)
    }

    @Test func aHalfHeardSentenceEndsWhenTheEarCloses() {
        let listener = Listener()
        var events: [Listener.Event] = []
        listener.onEvent = { events.append($0) }
        for _ in 0..<20 { listener.feed(chunk(0.001), vegaAudible: false) }
        for _ in 0..<4 { listener.feed(chunk(0.2), vegaAudible: false) }
        #expect(events.count == 1)
        listener.closeEar()
        guard case .began(let id, _) = events.first else { return #expect(Bool(false), "nobody was heard") }
        #expect(events.last == .ended(id: id, text: ""))
        #expect(events.count == 2)
    }

    @Test func soundWithoutALevelBeginsNothing() {
        let listener = Listener()
        var events: [Listener.Event] = []
        listener.onEvent = { events.append($0) }
        for _ in 0..<20 { listener.feed(chunk(0.2).silenced, vegaAudible: false) }
        #expect(events.isEmpty)
    }
}
