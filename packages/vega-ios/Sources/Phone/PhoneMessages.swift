import Foundation

// The `phone` messages of `/api/vega/ws`: work Vega asks this phone to do, and the card that stays in the chat.

/// One call. It keeps its id when it is sent again, so the phone runs it once.
struct PhoneCall: Decodable, Equatable {
    let id: String
    let action: String
    let parameters: PhoneParameters
    /// The server's clock in ms when Vega asked. "In ten minutes" counts from here, also for a call that waited.
    let issuedAt: Double
    /// Only says what would be done, for the approval card.
    var describe: Bool?
    var approved: Bool?

    var issued: Date { Date(timeIntervalSince1970: issuedAt / 1000) }
}

/// The inputs of every action; `packages/web/server/lib/vega/phone-actions.js` says which one needs what.
struct PhoneParameters: Decodable, Equatable {
    var id: String?
    var title: String?
    var start: String?
    var end: String?
    var minutes: Double?
    var allDay: Bool?
    var time: String?
    var days: [String]?
    var `repeat`: String?
    var series: Bool?
    var alertMinutes: Double?
    var location: String?
    var notes: String?
    var list: String?
    var done: Bool?
    var query: String?
    var place: String?
    var placeWhen: String?
    var by: String?
    var name: String?
    var number: String?
    var email: String?
    var to: [String]?
    var subject: String?
    var body: String?
    var text: String?
    var url: String?
}

/// Something Vega did on the phone, as the chat shows it.
struct PhoneCard: Codable, Equatable, Identifiable {
    enum State: String, Codable {
        case done, undone, queued, failed, permission

        /// A state from a newer server shows as failed instead of costing the whole list.
        init(from decoder: Decoder) throws {
            self = State(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .failed
        }
    }

    let id: String
    let action: String
    /// The server's clock in ms.
    let at: Double
    let title: String
    var detail: String?
    let state: State
    var undo: Bool?

    var canUndo: Bool { undo == true && state == .done }
}
