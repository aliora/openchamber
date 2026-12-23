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
        return turns.ended(text, id: id, at: start + offset + 1)
    }

    @Test mutating func aNewSentenceIsAnnouncedWithItsFirstWords() {
        #expect(turns.began(id: "a", at: start) == nil)
        #expect(utterance(turns.heard("Merhaba", id: "a"))?.final == false)
        #expect(utterance(turns.ended("Merhaba.", id: "a"))?.0.text == "Merhaba.")
    }

    @Test mutating func goingOnIsAnnouncedAtOnce() throws {
        _ = say("Bana şunu", id: "a")
        let message = try #require(utterance(turns.began(id: "b", at: start + 1.9)))
        #expect(message.0.continues == "a" && message.0.text.isEmpty && !message.final)
    }

    @Test mutating func aHeardAnswerEndsTheTurn() {
        _ = say("Saat kaç", id: "a")
        turns.received(line("x", "assistant", "Bakıyorum", source: "ack", turn: "a"))
        #expect(turns.began(id: "b", at: start + 2) != nil)
        turns.received(line("y", "assistant", "Üç", final: false, source: "talker", turn: "a"))
        #expect(turns.began(id: "c", at: start + 2) == nil)
        turns.received(line("y", "assistant", "", source: "talker", turn: "a"))
        #expect(turns.began(id: "d", at: start + 2) != nil)
        #expect(turns.began(id: "e", at: start + 60) == nil)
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
    private func permission(_ id: String = "i1", irreversible: Bool) -> PendingItem {
        PendingItem(id: id, jobId: "j", kind: "permission", title: "Sil", irreversible: irreversible)
    }

    private func approval(_ identity: Identity, sent: @escaping (ClientMessage) -> Void) -> Approval {
        let approval = Approval { _ in identity }
        approval.send = { sent($0); return true }
        return approval
    }

    @Test(arguments: [Identity.refused, .unprotected])
    func irreversibleNeedsFaceID(_ identity: Identity) async {
        var sent = 0
        let approval = approval(identity) { _ in sent += 1 }
        approval.pendingChanged(permission(irreversible: true))
        await approval.approve(always: false)
        await approval.approve(always: true)
        #expect(sent == 0 && approval.item != nil)
        approval.deny()
        #expect(sent == 1 && approval.item == nil)
    }

    @Test func everyRequestAsksAgain() async {
        var asked = 0
        let approval = Approval { _ in asked += 1; return .confirmed }
        approval.send = { _ in true }
        for id in ["i1", "i2"] {
            approval.pendingChanged(permission(id, irreversible: true))
            await approval.approve(always: false)
        }
        #expect(asked == 2)
    }

    @Test func oneGlanceNeverApprovesTheNextRequest() async {
        var sent = 0
        var swap: () -> Void = {}
        let approval = Approval { _ in swap(); return .confirmed }
        approval.send = { _ in sent += 1; return true }
        swap = { approval.pendingChanged(self.permission("i2", irreversible: true)) }
        approval.pendingChanged(permission("i1", irreversible: true))
        await approval.approve(always: false)
        #expect(sent == 0 && approval.item?.id == "i2" && approval.phase == .idle)
    }

    @Test func anIrreversibleRequestIsNeverApprovedForGood() async {
        var sent: [ClientMessage] = []
        let approval = approval(.confirmed) { sent.append($0) }
        approval.pendingChanged(permission(irreversible: true))
        #expect(!approval.offersAlways)
        await approval.approve(always: true)
        guard case .approve(_, approved: true)? = sent.first else { Issue.record("sent \(sent)"); return }
    }

    @Test func aFailedAnswerBringsTheCardBack() async {
        let approval = approval(.confirmed) { _ in }
        approval.pendingChanged(permission(irreversible: false))
        await approval.approve(always: false)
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

    @Test func tellsWhichSentenceGoesOn() throws {
        let message = ClientMessage.utterance(Utterance(id: "b", text: "", startedAt: Date() - 0.2, continues: "a"), final: false)
        let body = try #require(JSONSerialization.jsonObject(with: Data(message.json.utf8)) as? [String: Any])
        #expect(body["continues"] as? String == "a" && body["final"] as? Bool == false)
        #expect((200...400).contains(try #require(body["startedAgoMs"] as? Int)))
    }
}
