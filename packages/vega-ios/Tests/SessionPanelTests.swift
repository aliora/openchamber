import Foundation
import Testing
@testable import Vega

@MainActor
struct SessionPanelTests {
    private final class Line { var sent: [[String: Any]] = [] }

    private let place = SessionPlace(hostId: "h", sessionId: "s")
    private let line = Line()

    private func panel(_ identity: Identity = .confirmed) -> SessionPanel {
        SessionPanel(place: place, row: nil, approval: Approval(identify: { _ in identity }, isOnScreen: { true })) { [line] in
            guard let body = try? JSONSerialization.jsonObject(with: Data($0.json.utf8)) as? [String: Any] else { return false }
            line.sent.append(body)
            return true
        }
    }

    private func detail(_ pending: String = "null", _ rest: String = "", session: String = "s") throws -> SessionDetail {
        guard case .session(let detail)? = ServerMessage(#"{"type":"session","hostId":"h","sessionId":"\#(session)","lines":["son"],"pending":\#(pending)\#(rest)}"#) else { throw CancellationError() }
        return detail
    }

    private let permission = #"{"id":"i1","jobId":"s","kind":"permission","title":"Sil","irreversible":true}"#
    private let question = #"{"id":"q1","jobId":"s","kind":"form","title":"Renk","questions":[{"key":"color","text":"Hangi renk?","options":[{"value":"red","label":"Kırmızı"}],"custom":true}]}"#

    private func answers(_ item: PendingItem) -> QuestionAnswers {
        var answers = QuestionAnswers()
        answers.write("mavi", for: item.asked[0])
        return answers
    }

    @Test func asksItsMachineWhenItOpens() {
        _ = panel()
        #expect(line.sent.count == 1 && line.sent[0]["type"] as? String == "session.open" && line.sent[0]["hostId"] as? String == "h")
    }

    @Test func aPermissionNeedsFaceIDAndNamesItsSession() async throws {
        let refused = panel(.refused)
        refused.receive(try detail(permission))
        await refused.approval.approve()
        #expect(line.sent.count == 1 && refused.approval.item != nil)

        let panel = panel()
        panel.receive(try detail(permission))
        await panel.approval.approve()
        let sent = try #require(line.sent.last)
        #expect(sent["type"] as? String == "session.reply" && sent["sessionId"] as? String == "s" && sent["itemId"] as? String == "i1")
        #expect(sent["decision"] as? String == "approve" && sent["method"] as? String == "faceid" && sent["jobId"] == nil)
        #expect(panel.answeredId == "i1" && !panel.isDone)
        panel.receive(try detail("null", #","answer":{"itemId":"i1","result":"sent"}"#))
        #expect(panel.isDone && panel.notice == nil)
    }

    @Test func aQuestionIsAnsweredOnceAndNeverDecides() throws {
        let panel = panel()
        panel.receive(try detail(question))
        let item = try #require(panel.question)
        #expect(panel.approval.item == nil)
        panel.answer(item, answers(item))
        panel.answer(item, answers(item))
        #expect(line.sent.count == 2)
        #expect(line.sent[1]["decision"] == nil && (line.sent[1]["answers"] as? [String: String])?["color"] == "mavi")
        panel.receive(try detail(permission, #","answer":{"itemId":"q1","result":"sent"}"#))
        #expect(!panel.isDone && panel.approval.item?.id == "i1")
    }

    @Test func saysWhenAnotherDeviceWasFaster() throws {
        let panel = panel()
        panel.receive(try detail(question))
        panel.receive(try detail())
        #expect(panel.notice == SessionPanel.gone && !panel.isDone)

        let late = self.panel()
        late.receive(try detail(question))
        let item = try #require(late.question)
        late.answer(item, answers(item))
        late.receive(try detail("null", #","answer":{"itemId":"q1","result":"gone"}"#))
        #expect(late.notice == SessionPanel.gone && !late.isDone)
    }

    @Test func aFailedAnswerCanBeGivenAgain() throws {
        let panel = panel()
        panel.receive(try detail(permission))
        panel.approval.deny()
        #expect(panel.approval.item == nil)
        panel.receive(try detail(permission, #","answer":{"itemId":"i1","result":"failed","message":"Ulaşılamadı."}"#))
        #expect(panel.notice == "Ulaşılamadı." && panel.approval.item?.id == "i1" && panel.answeredId == nil)
    }

    @Test func anUnreachableMachineIsNotAnAnswerFromElsewhere() throws {
        let panel = panel()
        panel.receive(try detail(question))
        panel.receive(try detail("null", #","failed":"unreachable""#))
        #expect(panel.notice == nil && panel.detail?.failed == "unreachable")
    }

    @Test func anAnswerLostWithTheLineIsAskedAgain() throws {
        let panel = panel()
        panel.receive(try detail(question))
        let item = try #require(panel.question)
        panel.answer(item, answers(item))
        panel.lineCameBack()
        panel.receive(try detail(question))
        #expect(panel.answeredId == nil && panel.notice != nil && panel.question != nil)
    }

    @Test func anotherSessionIsNotShown() throws {
        let panel = panel()
        panel.receive(try detail(permission, session: "other"))
        #expect(panel.detail == nil && panel.approval.item == nil)
    }
}
