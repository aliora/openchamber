import AVFoundation
import Testing
@testable import Vega

struct SoundPlanTests {
    private var plan = SoundPlan()
    private let speaker = SoundPlan.Output(kind: .phone, id: "Speaker")
    private let music = SoundPlan.Output(kind: .bluetoothMusic, id: "AA:BB:CC-tacl")
    private let handsFree = SoundPlan.Output(kind: .bluetoothCall, id: "AA:BB:CC-tsco")

    @Test func headphonesSoundLikeMusic() {
        #expect(plan.setup(on: music, cancelsEcho: false) == .media)
        #expect(plan.setup(on: handsFree, cancelsEcho: false) == .media)
        #expect(plan.setup(on: .init(kind: .headphones, id: "wired"), cancelsEcho: false) == .media)
    }

    @Test func theSpeakerNeedsItsEchoCancelled() {
        #expect(plan.setup(on: speaker, cancelsEcho: false) == .call)
        #expect(plan.setup(on: speaker, cancelsEcho: true) == .media)
        #expect(plan.setup(on: .init(kind: .other, id: "car"), cancelsEcho: false) == .call)
    }

    @Test mutating func anOutputThatEchoesStaysInTheCallSetup() {
        plan.echoes(music)
        #expect(plan.setup(on: music, cancelsEcho: false) == .call)
        #expect(plan.setup(on: handsFree, cancelsEcho: false) == .call)
        plan.startOver()
        #expect(plan.setup(on: handsFree, cancelsEcho: false) == .call)
        #expect(plan.setup(on: .init(kind: .bluetoothMusic, id: "DD:EE:FF-tacl"), cancelsEcho: false) == .media)
    }

    @Test mutating func aSpeakerWhoseEchoComesThroughGetsTheVoiceProcessor() {
        plan.echoes(speaker)
        #expect(plan.setup(on: speaker, cancelsEcho: true) == .call)
    }

    @Test mutating func aHandsFreeOnlyHeadsetIsTriedAgainInTheNextCall() {
        plan.cannotPlayMusic(handsFree)
        #expect(plan.setup(on: handsFree, cancelsEcho: false) == .call)
        plan.startOver()
        #expect(plan.setup(on: handsFree, cancelsEcho: false) == .media)
    }
}

struct EchoWatchTests {
    /// Loudness of real speech, one value per 50 ms.
    private static let speech: [Float] = {
        let sound = try! Data(contentsOf: Bundle.main.url(forResource: "ask-to-repeat", withExtension: "pcm")!)
        let samples = sound.withUnsafeBytes { Array($0.bindMemory(to: Int16.self)) }
        let levels = stride(from: 0, to: samples.count - 1_199, by: 1_200).map { start in
            (samples[start..<start + 1_200].reduce(Float(0)) { $0 + pow(Float($1) / 32_768, 2) } / 1_200).squareRoot()
        }
        return (0..<200).map { levels[$0 % levels.count] }
    }()

    private func notices(vega: [Float], microphone: [Float]) -> Bool {
        var watch = EchoWatch()
        return zip(vega, microphone).contains { watch.hearsVega(microphone: $1, vega: $0) }
    }

    @Test(arguments: [0, 3, 6, 10]) func noticesALateEcho(delay: Int) {
        let echo = Self.speech.indices.map { index in
            0.5 * (index >= delay ? Self.speech[index - delay] : 0) + 0.15 * (index > delay ? Self.speech[index - delay - 1] : 0) + 0.004
        }
        #expect(notices(vega: Self.speech, microphone: echo))
    }

    @Test func silenceAndAFaintLeakAreNoEcho() {
        #expect(!notices(vega: Self.speech, microphone: Self.speech.map { _ in 0.002 }))
        #expect(!notices(vega: Self.speech, microphone: Self.speech.map { $0 * 0.02 }))
    }

    @Test func aPersonTalkingIsNoEcho() {
        #expect(!notices(vega: Self.speech, microphone: Self.speech.reversed()))
    }
}

@MainActor
struct VoicePlayerTests {
    private func engine(for player: VoicePlayer) throws -> AVAudioEngine {
        let engine = AVAudioEngine()
        try engine.enableManualRenderingMode(.offline, format: VoicePlayer.format, maximumFrameCount: 2_400)
        player.attach(to: engine)
        try engine.start()
        return engine
    }

    private func render(_ seconds: Double, _ engine: AVAudioEngine) throws -> [Float] {
        let buffer = AVAudioPCMBuffer(pcmFormat: VoicePlayer.format, frameCapacity: 2_400)!
        return try (0..<Int((seconds * 10).rounded())).flatMap { _ in
            let status = try engine.renderOffline(2_400, to: buffer)
            #expect(status == .success)
            return Array(UnsafeBufferPointer(start: buffer.floatChannelData![0], count: Int(buffer.frameLength)))
        }
    }

    /// A second whose loudness rises, so that what was played can be told from the rest.
    private var rising: Data {
        (0..<24_000).reduce(into: Data()) { data, index in withUnsafeBytes(of: Int16(index).littleEndian) { data.append(contentsOf: $0) } }
    }

    @Test(arguments: [false, true]) func goesOnWhereItWasOnAnotherEngine(paused: Bool) throws {
        let player = VoicePlayer()
        let first = try engine(for: player)
        player.enqueue(rising)
        let before = try render(0.8, first)
        if paused { player.pause() }
        player.hold()
        first.stop()
        first.detach(player.node)
        player.enqueue(rising)
        let second = try engine(for: player)
        player.release()
        if paused {
            let silence = try render(0.5, second)
            #expect(silence.allSatisfy { $0 == 0 })
            player.resume()
        }
        let after = try render(2.4, second).filter { $0 != 0 }
        #expect(abs((after.first ?? 0) - (before.last ?? 1)) < 0.01)
        #expect(abs(Double(before.filter { $0 != 0 }.count + after.count) - 48_000) < 300)
    }

    @Test func startsWithoutAnEngine() throws {
        let player = VoicePlayer()
        player.hold()
        player.enqueue(rising)
        let first = try engine(for: player)
        player.release()
        let heard = try render(1.4, first).filter { $0 != 0 }
        #expect(abs(heard.count - 24_000) < 300)
    }

    @Test func nothingIsLeftAfterAFlush() throws {
        let player = VoicePlayer()
        let first = try engine(for: player)
        player.enqueue(rising)
        player.hold()
        player.flush()
        first.stop()
        first.detach(player.node)
        let second = try engine(for: player)
        player.release()
        let silence = try render(1, second)
        #expect(silence.allSatisfy { $0 == 0 })
    }
}
