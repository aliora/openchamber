import Foundation

/// The changes this phone already made for Vega. A call that comes again after a lost line gets its first answer back.
@MainActor
final class PhoneLog {
    struct Entry: Codable {
        let id: String
        let at: Date
        /// The answer as it was sent; nil while it runs, so a crash in between is known later.
        var answer: Data?
        var undo: PhoneUndo?
    }

    static let standardFile = URL.applicationSupportDirectory.appending(path: "phone-log.json")
    /// Longer than a call can wait on the server.
    private static let age: TimeInterval = 3 * 24 * 3600
    private static let most = 300

    private let file: URL
    private var entries: [Entry]

    init(file: URL = PhoneLog.standardFile) {
        self.file = file
        entries = (try? JSONDecoder().decode([Entry].self, from: Data(contentsOf: file))) ?? []
    }

    func entry(_ id: String) -> Entry? { entries.last { $0.id == id } }

    /// Throws when the disk refuses it: then the change must not run, because nothing would know that it did.
    func begin(_ id: String) throws {
        entries.removeAll { $0.id == id || $0.at.timeIntervalSinceNow < -Self.age }
        entries = (entries + [Entry(id: id, at: .now)]).suffix(Self.most)
        try save()
    }

    func finish(_ id: String, answer: Data, undo: PhoneUndo?) {
        guard let index = entries.lastIndex(where: { $0.id == id }) else { return }
        (entries[index].answer, entries[index].undo) = (answer, undo)
        try? save()
    }

    /// It did not happen, so it may be tried again.
    func drop(_ id: String) {
        entries.removeAll { $0.id == id }
        try? save()
    }

    func forget() {
        entries = []
        try? FileManager.default.removeItem(at: file)
    }

    private func save() throws {
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONEncoder().encode(entries).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
}
