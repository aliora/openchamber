import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

@main
struct VegaLive: WidgetBundle {
    @WidgetBundleBuilder var body: some Widget {
        CallWidget()
        TimerWidget()
    }
}

struct CallWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: CallActivity.self) { context in
            LockScreenCall(call: context)
                .padding(16)
                .activityBackgroundTint(.black.opacity(0.55))
                .activitySystemActionForegroundColor(.white)
                .environment(\.colorScheme, .dark)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    VegaMark().frame(width: 40, height: 40)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    CallControls(state: context.state)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(alignment: .leading, spacing: 10) {
                        CallText(call: context)
                        if let work = context.state.work { WorkProgress(work: work, tint: context.state.phase.tint) }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 8)
                    .padding(.bottom, 4)
                }
            } compactLeading: {
                VegaMark().frame(width: 22, height: 22)
            } compactTrailing: {
                PhaseSymbol(state: context.state)
            } minimal: {
                PhaseSymbol(state: context.state)
            }
            .keylineTint(context.state.phase.tint)
        }
    }
}

private struct LockScreenCall: View {
    let call: ActivityViewContext<CallActivity>

    var body: some View {
        VStack(spacing: 12) {
            HStack(spacing: 12) {
                VegaMark().frame(width: 44, height: 44)
                CallText(call: call).frame(maxWidth: .infinity, alignment: .leading)
                if !call.isStale { CallControls(state: call.state) }
            }
            if let work = call.state.work, !call.isStale { WorkProgress(work: work, tint: call.state.phase.tint) }
        }
    }
}

private struct CallText: View {
    let call: ActivityViewContext<CallActivity>

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(call.isStale ? "Görüşme kesildi" : call.state.phase.label)
                .font(.headline)
                .foregroundStyle(call.state.phase == .waiting ? .orange : .primary)
                .contentTransition(.opacity)
            Text(detail).font(.subheadline).foregroundStyle(.secondary).contentTransition(.opacity)
        }
        .lineLimit(1)
        .minimumScaleFactor(0.8)
    }

    private var detail: String {
        if call.isStale { return "Sürdürmek için Vega'yı aç" }
        if call.state.phase == .napping { return call.state.napDetail ?? "“Vega uyan” deyince dinler" }
        if call.state.isDeaf { return "Şu an seni dinlemiyor" }
        if let work = call.state.work { return work.step ?? work.title }
        return call.state.isMuted ? "Mikrofon kapalı" : "Görüşme sürüyor"
    }
}

/// One mark per step so far; a notification cannot show how much is left.
private struct WorkProgress: View {
    let work: CallActivity.Work
    let tint: Color

    private static let most = 12

    var body: some View {
        let count = min(max(work.stepCount, 1), Self.most)
        HStack(spacing: 10) {
            HStack(spacing: 4) {
                ForEach(0..<count, id: \.self) { index in
                    Capsule().fill(tint.opacity(index == count - 1 ? 1 : 0.4)).frame(height: 4)
                }
            }
            Text(work.startedAt, style: .timer)
                .font(.footnote)
                .monospacedDigit()
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.trailing)
                .frame(width: 52, alignment: .trailing)
        }
        .accessibilityElement(children: .combine)
    }
}

private struct CallControls: View {
    let state: CallActivity.ContentState

    private var isMuted: Bool { state.isMuted }

    var body: some View {
        HStack(spacing: 8) {
            if state.phase == .napping {
                Button(intent: WakeIntent()) { symbol("sun.max.fill", fill: .white.opacity(0.18), ink: .white) }
                    .accessibilityLabel("Uyandır")
            } else if state.isDeaf {
                Button(intent: SilenceIntent()) { symbol("stop.fill", fill: .white, ink: .black) }
                    .accessibilityLabel("Vega'yı sustur")
            } else {
                Button(intent: ToggleMicrophoneIntent()) {
                    symbol(isMuted ? "mic.slash.fill" : "mic.fill", fill: isMuted ? .orange : .white.opacity(0.18), ink: isMuted ? .black : .white)
                }
                .accessibilityLabel(isMuted ? "Mikrofonu aç" : "Mikrofonu kapat")
            }
            Button(intent: EndCallIntent()) { symbol("xmark", fill: .red, ink: .white) }
                .accessibilityLabel("Görüşmeyi bitir")
        }
        .buttonStyle(.plain)
    }

    private func symbol(_ name: String, fill: Color, ink: Color) -> some View {
        Image(systemName: name)
            .font(.body.weight(.semibold))
            .foregroundStyle(ink)
            .frame(width: 44, height: 44)
            .background(fill, in: .circle)
    }
}

private struct PhaseSymbol: View {
    let state: CallActivity.ContentState

    private var isSilenced: Bool { state.isMuted && state.phase == .listening }

    var body: some View {
        Image(systemName: isSilenced ? "mic.slash.fill" : state.phase.symbol)
            .font(.footnote.weight(.semibold))
            .foregroundStyle(isSilenced ? .orange : state.phase.tint)
            .contentTransition(.symbolEffect(.replace))
            .accessibilityLabel(isSilenced ? "Mikrofon kapalı" : state.phase.label)
    }
}
