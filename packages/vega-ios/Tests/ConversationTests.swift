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

struct NapNotesTests {
    private let file = URL.temporaryDirectory.appending(path: "nap-notes-\(UUID().uuidString).json")
    private func note(_ id: String, at ms: Double = 1000) -> Utterance { Utterance(id: id, text: "not \(id)", startedAt: Date(timeIntervalSince1970: ms / 1000)) }

    @Test func aNoteOutlivesTheAppUntilTheHostShowsIt() {
        var notes = NapNotes(file: file)
        let isKept = ["a", "b"].map { notes.add(note($0)) }
        #expect(isKept == [true, true])
        notes = NapNotes(file: file)
        #expect(notes.unconfirmed == [note("a"), note("b")])
        notes.received(line("said-a", "user", "not a", final: false))
        #expect(notes.unconfirmed.count == 2)
        notes.received(line("said-a", "user", "not a"))
        // The host deleted it or had no room.
        notes.received(line("said-b", "user", ""))
        #expect(NapNotes(file: file).unconfirmed.isEmpty)
        notes.forget()
        #expect(!FileManager.default.fileExists(atPath: file.path))
    }

    @Test func notesStandTogetherInTheOrderTheyWereSaid() {
        var chat = Chat()
        chat.receive(line("a", at: 10))
        chat.receive(Line(note: note("2", at: 30)))
        chat.receive(Line(note: note("1", at: 20)))
        chat.receive(line("b", at: 40))
        chat.receive(Line(note: note("1", at: 20)))
        #expect(chat.entries.map(\.id) == ["line:a", "nap:said-1", "line:b"])
        guard case .napNotes(let notes) = chat.entries[1] else { Issue.record("no notes"); return }
        #expect(notes.map(\.text) == ["not 1", "not 2"])
        chat.clearNapNotes()
        #expect(chat.lines.map(\.id) == ["a", "b"])
    }

    @Test func aLongNapLosesNeitherNotesNorTheTalkBefore() {
        var chat = Chat()
        for index in 0..<210 { chat.receive(line("l\(index)", at: Double(index))) }
        for index in 0..<500 { chat.receive(Line(note: note("\(index)", at: 1000 + Double(index)))) }
        #expect(chat.lines.count { $0.isNapNote } == 500)
        #expect(chat.lines.first?.id == "l10")
        chat.restore(chat.lines)
        #expect(chat.lines.count == 700)
    }

