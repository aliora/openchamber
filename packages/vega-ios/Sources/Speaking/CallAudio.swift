import AVFoundation
import os
import UIKit

/// The sound of a call: the audio session, which keeps the app running behind the lock screen, the microphone and
/// Vega's voice. It follows headphones that come and go, and starts again after phone calls and Siri.
@MainActor
final class CallAudio {
    private static let bluetoothPatience = 25
    private static let mostSwitches = 4
    /// Speakers without a wire play later than they tell.
    private static let wirelessLatency: TimeInterval = 0.3

    let player = VoicePlayer()
    var onChunk: (AudioChunk) -> Void = { _ in }
    /// Whether the microphone rests because Vega speaks.
    var onDeaf: (Bool) -> Void = { _ in }
    /// Whether more of what she says is on its way.
    var isMidTurn: () -> Bool = { false }
    /// The microphone would hear Vega, so it rests while she speaks.
    private(set) var takesTurns = false

    private var engine = AVAudioEngine()
    private var plan = SoundPlan()
    private var setup = SoundPlan.Setup.media
    private var echo = EchoWatch()
    private var observers: [NSObjectProtocol] = []
    private var arrival: Task<Void, Never>?
    private var switches = 0
    private var loudest: Float = 0
    private var latency: TimeInterval = 0
    private var isDeaf = false {
        didSet { if isDeaf != oldValue { onDeaf(isDeaf) } }
    }
    private var isRunning = false
    /// The user chose the phone's speaker although headphones are connected.
    private var prefersSpeaker = false
    private let session = AVAudioSession.sharedInstance()
    private let log = Logger(subsystem: AppIdentity.bundleId, category: "CallAudio")

    func start() throws {
        observe()
        isRunning = true
        prefersSpeaker = false
        plan.startOver()
        let before = output
        try configure(.media)
        try begin(with: before)
    }

    func stop() {
        isRunning = false
        observers.forEach(NotificationCenter.default.removeObserver)
        observers = []
        player.flush()
        stopEngine()
        (isDeaf, takesTurns) = (false, false)
        do {
            try session.setActive(false, options: .notifyOthersOnDeactivation)
        } catch {
            log.error("session stop failed: \(error.localizedDescription, privacy: .public)")
        }
    }

    /// The end of an interruption can get lost while the app is suspended.
    func recover() {
        guard isRunning, arrival == nil, !engine.isRunning else { return }
        restart()
    }

    // MARK: - Choosing the setup

    private var output: SoundPlan.Output {
        guard let port = session.currentRoute.outputs.first else { return .init(kind: .phone, id: "") }
        let kind: SoundPlan.Output.Kind = switch port.portType {
        case .builtInSpeaker, .builtInReceiver: .phone
        case .headphones, .usbAudio, .bluetoothLE: .headphones
        case .bluetoothA2DP: .bluetoothMusic
        case .bluetoothHFP: .bluetoothCall
        default: .other
        }
        return .init(kind: kind, id: port.uid)
    }

    private func begin(with output: SoundPlan.Output) throws {
        switches = 0
        try change(to: plan.setup(on: output), awaiting: output)
    }

    private func change(to next: SoundPlan.Setup, awaiting device: SoundPlan.Output) throws {
        switches += 1
        // Changing the session while the engine renders can block for many seconds.
        player.hold()
        stopEngine()
        try configure(next)
        try session.setActive(true)
        if prefersSpeaker { try? session.overrideOutputAudioPort(.speaker) }
        guard next == .media, device.isBluetooth, output.kind == .phone else { return try settle() }
        let time = UIApplication.shared.beginBackgroundTask()
        arrival = Task {
            for _ in 0..<Self.bluetoothPatience where !Task.isCancelled && output.kind == .phone {
                try? await Task.sleep(for: .milliseconds(100))
            }
            if !Task.isCancelled {
                arrival = nil
                if output.kind == .phone { plan.cannotPlayMusic(device) }
                attempt { try settle() }
            }
            UIApplication.shared.endBackgroundTask(time)
        }
    }

    /// The route is known only once the session is active, and it may ask for the other setup.
    private func settle() throws {
        let output = output
        let wanted = plan.setup(on: output)
        guard wanted != setup else { return try startEngine() }
        if switches < Self.mostSwitches { return try change(to: wanted, awaiting: output) }
        plan.cannotPlayMusic(output)
        if setup == .media { try configure(.call) }
        try startEngine()
    }

    private func noteChoice(_ reason: UInt?) {
        switch reason.flatMap(AVAudioSession.RouteChangeReason.init) {
        case .override: prefersSpeaker = output.kind == .phone
        case .newDeviceAvailable, .oldDeviceUnavailable: prefersSpeaker = false
        default: break
        }
    }

    private func routeChanged() {
        guard isRunning, arrival == nil, engine.isRunning else { return }
        let output = output
        let wanted = plan.setup(on: output)
        guard wanted != setup else {
            followOutput()
            return report("route changed")
        }
        switches = 0
        attempt { try change(to: wanted, awaiting: output) }
    }

    private func followOutput() {
        let output = output
        echo = EchoWatch()
        takesTurns = setup == .media && plan.takesTurns(on: output, cancelsEcho: session.isEchoCancelledInputEnabled)
        latency = max(session.outputLatency, output.kind == .phone ? 0 : Self.wirelessLatency)
    }

