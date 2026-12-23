import Foundation

/// The one conversation: its lines and the jobs that started in it.
struct Chat {
    enum Entry: Identifiable, Equatable {
        case line(Line)
        case job(Job)

        var id: String {
            switch self {
            case .line(let line): "line:\(line.id)"
            case .job(let job): "job:\(job.id)"
            }
        }
    }

    private static let limit = 200

    private(set) var lines: [Line] = []
    var jobs: [Job] = []

    mutating func receive(_ line: Line) {
        if line.final, line.text.isEmpty {
            lines.removeAll { $0.id == line.id }
        } else if let index = lines.firstIndex(where: { $0.id == line.id }) {
            var line = line
            line.at = lines[index].at ?? line.at
            lines[index] = line
        } else {
            lines = (lines + [line]).suffix(Self.limit)
        }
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

    /// Oldest first. A job stands after the last line sent before it began, both on the host's clock.
    var entries: [Entry] {
        var waiting = jobs.sorted { ($0.startedAt ?? .infinity) < ($1.startedAt ?? .infinity) }[...]
        var entries: [Entry] = []
        var clock = -Double.infinity
        for line in lines {
            clock = line.at ?? clock
            while let job = waiting.first, (job.startedAt ?? .infinity) < clock {
                entries.append(.job(job))
                waiting.removeFirst()
            }
            entries.append(.line(line))
        }
        return entries + waiting.map(Entry.job)
    }
}
