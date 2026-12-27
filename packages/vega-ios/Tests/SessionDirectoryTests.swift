import Foundation
import Testing
@testable import Vega

struct SessionListTests {
    private let host = SessionHost(id: "h", label: "Ev", online: true, sessions: [
        session("old", .done, at: 1), session("new", .done, at: 9), session("root", at: 2), session("child", parent: "root"), session("finished", .done, parent: "root"),
        session("ask", .waiting), session("below", parent: "ask"), session("orphan", .done, parent: "gone", at: 5),
    ])

    @Test func whatWaitsStandsAboveTheMachinesWithItsOwn() {
        let list = SessionList([host])
        #expect(list.waiting.map(\.row.id) == ["ask", "below"] && list.waiting.map(\.depth) == [0, 1])
        #expect(list.machines[0].lines.allSatisfy { !["ask", "below"].contains($0.row.id) })
    }

    @Test func whatRunsComesFirstAndSubSessionsStandUnderTheirParent() {
        let machine = SessionList([host]).machines[0]
        #expect(machine.lines.map(\.row.id) == ["root", "child", "new", "orphan", "old"])
        #expect(machine.lines.map(\.depth) == [0, 1, 0, 0, 0] && machine.count == 5)
    }

    @Test func finishedSubSessionsStayClosedUntilAskedFor() {
        #expect(SessionList([host]).machines[0].lines[0].finished == 1)
        let opened = SessionList([host], opened: [SessionPlace(hostId: "h", sessionId: "root")])
        #expect(opened.machines[0].lines.prefix(3).map(\.row.id) == ["root", "child", "finished"])
    }

    @Test func aWaitingSubSessionIsNamedOnceAndItsParentStays() {
        let list = SessionList([SessionHost(id: "h", label: "Ev", online: true, sessions: [session("root", .waiting), session("child", .waiting, parent: "root")])])
        #expect(list.waiting.map(\.row.id) == ["child"] && list.machines[0].lines.map(\.row.id) == ["root"])
    }

    @Test func aSearchFindsTitlesAndProjectsWithoutTurkishLetters() {
        var row = session("x", .done, parent: "root")
        (row.title, row.project) = ("Işık ayarı", "salon")
        let hosts = [SessionHost(id: "a", label: "A", online: true, sessions: [session("root", .done), row]), SessionHost(id: "b", label: "B", online: true, sessions: [])]
        for search in ["isik", "SALON", " ışık "] {
            let list = SessionList(hosts, search: search)
            #expect(list.machines.map(\.id) == ["a"] && list.machines[0].lines.map(\.row.id) == ["x"])
        }
        #expect(SessionList(hosts, search: "yok").isEmpty)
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
