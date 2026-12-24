import AVFoundation
import QuartzCore

/// Plays Vega's voice. It starts a little behind the stream and doubles that lead whenever the stream falls behind, so
/// one gap is heard once. Reads the queue off the audio clock, because completion callbacks arrive late.
@MainActor
final class VoicePlayer {
    private static let startLead: TimeInterval = 0.35
    private static let maxLead: TimeInterval = 1.2
    private static let underrunWindow: TimeInterval = 1.5
    /// The speaker's echo outlives the last sample a little.
    private static let tail: TimeInterval = 0.3
    /// Longer than any pause within a turn.
    private static let memory: TimeInterval = 3
    /// A buffer this close to the render position may already be late when the next cycle runs.
    private static let renderMargin: TimeInterval = 0.02

    nonisolated static let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 24_000, channels: 1, interleaved: false)!

    private struct Piece {
        let start: TimeInterval
        let sound: Data

        var end: TimeInterval { start + Double(sound.count / 2) / VoicePlayer.format.sampleRate }

        func offset(at time: TimeInterval) -> Int {
            min(max(0, Int((time - start) * VoicePlayer.format.sampleRate)) * 2, sound.count)
        }
    }

    private(set) var node = AVAudioPlayerNode()
    var onLevel: (Float) -> Void = { _ in }
    var muted = false {
        didSet { if muted { flush() } }
    }
    private(set) var isPaused = false

    private var lead = startLead
    /// Where the queued audio ends on the player's clock; nil when nothing was queued since the last flush.
    private var queueEnd: TimeInterval?
    private var pieces: [Piece] = []
    private var held: [Data] = []
    /// Set while the engine is being changed.
    private var isHolding = false
    /// The last known place on the player's clock, which cannot be read once the engine has stopped or the node pauses.
    private var position: TimeInterval = 0
    /// When Vega was cut off, on the clock of the machine.
    private var cutOff = -TimeInterval.infinity
    private var generation = 0
    private var pendingLevels = 0

    var isAudible: Bool {
        guard !isPaused, let queueEnd, let now else { return false }
        return now < queueEnd + Self.tail
    }

    /// How long Vega has not been heard; zero while she is.
    var silence: TimeInterval {
        guard !isPaused, let now, let piece = pieces.last(where: { $0.start <= now }) else { return CACurrentMediaTime() - cutOff }
        return max(0, now - piece.end)
    }

    func enqueue(_ frame: Data) {
        guard !muted else { return }
        guard !isPaused, !isHolding else { return held.append(frame) }
        guard let engine = node.engine, engine.isRunning else { return }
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
        pieces.removeAll { $0.end < now - Self.memory }
        let piece = Piece(start: start, sound: frame)
        pieces.append(piece)
        queueEnd = piece.end
        schedule(buffer, at: start, level: level)
    }

    /// Silence at once, keeping the rest: the sound that caused it may turn out to be a cough. `beforehand` also keeps
    /// what has not begun yet.
    func pause(beforehand: Bool = false) {
        guard !isPaused, beforehand || isAudible else { return }
        cutOff = CACurrentMediaTime() - silence
        position = now ?? position
        isPaused = true
        node.pause()
        onLevel(0)
    }

    func resume() {
        guard isPaused else { return }
        isPaused = false
        guard !isHolding, node.engine?.isRunning == true else { return }
        node.play()
        playHeld()
    }

    /// A new node for each engine: a used one goes on with the clock of the engine before.
    func attach(to engine: AVAudioEngine) {
        node = AVAudioPlayerNode()
        engine.attach(node)
        engine.connect(node, to: engine.mainMixerNode, format: Self.format)
    }

    /// Keeps what was not heard yet while the engine is changed.
    func hold() {
        guard !isHolding else { return }
        let position = now ?? position
        let unheard = pieces.filter { $0.end > position }.map { Data($0.sound.dropFirst($0.offset(at: position))) }
        let (wasPaused, waiting) = (isPaused, held)
        flush()
        (isPaused, isHolding, held) = (wasPaused, true, unheard + waiting)
    }

    func release() {
        guard isHolding else { return }
        isHolding = false
        if !isPaused { playHeld() }
    }

    /// How loud Vega was in the 50 ms before that moment.
    func level(secondsAgo: TimeInterval) -> Float {
        guard !isPaused, let now else { return 0 }
        position = now
        let end = now - secondsAgo
        return pieces.reduce(0) { loudest, piece in
            let sound = piece.sound.dropFirst(piece.offset(at: end - 0.05)).prefix(piece.offset(at: end) - piece.offset(at: end - 0.05))
            return max(loudest, Self.level(of: sound))
        }
    }

    private func playHeld() {
        let waiting = held
        held = []
        waiting.forEach(enqueue)
    }

    func flush() {
        generation += 1
        cutOff = CACurrentMediaTime() - silence
        (queueEnd, isPaused, pieces, held, pendingLevels, position) = (nil, false, [], [], 0, 0)
        if node.engine != nil { node.stop() }
        onLevel(0)
    }

    private var now: TimeInterval? {
        // Without an engine, or before it has rendered, reading or converting the time raises an exception.
        guard node.engine != nil, let rendered = node.lastRenderTime, rendered.isSampleTimeValid || rendered.isHostTimeValid,
              let time = node.playerTime(forNodeTime: rendered) else { return nil }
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
        frame.withUnsafeBytes { raw in
            for index in 0..<count {
                channel[index] = Float(Int16(littleEndian: raw.loadUnaligned(fromByteOffset: index * 2, as: Int16.self))) / 32_768
            }
        }
        return (buffer, level(of: frame))
    }

    private static func level(of sound: Data) -> Float {
        let count = sound.count / 2
        guard count > 0 else { return 0 }
        let sum = sound.withUnsafeBytes { raw in
            (0..<count).reduce(into: Float(0)) { sum, index in
                let sample = Float(Int16(littleEndian: raw.loadUnaligned(fromByteOffset: index * 2, as: Int16.self))) / 32_768
                sum += sample * sample
            }
        }
        return (sum / Float(count)).squareRoot()
    }
}
