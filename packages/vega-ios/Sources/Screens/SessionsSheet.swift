import SwiftUI

/// What goes on right now: Vega's own work, then the sessions of every machine.
struct SessionsSheet: View {
    let conversation: Conversation
    @State private var elsewhere: String?
    @State private var detent: PresentationDetent
    @Environment(\.dismiss) private var dismiss

    init(conversation: Conversation) {
        self.conversation = conversation
        _detent = State(initialValue: conversation.panel == nil ? .medium : .large)
    }

    private var path: Binding<[SessionPanel]> {
        Binding { conversation.panel.map { [$0] } ?? [] } set: { if $0.isEmpty { conversation.closeSession() } }
    }

    private var work: [WorkCard] { (conversation.chat.cards ?? []).filter { $0.status.isActive || $0.status == .queued } }

    var body: some View {
        NavigationStack(path: path) {
            List {
                if !work.isEmpty {
                    Section("Vega") {
                        ForEach(work) { SessionLine(title: $0.title, status: $0.status, step: $0.currentStep?.text) }
                    }
                }
                ForEach(conversation.hosts) { host in
                    Section(host.label) { rows(host) }
                }
            }
            .navigationTitle("Oturumlar")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { close }
            .navigationDestination(for: SessionPanel.self) { panel in
                SessionPanelView(panel: panel, isOnline: conversation.isOnline, onAnswer: conversation.answerInPanel,
                                 onChat: conversation.canChatWithSessions ? { openChat(panel.place) } : nil) { elsewhere = panel.place.sessionId }
                    .toolbar {
                        if conversation.notices != nil { ToolbarItem { mute(panel.place) } }
                        ToolbarItem { close }
                    }
            }
        }
        .presentationDetents([.medium, .large], selection: $detent)
        .onChange(of: conversation.panel?.place) { _, place in withAnimation { detent = place == nil ? .medium : .large } }
        .sensoryFeedback(.success, trigger: conversation.answeredInPanel)
        .onChange(of: conversation.answeredInPanel) { AccessibilityNotification.Announcement("Cevabın iletildi").post() }
        .onDisappear(perform: conversation.closeSession)
        .opensInOpenChamber($elsewhere)
    }

    private func openChat(_ place: SessionPlace) {
        if conversation.openSessionChat(place, fromList: true) { dismiss() }
    }

    private var close: some View { Button("Kapat", systemImage: "xmark", role: .close) { dismiss() } }

    private func mute(_ place: SessionPlace) -> some View {
        let isMuted = conversation.isMuted(place)
        return Button(isMuted ? "Bildirimleri aç" : "Bildirimleri sustur", systemImage: isMuted ? "bell.slash" : "bell") {
            conversation.mute(place, !isMuted)
        }
    }

    @ViewBuilder private func rows(_ host: SessionHost) -> some View {
        if !host.online {
            Label("Bu makineye ulaşılamıyor", systemImage: "wifi.slash").foregroundStyle(.secondary)
        } else if host.sessions.isEmpty {
            Text("Şu an iş yok").foregroundStyle(.secondary)
        } else {
            ForEach(host.tree) { place in
                Button { open(SessionPlace(hostId: host.id, sessionId: place.row.id), place.row.status) } label: {
                    SessionLine(title: place.row.title, status: place.row.status, step: place.row.step)
                }
                .tint(.primary)
                .padding(.leading, CGFloat(place.depth) * 23)
                .accessibilityHint("Oturumu açar")
            }
        }
    }

    /// What waits is answered right here; anything else opens to be read.
    private func open(_ place: SessionPlace, _ status: WorkStatus) {
        if status != .waiting, conversation.canChatWithSessions { return openChat(place) }
        if !conversation.openSession(place) { elsewhere = place.sessionId }
    }
}

private struct SessionLine: View {
    let title: String
    let status: WorkStatus
    let step: String?

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            StatusMark(status: status)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.subheadline.weight(.medium)).lineLimit(2).foregroundStyle(status == .done ? .secondary : .primary)
                Text([status.label, step].compactMap { $0 }.joined(separator: " · "))
                    .font(.footnote)
                    .foregroundStyle(status == .waiting ? AnyShapeStyle(.orange) : status == .error ? AnyShapeStyle(.red) : AnyShapeStyle(.secondary))
                    .lineLimit(2)
                    .contentTransition(.opacity)
            }
        }
        .animation(.easeInOut(duration: 0.25), value: step)
        .accessibilityElement(children: .combine)
    }
}
