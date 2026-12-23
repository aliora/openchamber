import ActivityKit
import Foundation
import os

/// Keeps the live notification of a call in step with it. The call keeps the app running, so no push is needed.
@MainActor
final class CallNotification {
    /// When the app dies in a call, the notification tells so after this long.
    private static let lifetime: TimeInterval = 90
    private static let interval = Duration.milliseconds(400)

    private var activity: Activity<CallActivity>?
    private var loop: Task<Void, Never>?
    private let log = Logger(subsystem: AppIdentity.bundleId, category: "CallNotification")

    init() {
        Self.endAll()
    }

    /// The end of Vega's voice is read off the audio clock, which nothing announces, so the state is asked for.
    func start(_ state: @escaping @MainActor () -> CallActivity.ContentState) {
        guard loop == nil, ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        var shown = state()
        do {
            activity = try Activity.request(attributes: CallActivity(startedAt: .now), content: Self.content(shown))
        } catch {
            return log.error("live notification not started: \(error.localizedDescription, privacy: .public)")
        }
        var refreshed = Date()
        loop = Task { [activity] in
            while !Task.isCancelled {
                try? await Task.sleep(for: Self.interval)
                let next = state()
                guard !Task.isCancelled, next != shown || -refreshed.timeIntervalSinceNow > Self.lifetime / 3 else { continue }
                (shown, refreshed) = (next, Date())
                await activity?.update(Self.content(next))
            }
        }
    }

    func stop() {
        loop?.cancel()
        (loop, activity) = (nil, nil)
        Self.endAll()
    }

    private static func content(_ state: CallActivity.ContentState) -> ActivityContent<CallActivity.ContentState> {
        ActivityContent(state: state, staleDate: .now + lifetime)
    }

    private static func endAll() {
        for activity in Activity<CallActivity>.activities {
            Task { await activity.end(nil, dismissalPolicy: .immediate) }
        }
    }
}
