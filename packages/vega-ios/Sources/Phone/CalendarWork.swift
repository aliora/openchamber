import EventKit

/// What is needed to put an event back as it was. People who were invited cannot be put back.
struct EventRecord: Codable, Equatable {
    var title: String
    var start: Date
    var end: Date
    var allDay: Bool
    var location: String?
    var notes: String?
    var url: URL?
    var calendarId: String?
    var alertOffsets: [TimeInterval]

    init(_ event: EKEvent) {
        title = event.title ?? ""
        (start, end, allDay) = (event.startDate, event.endDate, event.isAllDay)
        (location, notes, url) = (event.location, event.notes, event.url)
        calendarId = event.calendar?.calendarIdentifier
        alertOffsets = event.alarms?.filter { $0.absoluteDate == nil }.map(\.relativeOffset) ?? []
    }

    func write(to event: EKEvent, in store: EKEventStore) {
        event.title = title
        (event.isAllDay, event.startDate, event.endDate) = (allDay, start, end)
        (event.location, event.notes, event.url) = (location, notes, url)
        event.calendar = calendarId.flatMap(store.calendar(withIdentifier:)) ?? event.calendar ?? store.defaultCalendarForNewEvents
        event.alarms = alertOffsets.map(EKAlarm.init(relativeOffset:))
    }
}

@MainActor
enum CalendarWork {
    static let store = EKEventStore()
    private static let mostListed = 60

    static let handlers: [String: PhoneHandler] = [
        "calendar.list": list, "calendar.free": free, "calendar.add": add, "calendar.update": update, "calendar.delete": delete,
    ]

    private static func allow() async throws {
        if EKEventStore.authorizationStatus(for: .event) == .notDetermined {
            try PhoneAccess.requireFront()
            _ = try? await store.requestFullAccessToEvents()
        }
        guard EKEventStore.authorizationStatus(for: .event) == .fullAccess else { throw PhoneAccess.denied("Takvim") }
    }

    // MARK: - Reading

    private static func range(_ parameters: PhoneParameters) throws -> (start: Date, end: Date) {
        let start = try PhoneTime(parameters.start ?? "").date
        let end = try PhoneTime(parameters.end ?? "").asEnd
        guard end > start else { throw PhoneFailure.invalid("end must be after start") }
        return (start, end)
    }

    /// EventKit reads at most four years at once.
    private static func events(from start: Date, to end: Date, in calendars: [EKCalendar]? = nil) -> [EKEvent] {
        store.events(matching: store.predicateForEvents(withStart: start, end: end, calendars: calendars))
            .filter { $0.status != .canceled }
            .sorted { $0.startDate < $1.startDate }
    }

    private static func list(_ call: PhoneCall) async throws -> PhonePlan {
        let (start, end) = try range(call.parameters)
        try await allow()
        return .read {
            let words = call.parameters.query
            let found = events(from: start, to: end, in: try calendars(named: call.parameters.list)).filter { event in
                words.map { query in [event.title, event.location, event.notes].contains { $0?.localizedStandardContains(query) == true } } ?? true
            }
            return ["events": found.prefix(mostListed).map(describe), "more": max(0, found.count - mostListed)]
        }
    }

    private static func describe(_ event: EKEvent) -> [String: Any] {
        var row: [String: Any] = [
            "id": id(of: event), "title": event.title ?? "", "calendar": event.calendar?.title ?? "",
            "start": PhoneTime.text(event.startDate, hasClock: !event.isAllDay), "end": PhoneTime.text(event.endDate, hasClock: !event.isAllDay),
        ]
        if event.isAllDay { row["allDay"] = true }
        if event.hasRecurrenceRules { row["repeats"] = true }
        if let place = event.location, !place.isEmpty { row["location"] = place }
        if let notes = event.notes, !notes.isEmpty { row["notes"] = String(notes.prefix(300)) }
        if event.hasAttendees { row["people"] = event.attendees?.compactMap(\.name) ?? [] }
        if event.calendar?.allowsContentModifications == false { row["readOnly"] = true }
        return row
    }

    private static func free(_ call: PhoneCall) async throws -> PhonePlan {
        let (start, end) = try range(call.parameters)
        try await allow()
        return .read {
            let busy = events(from: start, to: end).filter { !$0.isAllDay && $0.availability != .free }.map { ($0.startDate!, $0.endDate!) }
            let slots = freeSlots(from: max(start, .now), to: end, busy: busy, atLeast: (call.parameters.minutes ?? 30) * 60)
            return ["free": slots.prefix(mostListed).map { ["start": PhoneTime.text($0.start), "end": PhoneTime.text($0.end)] }]
        }
    }

