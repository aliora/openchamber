import SwiftUI

/// One thing Vega did on the phone: what it was, and the way back.
struct PhoneCardView: View {
    let card: PhoneCard
    let onUndo: () -> Void
    @State private var isAsked = false
    @Environment(\.openURL) private var openURL
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 12))
        layout {
            HStack(spacing: 12) {
                Image(systemName: symbol)
                    .font(.body.weight(.semibold))
                    .foregroundStyle(tint)
                    .contentTransition(.symbolEffect(.replace))
                    .frame(width: 24)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(card.state == .undone ? "Geri alındı" : card.title).font(.subheadline.weight(.semibold))
                    if let detail = card.detail, !detail.isEmpty {
                        Text(detail).font(.footnote).foregroundStyle(.secondary).strikethrough(card.state == .undone).lineLimit(3)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .accessibilityElement(children: .combine)
            if card.canUndo {
                action("Geri al") {
                    isAsked = true
                    onUndo()
                }
                .disabled(isAsked)
            } else if card.state == .permission {
                action("Ayarlar") {
                    if let settings = URL(string: UIApplication.openSettingsURLString) { openURL(settings) }
                }
            }
        }
        .padding(.leading, 14)
        .padding(.trailing, 8)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, minHeight: 60, alignment: .leading)
        .background(tint.opacity(0.1), in: .rect(cornerRadius: 20))
        .animation(.easeInOut(duration: 0.25), value: card)
        // An undo that failed is offered again.
        .task(id: isAsked) {
            guard isAsked else { return }
            try? await Task.sleep(for: .seconds(6))
            isAsked = false
        }
    }

    private func action(_ title: String, run: @escaping () -> Void) -> some View {
        Button(title, action: run)
            .font(.subheadline.weight(.medium))
            .buttonStyle(.plain)
            .padding(.horizontal, 14)
            .frame(minHeight: 44)
            .background(Color.primary.opacity(0.08), in: .capsule)
            .contentShape(.capsule)
            .fixedSize()
    }

    private var tint: Color {
        switch card.state {
        case .done: CallPhase.listening.tint
        case .queued, .permission: .orange
        case .failed: .red
        case .undone: .secondary
        }
    }

    private var symbol: String {
        switch card.state {
        case .undone: "arrow.uturn.backward"
        case .queued: "clock"
        case .failed: "xmark.circle.fill"
        case .permission: "lock.fill"
        case .done:
            switch card.action.prefix(while: { $0 != "." }) {
            case "calendar": "calendar"
            case "reminders": "checklist"
            case "alarm": "alarm.fill"
            case "contacts": "person.crop.circle.fill"
            case "clipboard": "doc.on.clipboard.fill"
            case "notify": "bell.fill"
            default: "iphone"
            }
        }
    }
}
