import EventKit
import MapKit

struct ReminderRecord: Codable, Equatable {
    var title: String
    var notes: String?
    var due: DateComponents?
    var isCompleted: Bool
    var calendarId: String?
    var priority: Int
    /// Alerts at a moment; one at a place is put back with its reminder only when that still exists.
    var alertDates: [Date]

    init(_ reminder: EKReminder) {
        title = reminder.title ?? ""
        (notes, due) = (reminder.notes, reminder.dueDateComponents)
        (isCompleted, priority) = (reminder.isCompleted, reminder.priority)
        calendarId = reminder.calendar?.calendarIdentifier
        alertDates = reminder.alarms?.compactMap(\.absoluteDate) ?? []
    }

    func write(to reminder: EKReminder, in store: EKEventStore) {
        reminder.title = title
        (reminder.notes, reminder.dueDateComponents, reminder.startDateComponents) = (notes, due, due)
        (reminder.isCompleted, reminder.priority) = (isCompleted, priority)
        reminder.calendar = calendarId.flatMap(store.calendar(withIdentifier:)) ?? reminder.calendar ?? store.defaultCalendarForNewReminders()
        let places = reminder.alarms?.filter { $0.structuredLocation != nil } ?? []
        reminder.alarms = places + alertDates.map(EKAlarm.init(absoluteDate:))
    }
}

@MainActor
enum ReminderWork {
    private static let mostListed = 60
    private static let placeRadius = 150.0
    private static var store: EKEventStore { CalendarWork.store }

    static let handlers: [String: PhoneHandler] = [
        "reminders.list": list, "reminders.add": add, "reminders.update": update, "reminders.complete": complete, "reminders.delete": delete,
    ]

    private static func allow() async throws {
        if EKEventStore.authorizationStatus(for: .reminder) == .notDetermined {
            try PhoneAccess.requireFront()
            _ = try? await store.requestFullAccessToReminders()
        }
        guard EKEventStore.authorizationStatus(for: .reminder) == .fullAccess else { throw PhoneAccess.denied("Anımsatıcılar") }
    }

    private static func calendars(named name: String?) throws -> [EKCalendar]? {
        guard let name else { return nil }
        let all = store.calendars(for: .reminder)
        let found = all.filter { $0.title.localizedCaseInsensitiveCompare(name) == .orderedSame }
        guard !found.isEmpty else { throw PhoneFailure.invalid("No reminder list \(name). There are: \(all.map(\.title).joined(separator: ", "))") }
        return found
    }

    private static func find(_ id: String?) throws -> EKReminder {
        guard let reminder = store.calendarItem(withIdentifier: id ?? "") as? EKReminder else { throw PhoneFailure.gone }
        return reminder
    }

    private static func dueDate(_ reminder: EKReminder) -> (date: Date, hasClock: Bool)? {
        guard let due = reminder.dueDateComponents, let date = PhoneTime.calendar.date(from: due) else { return nil }
        return (date, due.hour != nil)
    }

    private static func list(_ call: PhoneCall) async throws -> PhonePlan {
        let parameters = call.parameters
        let start = try parameters.start.map(PhoneTime.init)?.date
        let end = try parameters.end.map(PhoneTime.init)?.asEnd
        try await allow()
        let calendars = try calendars(named: parameters.list)
        return .read {
            let predicate = parameters.done == true
                ? store.predicateForCompletedReminders(withCompletionDateStarting: start, ending: end, calendars: calendars)
                : store.predicateForIncompleteReminders(withDueDateStarting: start, ending: end, calendars: calendars)
            let rows: [[String: Any]] = await withCheckedContinuation { continuation in
                store.fetchReminders(matching: predicate) { found in
                    // The rows leave the callback, not the reminders, which belong to it.
                    let rows = (found ?? [])
                        .filter { reminder in parameters.query.map { (reminder.title ?? "").localizedStandardContains($0) || reminder.notes?.localizedStandardContains($0) == true } ?? true }
                        .map(describe)
                    continuation.resume(returning: rows)
                }
            }
            let sorted = rows.sorted { ($0["due"] as? String ?? "9") < ($1["due"] as? String ?? "9") }
            return ["reminders": Array(sorted.prefix(mostListed)), "more": max(0, sorted.count - mostListed)]
        }
    }

    nonisolated private static func describe(_ reminder: EKReminder) -> [String: Any] {
        var row: [String: Any] = ["id": reminder.calendarItemIdentifier, "title": reminder.title ?? "", "list": reminder.calendar?.title ?? ""]
        if let due = reminder.dueDateComponents, let date = PhoneTime.calendar.date(from: due) { row["due"] = PhoneTime.text(date, hasClock: due.hour != nil) }
        if let place = reminder.alarms?.compactMap(\.structuredLocation?.title).first { row["place"] = place }
        if let notes = reminder.notes, !notes.isEmpty { row["notes"] = String(notes.prefix(300)) }
        if reminder.isCompleted { row["done"] = true }
        if reminder.hasRecurrenceRules { row["repeats"] = true }
        return row
    }

    private static func text(_ title: String, _ reminder: EKReminder) -> PhoneText {
        let due = dueDate(reminder).map { PhoneTime.words($0.date, hasClock: $0.hasClock) }
        let place = reminder.alarms?.first { $0.structuredLocation != nil }.map { alarm in
            "\(alarm.structuredLocation?.title ?? "") \(alarm.proximity == .leave ? "çıkışında" : "varınca")"
        }
        return PhoneText(title, [reminder.title, due, place].compactMap { $0 }.joined(separator: " · "),
                         fields: [("Anımsatıcı", reminder.title), ("Zaman", due), ("Yer", place), ("Liste", reminder.calendar?.title)])
    }

