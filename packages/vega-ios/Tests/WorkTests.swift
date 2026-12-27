import Foundation
import Testing
@testable import Vega

private func step(_ id: String, _ status: WorkStatus = .done, _ text: String = "adım", steps: [WorkStep]? = nil) -> WorkStep {
    WorkStep(id: id, text: text, status: status, steps: steps)
}

private func card(_ id: String, _ status: WorkStatus = .running, at startedAt: Double = 0, steps: [WorkStep] = [], endedAt: Double? = nil,
                  dropped: Int? = nil) -> WorkCard {
    WorkCard(id: id, title: "iş", status: status, startedAt: startedAt, endedAt: endedAt, steps: steps, dropped: dropped)
}

@Test func aSubSessionSaysWhereItIs() throws {
    let json = #"{"id":"w","title":"iş","status":"running","startedAt":0,"steps":[{"id":"a","text":"Testler","status":"running","steps":[],"hostId":"h","sessionId":"s"},{"id":"b","text":"adım","status":"done"}]}"#
    let card = try JSONDecoder().decode(WorkCard.self, from: Data(json.utf8))
    #expect(card.place == nil)
    #expect(card.steps.map(\.place) == [SessionPlace(hostId: "h", sessionId: "s"), nil])
}

private func session(_ id: String, _ status: WorkStatus = .running, parent: String? = nil) -> SessionRow {
    SessionRow(id: id, title: id, status: status, parentID: parent, step: nil, updatedAt: 0)
}

struct WorkMessageTests {
    @Test func readsCardsAndSessions() throws {
        guard case .work(let cards)? = ServerMessage(#"{"type":"work","cards":[{"id":"w1","title":"Pi","status":"running","startedAt":5,"steps":[{"id":"s1","text":"Bakıyor","status":"running","steps":[{"id":"s2","text":"Okuyor","status":"waiting"}]}]}]}"#) else {
            Issue.record("no work"); return
        }
        #expect(cards.first?.steps.first?.steps?.first?.status == .waiting)
        guard case .sessions(let hosts)? = ServerMessage(#"{"type":"sessions","hosts":[{"id":"h","label":"Ev","online":false,"sessions":[]}]}"#) else {
            Issue.record("no sessions"); return
        }
        #expect(hosts.map(\.online) == [false])
    }

    @Test func aCardChangesAndIsWithdrawn() throws {
        guard case .workCard(let card)? = ServerMessage(#"{"type":"work.card","card":{"id":"w1","title":"Pi","status":"done","startedAt":5,"endedAt":9,"steps":[]}}"#),
              case .workWithdrawn("w1")? = ServerMessage(#"{"type":"work.card","card":{"id":"w1","status":"withdrawn"}}"#) else {
            Issue.record("card not read"); return
        }
        #expect(card.status == .done && card.endedAt == 9)
    }

    @Test func aNewerStatusDoesNotLoseTheCard() {
        guard case .work(let cards)? = ServerMessage(#"{"type":"work","cards":[{"id":"w1","title":"Pi","status":"paused","startedAt":5,"steps":[]}]}"#) else {
            Issue.record("no work"); return
        }
        #expect(cards.first?.status == .stopped)
    }

    @Test func asksTheHostForWork() {
        #expect(ClientMessage.hello(clientId: "c").json.contains(#""capabilities":["utterance","work","media","nap","confirm","phone","chats","questions","notices"]"#))
    }
}

struct WorkCardTests {
    @Test func theCurrentStepIsTheInnermostOpenOne() {
        let steps = [step("a"), step("b", .running, steps: [step("c"), step("d", .running)])]
        #expect(card("w", steps: steps).currentStep?.id == "d")
        #expect(card("w", steps: [step("a")]).currentStep == nil)
        #expect(card("w", .waiting, steps: [step("a", .waiting), step("b", .running)]).currentStep?.id == "a")
    }

    @Test func countsEveryStep() {
        #expect(card("w", steps: [step("a"), step("b", steps: [step("c")])], dropped: 4).stepCount == 7)
    }

    @Test(arguments: [(52_000.0, "0:52"), (59_600, "0:59"), (125_000, "2:05"), (3_723_000, "1:02:03")])
    func writesItsTime(_ milliseconds: Double, _ text: String) {
        #expect(card("w", .done, at: 1000, endedAt: 1000 + milliseconds).duration == text)
    }
}

struct WorkInChatTests {
    @Test func cardsReplaceTheJobRows() {
        var chat = Chat()
        chat.restore([Line(id: "a", role: "user", text: "x", final: true, at: 10), Line(id: "b", role: "user", text: "y", final: true, at: 30)])
        chat.jobs = [Job(id: "j", hostLabel: "", sessionId: "", title: "", status: "running", startedAt: 20)]
        #expect(chat.entries.map(\.id) == ["line:a", "job:j", "line:b"])
        chat.cards = [card("late", at: 40), card("early", .done, at: 20)]
        #expect(chat.entries.map(\.id) == ["line:a", "work:early", "line:b", "work:late"])
        chat.receive(card("early", .error, at: 20))
        #expect(chat.cards?.map(\.status) == [.running, .error])
        chat.withdraw("late")
        #expect(chat.cards?.map(\.id) == ["early"])
    }

