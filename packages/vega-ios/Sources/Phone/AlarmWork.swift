import AlarmKit
import SwiftUI

/// An alarm Vega set. The system keeps no name to read back, so the app does.
struct AlarmRecord: Codable, Equatable {
    let id: UUID
    var title: String
    /// `HH:mm` of an alarm; a timer has `ends` alone.
    var time: String?
    var days: [String] = []
    var ends: Date
}

@MainActor
enum AlarmWork {
    static let handlers: [String: PhoneHandler] = ["alarm.set": set, "alarm.timer": timer, "alarm.list": list, "alarm.cancel": cancel]

    private static let key = "phone.alarms"
    private static let weekdays: [(name: String, words: String, day: Locale.Weekday)] = [
        ("sun", "Pazar", .sunday), ("mon", "Pazartesi", .monday), ("tue", "Salı", .tuesday), ("wed", "Çarşamba", .wednesday),
        ("thu", "Perşembe", .thursday), ("fri", "Cuma", .friday), ("sat", "Cumartesi", .saturday),
    ]

    private static var records: [AlarmRecord] {
        get { UserDefaults.standard.data(forKey: key).flatMap { try? JSONDecoder().decode([AlarmRecord].self, from: $0) } ?? [] }
        set { UserDefaults.standard.set(try? JSONEncoder().encode(newValue), forKey: key) }
    }

    private static func allow() async throws {
        if AlarmManager.shared.authorizationState == .notDetermined {
            try PhoneAccess.requireFront()
            _ = try? await AlarmManager.shared.requestAuthorization()
        }
        guard AlarmManager.shared.authorizationState == .authorized else { throw PhoneAccess.denied("Alarm") }
    }

    private static func words(_ record: AlarmRecord) -> String {
        guard record.time != nil else { return "\(PhoneTime.clock(record.ends)) çalar" }
        guard !record.days.isEmpty else { return PhoneTime.words(record.ends) }
        let days = record.days.count == 7 ? "Her gün" : weekdays.filter { record.days.contains($0.name) }.map(\.words).joined(separator: ", ")
        return "\(days) \(PhoneTime.clock(record.ends))"
    }

    private static func clock(_ text: String) -> (hour: Int, minute: Int) {
        let parts = text.split(separator: ":").compactMap { Int($0) }
        return (parts.first ?? 0, parts.last ?? 0)
    }

    private static func set(_ call: PhoneCall) async throws -> PhonePlan {
        let days = call.parameters.days ?? []
        let (hour, minute) = clock(call.parameters.time ?? "")
        // The time that was meant when it was said. A call that waited past it must not ring a day late.
        let numbers = weekdays.indices.filter { days.contains(weekdays[$0].name) }.map { $0 + 1 }
        guard let rings = PhoneTime.next(hour: hour, minute: minute, after: call.issued, on: numbers) else { throw PhoneFailure.invalid("time is not a time") }
        guard rings > .now || !days.isEmpty else { throw PhoneFailure.failed("That time has already passed.") }
        try await allow()
        let record = AlarmRecord(id: UUID(), title: call.parameters.title ?? "Alarm", time: call.parameters.time, days: days, ends: rings)
        return PhonePlan(ask: PhoneText("Alarm kur", "\(record.title) · \(words(record))", fields: [("Alarm", record.title), ("Zaman", words(record))])) {
            try await set(record)
            return .init(card: PhoneText("Alarm kuruldu", "\(record.title) · \(words(record))"), undo: .cancelAlarm(id: record.id),
                         data: ["id": record.id.uuidString, "rings": PhoneTime.text(rings)])
        }
    }

    private static func timer(_ call: PhoneCall) async throws -> PhonePlan {
        let seconds = (call.parameters.minutes ?? 0) * 60
        guard seconds >= 1, seconds <= 24 * 3600 else { throw PhoneFailure.invalid("A timer runs for up to 1440 minutes; use alarm.set for later") }
        try await allow()
        let title = call.parameters.title ?? "Sayaç"
        let length = PhoneTime.length(seconds)
        return PhonePlan(ask: PhoneText("Sayaç kur", "\(title) · \(length)", fields: [("Sayaç", title), ("Süre", length)])) {
            let record = AlarmRecord(id: UUID(), title: title, ends: .now.addingTimeInterval(seconds))
            try await start(record, .timer(duration: seconds, attributes: attributes(record)))
            return .init(card: PhoneText("Sayaç başladı", "\(title) · \(length)"), undo: .cancelAlarm(id: record.id),
                         data: ["id": record.id.uuidString, "rings": PhoneTime.text(record.ends)])
        }
    }

