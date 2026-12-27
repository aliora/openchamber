import Foundation
import Testing
@testable import Vega

@MainActor
struct NewSessionTests {
    private final class Line {
        var sent: [[String: Any]] = []
        var isUp = true
        func orders() -> [[String: Any]] { sent.filter { $0["type"] as? String == "session.create" } }
    }

    private final class Owner { var identity = Identity.confirmed; var asked = 0 }

    private let line = Line()
    private let owner = Owner()
    private let offers: SessionOffers

    init() { offers = SessionOffers(send: Self.sender(line)) }

    private static func sender(_ line: Line) -> (ClientMessage) -> Bool {
        {
            guard line.isUp, let body = try? JSONSerialization.jsonObject(with: Data($0.json.utf8)) as? [String: Any] else { return false }
            line.sent.append(body)
            return true
        }
    }

    private func start(last: [String: LastStart] = [:], patience: Duration = .seconds(60)) -> NewSession {
        let approval = Approval(identify: { [owner] _ in owner.asked += 1; return owner.identity }, isOnScreen: { true })
        let start = NewSession(offers: offers, approval: approval, last: last, files: Outbox { _ in throw URLError(.notConnectedToInternet) }, patience: patience, send: Self.sender(line))
        start.open(on: "h")
        return start
    }