    private static func fill(_ reminder: EKReminder, from parameters: PhoneParameters, place: EKAlarm?) throws {
        if let title = parameters.title { reminder.title = title }
        if let notes = parameters.notes { reminder.notes = notes }
        if let list = parameters.list { reminder.calendar = try calendars(named: list)?.first }
        if let start = parameters.start {
            let time = try PhoneTime(start)
            let due = PhoneTime.calendar.dateComponents(time.hasClock ? [.year, .month, .day, .hour, .minute] : [.year, .month, .day], from: time.date)
            (reminder.startDateComponents, reminder.dueDateComponents) = (due, due)
            let places = reminder.alarms?.filter { $0.structuredLocation != nil } ?? []
            // A due time alone only sorts the list; the alert is what the owner hears.
            reminder.alarms = places + (time.hasClock ? [EKAlarm(absoluteDate: time.date)] : [])
        }
        if let place { reminder.alarms = (reminder.alarms ?? []).filter { $0.structuredLocation == nil } + [place] }
        if let rule = parameters.repeat {
            guard rule == "none" || reminder.dueDateComponents != nil else { throw PhoneFailure.invalid("A repeating reminder needs start") }
            reminder.recurrenceRules = Recurrence.rule(rule).map { [$0] }
        }
    }

    private static func placeAlarm(_ parameters: PhoneParameters) async throws -> EKAlarm? {
        guard let query = parameters.place else { return nil }
        let found = try await PlaceWork.resolve(query)
        let spot = EKStructuredLocation(title: found.name ?? query)
        spot.geoLocation = found.location
        spot.radius = placeRadius
        let alarm = EKAlarm()
        alarm.structuredLocation = spot
        alarm.proximity = parameters.placeWhen == "leave" ? .leave : .enter
        return alarm
    }

    private static func add(_ call: PhoneCall) async throws -> PhonePlan {
        try await allow()
        let place = try await placeAlarm(call.parameters)
        let reminder = EKReminder(eventStore: store)
        reminder.calendar = store.defaultCalendarForNewReminders()
        try fill(reminder, from: call.parameters, place: place)
        guard reminder.calendar != nil else { throw PhoneFailure.failed("There is no reminder list on this phone.") }
        return PhonePlan(ask: text("Anımsatıcı ekle", reminder)) {
            try store.save(reminder, commit: true)
            return .init(card: text("Anımsatıcı eklendi", reminder), undo: .removeReminder(id: reminder.calendarItemIdentifier),
                         data: ["id": reminder.calendarItemIdentifier, "list": reminder.calendar.title])
        }
    }

    private static func update(_ call: PhoneCall) async throws -> PhonePlan {
        try await allow()
        let place = try await placeAlarm(call.parameters)
        return try change(call, asks: "Anımsatıcıyı değiştir", done: "Anımsatıcı değişti") { try fill($0, from: call.parameters, place: place) }
    }

    private static func complete(_ call: PhoneCall) async throws -> PhonePlan {
        try await allow()
        return try change(call, asks: "Anımsatıcıyı tamamla", done: "Anımsatıcı tamamlandı") { $0.isCompleted = true }
    }

    private static func change(_ call: PhoneCall, asks: String, done: String, _ edit: @escaping @MainActor (EKReminder) throws -> Void) throws -> PhonePlan {
        let reminder = try find(call.parameters.id)
        let before = ReminderRecord(reminder)
        let repeats = reminder.hasRecurrenceRules
        try edit(reminder)
        let after = text(asks, reminder)
        reminder.reset()
        return PhonePlan(ask: after, isFinal: repeats) {
            let reminder = try find(call.parameters.id)
            try edit(reminder)
            do { try store.save(reminder, commit: true) } catch {
                reminder.reset()
                throw error
            }
            let undo = repeats || reminder.hasRecurrenceRules ? nil : PhoneUndo.restoreReminder(before, id: reminder.calendarItemIdentifier)
            return .init(card: PhoneText(done, after.detail), undo: undo, data: ["id": reminder.calendarItemIdentifier])
        }
    }

    private static func delete(_ call: PhoneCall) async throws -> PhonePlan {
        try await allow()
        let reminder = try find(call.parameters.id)
        let before = ReminderRecord(reminder)
        let isPlain = !reminder.hasRecurrenceRules && reminder.alarms?.contains { $0.structuredLocation != nil } != true
        let shown = text("Anımsatıcıyı sil", reminder)
        return PhonePlan(ask: shown, isFinal: !isPlain) {
            try store.remove(try find(call.parameters.id), commit: true)
            return .init(card: PhoneText("Anımsatıcı silindi", shown.detail), undo: isPlain ? .restoreReminder(before, id: nil) : nil)
        }
    }

    static func remove(_ id: String) async throws {
        try await allow()
        guard let reminder = try? find(id) else { return }
        try store.remove(reminder, commit: true)
    }

    static func restore(_ record: ReminderRecord, to id: String?) async throws {
        try await allow()
        let reminder = try id.map { try find($0) } ?? EKReminder(eventStore: store)
        record.write(to: reminder, in: store)
        try store.save(reminder, commit: true)
    }
}
