import Foundation
import Testing
@testable import Vega

private func line(_ id: String, _ role: String = "assistant", _ text: String = "metin", final: Bool = true, source: String? = nil,
                  turn: String? = nil, at: Double? = nil) -> Line {
    Line(id: id, role: role, text: text, final: final, source: source, turn: turn, at: at)
}

struct SpokenTurnsTests {
    private var turns = SpokenTurns()
    private let start = Date()

    private func utterance(_ message: ClientMessage?) -> (Utterance, final: Bool)? {
        if case .utterance(let utterance, let final)? = message { return (utterance, final) }
        return nil
    }

    private mutating func say(_ text: String, id: String, at offset: TimeInterval = 0) -> ClientMessage? {
        _ = turns.began(id: id, at: start + offset)
        _ = turns.heard(text, id: id)
        return turns.ended(text, id: id)
    }

    @Test mutating func everySentenceIsAnnouncedBeforeItsWords() throws {
        let message = try #require(utterance(turns.began(id: "a", at: start)))
        #expect(message.0.text.isEmpty && !message.final)
        #expect(utterance(turns.heard("Merhaba", id: "a"))?.final == false)
        #expect(utterance(turns.ended("Merhaba.", id: "a"))?.0.text == "Merhaba.")
    }

    @Test mutating func aCoughLetsTheHostGoOn() throws {
        _ = say("Bana şunu", id: "a")
        _ = turns.began(id: "b", at: start + 1.5)
        let message = try #require(utterance(turns.silent(id: "b")))
        #expect(message.final && message.0.text.isEmpty)
        #expect(turns.ended("", id: "b") == nil)
        #expect(turns.undelivered.map(\.id) == ["a"])
    }

    @Test mutating func keepsSentencesUntilTheHostShowsThem() {
        _ = say("Bir", id: "a")
        _ = say("iki", id: "b", at: 1.5)
        #expect(turns.undelivered.map(\.id) == ["a", "b"])
        turns.received(line("said-b", "user", "Bir iki", final: false))
        #expect(turns.undelivered.count == 2)
        turns.received(line("said-b", "user", "Bir iki"))
        #expect(turns.undelivered.map(\.id) == ["a"])
        turns.received(line("said-a", "user", ""))
        #expect(turns.undelivered.isEmpty)
    }
}

struct ChatTests {
    @Test func updatesWithdrawsAndRestores() {
        var chat = Chat()
        chat.receive(line("a", "user", "Mer", final: false, at: 1))
        chat.receive(line("a", "user", "Merhaba", at: 5))
        #expect(chat.lines == [line("a", "user", "Merhaba", at: 1)])
        chat.receive(line("a", "user", ""))
        #expect(chat.lines.isEmpty)
        chat.receive(line("b"))
        chat.receive(line("c", final: false))
        chat.restore([line("a"), line("b")])
        #expect(chat.lines.map(\.id) == ["a", "b", "c"])
        chat.dropUnfinished()
        #expect(chat.lines.map(\.id) == ["a", "b"])
    }

    @Test func jobsStandWhereTheyBegan() {
        var chat = Chat()
        chat.restore([line("a", at: 10), line("b", at: 30)])
        chat.jobs = [Job(id: "late", hostLabel: "", sessionId: "", title: "", status: "running", startedAt: 40),
                     Job(id: "early", hostLabel: "", sessionId: "", title: "", status: "done", startedAt: 20)]
        #expect(chat.entries.map(\.id) == ["line:a", "job:early", "line:b", "job:late"])
    }
}

@MainActor
struct ApprovalTests {
    private static let mail = PendingItem.Today(recipients: ["a@example.com"])

    private func permission(_ id: String = "i1", irreversible: Bool = true, today: PendingItem.Today? = nil) -> PendingItem {
        PendingItem(id: id, jobId: "j", kind: "permission", title: "Sil", irreversible: irreversible, today: today)
    }

    private func approval(_ identity: Identity, isOnScreen: Bool = true, sent: @escaping (String) -> Void) -> Approval {
        let approval = Approval(identify: { _ in identity }, isOnScreen: { isOnScreen })
        approval.send = { sent($0.json); return true }
        return approval
    }

    @Test(arguments: [Identity.refused, .unprotected])
    func nothingIsSentWithoutFaceID(_ identity: Identity) async {
        var sent: [String] = []
        let approval = approval(identity) { sent.append($0) }
        approval.pendingChanged(permission(today: Self.mail))
        await approval.approve()
        await approval.approve(.today)
        await approval.approveAloud("i1")
        #expect(sent.isEmpty && approval.item != nil)
        approval.deny()
        #expect(sent.count == 1 && sent[0].contains(#""decision":"deny""#) && approval.item == nil)
    }

