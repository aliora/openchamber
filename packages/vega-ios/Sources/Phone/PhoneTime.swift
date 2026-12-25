import Foundation

/// Times as Vega writes them: local, `2026-01-31T14:30`, or a date alone for the whole day.
struct PhoneTime: Equatable {
    let date: Date
    let hasClock: Bool

    static var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .current
        return calendar
    }

    init(_ text: String) throws {
        let parts = text.split(whereSeparator: { "-T:".contains($0) }).compactMap { Int($0) }
        hasClock = text.contains("T")
        guard parts.count >= (hasClock ? 5 : 3) else { throw PhoneFailure.invalid("\(text) is not a time") }
        let wanted = DateComponents(year: parts[0], month: parts[1], day: parts[2], hour: hasClock ? parts[3] : 0, minute: hasClock ? parts[4] : 0)
        guard let date = Self.calendar.date(from: wanted),
              Self.calendar.dateComponents([.month, .day], from: date) == DateComponents(month: parts[1], day: parts[2])
        else { throw PhoneFailure.invalid("\(text) does not exist") }
        self.date = date
    }

    /// The end of a range: a date alone means until that day is over.
    var asEnd: Date { hasClock ? date : Self.calendar.date(byAdding: .day, value: 1, to: date) ?? date }

    /// The first `HH:mm` after a moment, on one of the weekdays when any are given (1 is Sunday).
    static func next(hour: Int, minute: Int, after moment: Date, on weekdays: [Int] = []) -> Date? {
        let days = weekdays.isEmpty ? [nil] : weekdays.map(Optional.some)
        return days.compactMap { weekday in
            calendar.nextDate(after: moment, matching: DateComponents(hour: hour, minute: minute, weekday: weekday), matchingPolicy: .nextTime)
        }.min()
    }

    /// For Vega.
    static func text(_ date: Date, hasClock: Bool = true) -> String {
        let style = Date.ISO8601FormatStyle(timeZone: .current).year().month().day()
        return date.formatted(hasClock ? style.time(includingFractionalSeconds: false).dateTimeSeparator(.standard) : style)
    }

    /// For the owner: "24 Aralık Perşembe 11:00".
    static func words(_ date: Date, hasClock: Bool = true) -> String {
        let style = Date.FormatStyle(locale: Locale(identifier: "tr_TR"), timeZone: .current)
        let day = date.formatted(style.day().month(.wide).weekday(.wide))
        return hasClock ? "\(day) \(clock(date))" : day
    }

    static func clock(_ date: Date) -> String {
        date.formatted(Date.FormatStyle(locale: Locale(identifier: "tr_TR"), timeZone: .current).hour(.twoDigits(amPM: .omitted)).minute(.twoDigits))
    }

    /// "10 dakika", "1 saat 30 dakika", "45 saniye".
    static func length(_ seconds: Double) -> String {
        Duration.seconds(seconds.rounded()).formatted(.units(allowed: [.days, .hours, .minutes, .seconds], width: .wide).locale(Locale(identifier: "tr_TR")))
    }
}
