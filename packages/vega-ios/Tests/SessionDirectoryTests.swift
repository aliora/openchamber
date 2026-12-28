import Foundation
import Testing
@testable import Vega

struct SessionListTests {
    /// Monday, 28 December 2026, noon.
    private static let calendar = { var calendar = Calendar(identifier: .gregorian); calendar.timeZone = .gmt; return calendar }()
    private static let now = Date(timeIntervalSince1970: 1_798_459_200)
    private static func at(_ hoursAgo: Double) -> Double { (now.timeIntervalSince1970 - hoursAgo * 3600) * 1000 }

    private func list(_ rows: [SessionRow], machine: String? = nil, search: String = "", older: Int = 0) -> SessionList {
        list([SessionHost(id: "h", label: "Ev", online: true, sessions: rows)], machine: machine, search: search, older: older)
    }

    private func list(_ hosts: [SessionHost], machine: String? = nil, search: String = "", older: Int = 0) -> SessionList {
        SessionList(hosts, machine: machine, search: search, older: older, now: Self.now, calendar: Self.calendar)
    }

    private func ids(_ list: SessionList, _ group: SessionList.Group) -> [String] { list.lines(group).map(\.row.id) }

    @Test func theMachinesShareOneListByDay() {
        let hosts = [
            SessionHost(id: "a", label: "A", online: true, sessions: [session("noon", .done, at: Self.at(1)), session("evening", .done, at: Self.at(13)), session("old", .done, at: Self.at(24 * 7))]),
            SessionHost(id: "b", label: "B", online: false, sessions: [session("midnight", .done, at: Self.at(12)), session("ahead", .done, at: Self.at(-30)), session("tuesday", .done, at: Self.at(24 * 6 + 12)), session("ask", .waiting, at: Self.at(99))]),
        ]
        let all = list(hosts)
        #expect(all.parts.map(\.group) == [.waiting, .today, .yesterday, .week])
        #expect(ids(all, .today) == ["ahead", "noon", "midnight"] && ids(all, .yesterday) == ["evening"] && ids(all, .week) == ["tuesday"])
        #expect(all.hidden == 1 && all.lines(.today).map(\.isOnline) == [false, true, false])
        #expect(ids(list(hosts, machine: "a"), .today) == ["noon"] && list(hosts, machine: "a").lines(.waiting).isEmpty)
    }

    @Test func whatIsOlderOpensInPieces() {
        let rows = (0..<120).map { session("s\($0)", .done, at: Self.at(24 * 8 + Double($0))) }
        #expect(list(rows).parts.isEmpty && list(rows).hidden == 120 && !list(rows).isEmpty)
        let some = list(rows, older: 50)
        #expect(some.lines(.older).count == 50 && some.hidden == 70 && some.lines(.older)[0].row.id == "s0")
        #expect(list(rows, older: 150).hidden == 0)
    }

    @Test func aSubSessionIsToldByItsParent() {
        let rows = [
            session("root", .done, at: Self.at(200)), session("child", parent: "root"), session("grandchild", parent: "child"), session("finished", .done, parent: "root"),
            session("quiet", .done, at: Self.at(1)), session("over", .done, parent: "quiet"), session("orphan", .done, parent: "gone", at: Self.at(2)),
        ]
        let all = list(rows)
        #expect(ids(all, .running) == ["root"] && all.lines(.running)[0].note?.text == "2 alt iş sürüyor")
        #expect(ids(all, .today) == ["quiet", "orphan"] && all.lines(.today)[0].note == nil)
    }

    @Test func parentsInACircleDoNotHangTheList() {
        #expect(list([session("a", parent: "b"), session("b", parent: "a"), session("c", at: Self.at(1))]).lines(.running).map(\.row.id) == ["c"])
    }

    @Test func aWaitingSubSessionStandsOnItsOwnRow() {
        let all = list([session("root", .waiting), session("child", .waiting, parent: "root")])
        #expect(ids(all, .waiting) == ["child"] && ids(all, .running) == ["root"])
        #expect(all.lines(.running)[0].note?.text == "Alt iş seni bekliyor")
    }

    @Test func aRowSaysWhatItDoesOrWhatItWaitsFor() {
        func note(_ status: WorkStatus, _ change: (inout SessionRow) -> Void = { _ in }) -> SessionList.Line.Note? {
            var row = session("x", status, at: Self.at(1))
            change(&row)
            return list([row]).parts[0].lines[0].note
        }
        #expect(note(.waiting) { $0.asks = "approval" }?.text == "Onayını bekliyor")
        #expect(note(.waiting) { $0.asks = "answer" }?.text == "Cevabını bekliyor")
        #expect(note(.waiting)?.text == "Seni bekliyor")
        #expect(note(.running) { ($0.step, $0.stepKind) = ("Testleri çalıştırıyor", "command") } == .init(text: "Testleri çalıştırıyor", symbol: "terminal"))
        #expect(note(.running)?.text == "Çalışıyor")
        #expect(note(.error)?.text == "Yarım kaldı")
        #expect(note(.done) == nil)
    }

