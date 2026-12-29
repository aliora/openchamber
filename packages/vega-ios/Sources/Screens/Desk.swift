import SwiftUI

/// The phone standing sideways on a desk: Vega's page turns into the cube with the call's buttons on the left and the chat,
/// with what waits for a decision, on the right. No other screen turns.
extension View {
    func desk(for conversation: Conversation, status: CallStatus, onUnpair: @escaping () -> Void, isAllowed: Bool) -> some View {
        modifier(DeskOverlay(conversation: conversation, status: status, onUnpair: onUnpair, isAllowed: isAllowed))
    }
}

/// Which ways the app may turn right now. The system asks for it through the app's delegate.
@MainActor
enum DeskTurn {
    fileprivate(set) static var isAllowed = false {
        didSet {
            guard isAllowed != oldValue else { return }
            for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
                scene.windows.forEach { $0.rootViewController?.setNeedsUpdateOfSupportedInterfaceOrientations() }
            }
        }
    }

    /// What lies over the page, such as the camera or a picture, stays upright.
    static func orientations(in window: UIWindow?) -> UIInterfaceOrientationMask {
        isAllowed && window?.rootViewController?.presentedViewController == nil ? .allButUpsideDown : .portrait
    }

    /// Takes the page under the desk view out of VoiceOver's reach. `accessibilityHidden` does not get into the navigation
    /// stack, and SwiftUI resets the flag on the stack's own view, so it goes on what UIKit put inside.
    fileprivate static func hidePage(_ isHidden: Bool) {
        for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
            for stack in scene.windows.flatMap({ $0.rootViewController?.children ?? [] }) {
                stack.view.subviews.forEach { $0.accessibilityElementsHidden = isHidden }
            }
        }
    }

    /// Whether the screen must not go dark by itself.
    nonisolated static func keepsScreenOn(isInFront: Bool, isInCall: Bool, isDesk: Bool) -> Bool { isInFront && (isInCall || isDesk) }
}

private struct DeskOverlay: ViewModifier {
    let conversation: Conversation
    let status: CallStatus
    let onUnpair: () -> Void
    let isAllowed: Bool
    @Environment(\.verticalSizeClass) private var height
    @Environment(\.scenePhase) private var scenePhase

    private var isDesk: Bool { isAllowed && height == .compact }
    private var keepsScreenOn: Bool {
        DeskTurn.keepsScreenOn(isInFront: scenePhase == .active, isInCall: conversation.isInCall, isDesk: isDesk)
    }

    func body(content: Content) -> some View {
        // The page stays underneath, so that a half-written message is still there when the phone is upright again.
        content
            .environment(\.isCovered, isDesk)
            .overlay { if isDesk { DeskView(conversation: conversation, status: status, onUnpair: onUnpair).environment(\.colorScheme, .dark) } }
            .onChange(of: isAllowed, initial: true) { DeskTurn.isAllowed = isAllowed }
            .onChange(of: isDesk) {
                UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                DeskTurn.hidePage(isDesk)
            }
            .onChange(of: keepsScreenOn, initial: true) { UIApplication.shared.isIdleTimerDisabled = keepsScreenOn }
            // Unpairing takes the page away.
            .onDisappear {
                DeskTurn.isAllowed = false
                DeskTurn.hidePage(false)
                UIApplication.shared.isIdleTimerDisabled = false
            }
    }
}

private struct DeskView: View {
    let conversation: Conversation
    let status: CallStatus
    let onUnpair: () -> Void

    var body: some View {
        HStack(spacing: 24) {
            VStack(spacing: 12) {
                cube
                CallControls(conversation: conversation, isNapping: status.isNapping)
            }
            .containerRelativeFrame(.horizontal) { width, _ in width * 0.3 }
            Transcript(conversation: conversation)
                .id(conversation.chat.id)
                .safeAreaInset(edge: .bottom, spacing: 0) { Notices(conversation: conversation, onPairAgain: onUnpair) }
                // It is read from further away than a phone in the hand.
                .dynamicTypeSize(DynamicTypeSize.xxLarge...)
        }
        .padding(.horizontal, 16)
        .foregroundStyle(.primary)
        .background { Color.black.ignoresSafeArea() }
        .persistentSystemOverlays(.hidden)
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isModal)
        .accessibilityIdentifier("desk")
    }

    private var cube: some View {
        CallCube(conversation: conversation, status: status) {
            VStack(spacing: 8) {
                AvatarView(state: avatar, level: avatar == .speaking ? conversation.voiceLevel : conversation.micLevel, tint: status.tint)
                    .frame(maxWidth: 200, maxHeight: 200)
                Label(status.text, systemImage: status.symbol)
                    .font(.title3.weight(.semibold))
                    .foregroundStyle(status.tint)
                    .multilineTextAlignment(.center)
                    .lineLimit(2)
                    .minimumScaleFactor(0.6)
                    .contentTransition(.identity)
                    // Any larger, and a single word is broken over two lines.
                    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
            }
        }
        .accessibilityIdentifier("desk-status")
    }

    /// A nap goes on without a call too, and there the cube breathes the same.
    private var avatar: AvatarState { conversation.nap != nil && !conversation.isInCall && conversation.isOnline ? .napping : conversation.avatar }
}

extension EnvironmentValues {
    /// Nothing of it is visible, so nothing needs to move.
    @Entry var isCovered = false
}
