import AVFoundation
import os

/// The sound of a call: the voice chat session, which cancels Vega's echo and keeps the app running behind the lock
/// screen, the microphone and Vega's voice. It starts the engine again after phone calls, Siri and new headphones.
@MainActor
final class CallAudio {
    let player = VoicePlayer()
    var onChunk: (AudioChunk) -> Void = { _ in }

    private let engine = AVAudioEngine()
    private var observers: [NSObjectProtocol] = []
    private var isRunning = false
    private let log = Logger(subsystem: AppIdentity.bundleId, category: "CallAudio")

    init() {
        engine.attach(player.node)
        engine.connect(player.node, to: engine.mainMixerNode, format: VoicePlayer.format)
    }

    func start() throws {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetoothHFP])
        try session.setActive(true)
        observe()
        isRunning = true
        try startEngine()
    }

    func stop() {
        isRunning = false
        observers.forEach(NotificationCenter.default.removeObserver)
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

    /// The end of an interruption can get lost while the app is suspended.
    func recover() {
        guard isRunning, !engine.isRunning else { return }
        restart()
    }

    private func startEngine() throws {
        let input = engine.inputNode
        do {
            if !input.isVoiceProcessingEnabled { try input.setVoiceProcessingEnabled(true) }
        } catch {
            log.error("voice processing unavailable: \(error.localizedDescription, privacy: .public)")
        }
        input.removeTap(onBus: 0)
        let format = input.outputFormat(forBus: 0)
        if format.sampleRate > 0, format.channelCount > 0, let chunker = AudioChunker(from: format) {
            input.installTap(onBus: 0, bufferSize: AVAudioFrameCount(format.sampleRate / 20), format: format,
                             block: Self.tap(chunker) { [weak self] chunk in self?.onChunk(chunk) })
        } else {
            log.error("no microphone input")
        }
        engine.prepare()
        try engine.start()
    }

    /// Built outside the main actor, because the engine calls it on the audio thread.
    private nonisolated static func tap(_ chunker: AudioChunker, deliver: @escaping @MainActor (AudioChunk) -> Void) -> AVAudioNodeTapBlock {
        { buffer, _ in
            let chunks = chunker.push(buffer)
            DispatchQueue.main.async { chunks.forEach(deliver) }
        }
    }

    private func restart() {
        guard isRunning else { return }
        player.flush()
        engine.stop()
        do {
            try AVAudioSession.sharedInstance().setActive(true)
            try startEngine()
        } catch {
            log.error("engine restart failed: \(error.localizedDescription, privacy: .public)")
        }
    }

    private func observe() {
        func on(_ name: Notification.Name, from object: Any? = nil, _ react: @escaping @MainActor (Notification) -> Void) {
            observers.append(NotificationCenter.default.addObserver(forName: name, object: object, queue: .main) { note in
                MainActor.assumeIsolated { react(note) }
            })
        }
        on(AVAudioSession.interruptionNotification) { [weak self] note in
            let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            if raw == AVAudioSession.InterruptionType.began.rawValue { self?.player.flush() } else { self?.restart() }
        }
        // The engine survives some changes, such as AirPods connecting; those must not cut Vega off.
        on(.AVAudioEngineConfigurationChange, from: engine) { [weak self] _ in self?.recover() }
        on(AVAudioSession.mediaServicesWereResetNotification) { [weak self] _ in self?.restart() }
    }
}