    static func set(_ record: AlarmRecord) async throws {
        try await allow()
        let (hour, minute) = clock(record.time ?? "")
        let days = weekdays.filter { record.days.contains($0.name) }.map(\.day)
        guard !days.isEmpty || record.ends > .now else { throw PhoneFailure.failed("That time has already passed.") }
        let schedule: Alarm.Schedule = days.isEmpty ? .fixed(record.ends)
            : .relative(.init(time: .init(hour: hour, minute: minute), repeats: .weekly(days)))
        try await start(record, .alarm(schedule: schedule, attributes: attributes(record)))
    }

    private static func start(_ record: AlarmRecord, _ configuration: AlarmManager.AlarmConfiguration<VegaAlarm>) async throws {
        do {
            _ = try await AlarmManager.shared.schedule(id: record.id, configuration: configuration)
        } catch AlarmManager.AlarmError.maximumLimitReached {
            throw PhoneFailure.failed("The phone allows no more alarms. Cancel one first.")
        }
        records = known().map(\.record) + [record]
    }

    private static func attributes(_ record: AlarmRecord) -> AlarmAttributes<VegaAlarm> {
        let title = LocalizedStringResource(stringLiteral: record.title)
        let alert = if #available(iOS 26.1, *) {
            AlarmPresentation.Alert(title: title)
        } else {
            AlarmPresentation.Alert(title: title, stopButton: AlarmButton(text: "Durdur", textColor: .white, systemImageName: "stop.fill"))
        }
        let isTimer = record.time == nil
        return AlarmAttributes(
            presentation: AlarmPresentation(
                alert: alert,
                countdown: isTimer ? .init(title: title, pauseButton: AlarmButton(text: "Duraklat", textColor: .white, systemImageName: "pause.fill")) : nil,
                paused: isTimer ? .init(title: title, resumeButton: AlarmButton(text: "Sürdür", textColor: .white, systemImageName: "play.fill")) : nil),
            metadata: VegaAlarm(title: record.title), tintColor: CallPhase.thinking.tint)
    }

    /// What is still set, with the names the app kept.
    private static func known() -> [(alarm: Alarm, record: AlarmRecord)] {
        let names = Dictionary(records.map { ($0.id, $0) }) { $1 }
        return ((try? AlarmManager.shared.alarms) ?? []).compactMap { alarm in names[alarm.id].map { (alarm, $0) } }
    }

    private static func list(_ call: PhoneCall) async throws -> PhonePlan {
        try await allow()
        return .read {
            ["alarms": known().map { alarm, record in
                var row: [String: Any] = ["id": record.id.uuidString, "title": record.title, "kind": record.time == nil ? "timer" : "alarm"]
                if record.days.isEmpty { row["rings"] = PhoneTime.text(record.ends) } else { (row["time"], row["days"]) = (record.time, record.days) }
                if alarm.state == .paused { row["paused"] = true }
                return row
            }]
        }
    }

    private static func cancel(_ call: PhoneCall) async throws -> PhonePlan {
        try await allow()
        guard let found = known().first(where: { $0.record.id.uuidString == call.parameters.id?.uppercased() })?.record else { throw PhoneFailure.gone }
        let isTimer = found.time == nil
        return PhonePlan(ask: PhoneText(isTimer ? "Sayacı durdur" : "Alarmı iptal et", "\(found.title) · \(words(found))", fields: [("Ad", found.title), ("Zaman", words(found))])) {
            try cancel(found.id)
            return .init(card: PhoneText(isTimer ? "Sayaç durduruldu" : "Alarm iptal edildi", "\(found.title) · \(words(found))"), undo: isTimer ? nil : .setAlarm(found))
        }
    }

    /// One that already rang is gone, which is what was wanted.
    static func cancel(_ id: UUID) throws {
        if try AlarmManager.shared.alarms.contains(where: { $0.id == id }) { try AlarmManager.shared.cancel(id: id) }
        records.removeAll { $0.id == id }
    }
}
