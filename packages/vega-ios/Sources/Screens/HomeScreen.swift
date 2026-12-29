import SwiftUI

/// The three main pages, with a session opened over them as a full screen and the menu over everything.
struct HomeScreen: View {
    @Bindable var conversation: Conversation
    let onUnpair: () -> Void
    @State private var isMenuOpen = false
    @State private var phase = CallPhase.connecting
    @State private var sheet: HomeSheet?
    /// A copy, because a stack bound to `sessions` itself misses one that a notice opens while the app comes to the front.
    @State private var path: [SessionChat] = []

    /// A session that only the panel can show comes before what the user opened.
    private var shownSheet: Binding<HomeSheet?> {
        Binding { conversation.panel.map(HomeSheet.panel) ?? started ?? sheet } set: { shown in
            guard shown == nil else { return }
            sheet = nil
            conversation.closeSession()
            conversation.closeNewSession()
        }
    }

    private var started: HomeSheet? { conversation.isStartingSession ? conversation.newSession.map(HomeSheet.newSession) : nil }

    var body: some View {
        NavigationStack(path: $path) {
            TabView(selection: $conversation.page) {
                Tab("Oturumlar", systemImage: "rectangle.stack", value: HomePage.sessions) {
                    SessionsPage(conversation: conversation, onMenu: openMenu).callBar(conversation, status: status)
                }
                .badge(conversation.workCount.waiting)
                Tab("Vega", systemImage: "waveform", value: HomePage.vega) {
                    ChatScreen(conversation: conversation, onMenu: openMenu, onChats: { sheet = .chats }, phase: phase, onUnpair: onUnpair)
                        .callBar(conversation, status: status)
                }
                Tab("Ayarlar", systemImage: "gearshape", value: HomePage.settings) {
                    SettingsPage(conversation: conversation, onMenu: openMenu, onUnpair: onUnpair).callBar(conversation, status: status)
                }
            }
            .toolbarVisibility(.hidden, for: .navigationBar)
            .navigationDestination(for: SessionChat.self) { chat in
                SessionChatScreen(chat: chat, conversation: conversation, onMenu: chat === conversation.sessions.first ? openMenu : nil)
            }
        }
        // In a sub-session the same pull is the way back.
        .sideMenu(isOpen: $isMenuOpen, canBePulled: conversation.sessions.count < 2) {
            SideMenu(conversation: conversation, onChats: { sheet = .chats }) { isMenuOpen = false }
        }
        .task(id: conversation.isInCall) { await followCall() }
        .desk(for: conversation, status: status, onUnpair: onUnpair, isAllowed: conversation.page == .vega && conversation.sessions.isEmpty && !isMenuOpen && shownSheet.wrappedValue == nil)
        .sheet(item: shownSheet) { sheet in
            switch sheet {
            case .chats: ChatsSheet(conversation: conversation)
            case .newSession(let start): NewSessionSheet(start: start, conversation: conversation)
            case .panel(let panel): SessionPanelSheet(panel: panel, conversation: conversation)
            }
        }
        .onChange(of: conversation.sessions, initial: true) { _, sessions in path = sessions }
        .onChange(of: path) { old, path in if path.count < old.count { conversation.closeSessionChats(to: path.count) } }
        .sensoryFeedback(.success, trigger: conversation.answeredInPanel)
        .onChange(of: conversation.answeredInPanel) { AccessibilityNotification.Announcement("Cevabın iletildi").post() }
        .onChange(of: conversation.visits) { (sheet, isMenuOpen) = (nil, false) }
    }

    private func openMenu() { isMenuOpen = true }

    private var status: CallStatus { CallStatus(conversation, phase: phase) }

    /// The end of Vega's voice is read off the audio clock, which nothing announces.
    private func followCall() async {
        phase = conversation.phase
        while conversation.isInCall, !Task.isCancelled {
            if phase != conversation.phase { phase = conversation.phase }
            try? await Task.sleep(for: .milliseconds(200))
        }
    }
}

private enum HomeSheet: Identifiable {
    case chats, panel(SessionPanel), newSession(NewSession)

    var id: String {
        switch self {
        case .chats: "chats"
        case .newSession: "new"
        case .panel(let panel): "\(panel.place)"
        }
    }
}
