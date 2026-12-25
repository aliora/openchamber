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

/// Shows who and what is touched, then asks: yes, yes for today, no. A yes counts only after Face ID.
struct PermissionCard: View {
    let item: PendingItem
    let approval: Approval
    @Environment(\.dynamicTypeSize) private var typeSize

    /// Work that cannot be taken back stands out from work that can, or that the owner may stop being asked about.
    private var isGrave: Bool { item.isIrreversible && item.today == nil && item.undoable != true }
    private var fields: [PendingItem.Field] { item.fields?.items ?? [] }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 4) {
                Label(isGrave ? "Geri alınamaz" : "Vega izin istiyor",
                      systemImage: isGrave ? "exclamationmark.triangle.fill" : "hand.raised.fill")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(isGrave ? .red : .orange)
                Text(item.title).font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
            }
            if !fields.isEmpty {
                facts
            } else if let detail = item.detail, !detail.isEmpty {
                Text(detail)
                    .font(.system(.footnote, design: .monospaced))
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(12)
                    .background(Color.primary.opacity(0.06), in: .rect(cornerRadius: 16))
            }
            buttons
            if let note {
                Text(note).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(18)
        .glassEffect(.regular.tint((isGrave ? Color.red : .orange).opacity(0.08)), in: .rect(cornerRadius: 32))
    }

    private var facts: some View {
        Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 12, verticalSpacing: 8) {
            ForEach(Array(fields.enumerated()), id: \.offset) { _, field in
                if typeSize.isAccessibilitySize {
                    VStack(alignment: .leading, spacing: 2) { label(field); value(field) }
                } else {
                    GridRow { label(field); value(field) }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(Color.primary.opacity(0.06), in: .rect(cornerRadius: 20))
    }

    private func label(_ field: PendingItem.Field) -> some View {
        Text(field.label).font(.footnote).foregroundStyle(.secondary)
    }

    private func value(_ field: PendingItem.Field) -> some View {
        Text(field.value).font(.subheadline).frame(maxWidth: .infinity, alignment: .leading).fixedSize(horizontal: false, vertical: true)
    }

    private var buttons: some View {
        VStack(spacing: 8) {
            Button { approve(.once) } label: { Label("Onayla", systemImage: "faceid") }
                .buttonStyle(WideButton(fill: .accentColor, ink: .white))
                .disabled(approval.phase == .passcodeRequired)
            if let scope = approval.widerScope {
                Button(scope == .today ? "Onayla, bugün tekrar sorma" : "Bu tür işleri hep onayla") { approve(scope) }
                    .buttonStyle(WideButton(fill: .accentColor.opacity(0.16), ink: .primary))
                    .disabled(approval.phase == .passcodeRequired)
            }
            Button("Reddet", action: approval.deny)
                .buttonStyle(WideButton(fill: .primary.opacity(0.1), ink: .red))
        }
        .disabled(approval.phase == .authenticating)
    }

    private var note: String? {
        switch approval.phase {
        case .passcodeRequired: "Bu iş Face ID ya da parola ister. Telefonda ikisi de kapalı olduğu için yalnız reddedebilirsin."
        case .refused: "Onaylanmadı, hiçbir şey yapılmadı. Tekrar deneyebilirsin."
        case .idle, .authenticating: scopeNote
        }
    }

    private var scopeNote: String? {
        switch approval.widerScope {
        case .today:
            item.today.map {
                $0.recipients.isEmpty ? "Bugün tekrar sorma: gece yarısına kadar, yalnız aynı iş ve aynı hesap için."
                    : "Bugün tekrar sorma: gece yarısına kadar, aynı hesaptan yalnız \($0.recipients.formatted(.list(type: .and))) için."
            }
        case .always: item.approvalType.map { "Hep onayla şunu kapsar: \($0.label)." }
        case .once, nil: nil
        }
    }

    private func approve(_ scope: ApprovalScope) {
        Task { await approval.approve(scope) }
    }
}

/// As wide as the card, and as tall as its words need in large text.
private struct WideButton: ButtonStyle {
    let fill: Color
    let ink: Color
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.semibold))
            .multilineTextAlignment(.center)
            .foregroundStyle(ink)
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .frame(maxWidth: .infinity, minHeight: 48)
            .background(fill, in: .rect(cornerRadius: 24))
            .contentShape(.rect(cornerRadius: 24))
            .opacity(!isEnabled ? 0.4 : configuration.isPressed ? 0.7 : 1)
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
