import Foundation
import Testing
@testable import Vega

@MainActor private final class ReviewHost {
    var asked: [HostRequest] = []
    var answers: [() async throws -> HostResponse] = []

    func answer(_ request: HostRequest) async throws -> HostResponse {
        asked.append(request)
        guard !answers.isEmpty else { throw URLError(.notConnectedToInternet) }
        return try await answers.removeFirst()()
    }

    func say(_ body: String, status: Int = 200) { answers.append { HostResponse(status: status, body: Data(body.utf8)) } }
    func drop() { answers.append { throw URLError(.networkConnectionLost) } }
    var sent: [HostRequest] { asked.filter { $0.method == "POST" } }
}

private func card(sha: String = "ab", turn: Int = 1, story: String = "fener", undoable: Bool = false, at: Double? = nil, session: String? = nil, extra: String = "") -> String {
    #"{"story":"\#(story)","title":"Fener","sha":"\#(sha)","has_video":\#(!sha.isEmpty),"seconds":null,"bytes":10,"arrived_at":1.5,"turn":\#(turn),"note":"","at":\#(at.map { "\($0)" } ?? "null"),"text":"","renewed":false,"undoable":\#(undoable),"session":\#(session.map { #"{"hostId":"h","sessionId":"\#($0)","title":"Hikâye","hostLabel":"Ev"}"# } ?? "null")\#(extra)}"#
}

private func board(waiting: String = "", approved: String = "", fix: String = "") -> String {
    #"{"waiting":[\#(waiting)],"approved":[\#(approved)],"fix":[\#(fix)],"trash":[],"uploads":[{"story":"eski","state":"scheduled"}],"stuck":[{"story":"eski"}],"note_limit":1000}"#
}

@MainActor struct ReviewTests {
    private let host = ReviewHost()
    private let reviews: Reviews

    init() {
        reviews = Reviews(folder: .temporaryDirectory.appending(path: UUID().uuidString)) { [host] in try await host.answer($0) }
    }

    private func waiting(_ cards: String = card()) async throws -> ReviewCard {
        host.say(board(waiting: cards))
        await reviews.refresh()
        return try #require(reviews.board?.waiting.first)
    }

    @Test func sendsWhatWasSeen() async throws {
        let seen = try await waiting()
        host.say(board(fix: card(turn: 2, undoable: true)))
        #expect(await reviews.decide(.fix, seen, note: "Ses kısık"))
        let request = try #require(host.sent.first)
        let body = try #require(try JSONSerialization.jsonObject(with: request.body ?? Data()) as? [String: Any])
        #expect(request.path == "/api/vega/reviews/decision")
        #expect(body["story"] as? String == "fener" && body["sha"] as? String == "ab" && body["turn"] as? Int == 1)
        #expect(body["decision"] as? String == "fix" && body["note"] as? String == "Ses kısık")
        #expect(reviews.board?.waiting.isEmpty == true && reviews.board?.fix.first?.undoable == true)
    }

    @Test func answersTheQuestionThatWasShown() async throws {
        func question(at index: Int) throws -> String? {
            try #require(try JSONSerialization.jsonObject(with: host.sent[index].body ?? Data()) as? [String: Any])["question"] as? String
        }
        let publish = #","question":"publish""#
        let plain = try await waiting()
        // The computer asks about publishing by now, but the owner still saw the old question.
        host.say(board(waiting: card(extra: publish)))
        await reviews.refresh()
        host.say(board(waiting: card(turn: 2, extra: publish)))
        #expect(await reviews.decide(.approve, plain) == false)
        #expect(reviews.refusal?.text == "Soru değişti, onayın sayılmadı. Yeniden bak.")
        #expect(try question(at: 0) == nil)
        let asked = try #require(reviews.board?.waiting.first)
        host.say(board(approved: card(turn: 3, undoable: true, extra: publish)))
        #expect(await reviews.decide(.approve, asked))
        #expect(try question(at: 1) == "publish")
        host.say(board(waiting: card(turn: 4, extra: publish)))
        #expect(await reviews.decide(.undo, try #require(reviews.board?.approved.first)))
        #expect(try question(at: 2) == nil)
    }

