import Foundation

/// Which service hears the next sentence. The times are those of `packages/web/server/lib/vega/voice-stages.js`.
struct HearingStages {
    enum Stage: CaseIterable {
        case elevenLabs, google

        var label: String {
            switch self {
            case .elevenLabs: "ElevenLabs"
            case .google: "Google"
            }
        }
    }

    private struct Failure {
        let problem: HearingProblem
        let drops: Int
        let retryAt: Date
    }

    private static let firstRetry: TimeInterval = 15
    private static let lastRetry: TimeInterval = 5 * 60
    private static let accountRetry: TimeInterval = 10 * 60

    private var failures: [Stage: Failure] = [:]

    /// Nil leaves the sentence to the phone's own dictation.
    func pick(leavingOut tried: Set<Stage> = [], at now: Date) -> Stage? {
        Stage.allCases.first { !tried.contains($0) && now >= (failures[$0]?.retryAt ?? .distantPast) }
    }

    mutating func failed(_ stage: Stage, _ problem: HearingProblem, at now: Date) {
        let drops = problem.account ? 0 : (failures[stage]?.drops ?? 0) + 1
        let wait = problem.account ? Self.accountRetry : min(Self.lastRetry, Self.firstRetry * pow(2, Double(drops - 1)))
        failures[stage] = Failure(problem: problem, drops: drops, retryAt: now + wait)
    }

    mutating func worked(_ stage: Stage) {
        failures[stage] = nil
    }

    /// The user may have changed a key.
    mutating func forgetAccountProblems() {
        failures = failures.filter { !$0.value.problem.account }
    }

    /// What hears instead of the first choice, and why. A failed one stays on the screen until it has worked again.
    var note: String? {
        guard failures[.elevenLabs] != nil else { return nil }
        let active = Stage.allCases.first { failures[$0] == nil }
        let reasons = Stage.allCases.prefix { $0 != active }.compactMap { failures[$0]?.problem.reason }
        return "Duyma: \(active?.label ?? "telefon")" + (reasons.isEmpty ? "" : " (\(reasons.joined(separator: ", ")))")
    }
}
