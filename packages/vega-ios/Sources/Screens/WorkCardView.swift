import SwiftUI

/// One piece of work in the chat. Its steps appear while it goes on; afterwards it is one line that opens on a tap.
struct WorkCardView: View {
    let card: WorkCard
    /// Opens a sub-session as a chat; nil when the host cannot show one.
    var onOpen: ((SessionPlace) -> Void)?
    @State private var isOpenByUser: Bool?
    @State private var showsAll = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize

    private static let visibleSteps = 6

    private struct Row: Identifiable {
        let step: WorkStep
        let depth: Int
        var id: String { step.id }
    }

    private var isOpen: Bool { isOpenByUser ?? (card.status.isActive || card.status == .error) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button { isOpenByUser = !isOpen } label: { header }
                .buttonStyle(.plain)
                .disabled(!hasMore)
                .accessibilityHint(!hasMore ? "" : isOpen ? "Adımları gizler" : "Adımları gösterir")
            if isOpen { steps.transition(.opacity) }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(tint.opacity(0.1), in: .rect(cornerRadius: 20))
        .clipShape(.rect(cornerRadius: 20))
        .animation(reduceMotion ? .easeInOut(duration: 0.2) : .spring(duration: 0.45, bounce: 0.12), value: card)
        .animation(reduceMotion ? .easeInOut(duration: 0.2) : .spring(duration: 0.45, bounce: 0.12), value: isOpen)
        .animation(.easeInOut(duration: 0.25), value: showsAll)
    }

    private var ownPlace: SessionPlace? { onOpen == nil ? nil : card.place }
    private var hasMore: Bool { card.stepCount > 0 || ownPlace != nil }

    private var tint: Color {
        switch card.status {
        case .waiting: .orange
        case .error: .red
        default: .primary.opacity(0.7)
        }
    }

    private var header: some View {
        let isLarge = typeSize.isAccessibilitySize
        let line = isLarge ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 12))
        return HStack(alignment: .firstTextBaseline, spacing: 8) {
            if card.status != .running { StatusMark(status: card.status) }
            line {
                Text(card.title)
                    .font(.subheadline.weight(.semibold))
                    .lineLimit(isOpen || isLarge ? 2 : 1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Group {
                    if card.status.isActive { ElapsedTime(since: card.started) } else { Text(summary) }
                }
                .font(.footnote)
                .foregroundStyle(.secondary)
                .layoutPriority(1)
            }
        }
        .padding(.vertical, 6)
        .frame(minHeight: 32)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
        .accessibilityValue(card.status.label)
    }

    private var summary: String {
        switch card.status {
        case .queued: card.status.label
        case .error, .stopped: [card.status.label, card.duration].compactMap { $0 }.joined(separator: " · ")
        default: [card.stepCount > 0 ? "\(card.stepCount) adım" : nil, card.duration].compactMap { $0 }.joined(separator: " · ")
        }
    }

    private var steps: some View {
        let rows = Self.rows(card.steps)
        let shown = showsAll ? rows : Array(rows.suffix(Self.visibleSteps))
        let hidden = card.stepCount - shown.count
        return VStack(alignment: .leading, spacing: 8) {
            if hidden > 0 {
                Button("Önceki \(hidden) adım") { showsAll = true }
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .disabled(rows.count == shown.count)
            }
            ForEach(shown) { row in
                stepRow(row.step)
                    .padding(.leading, CGFloat(row.depth) * 23)
                    .transition(reduceMotion ? AnyTransition.opacity : AnyTransition(.blurReplace))
            }
            if card.status == .running, card.currentStep == nil {
                StepRow(text: "Düşünüyor", status: .running).transition(.opacity)
            }
            if let onOpen, let place = ownPlace {
                Button("Sohbeti aç") { onOpen(place) }
                    .font(.footnote.weight(.semibold))
                    .frame(minHeight: 32)
            }
        }
        .padding(.top, 2)
        .padding(.bottom, 8)
    }

    @ViewBuilder
    private func stepRow(_ step: WorkStep) -> some View {
        if let onOpen, let place = step.place {
            Button { onOpen(place) } label: {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    StepRow(text: step.text, status: step.status)
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.right")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(.tertiary)
                        .accessibilityHidden(true)
                }
                .frame(minHeight: 32)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityHint("Sohbeti açar")
        } else {
            StepRow(text: step.text, status: step.status)
        }
    }

    private static func rows(_ steps: [WorkStep], depth: Int = 0) -> [Row] {
        steps.flatMap { [Row(step: $0, depth: depth)] + rows($0.steps ?? [], depth: depth + 1) }
    }
}

private struct StepRow: View {
    let text: String
    let status: WorkStatus

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            StatusMark(status: status)
            Text(text).foregroundStyle(status.isActive ? .primary : .secondary)
        }
        .font(.footnote)
        .accessibilityElement(children: .combine)
        .accessibilityValue(status.label)
    }
}

struct StatusMark: View {
    let status: WorkStatus
    @ScaledMetric(relativeTo: .footnote) private var width = 16

    var body: some View {
        Group {
            switch status {
            case .running: Image(systemName: "circle.dotted").foregroundStyle(CallPhase.working.tint).symbolEffect(.rotate)
            case .waiting: Image(systemName: "hand.raised.fill").foregroundStyle(.orange)
            case .queued: Image(systemName: "clock").foregroundStyle(.secondary)
            case .done: Image(systemName: "checkmark").foregroundStyle(.green)
            case .error: Image(systemName: "xmark.circle.fill").foregroundStyle(.red)
            case .stopped: Image(systemName: "stop.circle").foregroundStyle(.secondary)
            }
        }
        .font(.footnote.weight(.semibold))
        .contentTransition(.symbolEffect(.replace))
        .frame(width: width)
        .accessibilityHidden(true)
    }
}

struct ElapsedTime: View {
    let since: Date

    var body: some View {
        // A host whose clock runs ahead must not count down.
        Text(min(since, .now), style: .timer).monospacedDigit().lineLimit(1).fixedSize()
    }
}

extension WorkStatus {
    var label: String {
        switch self {
        case .queued: "Sırada"
        case .running: "Çalışıyor"
        case .waiting: "Seni bekliyor"
        case .done: "Bitti"
        case .error: "Hata"
        case .stopped: "Durdu"
        }
    }
}
