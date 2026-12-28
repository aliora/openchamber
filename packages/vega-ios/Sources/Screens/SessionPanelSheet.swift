import SwiftUI

/// One session from a server that cannot show it as a chat: its last words and what it waits for.
struct SessionPanelSheet: View {
    let panel: SessionPanel
    let conversation: Conversation
    @State private var elsewhere: String?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            SessionPanelView(panel: panel, isOnline: conversation.isOnline, machine: conversation.machine(panel.place.hostId, label: panel.detail?.hostLabel), onAnswer: conversation.answerInPanel) { elsewhere = panel.place.sessionId }
                .toolbar {
                    if conversation.canMute { ToolbarItem { mute } }
                    ToolbarItem { Button("Kapat", systemImage: "xmark", role: .close) { dismiss() } }
                }
        }
        .opensInOpenChamber($elsewhere)
    }

    private var mute: some View {
        let isMuted = conversation.isMuted(panel.place)
        return Button(isMuted ? "Bildirimleri aç" : "Bildirimleri sustur", systemImage: isMuted ? "bell.slash" : "bell") {
            conversation.mute(panel.place, !isMuted)
        }
    }
}