    @Test func lookingAndOpeningDecideNothing() async throws {
        let seen = try await waiting()
        reviews.shown = seen.place
        await reviews.refresh()
        reviews.shown = nil
        #expect(host.sent.isEmpty)
    }

    @Test func aChangedVideoIsReadAgainAndNotDecided() async throws {
        let seen = try await waiting()
        host.say(#"{"error":"Bu video değişti.","code":"changed"}"#, status: 409)
        host.say(board(waiting: card(sha: "cd", turn: 2)))
        #expect(await reviews.decide(.approve, seen) == false)
        #expect(reviews.refusal?.text == "Bu video değişti." && host.sent.count == 1)
        #expect(reviews.board?.find(seen.place) == nil && reviews.board?.newest(of: "fener")?.sha == "cd")
    }

    @Test func aLostAnswerCountsWhenTheListSaysSo() async throws {
        let seen = try await waiting()
        host.drop()
        host.say(board(approved: card(turn: 2)))
        #expect(await reviews.decide(.approve, seen))
        #expect(reviews.refusal == nil && host.sent.count == 1)
    }

    @Test func aLostDecisionIsNotRepeated() async throws {
        let seen = try await waiting()
        host.drop()
        host.say(board(waiting: card()))
        #expect(await reviews.decide(.approve, seen) == false)
        #expect(reviews.refusal?.text == "Kararın gitmedi. Yeniden dene." && host.sent.count == 1)
    }

    @Test func withoutTheLineTheOutcomeStaysOpen() async throws {
        let seen = try await waiting()
        #expect(await reviews.decide(.trash, seen) == false)
        #expect(reviews.refusal?.text.contains("bağlantı dönünce") == true && host.sent.count == 1)
        #expect(reviews.board?.waiting.count == 1)
    }

    @Test func anOldReadingDoesNotUndoADecision() async throws {
        let seen = try await waiting()
        let (gate, open) = AsyncStream<Void>.makeStream()
        host.answers.append {
            for await _ in gate { break }
            return HostResponse(status: 200, body: Data(board(waiting: card()).utf8))
        }
        let reading = Task { await reviews.refresh() }
        while host.asked.count < 2 { await Task.yield() }
        host.say(board(approved: card(turn: 2)))
        #expect(await reviews.decide(.approve, seen))
        open.yield()
        await reading.value
        #expect(reviews.board?.approved.count == 1 && reviews.board?.waiting.isEmpty == true)
    }

    @Test func aComputerWithoutReviewsShowsNone() async throws {
        _ = try await waiting()
        host.say("", status: 404)
        await reviews.refresh()
        #expect(reviews.board == nil)
        _ = try await waiting()
        host.drop()
        await reviews.refresh()
        #expect(reviews.board?.waiting.count == 1)
    }
}

struct ReviewSessionTests {
    private let host = SessionHost(id: "h", label: "Ev", online: true, sessions: [session("s", .done, at: 1), session("ask", .waiting)])

    private func read(_ text: String) throws -> ReviewBoard { try JSONDecoder().decode(ReviewBoard.self, from: Data(text.utf8)) }

    @Test func aSessionWithVideosWaitsOnce() throws {
        let two = try read(board(waiting: card(session: "s") + "," + card(story: "pusula", session: "s")))
        let hosts = [host].asking(for: two)
        #expect(hosts[0].sessions.map(\.id) == ["s", "ask"] && hosts[0].sessions[0].status == .waiting && hosts[0].sessions[0].asks == "video")
        #expect(WorkCount(cards: [], hosts: hosts).label == "2 oturum seni bekliyor")
        // It asks something of its own too.
        let same = try read(board(waiting: card(session: "ask")))
        #expect(WorkCount(cards: [], hosts: [host].asking(for: same)).waiting == 1)
        #expect([host].asking(for: nil) == [host] && [host].asking(for: ReviewBoard()) == [host])
    }

    @Test func aParentWithAVideoAndItsWaitingChildAreTwo() throws {
        let host = SessionHost(id: "h", label: "Ev", online: true, sessions: [session("s"), session("child", .waiting, parent: "s")])
        let hosts = [host].asking(for: try read(board(waiting: card(session: "s"))))
        #expect(WorkCount(cards: [], hosts: hosts).waiting == 2)
    }

