import Foundation

/// The chat on the screen: its lines and the work that started in it.
struct Chat {
    enum Entry: Identifiable, Equatable {
        case line(Line)
        case job(Job)
        case work(WorkCard)
        case phone(PhoneCard)

        var isFromUser: Bool {
            if case .line(let line) = self { line.isUser } else { false }
        }

        var id: String {
            switch self {
            case .line(let line): "line:\(line.id)"
            case .job(let job): "job:\(job.id)"
            case .work(let card): "work:\(card.id)"
            case .phone(let card): "phone:\(card.id)"
            }
        }

        /// The host's clock in ms; a job of an old host may not say when it began.
        fileprivate var began: Double {
            switch self {
            case .line(let line): line.at ?? -.infinity
            case .job(let job): job.startedAt ?? .infinity
            case .work(let card): card.startedAt
            case .phone(let card): card.at
            }
        }
    }

    private static let limit = 200

    /// Another one for another chat, which then opens at its own end.
    let id = UUID()
    private(set) var lines: [Line] = []
    var jobs: [Job] = []
    /// Nil from a host that does not send cards; its jobs are shown instead.
    var cards: [WorkCard]?
    /// What Vega did on the phone; nil until the host sent the earlier ones.
    var phoneCards: [PhoneCard]?
    /// Vega's lines that came in just now and are still being written out.
    private(set) var arriving: Set<String> = []

    mutating func receive(_ line: Line) {
        if line.final, line.isEmpty {
            lines.removeAll { $0.id == line.id }
        } else if let index = lines.firstIndex(where: { $0.id == line.id }) {
            var line = line
            line.at = lines[index].at ?? line.at
            lines[index] = line
        } else {
            lines = (lines + [line]).suffix(Self.limit)
            if !line.isUser { arriving.insert(line.id) }
        }
    }

    mutating func arrived(_ lineId: String) {
        arriving.remove(lineId)
    }

    mutating func receive(_ card: WorkCard) {
        guard let index = cards?.firstIndex(where: { $0.id == card.id }) else {
            cards = (cards ?? []) + [card]
            return
        }
        cards?[index] = card
    }

    mutating func receive(_ card: PhoneCard) {
        phoneCards = (phoneCards ?? []).filter { $0.id != card.id } + [card]
    }

    mutating func withdraw(_ cardId: String) {
        cards?.removeAll { $0.id == cardId }
    }

    /// The card to speak of when there is room for one: the one that waits for the user, or else the latest running.
    var currentWork: WorkCard? {
        cards?.last { $0.status == .waiting } ?? cards?.last { $0.status == .running }
    }

    /// The host's saved lines replace every finished one; a line still being written stays after them.
    mutating func restore(_ saved: [Line]) {
        let known = Set(saved.map(\.id))
        lines = (saved + lines.filter { !$0.final && !known.contains($0.id) }).suffix(Self.limit)
    }

    /// The end of a half-written line is lost with the connection; the host sends the whole one again.
    mutating func dropUnfinished() {
        lines.removeAll { !$0.final }
    }

    mutating func setStep(_ step: JobStep?, of jobId: String) {
        guard let index = jobs.firstIndex(where: { $0.id == jobId }) else { return }
        jobs[index].step = step
    }

    /// A question stands once: as its card while it waits, and beside its answer afterwards.
    func isShown(_ line: Line, waiting: Set<String>) -> Bool {
        guard let question = line.asks else { return true }
        return !waiting.contains(question) && !lines.contains { $0.reply?.id == question }
    }

    /// Oldest first. Work stands after the last line sent before it began, both on the host's clock.
    var entries: [Entry] {
        var waiting = ((cards?.map(Entry.work) ?? jobs.map(Entry.job)) + (phoneCards ?? []).map(Entry.phone)).sorted { $0.began < $1.began }[...]
        var entries: [Entry] = []
        var clock = -Double.infinity
        for line in lines {
            clock = line.at ?? clock
            while let work = waiting.first, work.began < clock {
                entries.append(work)
                waiting.removeFirst()
            }
            entries.append(.line(line))
        }
        return entries + waiting
    }
}
