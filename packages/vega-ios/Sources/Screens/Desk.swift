import SwiftUI

/// The phone standing sideways on a desk: Vega's page turns into the cube, what she does, her last words and what waits
/// for a decision. No other screen turns.
extension View {
    func desk(for conversation: Conversation, isAllowed: Bool) -> some View {
        modifier(DeskOverlay(conversation: conversation, isAllowed: isAllowed))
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

    /// Whether the screen must not go dark by itself.
    nonisolated static func keepsScreenOn(isInFront: Bool, isInCall: Bool, isDesk: Bool) -> Bool { isInFront && (isInCall || isDesk) }
}

private struct DeskOverlay: ViewModifier {
    let conversation: Conversation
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
            .accessibilityHidden(isDesk)
            .overlay { if isDesk { DeskView(conversation: conversation).environment(\.colorScheme, .dark) } }
            .onChange(of: isAllowed, initial: true) { DeskTurn.isAllowed = isAllowed }
            .onChange(of: isDesk) { UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil) }
            .onChange(of: keepsScreenOn, initial: true) { UIApplication.shared.isIdleTimerDisabled = keepsScreenOn }
            // Unpairing takes the page away.
            .onDisappear {
                DeskTurn.isAllowed = false
                UIApplication.shared.isIdleTimerDisabled = false
            }
    }
}

private struct DeskView: View {
    let conversation: Conversation
    @State private var phase = CallPhase.connecting

    private var isWaiting: Bool { conversation.approval.item != nil || !conversation.questions.isEmpty }

    var body: some View {
        HStack(spacing: 24) {
            cube.containerRelativeFrame(.horizontal) { width, _ in width * 0.34 }
            // What does not fit scrolls, so nothing is cut off at the largest text.
            ScrollView {
                Group { if isWaiting { cards } else { lastWords } }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.vertical, 16)
            }
            .defaultScrollAnchor(isWaiting ? .top : .bottom)
            .defaultScrollAnchor(.center, for: .alignment)
            .scrollBounceBehavior(.basedOnSize)
            .id(isWaiting)
        }
        .padding(.horizontal, 16)
        .foregroundStyle(.primary)
        .background { Color.black.ignoresSafeArea() }
        .persistentSystemOverlays(.hidden)
        // The page underneath stays in the accessibility tree even when it is hidden.
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isModal)
        .accessibilityIdentifier("desk")
        .task(id: conversation.isInCall) { await followCall() }
    }

    private var cube: some View {
        Button(action: conversation.interrupt) {
            VStack(spacing: 8) {
                AvatarView(state: avatar, level: conversation.phase == .speaking ? conversation.voiceLevel : conversation.micLevel)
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
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isButton)
        .accessibilityLabel("Vega: \(status.text)")
        .accessibilityHint("Vega konuşuyorsa susturur")
        .accessibilityIdentifier("desk-status")
    }

    /// A nap goes on without a call too, and there the cube breathes the same.
    private var avatar: AvatarState { conversation.nap != nil && !conversation.isInCall && conversation.isOnline ? .napping : conversation.avatar }

    private var status: (text: String, symbol: String, tint: Color) {
        let shown: CallPhase
        if !conversation.isOnline { return ("Bilgisayara bağlanıyor", CallPhase.connecting.symbol, .orange) }
        if conversation.isInCall {
            shown = conversation.isDeaf ? .speaking : phase
            if conversation.isMuted, shown == .listening { return ("Mikrofon kapalı", "mic.slash.fill", .orange) }
        } else if conversation.nap != nil {
            shown = .napping
        } else if isWaiting || conversation.chat.currentWork?.status == .waiting {
            shown = .waiting
        } else if conversation.chat.currentWork != nil {
            shown = .working
        } else {
            return ("Görüşme kapalı", "mic.slash", .secondary)
        }
        return (shown.label, shown.symbol, shown.tint)
    }

    @ViewBuilder private var lastWords: some View {
        if let line = conversation.chat.lines.last(where: { !$0.isUser && $0.mark == nil && !$0.words.isEmpty && conversation.chat.isShown($0, waiting: []) }) {
            Text(line.words).font(.title2).accessibilityLabel("Vega: \(line.words)").accessibilityIdentifier("desk-words")
        }
    }

    private var cards: some View {
        VStack(spacing: 12) {
            if let permission = conversation.approval.item {
                PermissionCard(item: permission, approval: conversation.approval, isOnline: conversation.isOnline).id(permission.id)
            }
            ForEach(conversation.questions) { question in
                QuestionCard(item: question, isOnline: conversation.isOnline, isSent: conversation.answeredId == question.id) { conversation.answer(question, $0) }
            }
        }
    }

    /// The end of Vega's voice is read off the audio clock, which nothing announces.
    private func followCall() async {
        phase = conversation.phase
        while conversation.isInCall, !Task.isCancelled {
            if phase != conversation.phase { phase = conversation.phase }
            try? await Task.sleep(for: .milliseconds(200))
        }
    }
}

extension EnvironmentValues {
    /// Nothing of it is visible, so nothing needs to move.
    @Entry var isCovered = false
}
