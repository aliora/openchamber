import SwiftUI

/// The page of the second tab: every session, with the search in its heading.
struct SessionsPage: View {
    let conversation: Conversation
    let onMenu: () -> Void
    @State private var search = ""

    /// Work Vega does itself, which is no session.
    private var work: [WorkCard] {
        (conversation.chat.cards ?? []).filter { $0.place == nil && ($0.status.isActive || $0.status == .queued) }
    }

    var body: some View {
        SessionListView(conversation: conversation, search: search) {
            if search.isEmpty, !work.isEmpty {
                Section {
                    ForEach(work) { card in
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            StatusMark(status: card.status)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(card.title).font(.subheadline.weight(.medium))
                                Text([card.status.label, card.currentStep?.text].compactMap { $0 }.joined(separator: " · ")).font(.footnote).foregroundStyle(.secondary)
                            }
                            .lineLimit(1)
                        }
                        .accessibilityElement(children: .combine)
                    }
                } header: {
                    Text("Vega").font(.headline).foregroundStyle(Color.primary)
                }
            }
        }
        .scrollDismissesKeyboard(.immediately)
        .safeAreaBar(edge: .top, spacing: 0) { header }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if let notice = conversation.notice {
                Label(notice, systemImage: "info.circle").font(.footnote).padding(.horizontal, 16).padding(.vertical, 10)
                    .glassEffect(.regular, in: .capsule).padding(8).transition(.opacity)
            }
        }
        .animation(.easeInOut(duration: 0.2), value: conversation.notice)
    }

    private var header: some View {
        VStack(spacing: 4) {
            HStack(spacing: 4) {
                MenuButton(action: onMenu)
                Text("Oturumlar").font(.headline).frame(maxWidth: .infinity).accessibilityAddTraits(.isHeader)
                Color.clear.frame(width: 44, height: 44)
            }
            CallMark(conversation: conversation)
            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary).accessibilityHidden(true)
                TextField("Oturum ya da proje ara", text: $search).submitLabel(.search).autocorrectionDisabled().accessibilityIdentifier("session-search")
                if !search.isEmpty {
                    Button("Aramayı temizle", systemImage: "xmark.circle.fill") { search = "" }.labelStyle(.iconOnly).foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal, 12)
            .frame(minHeight: 40)
            .background(Color(.tertiarySystemFill), in: .capsule)
            .padding(.horizontal, 8)
        }
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
    }
}

struct MenuButton: View {
    let action: () -> Void

    var body: some View {
        Button("Menü", systemImage: "line.3.horizontal", action: action)
            .labelStyle(.iconOnly)
            .font(.body.weight(.medium))
            .frame(width: 44, height: 44)
            .contentShape(.rect)
    }
}

/// The call goes on where Vega's own screen is not in sight; a tap leads back to it.
struct CallMark: View {
    let conversation: Conversation

    private var text: String {
        if conversation.nap != nil { return "Vega uyuyor" }
        return conversation.isMuted ? "Görüşme sürüyor, mikrofon kapalı" : "Vega dinliyor"
    }

    var body: some View {
        if conversation.isInCall {
            Button { conversation.goTo(.vega) } label: {
                Label(text, systemImage: conversation.nap != nil ? "moon.zzz.fill" : conversation.isMuted ? "mic.slash.fill" : "waveform")
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(CallPhase.listening.tint)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 32)
                    .glassEffect(.regular.interactive(), in: .capsule)
                    .frame(minHeight: 44)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .dynamicTypeSize(...DynamicTypeSize.xxLarge)
            .accessibilityHint("Vega'ya döner")
        }
    }
}
