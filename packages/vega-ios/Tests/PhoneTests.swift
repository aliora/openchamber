import Foundation
import Testing
@testable import Vega

private func call(_ action: String, _ parameters: String = "{}", id: String = "c1", more: String = "") throws -> PhoneCall {
    try JSONDecoder().decode(PhoneCall.self, from: Data(#"{"id":"\#(id)","action":"\#(action)","parameters":\#(parameters),"issuedAt":1766500000000\#(more)}"#.utf8))
}

private func code(_ result: [String: Any]) -> String? { (result["error"] as? [String: Any])?["code"] as? String }
private func title(_ result: [String: Any]) -> String? { (result["card"] as? [String: Any])?["title"] as? String }

@MainActor
struct PhoneDeskTests {
    private let file = URL.temporaryDirectory.appending(path: "phone-\(UUID().uuidString).json")

    private final class Counter { var runs = 0 }

    private func desk(_ counter: Counter = Counter(), others: Bool = false, undo: PhoneUndo? = nil, failure: PhoneFailure? = nil) -> PhoneDesk {
        PhoneDesk(handlers: ["test.write": { _ in
            PhonePlan(ask: PhoneText("Yap", "iş", fields: [("Ad", "iş"), ("Yer", nil)]), reachesOthers: others) {
                counter.runs += 1
                if let failure { throw failure }
                return .init(card: PhoneText("Yapıldı", "iş"), undo: undo, data: ["id": "x"])
            }
        }], log: PhoneLog(file: file))
    }

    @Test func aCallThatComesTwiceRunsOnce() async throws {
        let counter = Counter()
        let first = await desk(counter).answer(try call("test.write"))
        // A new desk is the app after a restart.
        let second = await desk(counter).answer(try call("test.write"))
        #expect(counter.runs == 1)
        #expect(title(first) == "Yapıldı" && title(second) == "Yapıldı")
        #expect(first["done"] == nil && second["done"] as? Bool == true)
    }

    @Test func describingChangesNothing() async throws {
        let counter = Counter()
        let result = await desk(counter).answer(try call("test.write", more: #","describe":true"#))
        #expect(counter.runs == 0 && title(result) == "Yap")
        #expect(((result["card"] as? [String: Any])?["fields"] as? [[String: String]]) == [["label": "Ad", "value": "iş"]])
        #expect((result["card"] as? [String: Any])?["undo"] as? Bool == true)
    }

    @Test func whatReachesOthersWaitsForAYes() async throws {
        let counter = Counter()
        #expect(code(await desk(counter, others: true).answer(try call("test.write"))) == "ask")
        #expect(counter.runs == 0)
        #expect(await desk(counter, others: true).answer(try call("test.write", more: #","approved":true"#))["ok"] as? Bool == true)
        #expect(counter.runs == 1)
    }

    @Test func aFailedChangeMayBeTriedAgain() async throws {
        let counter = Counter()
        #expect(code(await desk(counter, failure: .failed("disk")).answer(try call("test.write"))) == "failed")
        #expect(await desk(counter).answer(try call("test.write"))["ok"] as? Bool == true)
        #expect(counter.runs == 2)
    }

    @Test func aChangeCutShortIsNotRunAgain() async throws {
        try PhoneLog(file: file).begin("c1")
        let counter = Counter()
        #expect(code(await desk(counter).answer(try call("test.write"))) == "unknown")
        #expect(counter.runs == 0)
    }

    @Test func saysWhatItCannotDo() async throws {
        #expect(code(await desk().answer(try call("home.unlock"))) == "unsupported")
        #expect(code(await desk().answer(try call("undo", #"{"id":"gone"}"#, id: "undo-gone"))) == "failed")
    }

    @Test func forgettingRemovesTheRecord() async throws {
        let desk = desk()
        _ = await desk.answer(try call("test.write"))
        desk.forget()
        #expect(!FileManager.default.fileExists(atPath: file.path))
        #expect(await desk.answer(try call("test.write"))["done"] == nil)
    }

    /// The names in the server's `phone-actions.js`; `undo` belongs to the desk itself.
    @Test func everyActionHasAHandler() throws {
        let server = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../web/server/lib/vega/phone-actions.js")
        guard let source = try? String(contentsOf: server, encoding: .utf8) else { return }
        let actions = Set(source.matches(of: /define\('([a-z.]+)'/).map { String($0.output.1) }).subtracting(["undo"])
        #expect(actions.count > 25)
        #expect(actions == Set(PhoneDesk.handlers.keys))
    }
}

struct PhoneTimeTests {
    @Test func readsLocalTimesAndDates() throws {
        let time = try PhoneTime("2026-01-31T14:30")
        #expect(time.hasClock && PhoneTime.text(time.date) == "2026-01-31T14:30:00")
        #expect(PhoneTime.words(time.date) == "31 Ocak Cumartesi 14:30")
        let day = try PhoneTime("2026-01-31")
        #expect(!day.hasClock && PhoneTime.text(day.date, hasClock: false) == "2026-01-31")
        #expect(PhoneTime.text(day.asEnd, hasClock: false) == "2026-02-01")
        #expect(throws: PhoneFailure.self) { try PhoneTime("2026-02-31") }
        #expect(throws: PhoneFailure.self) { try PhoneTime("yarın") }
    }

    @Test func findsTheNextRing() throws {
        let evening = try PhoneTime("2026-01-31T22:00").date
        #expect(PhoneTime.next(hour: 7, minute: 5, after: evening).map { PhoneTime.text($0) } == "2026-02-01T07:05:00")
        // Monday and Friday, asked on a Saturday.
        #expect(PhoneTime.next(hour: 7, minute: 0, after: evening, on: [2, 6]).map { PhoneTime.text($0) } == "2026-02-02T07:00:00")
    }

    @Test func freeTimeSkipsWhatIsBusy() throws {
        func at(_ clock: String) throws -> Date { try PhoneTime("2026-01-31T\(clock)").date }
        let busy = [(try at("10:00"), try at("11:00")), (try at("10:30"), try at("12:00")), (try at("12:10"), try at("13:00"))]
        let free = CalendarWork.freeSlots(from: try at("09:00"), to: try at("15:00"), busy: busy, atLeast: 1800)
        #expect(free == [DateInterval(start: try at("09:00"), end: try at("10:00")), DateInterval(start: try at("13:00"), end: try at("15:00"))])
        #expect(CalendarWork.freeSlots(from: try at("09:00"), to: try at("09:10"), busy: [], atLeast: 1800).isEmpty)
    }
}

struct PhoneInputTests {
    @Test func dialsOnlyNumbers() {
        #expect(WindowWork.dialable("+90 (555) 000 00 00") == "+905550000000")
        #expect(WindowWork.dialable("112") == "112")
        #expect(WindowWork.dialable("*21*0555#") == nil)
        #expect(WindowWork.dialable("0555,1") == nil)
        #expect(WindowWork.dialable("ali") == nil)
    }

    @Test func aMailLinkKeepsItsText() throws {
        #expect(try WindowWork.mailLink(to: ["a@b.co"], subject: "x&bcc=c@d.co", body: "ş ?").absoluteString
            == "mailto:a@b.co?subject=x%26bcc%3Dc@d.co&body=%C5%9F%20%3F")
    }

    @Test func splitsANameAtItsLastWord() {
        #expect(ContactWork.split("Ada Su Deniz") == ("Ada Su", "Deniz"))
        #expect(ContactWork.split("Ada") == ("Ada", ""))
    }

    @Test func readsTheHostsMessages() {
        guard case .phoneCall(let call)? = ServerMessage(#"{"type":"phone.call","call":{"id":"c","action":"alarm.set","parameters":{"time":"07:00","days":["mon"]},"issuedAt":1000,"describe":true}}"#),
              case .phoneCards(let cards)? = ServerMessage(#"{"type":"phone.cards","cards":[{"id":"a","action":"alarm.set","at":5,"title":"t","state":"done","undo":true},{"id":"b","action":"x","at":6,"title":"t","state":"queued","undo":false}]}"#),
              case .phoneCancel("c")? = ServerMessage(#"{"type":"phone.cancel","id":"c"}"#) else {
            Issue.record("not read"); return
        }
        #expect(call.parameters.days == ["mon"] && call.describe == true && call.issued == Date(timeIntervalSince1970: 1))
        #expect(cards.map(\.canUndo) == [true, false])
    }

    @Test func cardsTakeTheirPlaceAndChangeThere() {
        var chat = Chat()
        let card = PhoneCard(id: "a", action: "alarm.set", at: 5, title: "Alarm kuruldu", detail: nil, state: .done, undo: true)
        chat.receive(card)
        chat.receive(PhoneCard(id: "a", action: "alarm.set", at: 5, title: "Alarm kuruldu", detail: nil, state: .undone, undo: false))
        #expect(chat.phoneCards?.map(\.state) == [.undone])
        #expect(chat.entries.map(\.id) == ["phone:a"])
    }
}
