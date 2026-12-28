import SwiftUI

struct Composer: View {
    let conversation: Conversation
    let shapes: Namespace.ID
    @State private var text = ""
    @State private var isSending = false
    @FocusState private var isFocused: Bool

    var body: some View {
        HStack(alignment: .bottom, spacing: conversation.canSendFiles ? 4 : 8) {
            if conversation.canSendFiles {
                AttachMenu(conversation: conversation, outbox: conversation.outbox, onText: { text += $0 }) {
                    Image(systemName: "plus").font(.title3.weight(.medium)).foregroundStyle(Color.primary)
                        .symbolPlace().contentShape(.circle)
                }
                .disabled(isSending)
            }
            TextField("Vega'ya yaz", text: $text, axis: .vertical)
                .lineLimit(1...6)
                .focused($isFocused)
                .padding(.leading, conversation.canSendFiles ? 0 : 12)
                .padding(.vertical, 11)
                .accessibilityIdentifier("composer")
            if text.isEmpty, conversation.outbox.isEmpty {
                RoundButton(title: "Vega ile konuş", symbol: "waveform", fill: .accentColor, ink: .white) {
                    isFocused = false
                    Task { await conversation.startCall() }
                }
                .matchedGeometryEffect(id: "voice", in: shapes)
            } else {
                SendButton(isSending: isSending, action: send)
            }
        }
        .disabled(isSending)
        .onChange(of: conversation.draft, initial: true) { _, draft in
            guard let draft else { return }
            text = [text, draft].filter { !$0.isEmpty }.joined(separator: "\n")
            conversation.draft = nil
        }
    }

    private func send() {
        guard !conversation.outbox.isEmpty else {
            if conversation.write(text) { text = "" }
            return
        }
        isSending = true
        Task {
            if await conversation.writeWithFiles(text) { text = "" }
            isSending = false
        }
    }
}

struct SendButton: View {
    let isSending: Bool
    let action: () -> Void

    var body: some View {
        if isSending {
            ProgressView().tint(.white).frame(width: 44, height: 44).background(Color.accentColor, in: .circle).accessibilityLabel("Gönderiliyor")
        } else {
            RoundButton(title: "Gönder", symbol: "arrow.up", fill: .accentColor, ink: .white, action: action)
        }
    }
}

struct RoundButton: View {
    let title: String
    let symbol: String
    var fill = Color(.secondarySystemFill)
    var ink = Color.primary
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.body.weight(.semibold))
                .contentTransition(.symbolEffect(.replace))
                .foregroundStyle(ink)
                .symbolPlace()
                .background(fill, in: .circle)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
    }
}

extension View {
    /// The place of a button's symbol. It keeps its size in every text size, so the symbol may not outgrow it.
    func symbolPlace(width: CGFloat = 44, height: CGFloat = 44) -> some View {
        dynamicTypeSize(...DynamicTypeSize.xxLarge).frame(width: width, height: height)
    }
}
