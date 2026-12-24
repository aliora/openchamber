import Foundation
import Network
import Testing
@testable import Vega

@MainActor
private final class FakeEar: SentenceEar {
    var onEnd: (Result<String, HearingProblem>) -> Void = { _ in }
    let stage: HearingStages.Stage
    private(set) var sound = Data()
    private(set) var isFinished = false
    private(set) var isCancelled = false
    /// What it answers as soon as the sentence is over.
    var text: String?

    init(_ stage: HearingStages.Stage, text: String?) { (self.stage, self.text) = (stage, text) }

    func feed(_ sound: Data) { self.sound += sound }
    func finish() {
        isFinished = true
        if let text { Task { onEnd(.success(text)) } }
    }
    func cancel() { isCancelled = true; onEnd = { _ in } }
}

@MainActor
struct ServiceHearingTests {
    private final class World {
        var ears: [FakeEar] = []
        var texts: [HearingStages.Stage: String] = [.elevenLabs: "scribe", .google: "google"]
        var isAllowed = true
        var notes: [String?] = []
    }

    private let world = World()
    private let hearing: ServiceHearing
    private let quota = HearingProblem(account: true, reason: "ElevenLabs kotası bitti")

    init() {
        let world = world
        hearing = ServiceHearing(answerLimit: .milliseconds(100), isAllowed: { world.isAllowed }, open: { stage, _ in
            let ear = FakeEar(stage, text: world.texts[stage])
            world.ears.append(ear)
            return ear
        })
        hearing.onNote = { world.notes.append($0) }
    }

    private func say(_ id: String) async -> String? {
        hearing.begin(id: id)
        hearing.feed(Data([1]))
        hearing.somebodySpeaks()
        hearing.feed(Data([2]))
        return await hearing.finish()
    }

    @Test func theFirstServiceHearsTheWholeSentence() async {
        #expect(await say("a") == "scribe")
        #expect(world.ears.map(\.stage) == [.elevenLabs])
        #expect(world.ears[0].sound == Data([1, 2]))
        #expect(world.notes.isEmpty)
    }

    @Test func soundWithoutWordsStaysOnThePhone() async {
        hearing.begin(id: "a")
        hearing.feed(Data([1]))
        #expect(await hearing.finish() == nil)
        #expect(world.ears[0].sound.isEmpty)
        #expect(world.ears[0].isCancelled)
        #expect(hearing.stages.note == nil)
    }

    @Test func aFailureInTheMiddleHandsTheSoundToGoogle() async {
        hearing.begin(id: "a")
        hearing.feed(Data([1]))
        hearing.somebodySpeaks()
        world.ears[0].onEnd(.failure(quota))
        hearing.feed(Data([2]))
        #expect(await hearing.finish() == "google")
        #expect(world.ears[0].sound == Data([1]))
        #expect(world.ears[1].sound == Data([1, 2]))
        #expect(world.notes == ["Duyma: Google (ElevenLabs kotası bitti)"])
        #expect(await say("b") == "google")
        #expect(world.ears.map(\.stage) == [.elevenLabs, .google, .google])
    }

    @Test func aLateAnswerLeavesTheSentenceToThePhoneAndTheNextOneToGoogle() async {
        world.texts[.elevenLabs] = nil
        #expect(await say("a") == nil)
        #expect(world.ears.count == 1 && world.ears[0].isCancelled)
        #expect(await say("b") == "google")
    }

    @Test func bothFailingLeavesThePhone() async {
        hearing.begin(id: "a")
        hearing.somebodySpeaks()
        world.ears[0].onEnd(.failure(quota))
        world.ears[1].onEnd(.failure(.noAnswer(.google)))
        #expect(await hearing.finish() == nil)
        #expect(world.notes.last == "Duyma: telefon (ElevenLabs kotası bitti, Google cevap vermiyor)")
        #expect(await say("b") == nil)
        #expect(world.ears.count == 2)
    }

    @Test func aServiceThatHadToCatchUpIsNotBlamedForBeingLate() async {
        world.texts[.google] = nil
        hearing.begin(id: "a")
        hearing.somebodySpeaks()
        world.ears[0].onEnd(.failure(quota))
        #expect(await hearing.finish() == nil)
        #expect(hearing.stages.note == "Duyma: Google (ElevenLabs kotası bitti)")
    }

    @Test func aNapStopsTheSoundAtOnceAndOpensNothing() async {
        hearing.begin(id: "a")
        hearing.somebodySpeaks()
        world.isAllowed = false
        hearing.cancel()
        hearing.feed(Data([9]))
        #expect(world.ears[0].isCancelled && world.ears[0].sound.isEmpty)
        #expect(await say("b") == nil)
        #expect(world.ears.count == 1)
    }

