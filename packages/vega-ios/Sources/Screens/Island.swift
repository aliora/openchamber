import SwiftUI

/// Floats over the end of the chat outside a call: the text field, and what Vega does above it.
struct Island: View {
    let conversation: Conversation
    @Binding var text: String
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var isNapping: Bool { conversation.nap != nil }

    var body: some View {
        VStack(spacing: 0) {
            if !isNapping, let work = conversation.chat.currentWork {
                WorkStrip(work: work).transition(.blurReplace)
            }
            if !conversation.outbox.isEmpty {
                AttachmentStrip(outbox: conversation.outbox).padding(.top, 2).transition(.blurReplace)
            }
            if isNapping {
                NapRow(conversation: conversation).transition(.blurReplace)
            }
            Composer(conversation: conversation, text: $text)
        }
        .padding(8)
        .clipShape(.rect(cornerRadius: 32))
        .glassEffect(.regular, in: .rect(cornerRadius: 32))
        .animation(reduceMotion ? .easeInOut(duration: 0.2) : .spring(duration: 0.5, bounce: 0.18), value: conversation.chat.currentWork?.id)
        .animation(reduceMotion ? .easeInOut(duration: 0.2) : .spring(duration: 0.4), value: conversation.outbox.isEmpty)
        .animation(reduceMotion ? .easeInOut(duration: 0.2) : .spring(duration: 0.5, bounce: 0.18), value: isNapping)
    }
}

/// Vega naps: what goes on meanwhile, and the one thing to do about it.
private struct NapRow: View {
    let conversation: Conversation

    private var title: String { [CallPhase.napping.label, conversation.workCount.napLabel].compactMap { $0 }.joined(separator: " · ") }

    var body: some View {
        HStack(spacing: 8) {
            AvatarView(state: .napping, level: 0).frame(width: 48, height: 48)
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.subheadline.weight(.semibold)).contentTransition(.opacity)
                Text(detail.text).font(.caption).foregroundStyle(detail.isProblem ? .orange : .secondary)
            }
            .lineLimit(1)
            .minimumScaleFactor(0.75)
            .frame(maxWidth: .infinity, alignment: .leading)
            Button("Uyandır") { conversation.setNap(false) }
                .font(.subheadline.weight(.semibold))
                .buttonStyle(.plain)
                .padding(.horizontal, 14)
                .frame(minHeight: 44)
                .background(Color.primary.opacity(0.1), in: .capsule)
        }
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    }

    private var detail: (text: String, isProblem: Bool) {
        if !conversation.isOnline { return ("Bilgisayara bağlanıyor", true) }
        if let end = conversation.nap?.end { return ("\(end.formatted(date: .omitted, time: .shortened)) uyanır", false) }
        return ("Yazdıklarını uyanınca okur", false)
    }
}

private struct WorkStrip: View {
    let work: WorkCard

    private var isWaiting: Bool { work.status == .waiting }

    var body: some View {
        HStack(spacing: 8) {
            Text(work.currentStep?.text ?? (isWaiting ? work.title : "Düşünüyor"))
                .lineLimit(1)
                .contentTransition(.opacity)
                .animation(.easeInOut(duration: 0.3), value: work.currentStep?.text)
            Spacer(minLength: 0)
            ElapsedTime(since: work.started)
        }
        .font(.footnote)
        .foregroundStyle(isWaiting ? AnyShapeStyle(.orange) : AnyShapeStyle(.secondary))
        .padding(.horizontal, 12)
        .padding(.top, 5)
        .padding(.bottom, 8)
        .accessibilityElement(children: .combine)
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    }
}
