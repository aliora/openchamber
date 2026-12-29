import ActivityKit
import Foundation
import os

/// Keeps the live notification of a call in step with it. The call keeps the app running, so no push is needed.
@MainActor
final class CallNotification {
    /// When the app dies in a call, the notification tells so after this long.
    private static let lifetime: TimeInterval = 90
    private static let interval = Duration.milliseconds(400)

    private var loop: Task<Void, Never>?
    private nonisolated static let log = Logger(subsystem: AppIdentity.name, category: "CallNotification")

    init() {
        Self.endAll()
    }

    /// The end of Vega's voice is read off the audio clock, which nothing announces, so the state is asked for.
    func start(_ state: @escaping @MainActor () -> CallActivity.ContentState) {
        guard loop == nil else { return }
        loop = Task {
            var shown = state()
            guard let activity = await Self.request(Self.content(shown)) else { return }
            // A call that ended meanwhile could not end it yet.
            guard !Task.isCancelled else { return await activity.end(nil, dismissalPolicy: .immediate) }
            var refreshed = Date()
            while !Task.isCancelled {
                try? await Task.sleep(for: Self.interval)
                let next = state()
                guard !Task.isCancelled, next != shown || -refreshed.timeIntervalSinceNow > Self.lifetime / 3 else { continue }
                (shown, refreshed) = (next, Date())
                await activity.update(Self.content(next))
            }
        }
    }

    func stop() {
        loop?.cancel()
        loop = nil
        Self.endAll()
    }

    /// Away from the main actor: the first request of a launch takes long enough to hold up the bar's animation.
    private nonisolated static func request(_ content: ActivityContent<CallActivity.ContentState>) async -> Activity<CallActivity>? {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return nil }
        do {
            return try Activity.request(attributes: CallActivity(startedAt: .now), content: content)
        } catch {
            log.error("live notification not started: \(error.localizedDescription, privacy: .public)")
            return nil
        }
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
