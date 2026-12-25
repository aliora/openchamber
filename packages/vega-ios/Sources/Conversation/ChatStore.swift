import Foundation

/// The last known conversation, so opening the app without a connection does not show an empty screen.
enum ChatStore {
    private static let file = URL.applicationSupportDirectory.appending(path: "chat.json")

    static func load() -> [Line] {
        guard let data = try? Data(contentsOf: file) else { return [] }
        return (try? JSONDecoder().decode([Line].self, from: data)) ?? []
    }

    static func save(_ lines: [Line]) {
        guard let data = try? JSONEncoder().encode(lines.filter(\.final)) else { return }
        try? FileManager.default.createDirectory(at: .applicationSupportDirectory, withIntermediateDirectories: true)
        try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    static func forget() {
        try? FileManager.default.removeItem(at: file)
    }
}
