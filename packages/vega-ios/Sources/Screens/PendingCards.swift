import SwiftUI

/// Something a job asks. Vega also takes the answer by voice.
struct QuestionCard: View {
    let item: PendingItem
    /// False when the answer did not go out.
    let onAnswer: (String) -> Bool
    @State private var answer = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label(item.title, systemImage: "questionmark.bubble").font(.headline)
            if let detail = item.detail, !detail.isEmpty {
                Text(detail).font(.callout).foregroundStyle(.secondary)
            }
            HStack(alignment: .bottom, spacing: 8) {
                TextField("Yanıtını yaz", text: $answer, axis: .vertical)
                    .lineLimit(1...4)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 11)
                    .background(Color(.tertiarySystemBackground), in: .rect(cornerRadius: 22))
                    .accessibilityIdentifier("answer")
                RoundButton(title: "Yanıtla", symbol: "arrow.up", fill: .accentColor, ink: .white) {
                    if onAnswer(answer) { answer = "" }
                }
                .disabled(answer.isEmpty)
                .opacity(answer.isEmpty ? 0.4 : 1)
            }
        }
        .card(tint: .orange)
    }
}

struct PermissionCard: View {
    let item: PendingItem
    let approval: Approval

    private var tint: Color { item.isIrreversible ? .red : .accentColor }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label(item.isIrreversible ? "Geri alınamaz" : "Vega izin istiyor",
                  systemImage: item.isIrreversible ? "exclamationmark.triangle.fill" : "hand.raised.fill")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(item.isIrreversible ? .red : .orange)
            Text(item.title).font(.headline)
            if let detail = item.detail, !detail.isEmpty {
                Text(detail)
                    .font(.system(.footnote, design: .monospaced))
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(12)
                    .background(Color(.tertiarySystemBackground), in: .rect(cornerRadius: 12))
            }
            buttons
            if let note {
                Text(note).font(.footnote).foregroundStyle(.secondary)
            }
        }
        .card(tint: tint)
    }

    private var buttons: some View {
        VStack(spacing: 8) {
            HStack(spacing: 8) {
                Button(action: approval.deny) { Text("Reddet").frame(maxWidth: .infinity) }
                    .buttonStyle(.bordered)
                    .tint(.primary)
                Button { approve(always: false) } label: {
                    Label("Onayla", systemImage: "faceid").frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .tint(tint)
                .disabled(approval.phase == .passcodeRequired)
            }
            if approval.offersAlways {
                Button("Bu tür işleri hep onayla") { approve(always: true) }.font(.subheadline).padding(.vertical, 6)
            }
        }
        .controlSize(.large)
        .disabled(approval.phase == .authenticating)
    }

    private var note: String? {
        switch approval.phase {
        case .passcodeRequired: "Bu iş Face ID ya da parola ister. Telefonda ikisi de kapalı olduğu için yalnız reddedebilirsin."
        case .refused: "Onaylanmadı. Tekrar deneyebilirsin."
        case .idle, .authenticating: approval.offersAlways ? item.approvalType.map { "Hep onayla şunu kapsar: \($0.label)." } : nil
        }
    }

    private func approve(always: Bool) {
        Task { await approval.approve(always: always) }
    }
}

private extension View {
    func card(tint: Color) -> some View {
        frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
            .background(tint.opacity(0.08), in: .rect(cornerRadius: 20))
            .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 20))
    }
}
