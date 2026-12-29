import CryptoKit
import Foundation
import Testing
@testable import Vega

struct SealedNoticeTests {
    private let key = Data(repeating: 7, count: 32)

    private func sealed(_ json: String) throws -> [AnyHashable: Any] {
        let box = try AES.GCM.seal(Data(json.utf8), using: SymmetricKey(data: key))
        return ["enc": "v1." + (try #require(box.combined)).base64EncodedString()]
    }

    private func notice(_ data: String) throws -> SealedNotice {
        try #require(SealedNotice(sealed(#"{"title":"Başlık","body":"Gövde","data":\#(data)}"#), key: key))
    }

    @Test func opensWithThisPhonesKeyOnly() throws {
        let userInfo = try sealed(#"{"title":"Başlık","body":"Gövde","data":{"kind":"finished","hostId":"h","sessionId":"s"}}"#)
        let notice = try #require(SealedNotice(userInfo, key: key))
        #expect(notice.title == "Başlık" && notice.body == "Gövde" && notice.data.sessionId == "s")
        #expect(SealedNotice(userInfo, key: Data(repeating: 8, count: 32)) == nil)
        #expect(SealedNotice(userInfo, key: nil) == nil)
    }

    @Test(arguments: ["", "v1.", "v1.!!", "v2.AAAA", "v1.AAAA"])
    func refusesWhatIsNoNotice(_ enc: String) {
        #expect(SealedNotice(["enc": enc], key: key) == nil)
        #expect(SealedNotice([:], key: key) == nil)
    }

    @Test func offersButtonsOnlyForWhatTheyCanAnswer() throws {
        #expect(try notice(#"{"kind":"permission","itemId":"i"}"#).buttons == .permission)
        #expect(try notice(#"{"kind":"question","itemId":"i","canReply":true}"#).buttons == .question)
        #expect(try notice(#"{"kind":"question","itemId":"i","canReply":false}"#).buttons == nil)
        #expect(try notice(#"{"kind":"question"}"#).buttons == nil)
        #expect(try notice(#"{"kind":"finished","hostId":"h","sessionId":"s"}"#).buttons == nil)
    }
}

struct NoticeMessageTests {
    private func body(_ message: ClientMessage) throws -> [String: Any] {
        try #require(try JSONSerialization.jsonObject(with: Data(message.json.utf8)) as? [String: Any])
    }

    @Test func readsTheChoices() throws {
        guard case .notices(let choices)? = ServerMessage(#"{"type":"notices","settings":{"asks":true,"atComputer":false},"muted":[{"hostId":"h","sessionId":"s"}]}"#) else {
            throw CancellationError()
        }
        #expect(choices.settings == ["asks": true, "atComputer": false])
        #expect(choices.muted == [SessionPlace(hostId: "h", sessionId: "s")])
        #expect(ClientMessage.capabilities.contains("notices"))
    }

    @Test func writesWhatTheOwnerChanges() throws {
        let place = SessionPlace(hostId: "h", sessionId: "s")
        let set = try body(.setNotice("asks", false))
        #expect(set["type"] as? String == "notices.set" && set["settings"] as? [String: Bool] == ["asks": false])
        let mute = try body(.mute(place, true))
        #expect(mute["type"] as? String == "notices.mute" && mute["hostId"] as? String == "h" && mute["sessionId"] as? String == "s" && mute["muted"] as? Bool == true)
        let session = try body(.onScreen(true, place))
        #expect(session["type"] as? String == "notices.screen" && session["active"] as? Bool == true && session["sessionId"] as? String == "s")
        let chat = try body(.onScreen(true, nil))
        #expect(chat["active"] as? Bool == true && chat["sessionId"] == nil)
    }

    @MainActor @Test func registersWithTheKeyThatOpensItsNotices() throws {
        let request = try PhoneNotices.registration(of: "ab12", key: Data([1, 2, 3]))
        let body = try JSONDecoder().decode([String: String].self, from: #require(request.body))
        #expect(request.method == "POST" && request.path == "/api/push/apns-token")
        #expect(body == ["token": "ab12", "platform": "ios", "environment": "sandbox", "pushKey": "AQID", "app": "vega"])
    }
}

struct NoticeReplyTests {
    private let permission = #"{"id":"i","jobId":"s","kind":"permission","title":"Sil"}"#
    private let question = #"{"id":"i","jobId":"s","kind":"form","title":"Renk","questions":[{"key":"color","text":"Hangi renk?","options":[],"custom":true}]}"#

    private func reply(_ answer: NoticeReply.Answer = .deny) -> NoticeReply {
        NoticeReply(place: SessionPlace(hostId: "h", sessionId: "s"), itemId: "i", answer: answer)
    }

    private func detail(_ pending: String, _ rest: String = "", session: String = "s") throws -> SessionDetail {
        guard case .session(let detail)? = ServerMessage(#"{"type":"session","hostId":"h","sessionId":"\#(session)","lines":[],"pending":\#(pending)\#(rest)}"#) else { throw CancellationError() }
        return detail
    }

    private func answer(_ result: String) -> String { #","answer":{"itemId":"i","result":"\#(result)"}"# }

    private func sent(_ step: NoticeReply.Step) throws -> [String: Any] {
        guard case .send(let message) = step else { throw CancellationError() }
        return try #require(try JSONSerialization.jsonObject(with: Data(message.json.utf8)) as? [String: Any])
    }

    private func outcome(_ step: NoticeReply.Step) throws -> String? {
        guard case .done(let problem) = step else { throw CancellationError() }
        return problem
    }

    private func waits(_ step: NoticeReply.Step) -> Bool { if case .wait = step { true } else { false } }

    @Test func deniesOnceAndEndsWhenItArrived() throws {
        var reply = reply()
        #expect(waits(reply.next(try detail(permission, session: "other"))))
        let body = try sent(reply.next(detail(permission)))
        #expect(body["type"] as? String == "session.reply" && body["sessionId"] as? String == "s" && body["itemId"] as? String == "i")
        #expect(waits(reply.next(try detail(permission))))
        #expect(try outcome(reply.next(detail("null", answer("sent")))) == nil)
    }

    @Test func sendsTheTypedWords() throws {
        var reply = reply(.words(" mavi \n"))
        let body = try sent(reply.next(detail(question)))
        #expect(String(describing: body["answers"]).contains("mavi"))
    }

    @Test func neverSendsAnAnswerThatDoesNotFit() throws {
        for (given, pending) in [(NoticeReply.Answer.deny, question), (.words("evet"), permission), (.words("  "), question)] {
            var reply = reply(given)
            #expect(try outcome(reply.next(detail(pending))) != nil && !reply.isSent)
        }
    }

    @Test func tellsWhatWasAnsweredElsewhereOrOutOfReach() throws {
        var elsewhere = reply()
        #expect(try outcome(elsewhere.next(detail("null"))) == SessionPanel.gone)
        var newer = reply()
        #expect(try outcome(newer.next(detail(permission.replacingOccurrences(of: #""id":"i""#, with: #""id":"j""#)))) == SessionPanel.gone)
        var away = reply()
        #expect(try outcome(away.next(detail("null", #","failed":"unreachable""#))) != nil)
        var refused = reply()
        _ = refused.next(try detail(permission))
        #expect(try outcome(refused.next(detail(permission, answer("failed")))) != nil)
    }

    @Test func asksAgainAfterADropButClaimsNothingWhenTheRequestIsGone() throws {
        var lost = reply()
        _ = lost.next(try detail(permission))
        lost.lineCameBack()
        _ = try sent(lost.next(detail(permission)))
        var arrived = reply()
        _ = arrived.next(try detail(permission))
        arrived.lineCameBack()
        #expect(try outcome(arrived.next(detail("null"))) == NoticeReply.uncertain)
    }
}

@MainActor
struct NoticeVisitTests {
    private let conversation = Conversation(host: PairedHost(label: "Deneme", addresses: [], token: ""))

    @Test func anUndeliveredJobComesBackToTheField() {
        conversation.goTo(.sessions)
        conversation.follow(.init(kind: "undelivered", draft: "Yedeği al"))
        #expect(conversation.draft == "Yedeği al" && conversation.page == .vega && conversation.visits == 1)
    }

    @Test func aSessionOpensBeforeTheLineAndTheListWaitsForIt() {
        conversation.follow(.init(kind: "finished"))
        #expect(conversation.visits == 0 && conversation.session == nil)
        conversation.follow(.init(kind: "finished", hostId: "h", sessionId: "s"))
        #expect(conversation.visits == 1 && conversation.session?.place == SessionPlace(hostId: "h", sessionId: "s"))
    }

    @Test func aVideoOpensBeforeTheLineAndIsNotDecided() {
        conversation.follow(.init(kind: "review", story: "fener", sha: "ab"))
        #expect(conversation.reviews.shown == ReviewPlace(story: "fener", sha: "ab") && conversation.session?.place == .videos)
        #expect(conversation.visits == 1 && !conversation.reviews.isDeciding)
        conversation.follow(.init(kind: "review", hostId: "h", sessionId: "s", story: "fener", sha: "ab"))
        #expect(conversation.session?.place == SessionPlace(hostId: "h", sessionId: "s"))
    }

    @Test func aServerWithoutNoticesOffersNone() {
        conversation.receive(.text(#"{"type":"notices","settings":{"asks":true},"muted":[]}"#))
        #expect(conversation.notices != nil)
        conversation.receive(.text(#"{"type":"state","state":"asleep","voiceAvailable":true}"#))
        #expect(conversation.notices == nil)
    }
}
