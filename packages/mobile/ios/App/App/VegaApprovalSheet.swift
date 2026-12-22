import SwiftUI

/// Bottom sheet for a permission: Approve, Deny or Always approve. Face ID opens on either approve button;
/// swiping the card down denies.
struct VegaApprovalSheet: View {
    let approval: VegaApproval
    let onApprove: (_ always: Bool) -> Void
    let onDeny: () -> Void

    @State private var dragOffset: CGFloat = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private static let dismissDistance: CGFloat = 120

    private var tint: Color { approval.item.irreversible ? .red : .accentColor }

    var body: some View {
        VStack(spacing: 0) {
            Capsule()
                .fill(Color(.tertiaryLabel))
                .frame(width: 36, height: 5)
                .padding(.top, 8)
                .padding(.bottom, 16)
                .accessibilityHidden(true)

            header
            details.padding(.top, 16)
            actions.padding(.top, 20)
        }
        .padding(.horizontal, 20)
        .padding(.bottom, 20)
        .frame(maxWidth: 520)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .background(
            RoundedRectangle(cornerRadius: 38, style: .continuous)
                .fill(Color(.secondarySystemGroupedBackground))
                .overlay(
                    RoundedRectangle(cornerRadius: 38, style: .continuous)
                        .fill(Color.red.opacity(approval.item.irreversible ? 0.08 : 0))
                )
                .shadow(color: .black.opacity(0.18), radius: 24, y: 8)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 38, style: .continuous)
                .strokeBorder(approval.item.irreversible ? Color.red : Color.clear, lineWidth: 3)
        )
        .padding(.horizontal, 8)
        // The slide moves the card by its own height; this carries it past the home indicator and its shadow too.
        .padding(.top, 72)
        .offset(y: max(dragOffset, 0))
        .gesture(
            DragGesture()
                .onChanged { dragOffset = $0.translation.height }
                .onEnded { value in
                    if value.translation.height > Self.dismissDistance || value.predictedEndTranslation.height > Self.dismissDistance * 2 {
                        onDeny()
                    } else {
                        withAnimation(.spring(response: 0.3, dampingFraction: 0.8)) { dragOffset = 0 }
                    }
                }
        )
        .accessibilityElement(children: .contain)
        .accessibilityAction(.escape, onDeny)
    }

    private var header: some View {
        VStack(spacing: 8) {
            if approval.item.irreversible {
                Label("Geri dönüşsüz", systemImage: "exclamationmark.triangle.fill")
                    .font(.caption.weight(.semibold))
                    .foregroundColor(.white)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 4)
                    .background(Capsule().fill(Color.red))
            } else {
                Text("Vega izin istiyor")
                    .font(.subheadline.weight(.semibold))
                    .foregroundColor(.secondary)
            }
            Text(approval.item.title)
                .font(.title3.weight(.semibold))
                .foregroundColor(approval.item.irreversible ? .red : .primary)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var details: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let host = approval.hostLabel {
                Label(host, systemImage: "server.rack")
                    .font(.subheadline)
                    .foregroundColor(.secondary)
            }
            if !approval.item.detail.isEmpty {
                Text(approval.item.detail)
                    .font(.system(.footnote, design: .monospaced))
                    .lineLimit(6)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(12)
                    .background(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .fill(Color(.tertiarySystemGroupedBackground))
                    )
                    .overlay(alignment: .leading) {
                        if approval.item.irreversible {
                            Capsule().fill(Color.red).frame(width: 3).padding(.vertical, 8)
                        }
                    }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var actions: some View {
        VStack(spacing: 10) {
            approveButton(always: false)
                .buttonStyle(.borderedProminent)
                .tint(tint)
            HStack(spacing: 10) {
                Button(action: onDeny) { buttonLabel(Text("Reddet")) }
                    .buttonStyle(.bordered)
                    .tint(.secondary)
                    .foregroundColor(.primary)
                if approval.canAlwaysApprove {
                    approveButton(always: true)
                        .buttonStyle(.bordered)
                        .tint(tint)
                }
            }
            if let note {
                Text(note)
                    .font(.footnote)
                    .foregroundColor(approval.phase == .passcodeRequired ? .red : .secondary)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 4)
            }
        }
        .controlSize(.large)
        .buttonBorderShape(.roundedRectangle(radius: 14))
        .opacity(isApproved ? 0 : 1)
        .allowsHitTesting(!isApproved)
        .accessibilityHidden(isApproved)
        .overlay {
            if isApproved {
                Label("Onaylandı", systemImage: "checkmark.circle.fill")
                    .font(.title3.weight(.semibold))
                    .foregroundColor(.green)
                    .transition(reduceMotion ? .opacity : .scale(scale: 0.8).combined(with: .opacity))
            }
        }
        .animation(reduceMotion ? .easeOut(duration: 0.2) : .spring(response: 0.35, dampingFraction: 0.8), value: approval.phase)
    }

    private func approveButton(always: Bool) -> some View {
        Button { onApprove(always) } label: {
            if always {
                buttonLabel(Text("Her zaman onayla"))
            } else {
                buttonLabel(Label("Onayla", systemImage: "faceid"))
            }
        }
        .disabled(approval.phase == .authenticating || approval.phase == .passcodeRequired)
    }

    private func buttonLabel(_ label: some View) -> some View {
        label
            .font(.body.weight(.semibold))
            .lineLimit(1)
            .minimumScaleFactor(0.7)
            .frame(maxWidth: .infinity)
    }

    private var isApproved: Bool { approval.phase == .approved }

    private var note: String? {
        if approval.phase == .passcodeRequired {
            return String(localized: "Bu işlem için Face ID ya da parola gerekli")
        }
        guard approval.canAlwaysApprove, let type = approval.item.approvalType else { return nil }
        return String(localized: "Her zaman onayla şunu kapsar: \(type.label). Ayarlar › Vega’dan geri alabilirsin.")
    }
}