    @Test func theMenuTakesTheLastOnesThatDoNotWait() {
        let rows = [session("ask", .waiting, at: Self.at(0)), session("old", .done, at: Self.at(300)), session("run", at: Self.at(5)), session("new", .done, at: Self.at(1))]
        #expect(list(rows, older: 5).recent(5).map(\.row.id) == ["new", "run", "old"])
        #expect(list(rows, older: 5).recent(1).map(\.row.id) == ["new"])
    }

    @Test func aSearchFindsTitlesProjectsAndModelsWithoutTurkishLetters() {
        var row = session("x", .done, parent: "root", at: Self.at(1))
        (row.title, row.project, row.model) = ("Işık ayarı", "salon", "Opus")
        let hosts = [SessionHost(id: "a", label: "A", online: true, sessions: [session("root", .done), row]), SessionHost(id: "b", label: "B", online: true, sessions: [])]
        for search in ["isik", "SALON", " ışık ", "opus"] {
            #expect(list(hosts, search: search).parts.flatMap(\.lines).map(\.row.id) == ["x"])
        }
        #expect(list(hosts, search: "yok").isEmpty)
    }

    @Test func aMachineIsDrawnAsItsOwnerChose() {
        func face(_ logo: String?, id: String = "h", label: String = " ismin") -> SessionMachine.Face { SessionMachine(id: id, label: label, logo: logo).face }
        #expect(face("icon:laptop") == .icon("laptop") && face("letter") == .letter("İ") && face("dot:blue") == .dot(0x4F8EF7))
        for unknown in [nil, "default", "icon:rocket", "dot:pink", "dot", "", "yeni:tür"] { #expect(face(unknown) == .icon("server") && face(unknown, id: "local") == .icon("computer")) }
        #expect(face("letter", label: " ") == .icon("server"))
    }

    @Test func aMachineWhoseListIsOnItsWayShowsItsRecentSessions() {
        var known = SessionHost(id: "h", label: "Ev", online: true, sessions: [session("a", .done), session("b", .done)])
        let recent = [SessionHost(id: "h", label: "Ev", online: true, sessions: [session("a")])]
        #expect([known].withSteps(of: recent)[0].sessions.map(\.id) == ["a"])
        known.revision = "r1"
        #expect([known].withSteps(of: recent)[0].sessions.map(\.status) == [.running, .done])
        known.online = false
        #expect([known].withSteps(of: recent)[0] == known)
    }
}

@MainActor
struct SessionDirectoryTests {
    private final class Line {
        var sent: [[String: Any]] = []
        var isUp = true
        var told: [String] = []
        var types: [String] { sent.compactMap { $0["type"] as? String } }
    }

    private let line = Line()
    private let place = SessionPlace(hostId: "h", sessionId: "s1")

    private func directory(_ stored: [SessionHost] = []) -> SessionDirectory {
        SessionDirectory(stored: stored) { [line] in
            guard line.isUp, let body = try? JSONSerialization.jsonObject(with: Data($0.json.utf8)) as? [String: Any] else { return false }
            line.sent.append(body)
            return true
        } tell: { [line] in line.told.append($0) }
    }

    private func receive(_ json: String, _ directory: SessionDirectory) throws {
        switch ServerMessage(json) {
        case .sessionMachines(let machines): directory.receive(machines)
        case .sessionPage(let page): directory.receive(page)
        case .sessionChange(let change): directory.receive(change)
        case .sessionDone(let done): directory.receive(done)
        default: throw CancellationError()
        }
    }

