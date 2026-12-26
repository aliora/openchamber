import Foundation

/// What was said during a nap, on its way to the host. Each sentence stays on this phone until the host shows it, so
/// neither a lost connection nor a closed app loses one.
struct NapNotes {
    static let standardFile = URL.applicationSupportDirectory.appending(path: "nap-notes.json")

    private let file: URL
    private(set) var unconfirmed: [Utterance]

    init(file: URL = standardFile) {
        self.file = file
        unconfirmed = (try? JSONDecoder().decode([Utterance].self, from: Data(contentsOf: file))) ?? []
    }

    /// False when the phone could not store it.
    mutating func add(_ note: Utterance) -> Bool {
        unconfirmed.append(note)
        return save()
    }

    /// An empty line says that the host has no room for it or that it was deleted.
    mutating func received(_ line: Line) {
        guard line.isUser, line.final, unconfirmed.contains(where: { $0.lineId == line.id }) else { return }
        unconfirmed.removeAll { $0.lineId == line.id }
        _ = save()
    }

    mutating func forget() {
        unconfirmed = []
        try? FileManager.default.removeItem(at: file)
    }

    private func save() -> Bool {
        do {
            try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try JSONEncoder().encode(unconfirmed).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            return true
        } catch {
            return false
        }
    }
}

extension Line {
    /// The note as this phone shows it until the host does.
    init(note: Utterance) {
        self.init(id: note.lineId, role: "user", text: note.text, final: true, at: note.startedAt.timeIntervalSince1970 * 1000, napping: true)
    }
}
