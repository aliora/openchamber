import AVFoundation

/// Plays Vega's voice. It starts a little behind the stream and doubles that lead whenever the stream falls behind, so
/// one gap is heard once. Reads the queue off the audio clock, because completion callbacks arrive late.
@MainActor
final class VoicePlayer {
    private static let startLead: TimeInterval = 0.35
    private static let maxLead: TimeInterval = 1.2
    private static let underrunWindow: TimeInterval = 1.5
    /// The speaker's echo outlives the last sample a little.
    private static let tail: TimeInterval = 0.3
    /// A buffer this close to the render position may already be late when the next cycle runs.
    private static let renderMargin: TimeInterval = 0.02

    nonisolated static let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 24_000, channels: 1, interleaved: false)!

    let node = AVAudioPlayerNode()
    var onLevel: (Float) -> Void = { _ in }
    var muted = false {
        didSet { if muted { flush() } }
    }
    private(set) var isPaused = false

    private var lead = startLead
    /// Where the queued audio ends on the player's clock; nil when nothing was queued since the last flush.
    private var queueEnd: TimeInterval?
    private var held: [Data] = []
    private var generation = 0
    private var pendingLevels = 0

    var isAudible: Bool {
        guard !isPaused, let queueEnd, let now else { return false }
        return now < queueEnd + Self.tail
    }

    func enqueue(_ frame: Data) {
        guard !muted, let engine = node.engine, engine.isRunning else { return }
        guard !isPaused else { return held.append(frame) }
        guard let (buffer, level) = Self.buffer(frame) else { return }
        if !node.isPlaying { node.play() }
        // Right after play() the node has not rendered yet and its clock still reads zero.
        let now = now ?? 0
        var start = queueEnd ?? 0
        if start <= now {
            if let queueEnd, now - queueEnd < Self.underrunWindow { lead = min(Self.maxLead, lead * 2) }
            start = now + lead
        } else {
            start = max(start, now + Self.renderMargin)
        }
        queueEnd = start + Double(buffer.frameLength) / Self.format.sampleRate
        schedule(buffer, at: start, level: level)
    }

    /// Silence at once, keeping the rest: the sound that caused it may turn out to be a cough.
    func pause() {
        guard isAudible else { return }
        isPaused = true
        node.pause()
        onLevel(0)
    }

    func resume() {
        guard isPaused else { return }
        isPaused = false
        node.play()
        let waiting = held
        held = []
        waiting.forEach(enqueue)
    }

    func flush() {
        generation += 1
        (queueEnd, isPaused, held, pendingLevels) = (nil, false, [], 0)
        if node.engine != nil { node.stop() }
        onLevel(0)
    }

    private var now: TimeInterval? {
        guard let rendered = node.lastRenderTime, let time = node.playerTime(forNodeTime: rendered) else { return nil }
        return Double(time.sampleTime) / time.sampleRate
    }

    private func schedule(_ buffer: AVAudioPCMBuffer, at seconds: TimeInterval, level: Float) {
        pendingLevels += 1
        let generation = generation
        let rate = node.outputFormat(forBus: 0).sampleRate
        let when = AVAudioTime(sampleTime: AVAudioFramePosition(seconds * rate), atRate: rate)
        node.scheduleBuffer(buffer, at: when, options: [], completionCallbackType: .dataPlayedBack) { [weak self] _ in
            Task { @MainActor in self?.played(level: level, generation: generation) }
        }
    }

    private func played(level: Float, generation: Int) {
        guard self.generation == generation else { return }
        pendingLevels -= 1
        onLevel(pendingLevels == 0 ? 0 : level)
    }

    private static func buffer(_ frame: Data) -> (AVAudioPCMBuffer, Float)? {
        let count = frame.count / 2
        guard count > 0, let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count)),
              let channel = buffer.floatChannelData?[0] else { return nil }
        buffer.frameLength = AVAudioFrameCount(count)
        var sum: Float = 0
        frame.withUnsafeBytes { raw in
            for index in 0..<count {
                let sample = Float(Int16(littleEndian: raw.loadUnaligned(fromByteOffset: index * 2, as: Int16.self))) / 32_768
                channel[index] = sample
                sum += sample * sample
            }
        }
        return (buffer, (sum / Float(count)).squareRoot())
    }
}