    @Test func whatWaitsForTheUserComesFirst() {
        var chat = Chat()
        chat.cards = [card("a", .waiting, at: 1), card("b", .running, at: 2), card("c", .queued, at: 3)]
        #expect(chat.currentWork?.id == "a")
        chat.receive(card("a", .done, at: 1))
        #expect(chat.currentWork?.id == "b")
        chat.receive(card("b", .done, at: 2))
        #expect(chat.currentWork == nil)
    }

    @Test func onlyWhatVegaSaysNowIsSpokenWordByWord() {
        var chat = Chat()
        chat.restore([Line(id: "old", role: "vega", text: "eski", final: true)])
        chat.receive(Line(id: "old", role: "vega", text: "eski", final: true))
        chat.receive(Line(id: "me", role: "user", text: "ben", final: true))
        chat.receive(Line(id: "new", role: "vega", text: "yeni", final: true))
        #expect(chat.arriving == ["new"])
        chat.arrived("new")
        #expect(chat.arriving.isEmpty)
    }
}

struct SessionListTests {
    private let host = SessionHost(id: "h", label: "Ev", online: true, sessions: [
        session("child", parent: "root"), session("done", .done), session("root"), session("ask", .waiting), session("orphan", parent: "gone"),
    ])

    @Test func subSessionsStandUnderTheirParent() {
        #expect(host.tree.map(\.row.id) == ["done", "root", "child", "ask", "orphan"])
        #expect(host.tree.map(\.depth) == [0, 0, 1, 0, 0])
    }

    @Test func onlyOneWaitingSessionOpensByItself() {
        #expect([host].onlyWaiting == SessionPlace(hostId: "h", sessionId: "ask"))
        #expect([host, host].onlyWaiting == nil)
        #expect([SessionHost(id: "h", label: "Ev", online: true, sessions: [session("root", .waiting), session("child", .waiting, parent: "root")])].onlyWaiting?.sessionId == "child")
        #expect([SessionHost]().onlyWaiting == nil)
    }

    @Test func countsTheWorkGoingOn() {
        #expect(WorkCount(cards: [], hosts: [host]) == WorkCount(active: 3, waiting: 1))
        #expect(WorkCount(cards: [card("w")], hosts: []) == WorkCount(active: 1, waiting: 0))
        #expect(WorkCount(cards: [card("w", .done)], hosts: []).label == nil)
        #expect(WorkCount(active: 2, waiting: 0).label == "2 iş çalışıyor")
        #expect(WorkCount(active: 2, waiting: 1).label == "1 iş seni bekliyor")
    }
}

struct LiveCallTests {
    @Test(arguments: ["odeme.tsx dosyasını düzenliyor", "ornek.com sayfasına bakıyor", "Yardımcı çalıştırıyor: gizli iş", "~/x okuyor"])
    func theLockScreenKeepsNamesToItself(_ text: String) {
        #expect(CallActivity.publicStep(text) == nil)
    }

    @Test func theLockScreenShowsAPlainStep() {
        #expect(CallActivity.publicStep("Pi5'e bağlanıyor") == "Pi5'e bağlanıyor")
    }
}

struct CallPhaseTests {
    @Test func theRoomDoesNotMakeVegaAskAloudWhileSheWorks() {
        #expect(!Conversation.asksAloud(during: card("w")))
        #expect(Conversation.asksAloud(during: card("w", .waiting)))
        #expect(Conversation.asksAloud(during: nil))
    }

    @Test func listeningIsNotWaitingForTheUser() {
        #expect(CallPhase(.listening, isWaiting: false, hasWork: false) == .listening)
        #expect(CallPhase(.listening, isWaiting: false, hasWork: true) == .listening)
    }

    @Test func theQuestionShowsUnlessVegaSpeaks() {
        #expect(CallPhase(.listening, isWaiting: true, hasWork: true) == .waiting)
        #expect(CallPhase(.thinking, isWaiting: true, hasWork: true) == .waiting)
        #expect(CallPhase(.speaking, isWaiting: true, hasWork: true) == .speaking)
        #expect(CallPhase(.asleep, isWaiting: true, hasWork: true) == .connecting)
    }

    @Test func workGoingOnIsMoreThanThinking() {
        #expect(CallPhase(.thinking, isWaiting: false, hasWork: false) == .thinking)
        #expect(CallPhase(.thinking, isWaiting: false, hasWork: true) == .working)
    }
}
