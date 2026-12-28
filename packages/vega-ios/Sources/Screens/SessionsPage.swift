import SwiftUI

/// The page of the second tab: every session, with the machines and the search in its heading.
struct SessionsPage: View {
    let conversation: Conversation
    let onMenu: () -> Void
    @State private var search = ""
    @State private var isSearching = false
    @FocusState private var isTyping: Bool
    @AppStorage("sessionsOfMachine") private var chosen = ""

    /// Work Vega does itself, which is no session.
    private var work: [WorkCard] {
        (conversation.chat.cards ?? []).filter { $0.place == nil && ($0.status.isActive || $0.status == .queued) }
    }

    /// A machine that is no longer there leaves the choice at all of them.
    private var machine: SessionHost? { conversation.machines.first { $0.id == chosen } }

    var body: some View {
        SessionListView(conversation: conversation, machine: machine?.id, search: search) {
            if search.isEmpty, !work.isEmpty {
                ListHeading(title: "Vega", symbol: "waveform")
                ForEach(work) { card in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        StatusMark(status: card.status)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(card.title).font(.body.weight(.semibold))
                            Text([card.status.label, card.currentStep?.text].compactMap { $0 }.joined(separator: " · ")).font(.subheadline).foregroundStyle(Color.quiet)
                        }
                        .lineLimit(2)
                    }
                    .plainRow(vertical: 8)
                    .accessibilityElement(children: .combine)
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
            HStack(spacing: 0) {
                MenuButton(action: onMenu)
                Text("Oturumlar").font(.title.bold()).lineLimit(1).minimumScaleFactor(0.6).frame(maxWidth: .infinity, alignment: .leading).accessibilityAddTraits(.isHeader)
                Button(isSearching ? "Aramayı kapat" : "Ara", systemImage: isSearching ? "xmark" : "magnifyingglass") {
                    isSearching.toggle()
                    (search, isTyping) = ("", isSearching)
                }
                .headerButton()
                .accessibilityIdentifier("open-search")
                if conversation.canStartSessions { newSession }
            }
            CallMark(conversation: conversation)
            if isSearching { field }
            if conversation.machines.count > 1 { machines }
        }
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
    }

    private var field: some View {
        HStack(spacing: 6) {
            Image(systemName: "magnifyingglass").foregroundStyle(Color.quiet).accessibilityHidden(true)
            TextField("Oturum, proje ya da model ara", text: $search).focused($isTyping).submitLabel(.search).autocorrectionDisabled().accessibilityIdentifier("session-search")
            if !search.isEmpty {
                Button("Aramayı temizle", systemImage: "xmark.circle.fill") { search = "" }.labelStyle(.iconOnly).foregroundStyle(Color.quiet)
            }
        }
        .padding(.horizontal, 12)
        .frame(minHeight: 40)
        .background(Color(.tertiarySystemFill), in: .capsule)
        .padding(.horizontal, 8)
        .onAppear { isTyping = true }
    }

    /// On the chosen machine at once; from all of them the machine is asked first.
    @ViewBuilder private var newSession: some View {
        let hosts = conversation.machines
        let isReachable = conversation.isOnline
        Group {
            if let host = machine ?? (hosts.count == 1 ? hosts[0] : nil), host.online {
                Button("\(host.label) makinesinde yeni oturum", systemImage: "plus") { conversation.startSession(on: host.id) }
            } else {
                Menu("Yeni oturum", systemImage: "plus") {
                    Section("Hangi makinede?") {
                        ForEach(hosts) { host in
                            Button { conversation.startSession(on: host.id) } label: {
                                Label { Text(host.label) } icon: { host.machine.menuImage }
                                if !host.online { Text("Kapalı") }
                            }
                            .disabled(!host.online)
                        }
                    }
                }
            }
        }
        .headerButton()
        .disabled(!isReachable || !hosts.contains(where: \.online))
        .accessibilityIdentifier("new-session")
    }

    private var machines: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                chip(nil)
                ForEach(conversation.machines) { chip($0) }
            }
            .padding(.horizontal, 8)
        }
        .scrollIndicators(.hidden)
        .scrollClipDisabled()
        .sensoryFeedback(.selection, trigger: chosen)
    }

    private func chip(_ host: SessionHost?) -> some View {
        let isChosen = machine?.id == host?.id
        let isAway = host?.online == false
        return Button { chosen = host?.id ?? "" } label: {
            HStack(spacing: 6) {
                if let host { MachineMark(host.machine, size: 17, relativeTo: .subheadline) } else { Image(systemName: "square.stack.3d.up") }
                Text(host?.label ?? "Hepsi")
                if isAway { Text("kapalı").fontWeight(.regular) }
            }
            .font(.subheadline.weight(.semibold))
            .lineLimit(1)
            .foregroundStyle(isChosen ? Color.white : isAway ? .quiet : .primary)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(isChosen ? Color(light: 0x0068DA, dark: 0x0A6FE0) : Color(light: 0xEEEEF0, dark: 0x1C1C1E), in: .capsule)
            .frame(minHeight: 44)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel([host?.label ?? "Bütün makineler", isAway ? "kapalı" : nil].compactMap { $0 }.joined(separator: ", "))
        .accessibilityAddTraits(isChosen ? .isSelected : [])
        .accessibilityIdentifier("machine-\(host?.id ?? "all")")
    }
}

extension View {
    fileprivate func headerButton() -> some View {
        labelStyle(.iconOnly).font(.title3.weight(.medium)).frame(width: 44, height: 44).contentShape(.rect)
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
