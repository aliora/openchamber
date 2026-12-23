import SwiftUI

struct Composer: View {
    let conversation: Conversation
    @State private var text = ""
    @FocusState private var isFocused: Bool

    var body: some View {
        HStack(alignment: .bottom, spacing: 8) {
            TextField("Vega'ya yaz", text: $text, axis: .vertical)
                .lineLimit(1...6)
                .focused($isFocused)
                .padding(.horizontal, 16)
                .padding(.vertical, 11)
                .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 22))
                .accessibilityIdentifier("composer")
            if text.isEmpty {
                RoundButton(title: "Vega ile konuş", symbol: "waveform", fill: .accentColor, ink: .white) {
                    isFocused = false
                    Task { await conversation.startCall() }
                }
            } else {
                RoundButton(title: "Gönder", symbol: "arrow.up", fill: .accentColor, ink: .white) {
                    if conversation.write(text) { text = "" }
                }
            }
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
                .foregroundStyle(ink)
                .frame(width: 44, height: 44)
                .background(fill, in: .circle)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
    }
}