    private func configure(_ next: SoundPlan.Setup) throws {
        setup = next
        switch next {
        case .media:
            let options: AVAudioSession.CategoryOptions = [.defaultToSpeaker, .allowBluetoothA2DP]
            do {
                try session.setCategory(.playAndRecord, mode: .default, options: options.union(.bluetoothHighQualityRecording))
            } catch {
                log.error("no high quality recording: \(error.localizedDescription, privacy: .public)")
                try session.setCategory(.playAndRecord, mode: .default, options: options)
            }
            if session.isEchoCancelledInputAvailable { try? session.setPrefersEchoCancelledInput(true) }
        case .call:
            try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetoothHFP])
        }
        try? session.setPreferredSampleRate(48_000)
    }

    // MARK: - The engine

    /// A new engine each time: one that ran with the voice processor keeps its formats.
    private func startEngine() throws {
        engine = AVAudioEngine()
        player.attach(to: engine)
        let input = engine.inputNode
        if setup == .call {
            do {
                try input.setVoiceProcessingEnabled(true)
                input.voiceProcessingOtherAudioDuckingConfiguration = .init(enableAdvancedDucking: false, duckingLevel: .min)
            } catch {
                log.error("voice processing unavailable: \(error.localizedDescription, privacy: .public)")
            }
        }
        let format = input.outputFormat(forBus: 0)
        if format.sampleRate > 0, format.channelCount > 0, let chunker = AudioChunker(from: format) {
            input.installTap(onBus: 0, bufferSize: AVAudioFrameCount(format.sampleRate / 20), format: format,
                             block: Self.tap(chunker) { [weak self] in self?.hear($0, recorded: $1) })
        } else {
            log.error("no microphone input")
        }
        engine.prepare()
        try engine.start()
        followOutput()
        player.release()
        report("engine started")
    }

    private func stopEngine() {
        arrival?.cancel()
        arrival = nil
        guard player.node.engine === engine else { return }
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        engine.detach(player.node)
    }

    /// Built outside the main actor, because the engine calls it on the audio thread.
    private nonisolated static func tap(_ chunker: AudioChunker, deliver: @escaping @MainActor ([AudioChunk], TimeInterval) -> Void) -> AVAudioNodeTapBlock {
        { buffer, _ in
            let recorded = CACurrentMediaTime()
            let chunks = chunker.push(buffer)
            DispatchQueue.main.async { deliver(chunks, recorded) }
        }
    }

    private func hear(_ chunks: [AudioChunk], recorded: TimeInterval) {
        for (index, chunk) in chunks.enumerated() {
            let age = Double(chunks.count - 1 - index) * chunk.seconds
            let ear = ear(for: CACurrentMediaTime() - recorded + age + chunk.seconds)
            isDeaf = ear == .closed
            if ear != .open {
                if ear == .settling { onChunk(chunk.silenced) }
                continue
            }
            let isAudible = player.isAudible
            guard setup == .media, isAudible else {
                loudest = max(loudest, isAudible ? 0 : chunk.level)
                onChunk(chunk)
                continue
            }
            if echo.hearsVega(microphone: chunk.level, vega: player.level(secondsAgo: age)) {
                log.notice("the microphone hears Vega")
                plan.echoes(output)
                return followOutput()
            }
            // Until it is clear that this output does not echo, Vega's own voice must not cut her off.
            onChunk(echo.isSure ? chunk : chunk.silenced)
        }
    }

    /// `age`: how long ago the sound began. Who made her pause has the floor.
    private func ear(for age: TimeInterval) -> TurnTaking.Ear {
        guard takesTurns, !player.isPaused else { return .open }
        return TurnTaking.ear(sinceVoice: player.silence - age, isMidTurn: isMidTurn(), latency: latency)
    }

    private func restart() {
        guard isRunning else { return }
        attempt { try begin(with: output) }
    }

    private func attempt(_ work: () throws -> Void) {
        do {
            try work()
        } catch {
            log.error("engine restart failed: \(error.localizedDescription, privacy: .public)")
            player.flush()
            player.release()
        }
    }

    private func report(_ event: String) {
        let route = session.currentRoute
        let microphone = route.inputs.first
        let input = engine.inputNode
        let facts = [
            "setup=\(setup.rawValue)", "takesTurns=\(takesTurns)", "latency=\(session.outputLatency)", "mode=\(session.mode.rawValue)",
            "in=\(microphone?.portType.rawValue ?? "none")", "out=\(route.outputs.first?.portType.rawValue ?? "none")",
            "hardware=\(Int(session.sampleRate))", "inputRate=\(Int(input.outputFormat(forBus: 0).sampleRate))",
            "outputRate=\(Int(engine.outputNode.outputFormat(forBus: 0).sampleRate))",
            "voiceProcessing=\(input.isVoiceProcessingEnabled)", "echoCancelledInput=\(session.isEchoCancelledInputEnabled)",
            "highQualityBluetooth=\(microphone?.bluetoothMicrophoneExtension?.highQualityRecording.isEnabled ?? false)",
            "volume=\(session.outputVolume)", "loudestBefore=\(loudest)",
        ].joined(separator: " ")
        loudest = 0
        log.notice("\(event, privacy: .public): \(facts, privacy: .public)")
    }

    private func observe() {
        func on(_ name: Notification.Name, _ react: @escaping @MainActor (Notification) -> Void) {
            observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { note in
                MainActor.assumeIsolated { react(note) }
            })
        }
        on(AVAudioSession.interruptionNotification) { [weak self] note in
            let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            guard raw == AVAudioSession.InterruptionType.began.rawValue else { self?.restart(); return }
            self?.player.flush()
            self?.isDeaf = false
        }
        on(AVAudioSession.routeChangeNotification) { [weak self] note in
            self?.noteChoice(note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt)
            self?.routeChanged()
        }
        // The engine survives some changes; those must not cut Vega off.
        on(.AVAudioEngineConfigurationChange) { [weak self] _ in self?.recover() }
        on(AVAudioSession.mediaServicesWereResetNotification) { [weak self] _ in self?.restart() }
    }
}