    private func row(_ id: String, _ rest: String = "") -> String { #"{"id":"\#(id)","title":"\#(id)","status":"done","updatedAt":1,"project":"p","model":"m","engine":"claude"\#(rest)}"# }

    private func page(_ from: Int, _ total: Int, _ rows: [String], revision: String = "r3") -> String {
        #"{"type":"sessions.page","hostId":"h","label":"Ev","online":true,"readAt":5,"revision":"\#(revision)","from":\#(from),"total":\#(total),"sessions":[\#(rows.joined(separator: ","))]}"#
    }

    private func filled() throws -> SessionDirectory {
        let directory = directory()
        directory.serverSends(everySession: true)
        directory.appeared()
        try receive(#"{"type":"sessions.machines","machines":[{"id":"h","label":"Ev"},{"id":"off","label":"Uzak"}]}"#, directory)
        try receive(page(0, 3, [row("s1", #","unread":true"#), row("s2")]), directory)
        #expect(directory.machines[0].sessions.isEmpty)
        try receive(page(2, 3, [row("s3", #","parentID":"s1""#)]), directory)
        return directory
    }

    @Test func aListShowsOnceItIsWhole() throws {
        let host = try filled().machines[0]
        #expect(host.sessions.map(\.id) == ["s1", "s2", "s3"] && host.revision == "r3" && host.readAt == 5)
        #expect(host.sessions[0].unread == true && host.sessions[2].parentID == "s1" && host.sessions[1].model == "m")
    }

    @Test func aChangeReplacesAddsAndRemoves() throws {
        let directory = try filled()
        try receive(#"{"type":"sessions.change","hostId":"h","label":"Ev","online":true,"readAt":6,"revision":"r4","sessions":[\#(row("s2", #","muted":true"#)),\#(row("s4"))],"gone":["s3"]}"#, directory)
        #expect(directory.machines[0].sessions.map(\.id) == ["s1", "s2", "s4"] && directory.machines[0].sessions[1].muted == true && directory.machines[0].revision == "r4")
    }

    @Test func aMachineTheServerNeverReachedKeepsItsStoredList() throws {
        let directory = directory([SessionHost(id: "off", label: "Uzak", online: true, sessions: [session("kept", .done)], readAt: 2, revision: "r7")])
        try receive(#"{"type":"sessions.machines","machines":[{"id":"off","label":"Uzak"}]}"#, directory)
        try receive(#"{"type":"sessions.change","hostId":"off","label":"Uzak","online":false,"sessions":[],"gone":[]}"#, directory)
        let host = directory.machines[0]
        #expect(!host.online && host.readAt == 2 && host.revision == "r7" && host.sessions.map(\.id) == ["kept"])
    }

    @Test func aMachineTakenOffTheServerLeavesTheList() throws {
        let directory = try filled()
        try receive(#"{"type":"sessions.machines","machines":[{"id":"off","label":"Uzak"}]}"#, directory)
        #expect(directory.machines.map(\.id) == ["off"])
    }

    @Test func theServerIsAskedOnlyWhileSomeoneLooksAndTellsWhatIsNew() throws {
        let directory = try filled()
        directory.appeared()
        directory.disappeared()
        #expect(line.types == ["sessions.all"])
        directory.enteredBackground()
        #expect(line.sent.last?["on"] as? Bool == false)
        directory.enteredForeground()
        #expect(line.sent.last?["have"] as? [String: String] == ["h": "r3"])
        directory.lineOpened()
        directory.serverSends(everySession: true)
        #expect(line.sent.count == 4)
    }

    @Test func anOlderServerIsNotAsked() {
        let directory = directory()
        directory.appeared()
        directory.serverSends(everySession: false)
        #expect(line.sent.isEmpty && !directory.hasEverySession)
    }

    @Test(arguments: [
        (SessionOrder.rename("Yeni"), "session.rename"), (.markUnread, "session.unread"), (.mute(true), "session.mute"), (.archive, "session.archive"), (.delete, "session.delete"),
    ])
    func aRowChangesOnlyWhenItsMachineHasDoneIt(_ order: SessionOrder, _ type: String) throws {
        let directory = try filled()
        let before = directory.machines
        directory.order(order, place)
        let sent = try #require(line.sent.last)
        let id = try #require(sent["messageId"] as? String)
        #expect(sent["type"] as? String == type && sent["hostId"] as? String == "h" && sent["sessionId"] as? String == "s1" && directory.machines == before)
        #expect((sent["confirmed"] as? Bool == true) == (order == .delete))
        try receive(#"{"type":"session.done","hostId":"h","sessionId":"s1","action":"x","messageId":"\#(id)","ok":true}"#, directory)
        let row = directory.machines[0].sessions.first { $0.id == "s1" }
        switch order {
        case .rename: #expect(row?.title == "Yeni")
        case .markUnread: #expect(row?.unread == true)
        case .mute: #expect(row?.muted == true)
        case .archive, .delete: #expect(directory.machines[0].sessions.map(\.id) == ["s2"])
        }
        #expect(line.told.isEmpty)
    }

    @Test func whatFailedIsSaidAndTheRowStays() throws {
        let directory = try filled()
        directory.order(.archive, place)
        let id = try #require(line.sent.last?["messageId"] as? String)
        try receive(#"{"type":"session.done","hostId":"h","sessionId":"s1","action":"archive","messageId":"\#(id)","ok":false,"message":"Olmadı"}"#, directory)
        #expect(line.told == ["Olmadı"] && directory.machines[0].sessions.count == 3)
        line.isUp = false
        directory.order(.delete, place)
        #expect(line.told.count == 2 && directory.machines[0].sessions.count == 3)
    }
}