    @Test func aNapWhileWaitingForTheAnswerDoesNotFallBackToGoogle() async {
        world.texts[.elevenLabs] = nil
        hearing.begin(id: "a")
        hearing.feed(Data([1]))
        hearing.somebodySpeaks()
        async let text = hearing.finish()
        await Task.yield()
        let late = world.ears[0].onEnd
        world.isAllowed = false
        hearing.cancel()
        late(.failure(quota))
        #expect(await text == nil)
        #expect(world.ears.map(\.stage) == [.elevenLabs])
        #expect(hearing.stages.note == nil)
    }

    @Test func aServiceThatFailsJustAsTheNapBeginsHandsNothingOver() async {
        hearing.begin(id: "a")
        hearing.feed(Data([1]))
        hearing.somebodySpeaks()
        world.isAllowed = false
        world.ears[0].onEnd(.failure(quota))
        hearing.feed(Data([2]))
        #expect(await hearing.finish() == nil)
        #expect(world.ears.count == 1)
        #expect(world.ears[0].sound == Data([1]))
    }

    @Test func theServicesAreBackAfterTheNap() async {
        world.isAllowed = false
        #expect(await say("a") == nil)
        #expect(world.ears.isEmpty)
        world.isAllowed = true
        #expect(await say("b") == "scribe")
        #expect(world.ears[0].sound == Data([1, 2]))
    }

    @Test func leavingWhileWaitingForTheAnswerEndsTheWait() async {
        world.texts[.elevenLabs] = nil
        hearing.begin(id: "a")
        hearing.somebodySpeaks()
        async let text = hearing.finish()
        await Task.yield()
        hearing.cancel()
        #expect(await text == nil)
        #expect(hearing.stages.note == nil)
    }
}

struct HearingStagesTests {
    private var stages = HearingStages()
    private let start = Date(timeIntervalSince1970: 0)
    private let quota = HearingProblem(account: true, reason: "ElevenLabs kotası bitti")

    @Test mutating func aDropPausesLongerEachTimeAndTheFirstChoiceReturns() {
        stages.failed(.elevenLabs, .noAnswer(.elevenLabs), at: start)
        #expect(stages.pick(at: start + 14) == .google)
        #expect(stages.pick(at: start + 15) == .elevenLabs)
        #expect(stages.note == "Duyma: Google (ElevenLabs cevap vermiyor)")
        stages.failed(.elevenLabs, .noAnswer(.elevenLabs), at: start + 15)
        #expect(stages.pick(at: start + 44) == .google)
        #expect(stages.pick(at: start + 45) == .elevenLabs)
        stages.worked(.elevenLabs)
        #expect(stages.note == nil)
    }

    @Test mutating func anAccountProblemIsTriedAgainRarely() {
        stages.failed(.elevenLabs, quota, at: start)
        #expect(stages.pick(at: start + 599) == .google)
        #expect(stages.pick(at: start + 600) == .elevenLabs)
        stages.forgetAccountProblems()
        #expect(stages.pick(at: start) == .elevenLabs)
    }
}

@MainActor
struct HearingAddressTests {
    @Test func eachAddressIsUsedOnceAndTheNextIsReady() async throws {
        var asked: [String] = []
        var address: HearingAddress!
        address = HearingAddress { id in
            asked.append(id)
            let url = URL(string: "wss://example.com/\(asked.count)")
            Task { address.receive(HearingAnswer(id: id, url: url)) }
            return true
        }
        address.renew()
        let first = try await address.spend()
        let second = try await address.spend()
        #expect(first != second)
        #expect(asked.count == 3)
        address.stop()
    }

    @Test func aRefusalIsNotKeptForTheNextSentence() async throws {
        var refuses = true
        var address: HearingAddress!
        let quota = HearingProblem(account: true, reason: "ElevenLabs kotası bitti")
        address = HearingAddress { id in
            let answer = refuses ? HearingAnswer(id: id, error: quota) : HearingAnswer(id: id, url: URL(string: "wss://example.com"))
            Task { address.receive(answer) }
            return true
        }
        await #expect(throws: quota) { try await address.spend() }
        try await Task.sleep(for: .milliseconds(50))
        refuses = false
        #expect(try await address.spend().absoluteString == "wss://example.com")
        address.stop()
    }
}

@MainActor
struct HearingAddressDuringANapTests {
    @Test func anAddressThatComesAfterTheStopIsNotUsedAndNoneIsAskedFor() async throws {
        var asked: [String] = []
        let address = HearingAddress { asked.append($0); return true }
        address.renew()
        address.stop()
        address.receive(HearingAnswer(id: asked[0], url: URL(string: "wss://example.com/old")))
        try await Task.sleep(for: .milliseconds(50))
        #expect(asked.count == 1)

        address.renew()
        #expect(asked.count == 2)
        address.receive(HearingAnswer(id: asked[1], url: URL(string: "wss://example.com/new")))
        #expect(try await address.spend().path == "/new")
        address.stop()
    }
}

