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

private func card(sha: String = "ab", turn: Int = 1, story: String = "fener", undoable: Bool = false) -> String {
    #"{"story":"\#(story)","title":"Fener","sha":"\#(sha)","has_video":\#(!sha.isEmpty),"seconds":null,"bytes":10,"arrived_at":1.5,"turn":\#(turn),"note":"","at":null,"text":"","renewed":false,"undoable":\#(undoable)}"#
}

private func board(waiting: String = "", approved: String = "", fix: String = "") -> String {
    #"{"waiting":[\#(waiting)],"approved":[\#(approved)],"fix":[\#(fix)],"trash":[],"note_limit":1000}"#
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

    @Test func lookingAndOpeningDecideNothing() async throws {
        let seen = try await waiting()
        reviews.open()
        reviews.show(seen.place)
        await reviews.refresh()
        reviews.close()
        #expect(host.sent.isEmpty)
    }

    @Test func opensTheOnlyVideoAndOtherwiseTheList() async throws {
        let only = try await waiting()
        reviews.open()
        #expect(reviews.path == [only.place])
        _ = try await waiting(card() + "," + card(story: "pusula"))
        reviews.open()
        #expect(reviews.path.isEmpty && reviews.isOpen)
        _ = try await waiting(card(sha: ""))
        reviews.open()
        #expect(reviews.path.isEmpty)
    }

    @Test func aChangedVideoIsReadAgainAndNotDecided() async throws {
        let seen = try await waiting()
        host.say(#"{"error":"Bu video değişti.","code":"changed"}"#, status: 409)
        host.say(board(waiting: card(sha: "cd", turn: 2)))
        #expect(await reviews.decide(.approve, seen) == false)
        #expect(reviews.refusal == "Bu video değişti." && host.sent.count == 1)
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
        #expect(reviews.refusal == "Kararın gitmedi. Yeniden dene." && host.sent.count == 1)
    }

    @Test func withoutTheLineTheOutcomeStaysOpen() async throws {
        let seen = try await waiting()
        #expect(await reviews.decide(.trash, seen) == false)
        #expect(reviews.refusal?.contains("bağlantı dönünce") == true && host.sent.count == 1)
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
        #expect(reviews.board?.waitingLabel == "1 video onay bekliyor")
    }
}
