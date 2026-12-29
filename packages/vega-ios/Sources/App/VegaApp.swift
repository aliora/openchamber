import SwiftUI

@main
struct VegaApp: App {
    @UIApplicationDelegateAdaptor private var phone: PhoneDelegate
    @State private var conversation = PairedHostStore.load().map { Conversation(host: $0) }
    @Environment(\.scenePhase) private var scenePhase

    init() { PhoneNotices.shared.start() }

    var body: some Scene {
        WindowGroup {
            Group {
                if let conversation {
                    HomeScreen(conversation: conversation, onUnpair: unpair).showsReview(conversation)
                } else {
                    PairingScreen(onPaired: paired)
                }
            }
            .onChange(of: scenePhase, initial: true) { phaseChanged() }
            .onChange(of: PhoneNotices.shared.tapped, initial: true) { followNotice() }
            .onChange(of: PhoneNotices.shared.reviewsArrived) { conversation?.refreshReviews() }
        }
    }

    private func phaseChanged() {
        switch scenePhase {
        case .active:
            conversation?.enteredForeground()
            Task { await PhoneNotices.shared.ask() }
        case .background: conversation?.enteredBackground()
        default: break
        }
    }

    private func followNotice() {
        guard let target = PhoneNotices.shared.tapped else { return }
        PhoneNotices.shared.tapped = nil
        conversation?.follow(target)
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

/// Apple's answers about the notices and its question which way the app may turn come this way.
private final class PhoneDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        PhoneNotices.shared.received(deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        PhoneNotices.shared.registrationFailed()
    }

    func application(_ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask {
        DeskTurn.orientations(in: window)
    }
}
