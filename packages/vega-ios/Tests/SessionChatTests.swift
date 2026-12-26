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

    private let place = SessionPlace(hostId: "h", sessionId: "s")
    private let line = Line()
    private let outbox: SessionOutbox

    init() { outbox = SessionOutbox(send: Self.sender(line)) }

    private static func sender(_ line: Line) -> (ClientMessage) -> Bool {
        {
            guard line.isUp, let body = try? JSONSerialization.jsonObject(with: Data($0.json.utf8)) as? [String: Any] else { return false }
            line.sent.append(body)
            return true
        }
    }

    private func chat(_ place: SessionPlace? = nil) -> SessionChat {
        SessionChat(place: place ?? self.place, row: nil, approval: Approval(identify: { _ in .confirmed }, isOnScreen: { true }), outbox: outbox, send: Self.sender(line))
    }

    private func detail(_ messages: String?, status: String = "done", _ rest: String = "") throws -> SessionDetail {
        let messages = messages.map { #","messages":\#($0)"# } ?? ""
        guard case .session(let detail)? = ServerMessage(#"{"type":"session","hostId":"h","sessionId":"s","title":"Rapor","status":"\#(status)","pending":null,"lines":[]\#(messages)\#(rest)}"#) else { throw CancellationError() }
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
        #expect(chat.messages?[0].files == ["a.png"] && chat.messages?[1].parts?.items[0].steps == "12 adım · 0:48")
        chat.receive(try detail(nil, #","failed":"unreachable","message":"Yok""#))
        #expect(chat.messages?.count == 2 && chat.panel.detail?.failed == "unreachable" && !chat.isGone)
        chat.close()
        #expect(line.types().last == "session.unwatch")
    }

    @Test func aWrittenMessageGoesAgainUnderTheSameIdUntilItsMachineHasIt() throws {
        let chat = chat()
        chat.draft = "  Devam et \n"
        chat.write()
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

    @Test func aMessageWrittenOfflineOutlivesItsScreen() throws {
        line.isUp = false
        let first = chat()
        first.draft = "Sonra"
        first.write()
        first.close()
        #expect(line.sent.isEmpty)
        line.isUp = true
        outbox.lineCameBack()
        #expect(line.types() == ["session.send"])
        #expect(chat().mail.map(\.text) == ["Sonra"])
        #expect(chat(SessionPlace(hostId: "h", sessionId: "other")).mail.isEmpty)
    }

    @Test func aRefusedMessageWaitsForTheUser() throws {
        let chat = chat()
        chat.draft = "Dene"
        chat.write()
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
}
