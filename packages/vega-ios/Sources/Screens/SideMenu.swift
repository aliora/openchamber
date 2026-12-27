import SwiftUI

extension View {
    /// A menu from the left edge, opened by its button or pulled in by the finger.
    func sideMenu(isOpen: Binding<Bool>, canBePulled: Bool, @ViewBuilder menu: @escaping () -> some View) -> some View {
        modifier(SideMenuOverlay(isOpen: isOpen, canBePulled: canBePulled, menu: menu))
    }
}

private struct SideMenuOverlay<Menu: View>: ViewModifier {
    @Binding var isOpen: Bool
    let canBePulled: Bool
    @ViewBuilder let menu: () -> Menu
    /// How far the finger has moved the menu from where it rests.
    @State private var drag: CGFloat = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private static var speedThatDecides: CGFloat { 300 }
    private var motion: Animation { reduceMotion ? .easeInOut(duration: 0.2) : .snappy(duration: 0.3) }

    func body(content: Content) -> some View {
        GeometryReader { screen in
            let width = min(360, screen.size.width * 0.86)
            ZStack(alignment: .leading) {
                content
                    .accessibilityHidden(isOpen)
                    .gesture(EdgePull(isEnabled: canBePulled && !isOpen) { drag = min(width, max(0, $0)) } onEnd: { distance, speed in
                        settle(open: abs(speed) > Self.speedThatDecides ? speed > 0 : distance > width / 2)
                    })
                if isOpen || drag > 0 {
                    Color.black.opacity(0.35 * (isOpen ? 1 + min(0, drag) / width : drag / width))
                        .ignoresSafeArea()
                        .onTapGesture { settle(open: false) }
                        .accessibilityLabel("Menüyü kapat")
                        .accessibilityAddTraits(.isButton)
                        .transition(.opacity)
                    menu()
                        .frame(width: width)
                        .background { Color(.systemBackground).ignoresSafeArea() }
                        .offset(x: isOpen ? min(0, drag) : drag - width)
                        .simultaneousGesture(pushBack(width))
                        .accessibilityAddTraits(.isModal)
                        .accessibilityAction(.escape) { settle(open: false) }
                        .transition(.move(edge: .leading))
                }
            }
        }
        .animation(motion, value: isOpen)
        .onChange(of: isOpen) { _, isOpen in
            if isOpen { UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil) }
        }
        .sensoryFeedback(.selection, trigger: isOpen)
    }

    private func pushBack(_ width: CGFloat) -> some Gesture {
        DragGesture(minimumDistance: 20, coordinateSpace: .global)
            .onChanged { if abs($0.translation.width) > abs($0.translation.height) || drag < 0 { drag = min(0, $0.translation.width) } }
            .onEnded { settle(open: drag > -width / 3 && $0.velocity.width > -Self.speedThatDecides) }
    }

    private func settle(open: Bool) { withAnimation(motion) { (isOpen, drag) = (open, 0) } }
}

/// Only a pull that starts at the very edge counts, and what scrolls sideways there waits for it.
private struct EdgePull: UIGestureRecognizerRepresentable {
    let isEnabled: Bool
    let onMove: (CGFloat) -> Void
    let onEnd: (_ distance: CGFloat, _ speed: CGFloat) -> Void

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizer(_: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool { other is UIPanGestureRecognizer }
    }

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UIScreenEdgePanGestureRecognizer {
        let pull = UIScreenEdgePanGestureRecognizer()
        pull.edges = .left
        pull.delegate = context.coordinator
        return pull
    }

    func updateUIGestureRecognizer(_ pull: UIScreenEdgePanGestureRecognizer, context: Context) {
        // Turning it off in the middle of a pull would end the pull.
        if pull.state == .possible || pull.isEnabled != isEnabled { pull.isEnabled = isEnabled }
    }

    func handleUIGestureRecognizerAction(_ pull: UIScreenEdgePanGestureRecognizer, context: Context) {
        let distance = pull.translation(in: pull.view).x
        switch pull.state {
        case .began, .changed: onMove(distance)
        case .ended: onEnd(distance, pull.velocity(in: pull.view).x)
        case .cancelled, .failed: onEnd(0, 0)
        default: break
        }
    }
}

/// Vega's chats, every session of every machine, and the way to the settings.
struct SideMenu: View {
    let conversation: Conversation
    let onChats: () -> Void
    let onSettings: () -> Void
    let onClose: () -> Void

    private static let recentChats = 4

    var body: some View {
        SessionListView(conversation: conversation, onOpen: onClose) {
            Section {
                if let chats = conversation.chats {
                    ForEach(chats.filter { !$0.archived }.prefix(Self.recentChats)) { chat in
                        let isActive = chat.id == conversation.activeChat?.id
                        Button { open(chat) } label: { ChatLine(chat: chat, isActive: isActive, isShort: true) }
                    }
                    Button("Bütün sohbetler", systemImage: "ellipsis.bubble") { leave(for: onChats) }.foregroundStyle(.secondary)
                } else {
                    Button("Vega", systemImage: "waveform") {
                        conversation.goTo(.vega)
                        onClose()
                    }
                }
            } header: {
                Text("Vega").font(.headline).foregroundStyle(Color.primary)
            }
            .tint(.primary)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            Button { leave(for: onSettings) } label: {
                Label("Ayarlar ve makineler", systemImage: "gearshape").frame(maxWidth: .infinity, minHeight: 48, alignment: .leading).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .padding(.horizontal, 20)
            .padding(.vertical, 4)
            .background { Color(.systemBackground).ignoresSafeArea() }
            .overlay(alignment: .top) { Divider() }
        }
    }

    private func open(_ chat: ChatRow) {
        conversation.open(chat.id)
        conversation.goTo(.vega)
        onClose()
    }

    private func leave(for next: () -> Void) {
        onClose()
        next()
    }
}
