import Foundation
import Testing
@testable import Vega

@MainActor
struct SessionChatTests {
    private final class Line {
        var sent: [[String: Any]] = []
        var isUp = true
        func types() -> [String] { sent.compactMap { $0["type"] as? String } }
    }

    private final class Owner { var identity = Identity.confirmed }

    private let owner = Owner()
    private let place = SessionPlace(hostId: "h", sessionId: "s")
    private let line = Line()
    private let outbox: SessionOutbox
    private let store = StoredChats(folder: .temporaryDirectory.appending(path: UUID().uuidString))

    init() { outbox = SessionOutbox(send: Self.sender(line)) }

    private static func sender(_ line: Line) -> (ClientMessage) -> Bool {
        {
            guard line.isUp, let body = try? JSONSerialization.jsonObject(with: Data($0.json.utf8)) as? [String: Any] else { return false }
            line.sent.append(body)
            return true
        }
    }

    private func chat(_ place: SessionPlace? = nil) -> SessionChat {
        SessionChat(place: place ?? self.place, row: nil, approval: Approval(identify: { [owner] _ in owner.identity }, isOnScreen: { true }), outbox: outbox, store: store, send: Self.sender(line))
    }

    private func detail(_ messages: String?, status: String = "done", _ rest: String = "", pending: String = "null") throws -> SessionDetail {
        let messages = messages.map { #","messages":\#($0)"# } ?? ""
        guard case .session(let detail)? = ServerMessage(#"{"type":"session","hostId":"h","sessionId":"s","title":"Rapor","status":"\#(status)","pending":\#(pending),"lines":[]\#(messages)\#(rest)}"#) else { throw CancellationError() }
        return detail
    }

    private func done(_ json: String) throws -> SessionDone {
        guard case .sessionDone(let done)? = ServerMessage(#"{"type":"session.done","hostId":"h","sessionId":"s",\#(json)}"#) else { throw CancellationError() }
        return done
    }

    @Test func showsBothSidesAndKeepsThemThroughAFailure() throws {
        let chat = chat()
        #expect(line.types() == ["session.watch"])
        chat.receive(try detail(#"[{"id":"m1","role":"user","at":1,"text":"Bak","files":["a.png"]},{"id":"m2","role":"assistant","at":2,"parts":[{"type":"steps","count":12,"seconds":48},{"type":"text","text":"Baktım"}]}]"#, #","project":"vega","hasOlder":true"#))
        #expect(chat.messages?.count == 2 && chat.hasOlder && chat.project == "vega" && chat.readAt != nil)
        #expect(chat.messages?[0].files == ["a.png"] && chat.messages?[1].parts?.items[0].summary == "12 adım · 0:48")
        chat.receive(try detail(nil, #","failed":"unreachable","message":"Yok""#))
        #expect(chat.messages?.count == 2 && chat.panel.detail?.failed == "unreachable" && !chat.isGone)
        chat.close()
        #expect(line.types().last == "session.unwatch")
    }

    @Test func aWrittenMessageGoesAgainUnderTheSameIdUntilItsMachineHasIt() async throws {
        let chat = chat()
        chat.draft = "  Devam et \n"
        await chat.write().value
        let id = try #require(line.sent.last?["messageId"] as? String)
        #expect(line.sent.last?["type"] as? String == "session.send" && line.sent.last?["text"] as? String == "Devam et" && chat.draft.isEmpty)
        outbox.lineCameBack()
        #expect(line.types().filter { $0 == "session.send" }.count == 2 && line.sent.last?["messageId"] as? String == id)
        outbox.receive(try done(#""action":"send","messageId":"\#(id)","ok":true"#))
        outbox.lineCameBack()
        #expect(line.types().filter { $0 == "session.send" }.count == 2 && chat.mail.count == 1)
        chat.receive(try detail(#"[{"id":"\#(id)","role":"user","at":1,"text":"Devam et"}]"#, status: "running"))
        #expect(chat.mail.isEmpty && chat.messages?.count == 1)
    }

    @Test func aMessageWrittenOfflineOutlivesItsScreen() async throws {
        line.isUp = false
        let first = chat()
        first.draft = "Sonra"
        await first.write().value
        first.close()
        #expect(line.sent.isEmpty)
        line.isUp = true
        outbox.lineCameBack()
        #expect(line.types() == ["session.send"])
        #expect(chat().mail.map(\.text) == ["Sonra"])
        #expect(chat(SessionPlace(hostId: "h", sessionId: "other")).mail.isEmpty)
    }

    @Test func aRefusedMessageWaitsForTheUser() async throws {
        let chat = chat()
        chat.draft = "Dene"
        await chat.write().value
        let mail = try #require(chat.mail.first)
        outbox.receive(try done(#""action":"send","messageId":"\#(mail.id)","ok":false,"message":"Olmadı""#))
        #expect(chat.mail.first?.stage == .failed("Olmadı"))
        outbox.lineCameBack()
        #expect(line.types().filter { $0 == "session.send" }.count == 1)
        chat.sendAgain(mail)
        #expect(line.sent.last?["messageId"] as? String == mail.id && chat.mail.first?.stage == .waiting)
        chat.draft = "Yeni"
        chat.takeBack(mail)
        #expect(chat.mail.isEmpty && chat.draft == "Yeni\nDene")
    }

    @Test func stopsOnceAndSaysWhenItCouldNot() throws {
        let chat = chat()
        chat.receive(try detail("[]", status: "running"))
        chat.stop()
        chat.stop()
        #expect(line.types() == ["session.watch", "session.stop"] && chat.isStopping)
        chat.receive(try done(#""action":"stop","ok":false,"message":"Durmadı""#))
        #expect(!chat.isStopping && chat.problem == "Durmadı")
        chat.stop()
        chat.receive(try detail("[]", status: "stopped"))
        #expect(!chat.isStopping && chat.problem == nil && !chat.isRunning)
    }

    @Test func messageIdsAscendAndFitTheMachine() {
        let ids = (0..<3).map { SessionOutbox.newId(at: Date(timeIntervalSince1970: 1_798_000_000 + Double($0) / 1000)) }
        #expect(ids == ids.sorted() && Set(ids).count == 3)
        #expect(ids.allSatisfy { $0.count == 30 && $0.wholeMatch(of: /msg_[0-9A-Za-z]{26}/) != nil })
        #expect(SessionOutbox.newId() != SessionOutbox.newId())
    }

    @Test func anOlderServerNamesNoSessions() throws {
        guard case .state(let old)? = ServerMessage(#"{"type":"state","state":"asleep","voiceAvailable":true,"reason":null,"sessionPanel":true}"#),
              case .state(let new)? = ServerMessage(#"{"type":"state","state":"asleep","voiceAvailable":true,"reason":null,"sessionPanel":true,"sessions":true}"#) else { throw CancellationError() }
        #expect(old.sessions == nil && new.sessions == true)
    }

    // MARK: - Choices and the queue

    private func setup(_ queue: String = "[]", sessionId: String = "s") throws -> SessionSetup {
        guard case .sessionSetup(let setup)? = ServerMessage(#"{"type":"session.composer","hostId":"h","sessionId":"\#(sessionId)","engine":"claude","model":{"providerID":"claude","id":"haiku"},"mode":{"id":"default","label":"Sor","isRisky":false},"account":{"id":"a","label":"Bir"},"queue":\#(queue)}"#) else { throw CancellationError() }
        return setup
    }

    private static let risky = SessionMode(id: "bypassPermissions", label: "Sormadan çalış", isRisky: true)

    @Test func aChoiceShowsOnceTheMachineTookIt() async throws {
        let chat = chat()
        #expect(chat.setup == nil && chat.files == nil && line.sent[0]["composer"] as? Bool == true)
        chat.receive(try setup())
        await chat.choose(.effort(Named(id: "high", label: "Yüksek")))
        let id = try #require(line.sent.last?["messageId"] as? String)
        #expect(line.sent.last?["effort"] as? String == "high" && line.sent.last?["method"] == nil && chat.isChoosing && chat.setup?.effort == nil)
        chat.receive(try done(#""action":"choose","messageId":"\#(id)","ok":true"#))
        #expect(!chat.isChoosing && chat.setup?.effort?.label == "Yüksek")
        await chat.choose(.account(Named(id: "b", label: "İki")))
        let next = try #require(line.sent.last?["messageId"] as? String)
        chat.receive(try done(#""action":"choose","messageId":"\#(next)","ok":false,"message":"Hesap oturum açmamış""#))
        #expect(chat.setup?.account?.id == "a" && chat.problem == "Hesap oturum açmamış" && !chat.isChoosing)
    }

    @Test(arguments: [Identity.refused, .unprotected])
    func aRiskyPermissionStaysUnchosenWithoutItsOwner(_ identity: Identity) async throws {
        let chat = chat()
        chat.receive(try setup())
        owner.identity = identity
        await chat.choose(.mode(Self.risky))
        #expect(line.types() == ["session.watch"] && chat.setup?.mode?.id == "default" && chat.problem != nil && !chat.isChoosing)
    }

    @Test func aRiskyPermissionTellsHowItsOwnerWasConfirmed() async throws {
        let chat = chat()
        chat.receive(try setup())
        await chat.choose(.mode(Self.risky))
        #expect(line.sent.last?["permissionMode"] as? String == "bypassPermissions" && line.sent.last?["method"] as? String == "faceid")
    }

    @Test func aQueuedMessageIsShownOnceAndCanBeDeletedOrSentAhead() async throws {
        let chat = chat()
        chat.receive(try detail("[]", status: "running"))
        chat.draft = "Bir"
        await chat.write().value
        let mail = try #require(chat.mail.first)
        #expect(line.sent.last?["waits"] as? Bool == true)
        chat.receive(try setup(#"[{"id":"q1","messageId":"\#(mail.id)","text":"Bir"},{"id":"q2","text":"İki"},{"id":"q3","text":"Üç","isSending":true}]"#))
        #expect(chat.mail.isEmpty)
        let queue = try #require(chat.setup?.queue.items)
        chat.delete(queue[0])
        chat.delete(queue[0])
        chat.sendNow(queue[2])
        #expect(line.types().suffix(2) == ["session.send", "session.unqueue"] && line.sent.last?["itemId"] as? String == "q1" && chat.isBusy(queue[0]))
        var id = try #require(line.sent.last?["messageId"] as? String)
        chat.receive(try done(#""action":"unqueue","messageId":"\#(id)","ok":true"#))
        #expect(chat.setup?.queue.items.map(\.id) == ["q2", "q3"])
        chat.sendNow(queue[1])
        id = try #require(line.sent.last?["messageId"] as? String)
        #expect(line.types().last == "session.sendNow")
        chat.receive(try done(#""action":"sendNow","messageId":"\#(id)","ok":false,"message":"Olmadı""#))
        #expect(chat.setup?.queue.items.count == 2 && chat.problem == "Olmadı" && !chat.isBusy(queue[1]))
    }

    @Test func anotherSessionsSetupIsNotShown() throws {
        let chat = chat()
        chat.receive(try setup(sessionId: "other"))
        #expect(chat.setup == nil && chat.files == nil)
    }

    @Test func draftsOutliveTheApp() {
        let other = SessionPlace(hostId: "h", sessionId: "other")
        DraftStore.save([place: "Yarım", other: ""])
        #expect(DraftStore.load() == [place: "Yarım"])
        DraftStore.save([:])
        #expect(DraftStore.load().isEmpty)
    }

    @Test func offersStayWhenTheNextQuestionFails() throws {
        let offers = SessionOffers(send: Self.sender(line))
        func answer(_ json: String) throws -> ServerMessage { try #require(ServerMessage(json)) }
        offers.ask("h")
        guard case .sessionOptions(let options) = try answer(#"{"type":"session.options","hostId":"h","ok":true,"engines":[{"id":"claude","label":"Claude","state":"ready","defaultMode":"default","modes":[{"id":"default","label":"Sor","isRisky":false},{"id":"broken"}],"models":[{"id":"haiku","providerID":"claude","name":"Haiku","efforts":[{"id":"low","label":"Düşük"}]}]}]}"#),
              case .sessionOptions(let failure) = try answer(#"{"type":"session.options","hostId":"h","ok":false,"message":"Ulaşılamadı"}"#),
              case .sessionAccounts(let accounts) = try answer(#"{"type":"session.accounts","hostId":"h","engine":"claude","ok":true,"accounts":[{"id":"a","label":"Bir","isDefault":true,"isSignedIn":false}]}"#) else { throw CancellationError() }
        offers.receive(options)
        #expect(offers.options["h"]?.engine("claude")?.modes.items.map(\.id) == ["default"])
        #expect(offers.options["h"]?.model(SessionModel(providerID: "claude", id: "haiku"))?.efforts?.items.first?.label == "Düşük")
        offers.receive(failure)
        #expect(offers.problems["h"] == "Ulaşılamadı" && offers.options["h"] != nil)
        offers.receive(accounts)
        #expect(offers.accounts("h", engine: "claude")?.first?.isSignedIn == false && offers.accounts("h", engine: "codex") == nil)
        line.isUp = false
        offers.ask("h")
        #expect(offers.problems["h"] == "Bağlantı yok.")
    }

    // MARK: - Live

    private static let talk = #"[{"id":"m1","role":"user","at":1,"text":"Bak"},{"id":"m2","role":"assistant","at":2,"parts":[{"type":"steps","count":2,"seconds":3,"steps":[{"id":"a","messageId":"m2","kind":"other","text":"Okudu","status":"done"},{"id":"b","messageId":"m2","kind":"command","text":"Deniyor","status":"running","hasOutput":true}]},{"type":"text","text":"Bak"}]}]"#

    private func patch(_ json: String) throws -> SessionPatch {
        guard case .sessionLive(let patch)? = ServerMessage(#"{"type":"session.live","hostId":"h","sessionId":"s","at":2,\#(json)}"#) else { throw CancellationError() }
        return patch
    }

    private func text(_ chat: SessionChat) -> String? { chat.messages?.last?.parts?.items.last?.text }

    @Test func followsAnAnswerWhileItIsWritten() throws {
        let chat = chat()
        #expect(line.sent[0]["live"] as? Bool == true)
        chat.receive(try patch(#""messageId":"m2","keep":0,"parts":[]"#))
        #expect(chat.messages == nil)
        chat.receive(try detail(Self.talk, status: "running"))
        chat.receive(try patch(#""messageId":"m2","keep":2,"append":"tım, ","parts":[]"#))
        chat.receive(try patch(#""messageId":"m2","keep":2,"append":"tamam.","parts":[{"type":"stopped"}]"#))
        #expect(chat.messages?.last?.parts?.items.map(\.type) == ["steps", "text", "stopped"])
        #expect(chat.messages?.last?.parts?.items[1].text == "Baktım, tamam.")
        chat.receive(try patch(#""messageId":"m2","keep":1,"steps":{"count":3,"seconds":5,"keep":1,"steps":[{"id":"b","messageId":"m2","kind":"command","text":"Denedi","status":"done"},{"id":"c","messageId":"m2","kind":"other","text":"Yazıyor","status":"running","child":"kid"}]},"parts":[]"#))
        let steps = try #require(chat.messages?.last?.parts?.items.last)
        #expect(steps.summary == "3 adım · 0:05" && steps.steps?.items.map(\.text) == ["Okudu", "Denedi", "Yazıyor"] && steps.steps?.items[2].child == "kid")
        chat.receive(try patch(#""messageId":"m3","keep":0,"parts":[{"type":"text","text":"Yeni"}]"#))
        #expect(chat.messages?.map(\.id) == ["m1", "m2", "m3"] && text(chat) == "Yeni" && line.types() == ["session.watch"])
    }

    @Test(arguments: [
        #""messageId":"m2","keep":3,"parts":[]"#,
        #""messageId":"m9","keep":1,"append":"x","parts":[]"#,
        #""messageId":"m2","keep":1,"append":"x","parts":[]"#,
        #""messageId":"m2","keep":2,"steps":{"count":1,"seconds":1,"keep":0,"steps":[]},"parts":[]"#,
        #""messageId":"m2","keep":1,"steps":{"count":1,"seconds":1,"keep":5,"steps":[]},"parts":[]"#,
    ])
    func aChangeThatDoesNotFitReadsTheSessionAgain(_ json: String) throws {
        let chat = chat()
        chat.receive(try detail(Self.talk, status: "running"))
        chat.receive(try patch(json))
        #expect(line.types() == ["session.watch", "session.watch"] && text(chat) == "Bak" && chat.messages?.count == 2)
    }

    @Test func anotherSessionsChangeIsNotShown() throws {
        let chat = chat(SessionPlace(hostId: "h", sessionId: "other"))
        chat.receive(try patch(#""messageId":"m2","keep":0,"parts":[]"#))
        #expect(chat.messages == nil && line.types() == ["session.watch"])
    }

    @Test func anOlderServerOnlyCountsItsSteps() throws {
        let chat = chat()
        chat.receive(try detail(#"[{"id":"m2","role":"assistant","at":2,"parts":[{"type":"steps","count":2,"seconds":0}]}]"#))
        #expect(chat.messages?[0].parts?.items[0].steps == nil && chat.messages?[0].parts?.items[0].summary == "2 adım")
    }

    // MARK: - What a step did

    private func page(_ json: String) throws -> StepAnswer {
        guard case .sessionStep(let answer)? = ServerMessage(#"{"type":"session.step","hostId":"h","sessionId":"s","messageId":"m2",\#(json)}"#) else { throw CancellationError() }
        return answer
    }

    @Test func readsAnOutputPageByPageThroughADrop() throws {
        let chat = chat()
        chat.receive(try detail(Self.talk))
        chat.look(into: try #require(chat.messages?[1].parts?.items[0].steps?.items[1]))
        let pages = try #require(chat.pages)
        let asked = try #require(line.sent.last)
        #expect(asked["type"] as? String == "session.step" && asked["part"] as? String == "output" && asked["stepId"] as? String == "b" && asked["from"] as? Int == 0)
        chat.receive(try page(#""stepId":"b","part":"output","from":0,"ok":true,"text":"bir","next":3,"command":"ls""#))
        #expect(pages.text == "bir" && pages.command == "ls" && pages.hasMore && !pages.isLoading)
        pages.load()
        pages.load()
        #expect(line.types().filter { $0 == "session.step" }.count == 2 && line.sent.last?["from"] as? Int == 3)
        chat.lineCameBack()
        #expect(line.types().filter { $0 == "session.step" }.count == 3)
        // Both requests are answered; the page counts once.
        for _ in 0..<2 { chat.receive(try page(#""stepId":"b","part":"output","from":3,"ok":true,"text":"iki","next":null"#)) }
        #expect(pages.text == "biriki" && !pages.hasMore)
        pages.load()
        #expect(line.types().filter { $0 == "session.step" }.count == 3)
    }

    @Test func aPageThatCouldNotBeReadIsAskedForAgain() throws {
        let chat = chat()
        chat.receive(try detail(Self.talk))
        let step = try #require(chat.messages?[1].parts?.items[0].steps?.items[1])
        chat.look(into: step, file: 1)
        #expect(line.sent.last?["part"] as? String == "diff" && line.sent.last?["file"] as? Int == 1)
        chat.receive(try page(#""stepId":"b","part":"diff","file":0,"from":0,"ok":true,"text":"yanlış dosya""#))
        #expect(chat.pages?.text == "")
        chat.receive(try page(#""stepId":"b","part":"diff","file":1,"from":0,"ok":false,"message":"Yok""#))
        #expect(chat.pages?.problem == "Yok")
        chat.pages?.load()
        chat.receive(try page(#""stepId":"b","part":"diff","file":1,"from":0,"ok":true,"text":"+a","next":null"#))
        #expect(chat.pages?.text == "+a" && chat.pages?.problem == nil)
        line.isUp = false
        chat.look(into: step)
        #expect(chat.pages?.problem == "Bağlantı yok.")
        line.isUp = true
        chat.lineCameBack()
        #expect(chat.pages?.isLoading == true && chat.pages?.problem == nil)
    }

    @Test func asksForAPictureOnceAndAgainAfterADrop() throws {
        let chat = chat()
        let image = SessionImage(messageId: "m1", n: 0)
        chat.load(image)
        chat.load(image)
        #expect(line.types() == ["session.watch", "session.image"])
        chat.lineCameBack()
        #expect(line.types().filter { $0 == "session.image" }.count == 2)
        guard case .sessionImage(let answer)? = ServerMessage(#"{"type":"session.image","hostId":"h","sessionId":"s","messageId":"m1","n":0,"ok":true,"item":{"id":"f","kind":"image","name":"a.png","mime":"image/png","size":3}}"#) else { throw CancellationError() }
        chat.receive(answer)
        chat.load(image)
        chat.lineCameBack()
        #expect(try chat.images[image]?.get().id == "f" && line.types().filter { $0 == "session.image" }.count == 2)
    }
}

/// What the phone keeps of a session, and what it shows of it without a line.
extension SessionChatTests {
    @Test func opensWithWhatThePhoneKeptUntilItsMachineAnswers() throws {
        let first = chat()
        first.receive(try detail(#"[{"id":"m1","role":"user","text":"Bak"},{"id":"m2","role":"assistant","parts":[{"type":"text","text":"Bakıyorum"}]}]"#, #","project":"vega","hostLabel":"Ev""#))
        let readAt = try #require(first.readAt)
        line.isUp = false
        let later = chat()
        #expect(later.messages == first.messages && later.readAt == readAt && later.isBehind)
        #expect(later.title == "Rapor" && later.hostLabel == "Ev" && later.project == "vega")
        line.isUp = true
        later.lineCameBack()
        later.receive(try detail(nil, #","failed":"unreachable""#))
        #expect(later.messages == first.messages && !later.isBehind)
        later.receive(try detail(#"[{"id":"m3","role":"user","text":"Yeni"}]"#))
        #expect(later.messages?.map(\.id) == ["m3"] && later.readAt != readAt)
    }

    @Test func aSessionThatNoLongerExistsIsNotKept() throws {
        let first = chat()
        first.receive(try detail(#"[{"id":"m1","role":"user","text":"Bak"}]"#))
        #expect(store.load(place) != nil)
        first.receive(try detail(nil, #","failed":"missing""#))
        first.close()
        #expect(store.load(place) == nil)
    }

    @Test func anAnswerWithoutALineIsNeitherSentNorKeptForLater() async throws {
        let chat = chat()
        chat.receive(try detail("[]", status: "waiting", pending: #"{"id":"p","jobId":"j","kind":"permission","title":"Sil","irreversible":true}"#))
        try #require(chat.panel.approval.item != nil)
        line.isUp = false
        await chat.panel.approval.approve()
        chat.panel.approval.deny()
        #expect(chat.panel.approval.item != nil && chat.panel.answeredId == nil)
        line.isUp = true
        chat.lineCameBack()
        #expect(!line.types().contains("session.reply") && line.types().last == "session.watch")
    }
}

struct StoredChatsTests {
    private let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)

    private func stored(_ id: String, _ count: Int = 1, text: String = "Bak") -> StoredChat {
        let messages = (0..<count).map { SessionMessage(id: "m\($0)", role: "user", text: text) }
        return StoredChat(place: SessionPlace(hostId: "../h", sessionId: id), title: id, messages: messages, hasOlder: false, readAt: Date(timeIntervalSince1970: 1_000))
    }

    private var files: [URL] { (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.fileSizeKey])) ?? [] }
    private var size: Int { files.reduce(0) { $0 + ((try? $1.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0) } }

    @Test func keepsTheLastThirtyMessagesOfTheLastTwentySessions() {
        let store = StoredChats(folder: folder)
        for index in 0..<25 { store.save(stored("s\(index)", 40)) }
        store.save(stored("s5", 2))
        store.finish()
        #expect(files.count == 20)
        #expect(store.load(stored("s4").place) == nil && store.load(stored("s6").place) != nil)
        let last = store.load(stored("s24").place)
        #expect(last?.messages.map(\.id) == (10..<40).map { "m\($0)" } && last?.hasOlder == true)
        #expect(store.load(stored("s5").place) == stored("s5", 2))
    }

    /// 20 sessions of 6 MB are more than twice the limit.
    @Test func staysUnderFiftyMegabytes() {
        let store = StoredChats(folder: folder)
        let text = String(repeating: "a", count: 200_000)
        for index in 0..<20 { store.save(stored("s\(index)", 30, text: text)) }
        store.finish()
        #expect(size <= 50_000_000 && size > 40_000_000)
        #expect(store.load(stored("s19").place)?.messages.count == 30 && store.load(stored("s0").place) == nil)
        store.forget()
    }

    @Test func aSessionTooLargeByItselfKeepsItsEnd() {
        let store = StoredChats(folder: folder, bytes: 5_000)
        store.save(stored("s", 8, text: String(repeating: "a", count: 1_000)))
        let kept = store.load(stored("s").place)
        #expect(kept?.messages.map(\.id) == ["m4", "m5", "m6", "m7"] && kept?.hasOlder == true)
        store.save(stored("s", 1, text: String(repeating: "a", count: 9_000)))
        #expect(store.load(stored("s").place) == nil)
    }

    @Test func isProtectedAndForgottenWithThePairing() throws {
        let store = StoredChats(folder: folder)
        store.save(stored("s"))
        store.finish()
        let file = try #require(files.first)
        #expect(file.deletingPathExtension().lastPathComponent.count == 64)
        #expect(try folder.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true)
        #if !targetEnvironment(simulator)
        #expect(try file.resourceValues(forKeys: [.fileProtectionKey]).fileProtection == .completeUntilFirstUserAuthentication)
        #endif
        store.save(stored("t"))
        store.forget()
        #expect(files.isEmpty && store.load(stored("t").place) == nil)
    }
}

@MainActor
struct SessionStackTests {
    private let conversation = Conversation(host: PairedHost(label: "Deneme", addresses: [], token: ""))
    private func place(_ id: String) -> SessionPlace { SessionPlace(hostId: "h", sessionId: id) }

    @Test func aSubSessionLiesOverItsParent() {
        conversation.receive(.text(#"{"type":"state","state":"asleep","voiceAvailable":true}"#))
        #expect(!conversation.openSessionChat(place("a")))
        conversation.receive(.text(#"{"type":"state","state":"asleep","voiceAvailable":true,"sessions":true}"#))
        #expect(conversation.openSessionChat(place("a")) && conversation.openSessionChat(place("b"), onTop: true))
        #expect(conversation.sessions.map(\.place.sessionId) == ["a", "b"] && conversation.session?.place.sessionId == "b")
        conversation.closeSessionChats(to: 1)
        #expect(conversation.session?.place.sessionId == "a")
        _ = conversation.openSessionChat(place("b"), onTop: true)
        _ = conversation.openSessionChat(place("c"))
        #expect(conversation.sessions.map(\.place.sessionId) == ["c"])
    }

    @Test func aSessionLiesOverThePageItWasOpenedFrom() {
        conversation.receive(.text(#"{"type":"state","state":"asleep","voiceAvailable":true,"sessions":true}"#))
        conversation.goTo(.sessions)
        _ = conversation.openSessionChat(place("a"))
        conversation.closeSessionChats()
        #expect(conversation.sessions.isEmpty && conversation.page == .sessions)
        _ = conversation.openSessionChat(place("a"))
        conversation.askVega(about: "Rapor")
        #expect(conversation.sessions.isEmpty && conversation.page == .vega && conversation.draft?.contains("Rapor") == true)
    }

    private func away(_ store: StoredChats) -> Conversation {
        Conversation(host: PairedHost(label: "Deneme", addresses: [], token: ""), storedChats: store)
    }

    private func store(holding id: String) -> StoredChats {
        let store = StoredChats(folder: .temporaryDirectory.appending(path: UUID().uuidString))
        store.save(StoredChat(place: place(id), title: "Rapor", messages: [SessionMessage(id: "m", role: "user", text: "Bak")], hasOlder: false, readAt: .now))
        return store
    }

    @Test func aTappedNoticeShowsWhatThePhoneKeptBeforeTheLineIsUp() {
        let conversation = away(store(holding: "a"))
        #expect(!conversation.isOnline)
        conversation.follow(SealedNotice.Target(kind: "permission", hostId: "h", sessionId: "a"))
        #expect(conversation.session?.messages?.map(\.id) == ["m"] && conversation.visits == 1)
        conversation.receive(.text(#"{"type":"state","state":"asleep","voiceAvailable":true,"sessions":true}"#))
        #expect(conversation.sessions.count == 1 && conversation.visits == 1)
    }

    @Test func anOlderServerGetsThePanelOnceItHasSpoken() {
        let conversation = away(store(holding: "a"))
        #expect(conversation.show(place("a")) && conversation.session != nil)
        conversation.receive(.text(#"{"type":"state","state":"asleep","voiceAvailable":true,"sessionPanel":true}"#))
        #expect(conversation.sessions.isEmpty && conversation.panel?.place == place("a"))
    }

    @Test func unpairingForgetsTheSessions() {
        let store = store(holding: "a")
        away(store).leave()
        #expect(store.load(place("a")) == nil)
    }
}

/// The messages before the ones a session opens with.
extension SessionChatTests {
    private func said(_ numbers: ClosedRange<Int>) -> String {
        "[" + numbers.map { #"{"id":"m\#($0)","role":"user","text":"\#($0)"}"# }.joined(separator: ",") + "]"
    }

    private func answer(_ json: String) throws -> OlderAnswer {
        guard case .sessionOlder(let answer)? = ServerMessage(#"{"type":"session.older","hostId":"h","sessionId":"s",\#(json)}"#) else { throw CancellationError() }
        return answer
    }

    private func shown(_ chat: SessionChat) -> [String] { (chat.older.flatMap(\.messages) + (chat.messages ?? [])).map(\.id) }
    private func ids(_ numbers: ClosedRange<Int>) -> [String] { numbers.map { "m\($0)" } }
    private var asked: [String] { line.sent.filter { $0["type"] as? String == "session.older" }.compactMap { $0["from"] as? String } }

    @Test func readsTheHistoryBackwardsPageByPage() throws {
        let chat = chat()
        chat.receive(try detail(said(61...90), #","hasOlder":true,"older":"a""#))
        #expect(chat.hasOlder && chat.canLoadOlder)
        chat.loadOlder()
        chat.loadOlder()
        #expect(asked == ["a"] && chat.isLoadingOlder)
        for _ in 0..<2 { chat.receive(try answer(#""from":"a","ok":true,"messages":\#(said(36...60)),"hasOlder":true,"older":"b""#)) }
        #expect(shown(chat) == ids(36...90) && chat.older.map(\.messages.count) == [5, 10, 10] && !chat.isLoadingOlder)
        chat.loadOlder()
        // A stretch without messages is passed over.
        chat.receive(try answer(#""from":"b","ok":true,"messages":[],"hasOlder":true,"older":"c""#))
        #expect(asked == ["a", "b", "c"] && chat.isLoadingOlder)
        chat.receive(try answer(#""from":"c","ok":true,"messages":\#(said(1...35)),"hasOlder":false"#))
        #expect(shown(chat) == ids(1...90) && !chat.hasOlder && !chat.canLoadOlder)
        chat.loadOlder()
        #expect(asked.count == 3 && Set(chat.older.map(\.id)).count == chat.older.count)
    }

    @Test func anEndThatMovesOnLeavesNoGap() throws {
        let chat = chat()
        chat.receive(try detail(said(31...60), #","hasOlder":true,"older":"a""#))
        chat.loadOlder()
        chat.receive(try detail(said(33...62), #","hasOlder":true,"older":"later""#))
        #expect(shown(chat) == ids(31...62) && chat.isLoadingOlder)
        chat.receive(try answer(#""from":"a","ok":true,"messages":\#(said(1...30)),"hasOlder":false"#))
        #expect(shown(chat) == ids(1...62))
        // The machine tells more than before, into what was read since.
        chat.receive(try detail(said(25...64), #","hasOlder":true,"older":"x""#))
        #expect(shown(chat) == ids(1...64) && !chat.hasOlder)
        // Nothing in common: what is between is not known, so the history begins anew.
        chat.receive(try detail(said(200...229), #","hasOlder":true,"older":"z""#))
        #expect(shown(chat) == ids(200...229) && chat.hasOlder)
        chat.loadOlder()
        #expect(asked == ["a", "z"])
    }

    @Test func aFailedPageWaitsForTheUserAndALostOneIsAskedForAgain() throws {
        let chat = chat()
        chat.receive(try detail(said(31...60), #","hasOlder":true,"older":"a""#))
        chat.loadOlder()
        chat.receive(try answer(#""from":"a","ok":false,"message":"Yok""#))
        #expect(chat.olderProblem == "Yok" && !chat.isLoadingOlder && shown(chat) == ids(31...60))
        chat.loadOlder()
        #expect(chat.olderProblem == nil && asked == ["a", "a"])
        chat.lineCameBack()
        #expect(!chat.isLoadingOlder)
        chat.loadOlder()
        #expect(asked.count == 3)
        line.isUp = false
        chat.lineCameBack()
        chat.loadOlder()
        #expect(!chat.isLoadingOlder && chat.canLoadOlder)
    }

    @Test func thePhoneKeepsOnlyTheEndAndGetsAPlaceFromTheMachine() throws {
        let first = chat()
        first.receive(try detail(said(31...60), #","hasOlder":true,"older":"a""#))
        first.loadOlder()
        first.receive(try answer(#""from":"a","ok":true,"messages":\#(said(1...30)),"hasOlder":false"#))
        first.receive(try detail(said(31...60), #","hasOlder":true,"older":"a""#))
        #expect(!first.hasOlder)
        let kept = try #require(store.load(place))
        #expect(kept.messages.count == 30 && kept.hasOlder)
        let later = chat()
        #expect(later.hasOlder && !later.canLoadOlder)
        later.receive(try detail(said(32...61), #","hasOlder":true,"older":"b""#))
        #expect(later.canLoadOlder && shown(later) == ids(32...61))
    }

    @Test func anOlderServerOnlyTellsThatThereIsMore() throws {
        let chat = chat()
        chat.receive(try detail(said(1...30), #","hasOlder":true"#))
        chat.loadOlder()
        #expect(chat.hasOlder && !chat.canLoadOlder && asked.isEmpty)
    }
}