    nonisolated static func freeSlots(from start: Date, to end: Date, busy: [(Date, Date)], atLeast length: TimeInterval) -> [DateInterval] {
        var slots: [DateInterval] = []
        var cursor = start
        for (from, to) in (busy + [(end, end)]).sorted(by: { $0.0 < $1.0 }) {
            let gapEnd = min(from, end)
            if gapEnd.timeIntervalSince(cursor) >= length { slots.append(DateInterval(start: cursor, end: gapEnd)) }
            cursor = max(cursor, to)
        }
        return slots
    }

    // MARK: - Finding

    /// All occurrences of a series share one identifier, so the id of one also names its day.
    private static func id(of event: EKEvent) -> String {
        let id = event.eventIdentifier ?? ""
        return event.hasRecurrenceRules ? "\(id)@\(Int(event.startDate.timeIntervalSince1970))" : id
    }

    private static func find(_ id: String?) throws -> EKEvent {
        let parts = (id ?? "").components(separatedBy: "@")
        // An identifier may hold an "@" of its own.
        if parts.count > 1, let day = parts.last.flatMap(Double.init).map(Date.init(timeIntervalSince1970:)) {
            let series = parts.dropLast().joined(separator: "@")
            if let event = events(from: day.addingTimeInterval(-60), to: day.addingTimeInterval(60)).first(where: { $0.eventIdentifier == series && $0.startDate == day }) { return event }
        }
        guard let event = store.event(withIdentifier: id ?? "") else { throw PhoneFailure.gone }
        return event
    }

    private static func changeable(_ id: String?) throws -> EKEvent {
        let event = try find(id)
        guard event.calendar?.allowsContentModifications == true else { throw PhoneFailure.failed("The calendar \(event.calendar?.title ?? "") is read-only on this phone.") }
        return event
    }

    private static func calendars(named name: String?) throws -> [EKCalendar]? {
        guard let name else { return nil }
        let all = store.calendars(for: .event)
        let found = all.filter { $0.title.localizedCaseInsensitiveCompare(name) == .orderedSame }
        guard !found.isEmpty else { throw PhoneFailure.invalid("No calendar \(name). There are: \(all.map(\.title).joined(separator: ", "))") }
        return found
    }

    private static func calendar(for name: String?) throws -> EKCalendar {
        guard let calendar = try calendars(named: name)?.first(where: \.allowsContentModifications) ?? (name == nil ? store.defaultCalendarForNewEvents : nil)
        else { throw PhoneFailure.failed("There is no calendar on this phone that can be written to.") }
        return calendar
    }

    // MARK: - Changing

    private static func when(_ event: EKEvent) -> String {
        if event.isAllDay { return "\(PhoneTime.words(event.startDate, hasClock: false)), tüm gün" }
        return "\(PhoneTime.words(event.startDate))-\(PhoneTime.clock(event.endDate))"
    }

    private static func text(_ title: String, _ event: EKEvent) -> PhoneText {
        PhoneText(title, "\(event.title ?? "") · \(when(event))", fields: [
            ("Etkinlik", event.title), ("Zaman", when(event)), ("Yer", event.location), ("Takvim", event.calendar?.title),
            ("Kişiler", event.hasAttendees ? event.attendees?.compactMap(\.name).formatted(.list(type: .and).locale(Locale(identifier: "tr_TR"))) : nil),
        ])
    }

    private static func fill(_ event: EKEvent, from parameters: PhoneParameters) throws {
        if let title = parameters.title { event.title = title }
        if let location = parameters.location { event.location = location }
        if let notes = parameters.notes { event.notes = notes }
        if let minutes = parameters.alertMinutes { event.alarms = [EKAlarm(relativeOffset: -minutes * 60)] }
        if let rule = parameters.repeat { event.recurrenceRules = Recurrence.rule(rule).map { [$0] } }
        try setTimes(of: event, from: parameters)
    }

