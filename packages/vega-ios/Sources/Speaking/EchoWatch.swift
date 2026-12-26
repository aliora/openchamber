import Foundation

/// Notices that the microphone hears Vega: its loudness then follows hers a moment later. Takes one pair per chunk.
struct EchoWatch {
    /// 2.5 s of Vega's voice.
    static let window = 50
    /// Bluetooth plays up to about half a second late.
    private static let longestDelay = 12
    private static let likeness: Float = 0.8
    /// What could cut Vega off, see `SentenceCutter`.
    private static let loud: Float = 0.03
    private static let loudShare = 0.1

    private var microphone: [Float] = []
    private var vega: [Float] = []

    /// Until then nobody knows whether this output echoes.
    var isSure: Bool { vega.count >= Self.window + Self.longestDelay }

    mutating func hearsVega(microphone level: Float, vega played: Float) -> Bool {
        microphone.append(level)
        vega.append(played)
        if vega.count > Self.window + Self.longestDelay {
            microphone.removeFirst()
            vega.removeFirst()
        }
        guard isSure else { return false }
        let heard = microphone.suffix(Self.window)
        guard Double(heard.count { $0 >= Self.loud }) >= Self.loudShare * Double(Self.window) else { return false }
        return (0...Self.longestDelay).contains { delay in
            Self.likeness(heard, vega.dropLast(delay).suffix(Self.window)) >= Self.likeness
        }
    }

    /// Pearson's correlation.
    private static func likeness(_ a: ArraySlice<Float>, _ b: ArraySlice<Float>) -> Float {
        let (meanA, meanB) = (a.reduce(0, +) / Float(a.count), b.reduce(0, +) / Float(b.count))
        var (both, squareA, squareB): (Float, Float, Float) = (0, 0, 0)
        for (x, y) in zip(a, b) {
            both += (x - meanA) * (y - meanB)
            squareA += (x - meanA) * (x - meanA)
            squareB += (y - meanB) * (y - meanB)
        }
        let size = (squareA * squareB).squareRoot()
        return size > 0 ? both / size : 0
    }
}
