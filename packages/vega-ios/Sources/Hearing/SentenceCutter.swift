import Foundation

/// Decides from the loudness and the recognised words where a sentence begins and ends.
struct SentenceCutter {
    enum Event: Equatable {
        case began
        /// Loud, but nobody has said a word so far. The sentence stays open: words may still come.
        case noise
        /// `loudSeconds` tells a sentence nobody could read from a cough.
        case ended(loudSeconds: TimeInterval)
    }

    private struct Sentence {
        let began: TimeInterval
        var lastLoud: TimeInterval
        var lastWords: TimeInterval?
        var isNoise = false
        var loudSeconds: TimeInterval
    }

    private static let quietest: Float = 0.015
    /// A loud room raises the threshold to this many times its own level.
    private static let aboveRoom: Float = 3
    private static let roomRatePerSecond: Float = 1
    private static let onset: TimeInterval = 0.09
    private static let endSilence: TimeInterval = 0.7
    private static let wordlessLimit: TimeInterval = 1.5
    /// Noise can hide the silence after a sentence; the words stop then.
    private static let stalledWordsLimit: TimeInterval = 2

    private var clock: TimeInterval = 0
    private var loudFor: TimeInterval = 0
    private var room: Float = 0
    private var sentence: Sentence?

    /// `vegaAudible` guards against what the echo canceller leaves of Vega's own voice.
    mutating func hear(level: Float, seconds: TimeInterval, vegaAudible: Bool) -> Event? {
        clock += seconds
        let isLoud = level >= max(Self.quietest, room * Self.aboveRoom) * (vegaAudible ? 2 : 1)
        if !vegaAudible, sentence.map(\.isNoise) ?? !isLoud {
            room += (level - room) * min(1, Self.roomRatePerSecond * Float(seconds))
        }
        guard var current = sentence else {
            loudFor = isLoud ? loudFor + seconds : 0
            guard loudFor >= Self.onset else { return nil }
            sentence = Sentence(began: clock - loudFor, lastLoud: clock, loudSeconds: loudFor)
            loudFor = 0
            return .began
        }
        if isLoud {
            current.lastLoud = clock
            current.loudSeconds += seconds
        }
        sentence = current
        let wordsStalled = current.lastWords.map { clock - $0 >= Self.stalledWordsLimit } ?? false
        if clock - current.lastLoud >= Self.endSilence || wordsStalled {
            sentence = nil
            return .ended(loudSeconds: current.loudSeconds)
        }
        if current.lastWords == nil, !current.isNoise, clock - current.began >= Self.wordlessLimit {
            sentence?.isNoise = true
            return .noise
        }
        return nil
    }

    mutating func wordsChanged() {
        sentence?.lastWords = clock
        sentence?.isNoise = false
    }

    mutating func reset() {
        sentence = nil
        loudFor = 0
    }
}
