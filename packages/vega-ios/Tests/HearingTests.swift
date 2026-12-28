import AVFoundation
import Foundation
import Testing
@testable import Vega

struct NapEarTests {
    private var ear = NapEar()
    private let now = Date()

    private func said(_ id: String, _ text: String) -> Utterance { Utterance(id: id, text: text, startedAt: now) }

    @Test mutating func whatIsSaidDuringANapIsANote() {
        ear.isNapping = true
        #expect(ear.hear(.began(id: "a", startedAt: now)) == .keptHere)
        #expect(ear.hear(.words(id: "a", text: "Akşama ne yesek")) == .keptHere)
        #expect(ear.hear(.noise(id: "a")) == .keptHere)
        #expect(ear.hear(.ended(id: "a", text: "Akşama ne yesek?")) == .note(said("a", "Akşama ne yesek?")))
        #expect(ear.hear(.ended(id: "c", text: "Uyan")) == .note(said("c", "Uyan")))
        #expect(ear.hear(.ended(id: "b", text: "")) == .keptHere)
        #expect(ear.hear(.missed) == .keptHere)
    }

    @Test mutating func theOrderWakesAndTheNextSentenceIsForVega() {
        ear.isNapping = true
        _ = ear.hear(.began(id: "a", startedAt: now))
        #expect(ear.hear(.ended(id: "a", text: "Vega, uyan.")) == .wakes(said("a", "Vega, uyan.")))
        ear.isNapping = false
        #expect(ear.hear(.began(id: "b", startedAt: now)) == .forVega)
        #expect(ear.hear(.ended(id: "b", text: "Vega, uyan.")) == .forVega)
    }

    @Test mutating func aSentenceTheNapOnlyTouchedIsANoteToo() {
        _ = ear.hear(.began(id: "a", startedAt: now))
        ear.isNapping = true
        #expect(ear.hear(.words(id: "a", text: "Bir de şunu")) == .keptHere)
        #expect(ear.hear(.ended(id: "a", text: "Bir de şunu")) == .note(said("a", "Bir de şunu")))
        _ = ear.hear(.began(id: "b", startedAt: now))
        ear.isNapping = false
        #expect(ear.hear(.ended(id: "b", text: "evde konuşulan")) == .note(said("b", "evde konuşulan")))
    }

    /// A state that left the host before the order still says that Vega is awake.
    @Test mutating func anOrderedNapHoldsUntilTheHostConfirmsIt() {
        ear.isOrdered = true
        ear.isNapping = false
        #expect(!ear.isAwake)
        #expect(ear.hear(.began(id: "a", startedAt: now)) == .keptHere)
        #expect(ear.hear(.ended(id: "a", text: "Bunu kimse duymasın")) == .note(said("a", "Bunu kimse duymasın")))
        ear.isNapping = true
        #expect(!ear.isAwake)
        ear.isNapping = false
        #expect(ear.isAwake)
    }

    /// The sentences of `nap-words.test.js`.
    @Test(arguments: [
        "Vega uyan", "Vega, uyan.", "Uyan Vega", "Hey Vega uyan", "Hadi uyan artık Vega", "VEGA UYAN!", "Vega'yı uyan", "Vega bir uyan", "Vega uyan uyan",
        "Hadi Vega uyan artık", "Vega uyanabilirsin artık", "Vega uyansana", "Vega uyanır mısın?", "Vega uyku modundan çık", "Vega uyku modunu kapat", "Veka uyan",
        "Vegas uyan", "Vega u yan", "Vega uyar", "Vega oyan", "Wega, uyan", "Mega uyan", "Veka oyan", "Okay Vega uyan bilirsin", "Vega uyan ve dediklerimi oku",
        "Vega uyan, dediklerimi oku.", "Vega uyan dediklerimi oku", "Vega uyan. Neler söyledim?", "Yarın ekmek al. Vega uyan.", "yarın ekmek al vega uyan",
        "Vega uyan ve dediklerimi yap", "Vega uyan, dediklerimi yap.", "Vega uyan. Söylediklerimin hepsini yap.", "Vega uyan söylediklerimi hallet",
        "Vega uyan ve notlarımı uygula", "Vega uyan, dediklerimi yapma.", "Vega uyan ve dediklerimi yapma, sadece oku", "Dediklerimi yap dedi. Vega uyan.",
        "Vega uyan ve bir çay yap",
        "Vex uyan, dediklerimi yap.", "Vex uyan", "Vex, uyan.", "Uyan Vex", "Hey Vex uyan", "Hadi uyan artık Vex", "VEX UYAN!", "Vex'i uyan", "Vex bir uyan",
        "Veks uyan", "Vecks uyan", "Wex, uyan", "Vek uyan", "Bex uyan", "Beks uyan", "Feks oyan", "Vexciğim uyan", "Vex uyan ve dediklerimi oku",
        "Vex uyan, dediklerimi oku.", "Yarın ekmek al. Vex uyan.", "yarın ekmek al vex uyan",
    ])
    func hearsTheOrder(_ sentence: String) { #expect(WakeWord.isHeard(in: sentence)) }

    @Test(arguments: [
        "Uyan", "uyan.", "UYAN!", "Hadi uyan", "Uyan uyan", "Uyanabilirsin", "Uyansana", "Uyanır mısın?", "Uykudan uyan", "Uyku modundan çık", "Uyku modunu kapat",
        "U yan", "Uyan ve dediklerimi oku", "Uyan artık. Dediklerimi yap.", "Sabah erken uyandım.", "Çocuk uyandı mı?", "Uyanma", "Vega uyanma", "Uyanınca beni ara",
        "Yarın yedide uyan dedi", "Annem uyan diye bağırdı", "Uyan deyince cevap verecek", "Vega uyan deyince uyanıyor", "Vega uyan, deyince uyanıyor", "Vega uyuyor",
        "Vega uyan dersem uyanır", "Vega uyan diye bağırdım", "Vega uyan komutu çalışmıyor", "Vega uyan ve uyu komutları nasıl?", "Vega. Çocuk, uyan artık dedi.",
        "Vega nerede? Uyan artık!", "Uyanık ol", "Uyar", "Beni uyar", "Vega beni uyar", "Uyarı geldi", "Oyan", "Duyan var mı?", "Vega", "Vega orada mısın?", "Uyu",
        "Vega uyu", "Saat kaç?", "Telefon uyandı mı?", "Beni yedide uyandır", "", "Uyku modu",
        "Vex", "Vex uyuyor", "Vex uyanma", "Vex uyan deyince uyanıyor", "Vex uyan diye bağırdım", "Bekle uyan", "Tek uyan", "Pek uyan", "Peki uyan",
        "Vekil uyan", "Refleks uyan", "Faks uyan", "Verse uyan",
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
