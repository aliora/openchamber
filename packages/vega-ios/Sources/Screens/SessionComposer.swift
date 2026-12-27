import SwiftUI

/// Where a session is written to: what waits, the choices, the files and the words.
/// A view of its own, so typing does not draw the messages again.
struct SessionComposer: View {
    @Bindable var chat: SessionChat
    let conversation: Conversation
    @State private var choosing: ChoiceKind?

    private var isOnline: Bool { conversation.isOnline }
    private var hasContent: Bool { !chat.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || chat.files?.isEmpty == false }
    private var takesFiles: Bool { conversation.canSendFiles && chat.files != nil }
    /// A long title would not fit in the field.
    private var placeholder: String {
        chat.isGone ? "Bu oturum artık yok" : chat.panel.title.count <= 18 ? "\(chat.panel.title) oturumuna yaz" : "Bu oturuma yaz"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let waiting = chat.setup?.queue.items, !waiting.isEmpty { QueueList(messages: waiting, chat: chat, isOnline: isOnline) }
            VStack(alignment: .leading, spacing: 2) {
                if let setup = chat.setup {
                    ChoiceBar(setup: setup, offers: conversation.offers, isBusy: chat.isChoosing) { choosing = $0 }.disabled(!isOnline)
                }
                if let files = chat.files, !files.isEmpty { AttachmentStrip(outbox: files).disabled(chat.isLoadingFiles) }
                field
            }
            .padding(8)
            .glassEffect(.regular, in: .rect(cornerRadius: 32))
        }
        .disabled(chat.isGone)
        .choosesForSession($choosing, chat: chat, conversation: conversation)
        // The app may be closed without a word, so what is written is also kept while typing.
        .task(id: chat.draft) {
            try? await Task.sleep(for: .seconds(1))
            if !Task.isCancelled { keep() }
        }
        .onDisappear(perform: keep)
    }

    private func keep() { DraftStore.save(conversation.sessionOutbox.drafts) }

    private var field: some View {
        HStack(alignment: .bottom, spacing: takesFiles ? 4 : 8) {
            if takesFiles, let files = chat.files {
                AttachMenu(conversation: conversation, outbox: files, onText: { chat.draft += $0 }) {
                    Image(systemName: "plus").font(.title3.weight(.medium)).foregroundStyle(Color.primary).frame(width: 44, height: 44).contentShape(.circle)
                }
            }
            TextField(placeholder, text: $chat.draft, axis: .vertical)
                .lineLimit(1...6)
                .accessibilityIdentifier("session-composer")
                .padding(.leading, takesFiles ? 0 : 12)
                .padding(.vertical, 11)
            if chat.isRunning, !hasContent {
                RoundButton(title: "Oturumu durdur", symbol: "stop.fill", fill: .red, ink: .white, action: chat.stop)
                    .disabled(!isOnline || chat.isStopping)
                    .opacity(!isOnline || chat.isStopping ? 0.4 : 1)
            } else {
                SendButton(isSending: chat.isLoadingFiles) { chat.write() }.disabled(!hasContent).opacity(hasContent ? 1 : 0.4)
            }
        }
        .disabled(chat.isLoadingFiles)
    }
}

/// The messages the machine sends one by one when the session is done with the one before.
private struct QueueList: View {
    let messages: [QueuedMessage]
    let chat: SessionChat
    let isOnline: Bool
    @State private var height: CGFloat = 0
    @ScaledMetric(relativeTo: .footnote) private var room = 150

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Text("Sırada \(messages.count) mesaj").font(.caption.weight(.semibold)).foregroundStyle(.secondary).padding(.top, 10).accessibilityAddTraits(.isHeader)
                ForEach(messages) { row($0) }
            }
            .padding(.horizontal, 14)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        .frame(height: min(height, min(room, 240)))
        .scrollBounceBehavior(.basedOnSize)
        .glassEffect(.regular, in: .rect(cornerRadius: 24))
        .animation(.easeInOut(duration: 0.2), value: messages.map(\.id))
    }

    private func row(_ message: QueuedMessage) -> some View {
        let files = message.files ?? []
        let words = message.text.isEmpty ? files.joined(separator: ", ") : message.text
        return HStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 1) {
                Text(words).font(.subheadline).lineLimit(2)
                if message.isSending == true { Text("Gönderiliyor").font(.caption).foregroundStyle(.secondary) }
                else if !files.isEmpty { Label("\(files.count) dosya", systemImage: "paperclip").font(.caption).foregroundStyle(.secondary) }
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel("Sırada: \(words)")
            Spacer(minLength: 8)
            if message.isSending != true {
                button("Hemen gönder", "arrow.up.circle") { chat.sendNow(message) }
                button("Sıradan sil", "trash") { chat.delete(message) }
            }
        }
        .frame(minHeight: 48)
        .disabled(chat.isBusy(message) || !isOnline)
        .opacity(chat.isBusy(message) ? 0.5 : 1)
    }

    private func button(_ title: String, _ symbol: String, action: @escaping () -> Void) -> some View {
        Button(title, systemImage: symbol, action: action)
            .labelStyle(.iconOnly)
            .buttonStyle(.plain)
            .foregroundStyle(.secondary)
            .frame(width: 44, height: 44)
            .contentShape(.rect)
    }
}

extension View {
    func choosesForSession(_ kind: Binding<ChoiceKind?>, chat: SessionChat, conversation: Conversation) -> some View {
        sheet(item: kind) { kind in
            if let setup = chat.setup {
                ChoiceSheet(kind: kind, setup: setup, offers: conversation.offers) { choice in Task { await chat.choose(choice) } }
            }
        }
    }
}