    private static func setTimes(of event: EKEvent, from parameters: PhoneParameters) throws {
        let start = try parameters.start.map(PhoneTime.init)
        let end = try parameters.end.map(PhoneTime.init)
        guard start != nil || end != nil || parameters.minutes != nil || parameters.allDay != nil else { return }
        // A moved event keeps its length.
        let length: TimeInterval = event.startDate == nil || event.isAllDay ? 3600 : event.endDate.timeIntervalSince(event.startDate)
        let from = start?.date ?? event.startDate ?? .now
        event.isAllDay = parameters.allDay ?? start.map { !$0.hasClock } ?? event.isAllDay
        event.startDate = from
        if event.isAllDay {
            event.endDate = end?.date ?? from
        } else {
            event.endDate = end?.date ?? from.addingTimeInterval(parameters.minutes.map { $0 * 60 } ?? length)
        }
        guard event.isAllDay ? event.endDate >= from : event.endDate > from else { throw PhoneFailure.invalid("end must be after start") }
    }

    private static func add(_ call: PhoneCall) async throws -> PhonePlan {
        try await allow()
        let event = EKEvent(eventStore: store)
        event.calendar = try calendar(for: call.parameters.list)
        try fill(event, from: call.parameters)
        return PhonePlan(ask: text("Takvime ekle", event)) {
            try store.save(event, span: .futureEvents, commit: true)
            return .init(card: text("Takvime eklendi", event), undo: .removeEvent(id: id(of: event)), data: ["id": id(of: event), "calendar": event.calendar.title])
        }
    }

    private static func update(_ call: PhoneCall) async throws -> PhonePlan {
        try await allow()
        let event = try changeable(call.parameters.id)
        let before = EventRecord(event)
        let isSeries = event.hasRecurrenceRules
        let hasPeople = event.hasAttendees
        let calendar = try call.parameters.list.map { try Self.calendar(for: $0) }
        // Nothing is written until `save`, but a described change must not stay on the shared object.
        try fill(event, from: call.parameters)
        if let calendar { event.calendar = calendar }
        let after = text("Takvimde değiştir", event)
        event.refresh()
        let isFinal = isSeries || hasPeople || call.parameters.repeat != nil
        return PhonePlan(ask: after, reachesOthers: hasPeople, isFinal: isFinal) {
            let event = try changeable(call.parameters.id)
            try fill(event, from: call.parameters)
            if let calendar { event.calendar = calendar }
            do {
                try store.save(event, span: call.parameters.series == true || call.parameters.repeat != nil ? .futureEvents : .thisEvent, commit: true)
            } catch {
                event.reset()
                throw error
            }
            let undo = isFinal || event.hasRecurrenceRules ? nil : PhoneUndo.restoreEvent(before, id: id(of: event))
            return .init(card: text("Takvimde değişti", event), undo: undo, data: ["id": id(of: event)])
        }
    }

    private static func delete(_ call: PhoneCall) async throws -> PhonePlan {
        try await allow()
        let event = try changeable(call.parameters.id)
        let before = EventRecord(event)
        let isWholeSeries = event.hasRecurrenceRules && call.parameters.series == true
        let shown = text(isWholeSeries ? "Bu ve sonraki tekrarları takvimden sil" : "Takvimden sil", event)
        let isFinal = event.hasRecurrenceRules || event.hasAttendees
        return PhonePlan(ask: shown, reachesOthers: event.hasAttendees, isFinal: isFinal) {
            let event = try changeable(call.parameters.id)
            let undo = isFinal ? nil : PhoneUndo.restoreEvent(before, id: nil)
            try store.remove(event, span: isWholeSeries ? .futureEvents : .thisEvent, commit: true)
            return .init(card: PhoneText("Takvimden silindi", shown.detail), undo: undo)
        }
    }

    // MARK: - Taking back

    static func remove(_ id: String) async throws {
        try await allow()
        guard let event = try? find(id) else { return }
        try store.remove(event, span: .futureEvents, commit: true)
    }

    static func restore(_ record: EventRecord, to id: String?) async throws {
        try await allow()
        let event = try id.map { try changeable($0) } ?? EKEvent(eventStore: store)
        record.write(to: event, in: store)
        try store.save(event, span: .thisEvent, commit: true)
    }
}

enum Recurrence {
    static func rule(_ name: String) -> EKRecurrenceRule? {
        let frequency: EKRecurrenceFrequency? = switch name {
        case "daily": .daily
        case "weekly": .weekly
        case "monthly": .monthly
        case "yearly": .yearly
        default: nil
        }
        return frequency.map { EKRecurrenceRule(recurrenceWith: $0, interval: 1, end: nil) }
    }
}
