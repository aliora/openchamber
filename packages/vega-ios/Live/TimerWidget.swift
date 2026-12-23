import ActivityKit
import AlarmKit
import SwiftUI
import WidgetKit

/// The countdown of a timer Vega started. The system draws the ringing alarm itself.
struct TimerWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: AlarmAttributes<VegaAlarm>.self) { context in
            HStack(spacing: 12) {
                VegaMark().frame(width: 44, height: 44)
                VStack(alignment: .leading, spacing: 2) {
                    Text(context.attributes.metadata?.title ?? "Sayaç").font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                    Remaining(mode: context.state.mode).font(.largeTitle.weight(.semibold))
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(16)
            .activityBackgroundTint(.black.opacity(0.55))
            .activitySystemActionForegroundColor(.white)
            .environment(\.colorScheme, .dark)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) { VegaMark().frame(width: 40, height: 40) }
                DynamicIslandExpandedRegion(.trailing) { Remaining(mode: context.state.mode).font(.title.weight(.semibold)) }
                DynamicIslandExpandedRegion(.bottom) {
                    Text(context.attributes.metadata?.title ?? "Sayaç").font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                }
            } compactLeading: {
                Image(systemName: "timer").foregroundStyle(context.attributes.tintColor)
            } compactTrailing: {
                Remaining(mode: context.state.mode).frame(maxWidth: 56)
            } minimal: {
                Image(systemName: "timer").foregroundStyle(context.attributes.tintColor)
            }
            .keylineTint(context.attributes.tintColor)
        }
    }
}

private struct Remaining: View {
    let mode: AlarmPresentationState.Mode

    var body: some View {
        Group {
            switch mode {
            case .countdown(let countdown):
                Text(timerInterval: min(.now, countdown.fireDate)...countdown.fireDate, countsDown: true)
            case .paused(let paused):
                Text(Duration.seconds(paused.totalCountdownDuration - paused.previouslyElapsedDuration), format: .time(pattern: .minuteSecond))
            default:
                Text("Bitti")
            }
        }
        .monospacedDigit()
        .lineLimit(1)
        .minimumScaleFactor(0.6)
    }
}
