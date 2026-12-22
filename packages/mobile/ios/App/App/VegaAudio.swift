import AVFoundation
import os

// Native twin of packages/ui/src/components/vega/vega-audio.ts: the same speech detector, pre-roll and
// playback lead, so the phone behaves like the web call it replaces.

let vegaMicSegmentSamples = 1_600
private let micSampleRate: Double = 16_000
private let playbackSampleRate: Double = 24_000

/// Root mean square of PCM16 samples, 0…1.
func vegaPcmLevel(_ samples: UnsafeBufferPointer<Int16>) -> Float {
    guard !samples.isEmpty else { return 0 }
    var sum: Float = 0
    for sample in samples {
        let value = Float(sample) / 32_768
        sum += value * value
    }
    return (sum / Float(samples.count)).squareRoot()
}

/// A few loud segments in a row start speech, a short quiet tail keeps it going; `strict` doubles the
/// threshold while Vega's own voice comes out of the speaker.
struct VegaSpeechDetector {
    private static let threshold: Float = 0.02
    private static let onsetSegments = 2
    private static let hangoverSegments = 4
    private var loudRun = 0
    private var quietRun = 0
    private var speaking = false

    mutating func push(level: Float, strict: Bool) -> Bool {
        if level >= Self.threshold * (strict ? 2 : 1) {
            loudRun += 1
            quietRun = 0
            if loudRun >= Self.onsetSegments { speaking = true }
        } else {
            loudRun = 0
            quietRun += 1
            if quietRun > Self.hangoverSegments { speaking = false }
        }
        return speaking
    }

    mutating func reset() {
        self = VegaSpeechDetector()
    }
}

/// Microphone segments held back while Vega is not listening: ~500 ms asleep, a few seconds once a wake is
/// on its way, so the first syllables survive the broker reconnecting to Gemini.
struct VegaPreRoll {
    private static let asleepSegments = 5
    private static let wakingSegments = 80
    private var segments: [Data] = []

    mutating func push(_ segment: Data, waking: Bool) {
        segments.append(segment)
        let limit = waking ? Self.wakingSegments : Self.asleepSegments
        if segments.count > limit { segments.removeFirst(segments.count - limit) }
    }

    mutating func drain() -> [Data] {
        defer { segments = [] }
        return segments
    }
}

/// Plays Vega's 24 kHz voice. Gemini streams at about real time with gaps up to ~1.5 s, so playback starts
/// 350 ms behind and doubles that lead (up to 1.2 s) whenever the queue runs dry mid-reply. Like the web
/// player it reads the queue off the audio clock: completion callbacks arrive an output latency late, so a
/// short gap would otherwise play as a stutter without ever growing the lead. Main thread only.
final class VegaPlayer {
    private static let startLead: TimeInterval = 0.35
    private static let maxLead: TimeInterval = 1.2
    private static let underrunWindow: TimeInterval = 1.5
    // The speaker's echo outlives the last sample a little.
    private static let tail: TimeInterval = 0.3
    // A buffer scheduled this close to the render position may already be late when the next cycle runs.
    private static let renderMargin: TimeInterval = 0.02

    let node = AVAudioPlayerNode()
    let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: playbackSampleRate, channels: 1, interleaved: false)!
    var onLevel: ((Float) -> Void)?
    var muted = false {
        didSet { if muted { flush() } }
    }

    private var lead = startLead
    /// Player time (seconds) where the queued audio ends; nil when nothing was queued since the last flush.
    private var queueEnd: TimeInterval?
    private var generation = 0
    private var pendingLevels = 0

    var isPlaying: Bool {
        guard let queueEnd, let now = playerNow() else { return false }
        return now < queueEnd + Self.tail
    }

    func enqueue(_ frame: Data) {
        guard !muted, frame.count >= 2, let (buffer, level) = makeBuffer(frame) else { return }
        guard let engine = node.engine, engine.isRunning else { return }
        if !node.isPlaying { node.play() }
        // Right after play() the node has not rendered yet and its clock still reads zero.
        let now = playerNow() ?? 0
        var startAt = queueEnd ?? 0
        if startAt <= now {
            if let queueEnd, now - queueEnd < Self.underrunWindow { lead = min(Self.maxLead, lead * 2) }
            startAt = now + lead
        } else if startAt < now + Self.renderMargin {
            startAt = now + Self.renderMargin
        }
        queueEnd = startAt + Double(buffer.frameLength) / playbackSampleRate
        schedule(buffer, at: startAt, level: level)
    }

    func flush() {
        generation += 1
        queueEnd = nil
        pendingLevels = 0
        if node.engine != nil { node.stop() }
        onLevel?(0)
    }

    private func playerNow() -> TimeInterval? {
        guard let renderTime = node.lastRenderTime, let playerTime = node.playerTime(forNodeTime: renderTime) else { return nil }
        return Double(playerTime.sampleTime) / playerTime.sampleRate
    }

    private func schedule(_ buffer: AVAudioPCMBuffer, at seconds: TimeInterval, level: Float) {
        pendingLevels += 1
        let generation = generation
        let rate = node.outputFormat(forBus: 0).sampleRate
        let when = AVAudioTime(sampleTime: AVAudioFramePosition(seconds * rate), atRate: rate)
        node.scheduleBuffer(buffer, at: when, options: [], completionCallbackType: .dataPlayedBack) { [weak self] _ in
            DispatchQueue.main.async {
                guard let self, self.generation == generation else { return }
                self.pendingLevels -= 1
                self.onLevel?(self.pendingLevels == 0 ? 0 : level)
            }
        }
    }

    private func makeBuffer(_ frame: Data) -> (AVAudioPCMBuffer, Float)? {
        let count = frame.count / 2
        guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count)),
              let channel = buffer.floatChannelData?[0] else { return nil }
        buffer.frameLength = AVAudioFrameCount(count)
        let level = frame.withUnsafeBytes { raw -> Float in
            let samples = raw.bindMemory(to: Int16.self)
            for index in 0..<count { channel[index] = Float(Int16(littleEndian: samples[index])) / 32_768 }
            return vegaPcmLevel(UnsafeBufferPointer(rebasing: samples[0..<count]))
        }
        return (buffer, level)
    }
}