    @Test func onlyAServerThatWritesThemDownGetsThem() throws {
        let old = try JSONDecoder().decode(StateMessage.self, from: Data(#"{"state":"listening","voiceAvailable":true,"nap":null}"#.utf8))
        #expect(old.canNap && !old.takesNapNotes)
        let new = try JSONDecoder().decode(StateMessage.self, from: Data(#"{"state":"listening","voiceAvailable":true,"nap":null,"napNotes":true}"#.utf8))
        #expect(new.takesNapNotes)
        #expect(ClientMessage.napNote(Utterance(id: "a", text: "süt", startedAt: Date())).json.contains(#""final":true,"id":"a","nap":true"#))
        #expect(ClientMessage.nap(on: false, said: note("w")).json == #"{"id":"w","on":false,"said":"not w","type":"nap"}"#)
        #expect(ClientMessage.nap(on: true).json == #"{"on":true,"type":"nap"}"#)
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

struct ChatRowTests {
    private func parse(_ rows: String) -> [ChatRow]? {
        guard case .chats(let activeId, let chats)? = ServerMessage(#"{"type":"chats","activeId":"a","chats":[\#(rows)]}"#) else { return nil }
        return activeId == "a" ? chats : nil
    }

    private func row(_ id: String, _ name: String, _ lastLine: String = "", state: String = "idle") -> String {
        #"{"id":"\#(id)","name":"\#(name)","lastLine":"\#(lastLine)","usedAt":1000,"archived":false,"empty":false,"state":"\#(state)"}"#
    }

    @Test func aRowThatCannotBeReadCostsOnlyItself() throws {
        let chats = try #require(parse([row("a", "Bir", state: "waiting"), #"{"id":7}"#, row("b", "İki", state: "dreaming")].joined(separator: ",")))
        #expect(chats.map(\.id) == ["a", "b"])
        #expect(chats.map(\.state) == [.waiting, .idle])
        #expect(chats[0].used == Date(timeIntervalSince1970: 1))
    }

    @Test func searchesNameAndLastLine() throws {
        let chats = try #require(parse([row("a", "İzin yazısı"), row("b", "Otel", "Üç ışıklı oda"), row("c", "Yedek")].joined(separator: ",")))
        #expect(chats.matching("izin").map(\.id) == ["a"])
        #expect(chats.matching(" uc isik").map(\.id) == ["b"])
        #expect(chats.matching("IŞIK").map(\.id) == ["b"])
        #expect(chats.matching(" ").count == 3)
        #expect(chats.matching("yok").isEmpty)
    }

    @Test func readsANoticeAndTheResetLine() {
        guard case .chatNotice(let notice)? = ServerMessage(#"{"type":"chat.notice","chatId":"b","name":"İki","kind":"approval","text":"Silinsin mi?"}"#) else {
            Issue.record("no notice")
            return
        }
        #expect(notice.isApproval && notice.chatId == "b")
        guard case .history(let lines)? = ServerMessage(#"{"type":"history","lines":[{"id":"r","role":"narrator","text":"Bağlam sıfırlandı","final":true,"mark":"reset"}]}"#) else {
            Issue.record("no history")
            return
        }
        #expect(lines.first?.mark == "reset")
    }

    @Test func asksTheHostForAChat() {
        #expect(ClientMessage.newChat.json == #"{"type":"chat.new"}"#)
        #expect(ClientMessage.openChat("b").json == #"{"id":"b","type":"chat.open"}"#)
        #expect(ClientMessage.resetChat.json == #"{"type":"chat.reset"}"#)
        #expect(ClientMessage.renameChat("b", name: "Ad").json == #"{"id":"b","name":"Ad","type":"chat.rename"}"#)
        #expect(ClientMessage.archiveChat("b", false).json == #"{"archived":false,"id":"b","type":"chat.archive"}"#)
        #expect(ClientMessage.capabilities.contains("chats"))
    }
}

/// What the host sends, in its order, as the screen shows it.
@MainActor
struct ChatSwitchTests {
    private let conversation = Conversation(host: PairedHost(label: "Deneme", addresses: [], token: ""))

    private func receive(_ messages: String...) {
        for message in messages { conversation.receive(.text(message)) }
    }

    private func chats(active: String, waiting: String = "") -> String {
        let rows = ["a", "b"].map { #"{"id":"\#($0)","name":"\#($0)","lastLine":"","usedAt":1,"archived":false,"empty":false,"state":"\#($0 == waiting ? "waiting" : "idle")"}"# }
        return #"{"type":"chats","activeId":"\#(active)","chats":[\#(rows.joined(separator: ","))]}"#
    }

    private func history(_ id: String) -> String { #"{"type":"history","lines":[{"id":"\#(id)","role":"user","text":"x","final":true}]}"# }

    @Test func anotherChatStartsClean() {
        let opening = conversation.chat.id
        receive(chats(active: "a"), history("1"))
        #expect(conversation.chat.id == opening)
        receive(#"{"type":"transcript","id":"2","role":"vega","text":"yarım","final":false}"#, chats(active: "b"))
        #expect(conversation.chat.lines.map(\.id) == ["1", "2"])
        receive(history("3"))
        #expect(conversation.chat.id != opening)
        #expect(conversation.chat.lines.map(\.id) == ["3"] && conversation.chat.arriving.isEmpty)
        let second = conversation.chat.id
        receive(chats(active: "b"), history("4"))
        #expect(conversation.chat.id == second)
    }

    @Test func anApprovalNoticeStaysUntilItsChatIsOpenedOrAnswered() {
        let notice = #"{"type":"chat.notice","chatId":"b","name":"b","kind":"approval","text":"Silinsin mi?"}"#
        receive(chats(active: "a"), chats(active: "a", waiting: "b"), notice, chats(active: "a", waiting: "b"))
        #expect(conversation.chatNotice != nil && conversation.isAnotherChatWaiting)
        receive(chats(active: "a"))
        #expect(conversation.chatNotice == nil && !conversation.isAnotherChatWaiting)
        receive(chats(active: "a", waiting: "b"), notice, chats(active: "b", waiting: "b"))
        #expect(conversation.chatNotice == nil && !conversation.isAnotherChatWaiting)
    }
}
