import SwiftUI

@main
struct VegaApp: App {
    @State private var conversation = PairedHostStore.load().map { Conversation(host: $0) }
    @Environment(\.scenePhase) private var scenePhase

    init() { DeviceWork.showBannersInApp() }

    var body: some Scene {
        WindowGroup {
            Group {
                if let conversation {
                    ChatScreen(conversation: conversation, onUnpair: unpair)
                } else {
                    PairingScreen(onPaired: paired)
                }
            }
            .onChange(of: scenePhase, initial: true) { phaseChanged() }
        }
    }

    private func phaseChanged() {
        switch scenePhase {
        case .active: conversation?.enteredForeground()
        case .background: conversation?.enteredBackground()
        default: break
        }
    }

    private func paired(_ host: PairedHost) {
        conversation = Conversation(host: host)
        conversation?.enteredForeground()
    }

    private func unpair() {
        conversation?.leave()
        PairedHostStore.forget()
        conversation = nil
    }
}