/// Stands in for ElevenLabs on this machine and keeps every message it gets.
@MainActor
private final class FakeScribe {
    private let listener: NWListener
    private var connections: [NWConnection] = []
    private(set) var messages: [String] = []
    var isConnected: Bool { !connections.isEmpty }
    var url: URL { URL(string: "ws://127.0.0.1:\(listener.port!.rawValue)")! }

    init() async throws {
        let parameters = NWParameters.tcp
        parameters.requiredInterfaceType = .loopback
        parameters.defaultProtocolStack.applicationProtocols.insert(NWProtocolWebSocket.Options(), at: 0)
        listener = try NWListener(using: parameters)
        listener.newConnectionHandler = { [weak self] connection in
            MainActor.assumeIsolated {
                self?.connections.append(connection)
                connection.start(queue: .main)
                self?.read(connection)
            }
        }
        listener.start(queue: .main)
        try await wait { self.listener.port.map { $0.rawValue > 0 } ?? false }
    }

    func startSession() {
        let context = NWConnection.ContentContext(identifier: "text", metadata: [NWProtocolWebSocket.Metadata(opcode: .text)])
        connections.last?.send(content: Data(#"{"message_type":"session_started"}"#.utf8), contentContext: context, completion: .idempotent)
    }

    func stop() {
        connections.forEach { $0.cancel() }
        listener.cancel()
    }

    private func read(_ connection: NWConnection) {
        connection.receiveMessage { [weak self] data, _, _, error in
            MainActor.assumeIsolated {
                if let data, !data.isEmpty { self?.messages.append(String(decoding: data, as: UTF8.self)) }
                if error == nil, data != nil { self?.read(connection) }
            }
        }
    }
}

@MainActor
private func wait(until isTrue: () -> Bool) async throws {
    for _ in 0..<200 where !isTrue() { try await Task.sleep(for: .milliseconds(10)) }
    try #require(isTrue())
}

@MainActor
struct ScribeEarTests {
    @Test func whatWasSaidBeforeTheConnectionFollowsItsStart() async throws {
        let scribe = try await FakeScribe()
        let ear = ScribeEar { scribe.url }
        ear.feed(Data([1]))
        try await wait { scribe.isConnected }
        scribe.startSession()
        try await wait { scribe.messages.count == 1 }
        ear.feed(Data([2]))
        try await wait { scribe.messages.count == 2 }
        ear.cancel()
        scribe.stop()
    }

    @Test func aNapBeforeTheConnectionFetchesNoAddress() async throws {
        var asked = 0
        let ear = ScribeEar { asked += 1; throw CancellationError() }
        ear.feed(Data([1]))
        ear.cancel()
        try await Task.sleep(for: .milliseconds(50))
        #expect(asked == 0)
    }

    @Test func aNapWhileTheAddressIsOnItsWayOpensNoConnection() async throws {
        let scribe = try await FakeScribe()
        var isAsked = false
        let ear = ScribeEar {
            isAsked = true
            try? await Task.sleep(for: .milliseconds(50))
            return scribe.url
        }
        ear.feed(Data([1]))
        try await wait { isAsked }
        ear.cancel()
        try await Task.sleep(for: .milliseconds(200))
        #expect(!scribe.isConnected)
        scribe.stop()
    }

    @Test func aNapWhileConnectingSendsNoneOfTheSound() async throws {
        let scribe = try await FakeScribe()
        let ear = ScribeEar { scribe.url }
        ear.feed(Data([1]))
        try await wait { scribe.isConnected }
        ear.cancel()
        scribe.startSession()
        ear.feed(Data([2]))
        ear.finish()
        try await Task.sleep(for: .milliseconds(200))
        #expect(scribe.messages.isEmpty)
        scribe.stop()
    }
}

@MainActor
struct HostEarTests {
    @Test func theSoundGoesBetweenStartAndEnd() {
        var sent: [String] = []
        var heard: Result<String, HearingProblem>?
        let ear = HostEar(id: "a") { frame in
            switch frame {
            case .text(let text): sent.append(["start", "end", "cancel"].first { text.contains("hearing.\($0)") } ?? text)
            case .binary(let data): sent.append("\(data.count)")
            }
            return true
        }
        ear.onEnd = { heard = $0 }
        ear.feed(Data([1, 2]))
        ear.finish()
        ear.receive(HearingAnswer(id: "b", text: "başka"))
        #expect(heard == nil)
        ear.receive(HearingAnswer(id: "a", text: "Merhaba."))
        #expect(sent == ["start", "2", "end"])
        #expect((try? heard?.get()) == "Merhaba.")
    }
}
