import CryptoKit
import Foundation

/// The end of a session as the phone last read it.
struct StoredChat: Codable, Equatable {
    let place: SessionPlace
    let title: String
    var hostLabel: String?
    var project: String?
    var messages: [SessionMessage]
    var hasOlder: Bool
    let readAt: Date
}

/// The sessions read last, so one opens without a line and before a slow one answers. Each has a file of its own: opening
/// one reads no other. Work on the disk is done in order and away from the screen, except for reading.
final class StoredChats: Sendable {
    static let sessionLimit = 20
    static let messageLimit = 30
    static let byteLimit = 50_000_000

    private let folder: URL
    private let bytes: Int
    private let queue = DispatchQueue(label: "vega.stored-chats", qos: .utility)

    init(folder: URL = .applicationSupportDirectory.appending(path: "session-chats"), bytes: Int = StoredChats.byteLimit) {
        (self.folder, self.bytes) = (folder, bytes)
    }

    func load(_ place: SessionPlace) -> StoredChat? {
        queue.sync {
            guard let data = try? Data(contentsOf: file(of: place)), let chat = try? JSONDecoder().decode(StoredChat.self, from: data), chat.place == place else { return nil }
            return chat
        }
    }

    func save(_ chat: StoredChat) { queue.async { self.write(chat) } }

    func remove(_ place: SessionPlace) { queue.async { try? FileManager.default.removeItem(at: self.file(of: place)) } }

    /// Before the app is suspended.
    func finish() { queue.sync {} }

    /// Also what is still on its way to the disk.
    func forget() { queue.sync { try? FileManager.default.removeItem(at: folder) } }

    /// The ids come from the machines, so they are no file names.
    private func file(of place: SessionPlace) -> URL {
        let name = SHA256.hash(data: Data("\(place.hostId)\n\(place.sessionId)".utf8)).map { String(format: "%02x", $0) }.joined()
        return folder.appending(path: name + ".json")
    }

    private func write(_ chat: StoredChat) {
        var chat = chat
        chat.hasOlder = chat.hasOlder || chat.messages.count > Self.messageLimit
        chat.messages = Array(chat.messages.suffix(Self.messageLimit))
        guard var data = try? JSONEncoder().encode(chat) else { return }
        while data.count > bytes, chat.messages.count > 1 {
            (chat.messages, chat.hasOlder) = (Array(chat.messages.suffix(chat.messages.count / 2)), true)
            guard let less = try? JSONEncoder().encode(chat) else { return }
            data = less
        }
        let file = file(of: chat.place)
        guard data.count <= bytes else {
            try? FileManager.default.removeItem(at: file)
            return
        }
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        // The machines still have all of it, so a backup needs none.
        var (folder, values) = (folder, URLResourceValues())
        values.isExcludedFromBackup = true
        try? folder.setResourceValues(values)
        try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        keepNewest()
    }

    private func keepNewest() {
        let keys: Set<URLResourceKey> = [.contentModificationDateKey, .fileSizeKey]
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: Array(keys))) ?? []
        let newest = files.map { file in (file, try? file.resourceValues(forKeys: keys)) }
            .sorted { ($0.1?.contentModificationDate ?? .distantPast) > ($1.1?.contentModificationDate ?? .distantPast) }
        var total = 0
        for (index, (file, values)) in newest.enumerated() {
            total += values?.fileSize ?? 0
            if index >= Self.sessionLimit || total > bytes { try? FileManager.default.removeItem(at: file) }
        }
    }
}