    @Test func aMachineThatIsAwayStillHasItsVideo() throws {
        let one = try read(board(waiting: card(session: "s")))
        let hosts = [SessionHost]().asking(for: one)
        #expect(hosts.map(\.label) == ["Ev"] && hosts[0].online == false && hosts[0].sessions.map(\.title) == ["Hikâye"])
        #expect(hosts.onlyWaiting == SessionPlace(hostId: "h", sessionId: "s"))
    }

    @Test func aDecisionCanBeTakenBackWhileTheMachineIsAway() throws {
        let now = Date.now.timeIntervalSince1970
        let done = try read(board(approved: card(turn: 2, undoable: true, at: now - 60, session: "s")))
        let hosts = [SessionHost]().asking(for: done)
        #expect(hosts.first?.sessions.map(\.id) == ["s"] && WorkCount(cards: [], hosts: hosts).waiting == 0)
        #expect([host].asking(for: done) == [host])
    }

    @Test func tellsWhenTheVideoGoesOut() throws {
        func time(_ day: Int, question: String = "publish") throws -> String? {
            let at = try #require(Calendar.current.date(from: DateComponents(year: 2026, month: 12, day: day, hour: 20))).timeIntervalSince1970
            let one = try read(board(waiting: card(extra: #","question":"\#(question)","publish_at":\#(at)"#)))
            return one.waiting[0].publishTime(try #require(Calendar.current.date(from: DateComponents(year: 2026, month: 12, day: 15, hour: 9))))
        }
        #expect(try time(16) == "Çarşamba 20:00")
        #expect(try time(23) == "23 Aralık Çarşamba 20:00")
        #expect(try time(14) == "14 Aralık Pazartesi 20:00")
        #expect(try time(16, question: "") == nil)
        #expect(try read(board(waiting: card(extra: #","question":"publish","publish_at":null"#))).waiting[0].publishTime() == nil)
    }

    @Test func videosWithoutASessionHaveARowUntilADayAfterTheDecision() throws {
        #expect([SessionHost]().asking(for: try read(board(waiting: card()))).onlyWaiting == .videos)
        let now = Date.now.timeIntervalSince1970
        let decided = [SessionHost]().asking(for: try read(board(approved: card(turn: 2, at: now - 60))))
        #expect(decided.first?.sessions.map(\.status) == [.done] && WorkCount(cards: [], hosts: decided).waiting == 0)
        #expect([SessionHost]().asking(for: try read(board(approved: card(turn: 2, at: now - 90_000)))).isEmpty)
    }

    @Test func aVideoThatCannotBeWatchedDoesNotWait() throws {
        #expect([host].asking(for: try read(board(waiting: card(sha: "", session: "s")))) == [host])
    }

    @Test func aDecisionStandsAtItsMessageUntilItIsTakenBack() throws {
        func user(_ id: String, _ text: String) throws -> SessionMessage {
            let data = try JSONSerialization.data(withJSONObject: ["id": id, "role": "user", "at": 1, "text": text, "files": []])
            return try JSONDecoder().decode(SessionMessage.self, from: data)
        }
        let item = try #require(try read(board(fix: card(turn: 2, session: "s"))).items(in: SessionPlace(hostId: "h", sessionId: "s")).first)
        let first = try user("1", "Düzelt (fener): kısık"), other = try user("2", "Düzelt (pusula): kısık")
        let back = try user("3", "Karar geri alındı (fener): video yeniden onay bekliyor."), again = try user("4", "Düzelt (fener): yavaş")
        #expect(item.message(in: [first, other]) == "1")
        let approved = try #require(try read(board(approved: card(turn: 2, session: "s"))).items(in: SessionPlace(hostId: "h", sessionId: "s")).first)
        let publish = try user("5", "Yayınla (fener)."), plain = try user("6", "Onayla (fener).")
        #expect(approved.message(in: [publish]) == "5" && approved.message(in: [plain]) == "6")
        #expect(item.message(in: [first, back]) == nil && item.message(in: [first, back, again]) == "4" && item.message(in: [other]) == nil)
    }
}
