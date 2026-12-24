import Foundation
import Testing
@testable import Vega

struct QuestionTests {
    private static let form = #"""
    {"type":"pending","item":{"id":"f1","jobId":"j1","kind":"form","title":"Renk","questions":[
      {"key":"color","text":"Hangi renk?","options":[{"value":"red","label":"Kırmızı","description":"Sıcak"},{"value":"blue","label":"Mavi"}],"multiple":false,"custom":true,"required":true},
      {"key":"pages","text":"Hangi sayfalar?","options":[{"value":"home","label":"Ana sayfa"},{"value":"about","label":"Hakkında"}],"multiple":true,"custom":false},
      {"key":"dark","text":"Koyu da mı?","options":[{"value":"true","label":"Evet"},{"value":"false","label":"Hayır"}],"custom":false,"when":[{"key":"color","op":"eq","value":"blue"}]},
      {"text":"anahtarı yok"}]}}
    """#

    private func item(_ text: String) throws -> PendingItem {
        switch ServerMessage(text) {
        case .pending(let item)?, .question(let item)?: return try #require(item)
        default: throw CancellationError()
        }
    }

    private func sent(_ item: PendingItem, _ answers: QuestionAnswers) throws -> [String: Any] {
        try #require(JSONSerialization.jsonObject(with: Data(ClientMessage.answer(item, answers).json.utf8)) as? [String: Any])
    }

    @Test func readsWhatItKnowsOfAForm() throws {
        let asked = try item(Self.form).asked
        #expect(asked.map(\.key) == ["color", "pages", "dark"])
        #expect(asked[0].options.first?.description == "Sıcak")
        #expect(asked[1].multiple && !asked[1].custom)
    }

    @Test func anOlderServerAsksWithItsTitle() throws {
        let item = try item(#"{"type":"pending","item":{"id":"f1","jobId":"j1","kind":"form","title":"Hangi renk?","detail":"Ayrıntı"}}"#)
        #expect(item.asked == [Question(key: "answer", text: "Hangi renk?")])
        var answers = QuestionAnswers()
        answers.write(" Mavi ", for: item.asked[0])
        #expect(try sent(item, answers)["answer"] as? String == "Mavi")
    }

    @Test func sendsEveryAnswerThatWasAsked() throws {
        let item = try item(Self.form)
        let (color, pages, dark) = (item.asked[0], item.asked[1], item.asked[2])
        var answers = QuestionAnswers()
        answers.pick(pages.options[1], of: pages)
        answers.pick(pages.options[0], of: pages)
        #expect(!answers.isComplete(for: item.asked))
        answers.pick(color.options[1], of: color)
        #expect(answers.active(of: item.asked).count == 3)
        answers.pick(dark.options[0], of: dark)
        let message = try sent(item, answers)
        #expect(message["answer"] as? String == "Mavi, Ana sayfa, Hakkında, Evet")
        #expect(message["answers"] as? NSDictionary == ["color": "blue", "pages": ["home", "about"], "dark": "true"])
        answers.pick(color.options[0], of: color)
        #expect((try sent(item, answers)["answers"] as? [String: Any])?["dark"] == nil)
    }

    @Test func ownWordsAndAnOptionReplaceEachOther() throws {
        let item = try item(Self.form)
        let color = item.asked[0]
        var answers = QuestionAnswers()
        answers.pick(color.options[0], of: color)
        answers.write("Yeşil", for: color)
        #expect(answers.text(of: item.asked) == "Yeşil")
        answers.pick(color.options[0], of: color)
        #expect(answers.text(of: item.asked) == "Kırmızı")
        answers.pick(color.options[0], of: color)
        #expect(!answers.isComplete(for: item.asked))
    }

    @Test func aQuestionStandsOnTheScreenOnce() {
        var chat = Chat()
        let asked = Line(id: "a", role: "vega", text: "Hangi gün?", final: true, asks: "q1")
        chat.receive(asked)
        #expect(!chat.isShown(asked, waiting: ["q1"]))
        #expect(chat.isShown(asked, waiting: []))
        chat.receive(Line(id: "b", role: "user", text: "Cuma", final: true, reply: .init(id: "q1", questions: Lossy([.init(question: "Hangi gün?", answer: "Cuma")]))))
        #expect(!chat.isShown(asked, waiting: []))
    }

    @Test func theCardGoesWhenTheHostSaysSo() {
        guard case .question(nil)? = ServerMessage(#"{"type":"question","item":null}"#) else { Issue.record("no question"); return }
        #expect(ClientMessage.capabilities.contains("questions"))
    }
}
