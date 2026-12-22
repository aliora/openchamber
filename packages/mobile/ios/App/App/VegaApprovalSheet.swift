import SwiftUI

/// Apple Pay–style card for a permission: Face ID starts by itself, a glance approves, swiping the card
/// down denies. There are no approve/deny buttons; VoiceOver gets both as named actions.
struct VegaApprovalSheet: View {
    let approval: VegaApproval
    let onAuthenticate: () -> Void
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
            // The system's Face ID window shows in the middle of the screen; nothing of the card sits there.
            Spacer(minLength: 24)
            glyph

            Text(footnote)
                .font(.footnote)
                .foregroundColor(.secondary)
                .multilineTextAlignment(.center)
                .padding(.top, 20)
                .padding(.bottom, 8)
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 24)
        .frame(maxWidth: 520, maxHeight: .infinity)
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
        .accessibilityAction(named: Text("Onayla")) { onAuthenticate() }
        .accessibilityAction(named: Text("Reddet")) { onDeny() }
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

    private var glyph: some View {
        VStack(spacing: 12) {
            ZStack {
                if approval.phase == .approved {
                    Image(systemName: "checkmark.circle.fill")
                        .font(.system(size: 64))
                        .foregroundColor(.green)
                        .transition(reduceMotion ? .opacity : .scale(scale: 0.4).combined(with: .opacity))
                } else {
                    Image(systemName: "faceid")
                        .font(.system(size: 56, weight: .light))
                        .foregroundColor(tint)
                        .opacity(approval.phase == .authenticating ? 1 : 0.75)
                        .transition(.opacity)
                }
            }
            .frame(width: 80, height: 80)
            .contentShape(Rectangle())
            .onTapGesture {
                if approval.phase == .retry || approval.phase == .tapToApprove { onAuthenticate() }
            }
            .animation(reduceMotion ? .easeOut(duration: 0.2) : .spring(response: 0.35, dampingFraction: 0.6), value: approval.phase)
            .accessibilityHidden(true)

            Text(prompt)
                .font(.headline)
                .foregroundColor(approval.phase == .approved ? .green : .primary)
        }
    }

    private var prompt: String {
        switch approval.phase {
        case .authenticating: return String(localized: "Onaylamak için telefona bak")
        case .retry: return String(localized: "Tekrar denemek için Face ID'ye dokun")
        case .tapToApprove: return String(localized: "Onaylamak için dokun")
        case .passcodeRequired: return String(localized: "Bu işlem için Face ID ya da parola gerekli")
        case .approved: return String(localized: "Onaylandı")
        }
    }

    private var footnote: String {
        if approval.item.irreversible {
            return String(localized: "Her geri dönüşsüz işlem ayrı onay ister. Reddetmek için aşağı kaydır.")
        }
        if approval.opensGrant {
            return String(localized: "Bu onay, konuşma boyunca geri dönüşsüz olmayan izinleri de açar. Reddetmek için aşağı kaydır.")
        }
        return String(localized: "Reddetmek için aşağı kaydır.")
    }
}
