import SwiftUI

/// The phone standing sideways on a desk: Vega's page turns into a thin column on the left, with the cube, the wave of the
/// talk and the call's buttons, and the chat, with what waits for a decision, in the rest. No other screen turns.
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
            .overlay {
                ZStack {
                    if isDesk {
                        DeskView(conversation: conversation, status: status, onUnpair: onUnpair).environment(\.colorScheme, .dark).transition(.opacity)
                    }
                }
                // About as long as the system turns the screen.
                .animation(.easeInOut(duration: 0.3), value: isDesk)
            }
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
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        HStack(spacing: 24) {
            column.frame(width: 112)
            Transcript(conversation: conversation)
                .id(conversation.chat.id)
                .safeAreaInset(edge: .bottom, spacing: 0) { Notices(conversation: conversation, onPairAgain: onUnpair) }
                // It is read from further away than a phone in the hand.
                .dynamicTypeSize(DynamicTypeSize.xxLarge...)
        }
        .padding(.horizontal, 16)
        .foregroundStyle(.primary)
        // Far past the edges, which would show against the page while the screen turns.
        .background { Color.black.padding(-1000).ignoresSafeArea() }
        .persistentSystemOverlays(.hidden)
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isModal)
        .accessibilityIdentifier("desk")
    }

    private var column: some View {
        VStack(spacing: 8) {
            CallCube(conversation: conversation, status: status) { LiveCube(conversation: conversation, status: status) }
                // The buttons keep their size on the lowest phones, and the cube gives way.
                .frame(minHeight: 60, maxHeight: 112)
                .accessibilityIdentifier("desk-status")
            VoiceWave(conversation: conversation, status: status).frame(width: 90, height: 26).padding(.bottom, 4)
            if conversation.isInCall || status.isNapping {
                EarButton(conversation: conversation, isNapping: status.isNapping, fill: buttonFill, size: buttonSize)
                    .transition(change(after: 0))
            }
            if conversation.isInCall {
                RoundButton(title: conversation.isSpeakerOff ? "Vega'nın sesini aç" : "Vega'nın sesini kapat",
                            symbol: conversation.isSpeakerOff ? "speaker.slash.fill" : "speaker.wave.2.fill",
                            fill: conversation.isSpeakerOff ? .orange : buttonFill,
                            ink: conversation.isSpeakerOff ? .black : .primary, size: buttonSize, action: conversation.toggleSpeaker)
                    .transition(change(after: 0.05))
                EndButton(conversation: conversation, size: buttonSize).transition(change(after: 0.1))
            } else {
                RoundButton(title: "Vega ile konuş", symbol: "waveform", fill: .accentColor, ink: .white, size: buttonSize) {
                    Task { await conversation.startCall() }
                }
                .transition(change(after: 0))
            }
        }
        .frame(maxHeight: .infinity)
        .animation(.call(reduceMotion), value: conversation.isInCall)
        .animation(.call(reduceMotion), value: status.isNapping)
    }

    /// The buttons of a call come one after the other.
    private func change(after delay: Double) -> AnyTransition {
        let change: AnyTransition = reduceMotion ? .opacity : .scale(scale: 0.5).combined(with: .opacity)
        return change.animation(.call(reduceMotion).delay(delay))
    }

    private let buttonFill = Color(.secondarySystemFill)
    private let buttonSize: CGFloat = 52
}

extension EnvironmentValues {
    /// Nothing of it is visible, so nothing needs to move.
    @Entry var isCovered = false
}
