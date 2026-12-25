import Foundation

/// Why a call did not run. The message is for Vega, in the tool's language; a missing permission names the card instead.
struct PhoneFailure: Error, Equatable {
    enum Code: String {
        case permission, unsupported, background, unknown, invalid, failed
        /// Other people would hear of it, so the owner has to say yes first.
        case ask
    }

    let code: Code
    let message: String

    static func invalid(_ message: String) -> Self { .init(code: .invalid, message: message) }
    static func failed(_ message: String) -> Self { .init(code: .failed, message: message) }
    static let background = Self(code: .background, message: "The app is not in front.")
    static let gone = Self.invalid("There is nothing with this id. Read the list again.")
}

/// The words of a card.
struct PhoneText: Codable, Equatable {
    let title: String
    var detail: String?
    var fields: [PendingItem.Field] = []

    init(_ title: String, _ detail: String? = nil, fields: [(String, String?)] = []) {
        self.title = title
        self.detail = detail
        self.fields = fields.compactMap { label, value in value.map { .init(label: label, value: $0) } }
    }
}

/// What a call would do, checked and described before anything changes.
struct PhonePlan {
    struct Done {
        var card: PhoneText?
        var undo: PhoneUndo?
        /// What Vega reads: JSON values only.
        var data: Any?
    }

    /// Shown when the owner is asked first.
    let ask: PhoneText
    /// It changes or opens something, so it must not run twice.
    var changes = true
    var reachesOthers = false
    /// Vega cannot take it back afterwards; the card that asks says so.
    var isFinal = false
    let run: @MainActor () async throws -> Done

    static func read(_ run: @escaping @MainActor () async throws -> Any) -> Self {
        PhonePlan(ask: PhoneText("Telefondan okuma"), changes: false) { Done(data: try await run()) }
    }

    static func open(_ ask: PhoneText, run: @escaping @MainActor () async throws -> Void) -> Self {
        PhonePlan(ask: ask) {
            try await run()
            return Done()
        }
    }
}

typealias PhoneHandler = @MainActor (PhoneCall) async throws -> PhonePlan

/// How to take a change back. It is stored, so Undo also works after the app was closed.
enum PhoneUndo: Codable, Equatable {
    case removeEvent(id: String)
    case restoreEvent(EventRecord, id: String?)
    case removeReminder(id: String)
    case restoreReminder(ReminderRecord, id: String?)
    case cancelAlarm(id: UUID)
    case setAlarm(AlarmRecord)
    case removeContact(id: String)
    case restoreContact(ContactRecord)
    case cancelNotification(id: String)
}
