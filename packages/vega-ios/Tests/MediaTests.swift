import Foundation
import Testing
import UIKit
@testable import Vega

struct MediaMessageTests {
    private func received(_ json: String) throws -> Line {
        guard case .transcript(let line)? = ServerMessage(json) else { throw URLError(.cannotParseResponse) }
        return line
    }

    @Test func readsFilesAndSkipsWhatItCannotRead() throws {
        let line = try received(#"{"type":"transcript","id":"a","role":"vega","text":"a.png, b.xyz","final":true,"media":[{"id":"1","kind":"image","name":"a.png","mime":"image/png","size":10,"width":200,"height":100},{"bad":1},7,{"id":"2","kind":"hologram","name":"b.xyz","mime":"x/y"}]}"#)
        #expect(line.files.map(\.id) == ["1", "2"])
        #expect(line.files.map(\.kind) == [.image, .file])
        #expect(line.files[0].aspect == 2)
        #expect(line.words.isEmpty)
        #expect(try received(#"{"type":"transcript","id":"a","role":"vega","text":"t","final":true,"media":"no"}"#).files.isEmpty)
    }

    @Test func aLineOfOnlyAScreenStays() throws {
        var chat = Chat()
        chat.receive(try received(##"{"type":"transcript","id":"a","role":"vega","text":"","final":true,"screen":"# Başlık"}"##))
        #expect(chat.lines.count == 1)
        let saved = try JSONDecoder().decode([Line].self, from: JSONEncoder().encode(chat.lines))
        #expect(saved == chat.lines)
    }

    @Test func sendsFilesOnlyWhenThereAreSome() {
        #expect(ClientMessage.text("a").json == #"{"text":"a","type":"text"}"#)
        #expect(ClientMessage.text("a", files: ["1"]).json == #"{"files":["1"],"text":"a","type":"text"}"#)
    }

    @Test func writesPicturesIntoThePage() {
        #expect(PageTemplate.html(#"<img src="vega-media:1">"#, with: ["1": "data:x"]) == #"<img src="data:x">"#)
    }

    @Test func keepsTheShapeOfAPicture() {
        func size(_ width: Double?, _ height: Double?) -> CGSize {
            MediaFrame(MediaItem(id: "1", kind: .image, name: "a", mime: "image/png", width: width, height: height), width: 360, height: 380).size
        }
        #expect(size(720, 360) == CGSize(width: 360, height: 180))
        #expect(size(1000, 2000) == CGSize(width: 190, height: 380))
        #expect(size(nil, nil) == CGSize(width: 360, height: 270))
        #expect(size(40, 40).width == 120)
    }
}

/// Answers ranges of one file the way the host does.
@MainActor private final class FakeHost {
    var data = Data()
    var version = "1"
    var failures = 0
    var asked: [String] = []
    var status: (Int, String)?

    func answer(_ request: HostRequest) throws -> HostResponse {
        let range = request.headers["Range"] ?? ""
        asked.append(range)
        if failures > 0 { failures -= 1; throw URLError(.networkConnectionLost) }
        if let status { return HostResponse(status: status.0, body: Data(status.1.utf8)) }
        let bounds = range.dropFirst(6).split(separator: "-").compactMap { Int($0) }
        guard bounds[0] < data.count else { return HostResponse(status: 416, body: Data(), headers: ["content-range": "bytes */\(data.count)"]) }
        let end = min(bounds[1], data.count - 1)
        return HostResponse(status: 206, body: data[bounds[0]...end], headers: ["content-range": "bytes \(bounds[0])-\(end)/\(data.count)", "etag": version])
    }
}

@MainActor struct MediaLibraryTests {
    private let host = FakeHost()
    private let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    private let item = MediaItem(id: "1", kind: .file, name: "a/b.txt", mime: "text/plain")

    private func library() -> MediaLibrary {
        MediaLibrary(folder: folder, waits: [.zero]) { [host] in try host.answer($0) }
    }

    @Test func fetchesInPartsAndKeepsTheFile() async throws {
        host.data = Data((0..<MediaLibrary.pieceSize * 2 + 7).map { UInt8(truncatingIfNeeded: $0) })
        host.failures = 1
        let library = self.library()
        let file = library.file(item)
        async let twice: Void = file.load()
        await file.load()
        await twice
        #expect(try Data(contentsOf: #require(file.url)) == host.data)
        #expect(host.asked.count == 4)
        #expect(self.library().file(item).url != nil)
    }

    @Test func startsAgainWhenTheFileChanged() async throws {
        host.data = Data(repeating: 1, count: MediaLibrary.pieceSize + 5)
        let old = host.data
        let changing = MediaLibrary(folder: folder.appending(path: "x"), waits: []) { [host] request in
            if host.asked.count == 1 { (host.data, host.version) = (Data(repeating: 2, count: old.count), "2") }
            return try host.answer(request)
        }
        let changed = changing.file(item)
        await changed.load()
        #expect(try Data(contentsOf: #require(changed.url)) == Data(repeating: 2, count: old.count))
    }

    @Test func saysWhyAFileIsMissing() async {
        host.status = (410, #"{"error":"x","code":"gone"}"#)
        let library = self.library()
        let file = library.file(item)
        await file.load()
        #expect(file.problem == .gone)
        await file.loadIfUseful()
        #expect(host.asked.count == 1)
    }

    @Test func asksItsOwnRouteAndKnowsAMissingReview() async {
        var asked: [String] = []
        let library = MediaLibrary(route: "/api/vega/reviews", folder: folder, waits: []) { request in
            asked.append(request.path)
            return HostResponse(status: 404, body: Data(#"{"error":"x","code":"gone"}"#.utf8))
        }
        let file = library.file(MediaItem(id: "fener/ab", kind: .video, name: "fener.mp4", mime: "video/mp4"))
        await file.load()
        #expect(asked == ["/api/vega/reviews/fener/ab"] && file.problem == .gone)
    }

    @Test func goesOnAfterABreak() async throws {
        host.data = Data(repeating: 3, count: MediaLibrary.pieceSize + 5)
        var isDown = false
        let library = MediaLibrary(folder: folder, waits: []) { [host] request in
            if isDown { throw URLError(.notConnectedToInternet) }
            isDown = true
            return try host.answer(request)
        }
        let file = library.file(item)
        await file.load()
        #expect(file.problem == .offline)
        isDown = false
        await file.loadIfUseful()
        #expect(try Data(contentsOf: #require(file.url)) == host.data)
        #expect(host.asked.count == 2)
    }

    @Test func anEmptyFileIsAFile() async throws {
        let library = self.library()
        let file = library.file(item)
        await file.load()
        #expect(try Data(contentsOf: #require(file.url)).isEmpty)
    }
}

struct MarkdownTests {
    @Test func readsEveryBlock() {
        let text = """
        # Başlık
        İlk satır
        ikinci **satır**

        - bir
          - iki
        1. üç
        - [x] bitti

        > alıntı
        > - iç

        ```swift
        let a = 1

        | değil |
        ```
        | Ad | Sayı |
        |:---|---:|
        | a \\| b | 1 |
        | `x|y` |
        ---
        """
        #expect(MarkdownBlock.parse(text) == [
            .heading(level: 1, text: "Başlık"),
            .paragraph("İlk satır\nikinci **satır**"),
            .list([.init(depth: 0, marker: .bullet, text: "bir"), .init(depth: 1, marker: .bullet, text: "iki"),
                   .init(depth: 0, marker: .number("1."), text: "üç"), .init(depth: 0, marker: .task(done: true), text: "bitti")]),
            .quote([.paragraph("alıntı"), .list([.init(depth: 0, marker: .bullet, text: "iç")])]),
            .code(language: "swift", text: "let a = 1\n\n| değil |"),
            .table(header: ["Ad", "Sayı"], sides: [.leading, .trailing], rows: [["a | b", "1"], ["`x|y`", ""]]),
            .rule,
        ])
    }

    @Test func anUnfinishedFenceTakesTheRest() {
        #expect(MarkdownBlock.parse("```\na") == [.code(language: "", text: "a")])
    }

    @Test func onlyWebAddressesAreLinks() {
        let links = { (text: String) in MarkdownBlock.inline(text).runs.compactMap(\.link?.absoluteString) }
        #expect(links("[a](https://example.com) ve https://example.org/x") == ["https://example.com", "https://example.org/x"])
        #expect(links("[a](file:///etc/hosts) [b](openchamber://x) rapor.md").isEmpty)
    }
}

/// Takes parts of one file the way the host does.
@MainActor private final class FakeInbox {
    var data = Data()
    var size = 0
    var asked: [String] = []
    /// Answers for the next parts instead of taking them.
    var instead: [(Int, String)] = []
    /// The next part arrives, its answer does not.
    var losesAnswer = false

    func answer(_ request: HostRequest) throws -> HostResponse {
        asked.append("\(request.method) \(request.path)")
        if request.method == "POST" {
            struct Start: Decodable { let size: Int }
            size = try JSONDecoder().decode(Start.self, from: request.body ?? Data()).size
            data = Data()
            return HostResponse(status: 200, body: Data(#"{"id":"u1","offset":0}"#.utf8))
        }
        if !instead.isEmpty { let (status, body) = instead.removeFirst(); return HostResponse(status: status, body: Data(body.utf8)) }
        guard request.path.hasSuffix("=\(data.count)") else {
            return HostResponse(status: 409, body: Data(#"{"error":"x","code":"offset","offset":\#(data.count)}"#.utf8))
        }
        data += request.body ?? Data()
        if losesAnswer { losesAnswer = false; throw URLError(.networkConnectionLost) }
        let item = data.count == size ? #","item":{"id":"u1","kind":"file","name":"a.bin","mime":"x/y","size":\#(size)}"# : ""
        return HostResponse(status: 200, body: Data(#"{"id":"u1","offset":\#(data.count)\#(item)}"#.utf8))
    }
}

@MainActor struct UploadTests {
    private let bytes = Data((0..<600_000).map { UInt8(truncatingIfNeeded: $0 / 7) })

    private func upload(to host: FakeInbox) throws -> Upload {
        Upload(try PickedFile.write(bytes, name: "a.bin")) { try host.answer($0) }
    }

    @Test func sendsAFileInParts() async throws {
        let host = FakeInbox()
        var steps: [Double] = []
        let item = try await upload(to: host).run { steps.append($0) }
        #expect(item.id == "u1")
        #expect(host.data == bytes)
        #expect(host.asked.count == 4)
        #expect(steps == steps.sorted() && steps.count == 2)
    }

    @Test func goesOnFromWhatTheHostHas() async throws {
        let host = FakeInbox()
        host.losesAnswer = true
        let upload = try upload(to: host)
        await #expect(throws: (any Error).self) { try await upload.run { _ in } }
        let item = try await upload.run { _ in }
        #expect(item.id == "u1")
        #expect(host.data == bytes)
        #expect(host.asked.filter { $0.hasPrefix("POST") }.count == 1)
    }

    @Test func startsOverWhenTheHostForgotTheFile() async throws {
        let host = FakeInbox()
        host.instead = [(410, #"{"error":"x","code":"gone"}"#)]
        let upload = try upload(to: host)
        await #expect(throws: (any Error).self) { try await upload.run { _ in } }
        _ = try await upload.run { _ in }
        #expect(host.data == bytes)
        #expect(host.asked.filter { $0.hasPrefix("POST") }.count == 2)
    }
}

@MainActor struct OutboxTests {
    private let host = FakeInbox()

    private func outbox() -> Outbox { Outbox { [host] in try host.answer($0) } }

    @Test func handsOverWhatArrived() async throws {
        let box = outbox()
        box.add(.file) { try PickedFile.write(Data([1, 2, 3]), name: "a.bin") }
        #expect(!box.isEmpty)
        #expect(await box.arrived()?.map(\.id) == ["u1"])
        #expect(host.data == Data([1, 2, 3]))
    }

    @Test func aFileThatCannotBeReadHoldsTheMessageBack() async {
        let box = outbox()
        box.add(.file) { throw URLError(.cannotOpenFile) }
        #expect(await box.arrived() == nil)
        #expect(box.attachments.first?.problem != nil)
        #expect(host.asked.isEmpty)
    }

    @Test func goesOnWhenTheLineIsBack() async throws {
        host.losesAnswer = true
        let box = outbox()
        box.add(.file) { try PickedFile.write(Data([1, 2, 3]), name: "a.bin") }
        await box.attachments[0].finish()
        #expect(box.attachments[0].problem == .offline)
        box.cameOnline()
        await box.attachments[0].finish()
        #expect(box.attachments[0].item?.id == "u1")
    }

    @Test func aSessionsMessageWaitsForAll20MBThroughACutLine() async throws {
        let place = SessionPlace(hostId: "h", sessionId: "s"), bytes = Data((0..<20_000_000).map { UInt8(truncatingIfNeeded: $0 / 251) })
        var sent: [[String: Any]] = []
        let outbox = SessionOutbox(upload: { [host] in try host.answer($0) }) {
            sent.append((try? JSONSerialization.jsonObject(with: Data($0.json.utf8))) as? [String: Any] ?? [:])
            return true
        }
        outbox.prepareFiles(for: place)
        let box = try #require(outbox.files(for: place))
        host.losesAnswer = true
        box.add(.file) { try PickedFile.write(bytes, name: "a.bin") }
        outbox.drafts[place] = "Bak"
        #expect(await outbox.sendDraft(to: place) == false)
        #expect(sent.isEmpty && outbox.drafts[place] == "Bak" && box.attachments.count == 1)
        outbox.lineCameBack()
        #expect(await outbox.sendDraft(to: place))
        #expect(sent.count == 1 && sent[0]["attachments"] as? [String] == ["u1"] && outbox.drafts[place] == nil && box.isEmpty)
        #expect(host.data == bytes && host.asked.filter { $0.hasPrefix("POST") }.count == 1)
        let mail = try #require(outbox.mail.first)
        outbox.takeBack(mail)
        #expect(outbox.mail.isEmpty && outbox.drafts[place] == "Bak" && box.attachments.count == 1)
    }

    @Test func takesNoMoreThanTheHostDoes() {
        let box = outbox()
        for _ in 0..<(Outbox.limit + 3) { box.add(.file) { throw URLError(.cannotOpenFile) } }
        #expect(box.attachments.count == Outbox.limit)
    }

    @Test func thePhonesOwnPicturesBecomeJPEG() throws {
        let picture = UIGraphicsImageRenderer(size: CGSize(width: 40, height: 20)).image { $0.fill(CGRect(x: 0, y: 0, width: 20, height: 20)) }
        let original = try PickedFile.write(try #require(picture.heicData()), name: "IMG_1.heic")
        let copy = try PickedFile.copy(original)
        #expect(copy.lastPathComponent == "IMG_1.jpg")
        #expect(try Data(contentsOf: copy).prefix(2) == Data([0xFF, 0xD8]))
    }

    @Test func keepsTheFilesUsedLast() throws {
        let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        for age in 1...3 {
            let entry = folder.appending(path: "\(age)")
            try FileManager.default.createDirectory(at: entry, withIntermediateDirectories: true)
            try Data(count: 10).write(to: entry.appending(path: "file"))
            try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: Double(-age * 100))], ofItemAtPath: entry.path)
        }
        MediaLibrary.trim(folder, to: 25)
        #expect(try FileManager.default.contentsOfDirectory(atPath: folder.path).sorted() == ["1", "2"])
    }
}