/// The call's audio: the voice-chat session (hardware echo cancelling, keeps the app running in the
/// background and on the lock screen), the microphone as 100 ms PCM16 16 kHz segments and Vega's voice.
/// Survives phone calls, Siri and route changes by restarting the engine.
final class VegaAudioEngine {
    /// Main queue: one microphone segment (PCM16 LE) and its level.
    var onSegment: ((Data, Float) -> Void)?
    var onInterruption: ((Bool) -> Void)?
    let player = VegaPlayer()

    private let engine = AVAudioEngine()
    private let micFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: micSampleRate, channels: 1, interleaved: true)!
    private var converter: AVAudioConverter?
    private var carry: [Int16] = []
    private var observers: [NSObjectProtocol] = []
    private var running = false
    private let log = Logger(subsystem: "com.agft.openchamber", category: "VegaAudio")

    init() {
        engine.attach(player.node)
        engine.connect(player.node, to: engine.mainMixerNode, format: player.format)
    }

    static func requestMicrophone(_ completion: @escaping (Bool) -> Void) {
        let deliver: (Bool) -> Void = { granted in DispatchQueue.main.async { completion(granted) } }
        if #available(iOS 17.0, *) {
            AVAudioApplication.requestRecordPermission(completionHandler: deliver)
        } else {
            AVAudioSession.sharedInstance().requestRecordPermission(deliver)
        }
    }

    func start() throws {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetoothHFP])
        try session.setActive(true)
        observe()
        running = true
        try startEngine()
    }

    func stop() {
        running = false
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
        observers = []
        player.flush()
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        do {
            try AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        } catch {
            log.error("session stop failed: \(error.localizedDescription, privacy: .public)")
        }
    }

    private func startEngine() throws {
        let input = engine.inputNode
        // Toggling voice processing reconfigures the I/O unit and posts another configuration change.
        do {
            if !input.isVoiceProcessingEnabled { try input.setVoiceProcessingEnabled(true) }
        } catch {
            log.error("voice processing unavailable: \(error.localizedDescription, privacy: .public)")
        }
        input.removeTap(onBus: 0)
        let inputFormat = input.outputFormat(forBus: 0)
        if inputFormat.sampleRate > 0, inputFormat.channelCount > 0 {
            converter = AVAudioConverter(from: inputFormat, to: micFormat)
            carry = []
            let bufferSize = AVAudioFrameCount(inputFormat.sampleRate / 10)
            input.installTap(onBus: 0, bufferSize: bufferSize, format: inputFormat) { [weak self] buffer, _ in
                self?.capture(buffer)
            }
        } else {
            log.error("no microphone input")
        }
        engine.prepare()
        try engine.start()
    }

    /// After an interruption whose end never arrived (it can be lost while the app is suspended).
    func recoverIfNeeded() {
        guard running, !engine.isRunning else { return }
        restartEngine("recover")
    }

    private func restartEngine(_ cause: String) {
        guard running else { return }
        log.info("restart engine: \(cause, privacy: .public)")
        player.flush()
        engine.stop()
        do {
            try AVAudioSession.sharedInstance().setActive(true)
            try startEngine()
        } catch {
            log.error("engine restart failed: \(error.localizedDescription, privacy: .public)")
        }
    }

    /// Audio thread: converts to 16 kHz mono PCM16 and cuts 100 ms segments.
    private func capture(_ buffer: AVAudioPCMBuffer) {
        guard let converter else { return }
        let ratio = micSampleRate / buffer.format.sampleRate
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 16
        guard let output = AVAudioPCMBuffer(pcmFormat: micFormat, frameCapacity: capacity) else { return }
        var supplied = false
        var conversionError: NSError?
        converter.convert(to: output, error: &conversionError) { _, status in
            if supplied {
                status.pointee = .noDataNow
                return nil
            }
            supplied = true
            status.pointee = .haveData
            return buffer
        }
        guard conversionError == nil, let samples = output.int16ChannelData?[0] else { return }
        carry.append(contentsOf: UnsafeBufferPointer(start: samples, count: Int(output.frameLength)))
        while carry.count >= vegaMicSegmentSamples {
            let segment = Array(carry.prefix(vegaMicSegmentSamples))
            carry.removeFirst(vegaMicSegmentSamples)
            let level = segment.withUnsafeBufferPointer(vegaPcmLevel)
            let data = segment.withUnsafeBufferPointer { Data(buffer: $0) }
            DispatchQueue.main.async { [weak self] in self?.onSegment?(data, level) }
        }
    }

    private func observe() {
        let center = NotificationCenter.default
        observers = [
            center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
                guard let self,
                      let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                      let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
                self.onInterruption?(type == .began)
                if type == .began {
                    self.player.flush()
                } else {
                    self.restartEngine("interruption ended")
                }
            },
            center.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
                // A change the engine survived (e.g. AirPods connecting) must not cut Vega off mid-sentence.
                guard let self, !self.engine.isRunning else { return }
                self.restartEngine("configuration change")
            },
            center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: .main) { [weak self] _ in
                self?.restartEngine("media services reset")
            },
            center.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { [weak self] _ in
                let outputs = AVAudioSession.sharedInstance().currentRoute.outputs.map(\.portType.rawValue)
                self?.log.info("route \(outputs.joined(separator: ","), privacy: .public)")
            },
        ]
    }
}
