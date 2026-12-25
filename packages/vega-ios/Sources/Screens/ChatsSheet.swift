import SwiftUI

/// Every chat, the most recently used first. An archived one waits at the end and can come back.
struct ChatsSheet: View {
    let conversation: Conversation
    @State private var search = ""
    @State private var renamed: ChatRow?
    @State private var newName = ""
    @Environment(\.dismiss) private var dismiss

    private var found: [ChatRow] { (conversation.chats ?? []).matching(search) }

    var body: some View {
        NavigationStack {
            List {
                Section { rows(found.filter { !$0.archived }) }
                let archived = found.filter(\.archived)
                if !archived.isEmpty { Section("Arşiv") { rows(archived) } }
            }
            .overlay { if found.isEmpty { ContentUnavailableView.search(text: search) } }
            .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: "Sohbetlerde ara")
            .navigationTitle("Sohbetler")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Kapat", systemImage: "xmark", role: .close) { dismiss() } }
            .alert("Sohbetin adı", isPresented: Binding { renamed != nil } set: { if !$0 { renamed = nil } }, presenting: renamed) { chat in
                TextField("Ad", text: $newName)
                Button("Vazgeç", role: .cancel) {}
                Button("Kaydet") { conversation.rename(chat.id, to: newName) }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func rows(_ chats: [ChatRow]) -> some View {
        ForEach(chats) { chat in
            Button {
                conversation.open(chat.id)
                dismiss()
            } label: {
                ChatLine(chat: chat, isActive: chat.id == conversation.activeChat?.id)
            }
            .tint(.primary)
            .swipeActions {
                Button(chat.archived ? "Geri al" : "Arşivle", systemImage: chat.archived ? "tray.and.arrow.up" : "archivebox") {
                    conversation.archive(chat.id, !chat.archived)
                }
                .tint(.indigo)
                Button("Yeniden adlandır", systemImage: "pencil") { (newName, renamed) = (chat.name, chat) }.tint(.gray)
            }
        }
    }
}

extension [ChatRow] {
    func matching(_ search: String) -> [ChatRow] {
        let search = search.trimmingCharacters(in: .whitespaces).searchable
        guard !search.isEmpty else { return self }
        return filter { $0.name.searchable.contains(search) || $0.lastLine.searchable.contains(search) }
    }
}

private extension String {
    /// "İzin", "ışık" and "IŞIK" are found by what a keyboard without Turkish letters types.
    var searchable: String {
        lowercased(with: Locale(identifier: "tr")).folding(options: .diacriticInsensitive, locale: nil).replacingOccurrences(of: "ı", with: "i")
    }
}

private struct ChatLine: View {
    let chat: ChatRow
    let isActive: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(chat.name).font(.body.weight(isActive ? .semibold : .medium)).lineLimit(1)
                Spacer(minLength: 0)
                Text(time).font(.footnote).foregroundStyle(.secondary).lineLimit(1).fixedSize()
                if isActive { Image(systemName: "checkmark").font(.footnote.weight(.semibold)).foregroundStyle(Color.accentColor) }
            }
            if let status {
                HStack(spacing: 6) {
                    StatusMark(status: status)
                    Text(status.label).font(.subheadline).foregroundStyle(status == .waiting ? .orange : .secondary)
                }
            }
            if !chat.lastLine.isEmpty {
                Text(chat.lastLine).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(isActive ? .isSelected : [])
    }

    private var status: WorkStatus? {
        switch chat.state {
        case .idle: nil
        case .running: .running
        case .waiting: .waiting
        }
    }

    private var time: String {
        let turkish = Locale(identifier: "tr")
        if Calendar.current.isDateInToday(chat.used) { return chat.used.formatted(.dateTime.hour().minute().locale(turkish)) }
        if Calendar.current.isDateInYesterday(chat.used) { return "Dün" }
        return chat.used.formatted(.dateTime.day().month(.abbreviated).locale(turkish))
    }
}