    @Test func todayIsSentAfterFaceIDOnlyWhereTheHostOffersIt() async {
        var sent: [String] = []
        let approval = approval(.confirmed) { sent.append($0) }
        approval.pendingChanged(permission())
        await approval.approve(.today)
        await approval.approve(.always)
        #expect(sent.isEmpty && approval.widerScope == nil)
        approval.pendingChanged(permission("i2", today: Self.mail))
        await approval.approve(.today)
        #expect(sent == [#"{"decision":"approve","itemId":"i2","jobId":"j","method":"faceid","scope":"today","type":"approve"}"#])
    }

    @Test func aSpokenYesAsksForFaceIDAndOnlyForTheCardOnScreen() async {
        var sent: [String] = []
        let approval = approval(.confirmed) { sent.append($0) }
        approval.pendingChanged(permission())
        await approval.approveAloud("another")
        #expect(sent.isEmpty)
        await approval.approveAloud("i1")
        #expect(sent.count == 1 && !sent[0].contains("scope"))
    }

    @Test func aLockedPhoneLeavesTheCardWaiting() async {
        var sent = 0
        let approval = approval(.confirmed, isOnScreen: false) { _ in sent += 1 }
        approval.pendingChanged(permission())
        await approval.approveAloud("i1")
        await approval.approve()
        #expect(sent == 0 && approval.item != nil && approval.phase == .idle)
    }

    @Test func everyRequestAsksAgain() async {
        var asked = 0
        let approval = Approval(identify: { _ in asked += 1; return .confirmed }, isOnScreen: { true })
        approval.send = { _ in true }
        for id in ["i1", "i2"] {
            approval.pendingChanged(permission(id))
            await approval.approve()
        }
        #expect(asked == 2)
    }

    @Test func oneGlanceNeverApprovesTheNextRequest() async {
        var sent = 0
        var swap: () -> Void = {}
        let approval = Approval(identify: { _ in swap(); return .confirmed }, isOnScreen: { true })
        approval.send = { _ in sent += 1; return true }
        swap = { approval.pendingChanged(self.permission("i2")) }
        approval.pendingChanged(permission("i1"))
        await approval.approve()
        #expect(sent == 0 && approval.item?.id == "i2" && approval.phase == .idle)
    }

    @Test func aFailedAnswerBringsTheCardBack() async {
        let approval = approval(.confirmed) { _ in }
        approval.pendingChanged(permission(irreversible: false))
        await approval.approve()
        #expect(approval.item == nil)
        approval.answerFailed("i1")
        #expect(approval.item?.id == "i1" && approval.phase == .refused)
    }
}

struct ProtocolTests {
    @Test func readsTheHost() throws {
        guard case .history(let lines)? = ServerMessage(#"{"type":"history","lines":[{"id":"a","role":"assistant","text":"x","final":true,"page":{"html":5}},{"id":"b","role":"user","text":"y","final":true,"page":{"html":"<p>"}}]}"#) else {
            Issue.record("no history"); return
        }
        #expect(lines.map { $0.page?.html } == [nil, "<p>"])
        guard case .pending(nil)? = ServerMessage(#"{"type":"pending","item":null}"#) else { Issue.record("no pending"); return }
        #expect(ServerMessage(#"{"type":"from-the-future"}"#) == nil)
        #expect(ServerMessage("garbage") == nil)
    }

    @Test func tellsANapFromAHostThatKnowsNone() throws {
        func state(_ nap: String) throws -> StateMessage {
            guard case .state(let state)? = ServerMessage(#"{"type":"state","state":"asleep","voiceAvailable":true\#(nap)}"#) else { throw CancellationError() }
            return state
        }
        #expect(try !state("").canNap)
        let awake = try state(#","nap":null"#)
        #expect(awake.canNap && awake.nap == nil)
        #expect(try state(#","nap":{"since":1000,"until":2000}"#).nap?.end == Date(timeIntervalSince1970: 2))
        #expect(try state(#","nap":{"since":1000}"#).nap != nil)
    }

    @Test func tellsHowLongAgoASentenceBegan() throws {
        let message = ClientMessage.utterance(Utterance(id: "b", text: "", startedAt: Date() - 0.2), final: false)
        let body = try #require(JSONSerialization.jsonObject(with: Data(message.json.utf8)) as? [String: Any])
        #expect(body["final"] as? Bool == false)
        #expect((200...400).contains(try #require(body["startedAgoMs"] as? Int)))
    }
}