    /// What the machine tells, one after the other as it would arrive.
    private func tell(_ start: NewSession, defaultMode: String = "ask", accounts: String = #"[{"id":"is","label":"İş","isDefault":true,"isSignedIn":true},{"id":"ev","label":"Ev","isSignedIn":false}]"#, directory: String? = nil) {
        let place = directory.map { #","directory":"\#($0)","isRepository":true"# } ?? ""
        for json in [
            #"{"type":"session.places","hostId":"h","ok":true,"projects":[{"path":"/a","label":"A"},{"path":"/b","label":"B"}],"model":{"providerID":"claude","id":"opus"}}"#,
            #"{"type":"session.options","hostId":"h","ok":true\#(place),"engines":[{"id":"claude","label":"Claude","state":"ready","defaultMode":"\#(defaultMode)","defaultEffort":"low","modes":[{"id":"ask","label":"Sor","isRisky":false},{"id":"free","label":"Sormadan çalış","isRisky":true}],"models":[{"id":"opus","providerID":"claude","name":"Opus","efforts":[{"id":"low","label":"Düşük"},{"id":"high","label":"Yüksek"}]},{"id":"haiku","providerID":"claude","name":"Haiku"}]},{"id":"codex","label":"Codex","state":"ready","defaultMode":"x","modes":[{"id":"x","label":"X","isRisky":false}],"models":[{"id":"gpt","providerID":"codex","name":"GPT"}]}]}"#,
            #"{"type":"session.accounts","hostId":"h","engine":"claude","ok":true,"accounts":\#(accounts)}"#,
            #"{"type":"session.accounts","hostId":"h","engine":"codex","ok":true,"accounts":[]}"#,
        ] {
            switch ServerMessage(json) {
            case .sessionPlaces(let answer)?: offers.receive(answer)
            case .sessionOptions(let answer)?: offers.receive(answer)
            case .sessionAccounts(let answer)?: offers.receive(answer)
            default: Issue.record("unread: \(json)")
            }
            start.fill()
        }
    }

    private func done(_ order: [String: Any], ok: Bool, message: String? = nil) -> SessionDone {
        SessionDone(hostId: order["hostId"] as? String ?? "", sessionId: order["sessionId"] as? String ?? "", action: "create", ok: ok, message: message)
    }

    private func last(account: String = "is", mode: String = "ask", isSeparate: Bool = false) -> [String: LastStart] {
        ["h": LastStart(hostId: "h", directory: "/b", isSeparate: isSeparate, engine: "claude", model: SessionModel(providerID: "claude", id: "opus"), effort: "high", mode: mode, account: account)]
    }

    @Test func startsWithWhatTheMachineStartsWithAndLeavesTheProjectOpen() async throws {
        let start = start()
        tell(start)
        #expect(start.project == nil && !start.isReady)
        #expect(start.setup.model?.id == "opus" && start.setup.effort?.id == "low" && start.setup.mode?.id == "ask" && start.setup.account?.id == "is")
        start.choose(project: try #require(start.projects?.first))
        #expect(line.sent.last?["directory"] as? String == "/a")
        await start.create()
        let order = try #require(line.orders().first)
        #expect(order["directory"] as? String == "/a" && order["permissionMode"] as? String == "ask" && order["accountId"] as? String == "is" && order["effort"] as? String == "low")
        #expect(order["method"] == nil && order["isSeparate"] == nil)
        let id = try #require(order["sessionId"] as? String)
        #expect(id == id.lowercased() && UUID(uuidString: id) != nil)
    }

    @Test func theLastChoiceIsReadyAndAnAccountThatIsGoneIsNotReplaced() {
        let first = start(last: last())
        tell(first)
        #expect(first.project?.path == "/b" && first.setup.effort?.id == "high" && first.setup.account?.id == "is" && first.isReady)

        let second = start(last: last(account: "silinmiş"))
        tell(second)
        #expect(second.setup.account == nil && !second.isReady)
    }

    /// The server refuses it by name; the phone never puts another account in its place.
    @Test func aSignedOutAccountIsSentAsItIsAndItsErrorShown() async throws {
        let start = start(last: last(account: "ev"))
        tell(start)
        await start.create()
        let order = try #require(line.orders().first)
        #expect(order["accountId"] as? String == "ev")
        #expect(!start.receive(done(order, ok: false, message: "Ev hesabı oturum açmamış.")))
        #expect(start.problem == "Ev hesabı oturum açmamış." && !start.isCreating && start.setup.account?.id == "ev")
    }

    @Test func pressingTwiceAndALostLineBringOneSession() async throws {
        let start = start(last: last())
        tell(start)
        await start.create()
        await start.create()
        #expect(line.orders().count == 1)
        start.lineCameBack()
        #expect(Set(line.orders().compactMap { $0["sessionId"] as? String }).count == 1 && line.orders().count == 2)
        #expect(start.receive(done(line.orders()[0], ok: true)))
    }

    @Test func withoutAnAnswerTheSameNameIsAskedAgainButNotForAnotherAccount() async throws {
        let start = start(last: last(), patience: .milliseconds(20))
        tell(start)
        await start.create()
        while start.isCreating { try await Task.sleep(for: .milliseconds(5)) }
        #expect(start.problem != nil)
        await start.create()
        await start.choose(.account(Named(id: "ev", label: "Ev")))
        while start.isCreating { try await Task.sleep(for: .milliseconds(5)) }
        await start.choose(.account(Named(id: "ev", label: "Ev")))
        await start.create()
        let ids = line.orders().compactMap { $0["sessionId"] as? String }
        #expect(ids.count == 3 && ids[0] == ids[1] && ids[1] != ids[2])
    }

    @Test func aCancelledFaceIDKeepsThePermissionAndARememberedRiskyOneAsksBeforeTheSessionIsMade() async throws {
        let start = start(last: last())
        tell(start)
        let risky = SessionMode(id: "free", label: "Sormadan çalış", isRisky: true)
        for identity in [Identity.refused, .unprotected] {
            owner.identity = identity
            await start.choose(.mode(risky))
            #expect(start.setup.mode?.id == "ask" && start.problem != nil)
        }
        owner.identity = .confirmed
        await start.choose(.mode(risky))
        await start.create()
        #expect(owner.asked == 3 && line.orders().last?["method"] as? String == "faceid")

        owner.identity = .refused
        let next = self.start(last: last(mode: "free"))
        tell(next)
        await next.create()
        #expect(owner.asked == 4 && line.orders().count == 1 && next.problem != nil && !next.isCreating)
        // Confirmed once does not mean confirmed for good.
        owner.identity = .confirmed
        await next.choose(.mode(SessionMode(id: "ask", label: "Sor", isRisky: false)))
        await next.choose(.mode(risky))
        await next.choose(.mode(SessionMode(id: "ask", label: "Sor", isRisky: false)))
        owner.identity = .refused
        await next.choose(.mode(risky))
        #expect(next.setup.mode?.id == "ask")
    }

    @Test func aSeparateCopyWaitsForTheMachinesWord() async throws {
        let start = start(last: last(isSeparate: true))
        tell(start)
        #expect(start.isSeparate && !start.isReady)
        tell(start, directory: "/b")
        #expect(start.canBeSeparate && start.isReady)
        await start.create()
        #expect(line.orders().first?["isSeparate"] as? Bool == true)
    }

    @Test func anotherEngineBringsItsOwnChoices() async throws {
        let start = start(last: last())
        tell(start)
        let gpt = try #require(offers.options["h"]?.model(SessionModel(providerID: "codex", id: "gpt")))
        await start.choose(.model(gpt))
        #expect(start.setup.engine == "codex" && start.setup.mode?.id == "x" && start.setup.effort == nil && start.setup.account == nil && start.isReady)
    }
}
