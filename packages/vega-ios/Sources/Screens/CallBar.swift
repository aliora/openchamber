import SwiftUI

extension View {
    /// The tab view with its bar. One bar stays on the screen for all pages, and a call changes its shape.
    func homeBar(_ conversation: Conversation, status: CallStatus) -> some View {
        modifier(HomeBarPlace(conversation: conversation, status: status))
    }

    /// A page of the tab view, which keeps clear of the bar over its end.
    func aboveHomeBar(_ conversation: Conversation) -> some View { modifier(HomeBarRoom(conversation: conversation)) }

    /// What scrolls on a page. In a call it fades out before the wave, which has nothing behind it.
    func fadesUnderWave(_ conversation: Conversation) -> some View { modifier(WaveFade(isInCall: conversation.isInCall)) }
}

extension Animation {
    /// Everything that a call moves goes with the same spring. With reduced motion it only fades.
    static func call(_ reduceMotion: Bool) -> Animation { reduceMotion ? .easeInOut(duration: 0.25) : .spring(duration: 0.45, bounce: 0.15) }
}

/// What Vega does right now, in a word, a symbol and a colour.
struct CallStatus: Equatable {
    let text: String
    let symbol: String
    let tint: Color
    /// In a nap Vega still speaks, and then the call has its own buttons.
    let isNapping: Bool

    @MainActor
    init(_ conversation: Conversation, phase: CallPhase) {
        isNapping = conversation.nap != nil && !(conversation.isInCall && phase == .speaking)
        let shown: CallPhase
        if !conversation.isOnline {
            (text, symbol, tint) = ("Bilgisayara bağlanıyor", "wifi.slash", .orange)
            return
        } else if conversation.isInCall {
            shown = phase
            if conversation.isMuted, phase == .listening {
                (text, symbol, tint) = ("Mikrofon kapalı", "mic.slash.fill", .orange)
                return
            }
        } else if conversation.nap != nil {
            shown = .napping
        } else if conversation.approval.item != nil || !conversation.questions.isEmpty || conversation.chat.currentWork?.status == .waiting {
            shown = .waiting
        } else if conversation.chat.currentWork != nil {
            shown = .working
        } else {
            (text, symbol, tint) = ("Görüşme kapalı", "mic.slash", .secondary)
            return
        }
        (text, symbol, tint) = (shown.label, shown.symbol, shown.tint)
    }
}

private enum HomeBarSize {
    /// The bar outside a call, as large as the system's.
    static let pages: CGFloat = 274
    static let bar: CGFloat = 62
    static let button: CGFloat = 56
    /// As far from the end of the screen as the system's tab bar.
    static let bottom: CGFloat = 21
    static let wave = CGSize(width: 110, height: 30)
    static let gap: CGFloat = 8

    static func room(isInCall: Bool) -> CGFloat { bottom + bar + (isInCall ? gap + wave.height : 0) }
}

private struct HomeBarRoom: ViewModifier {
    let conversation: Conversation
    @State private var isTyping = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        let room = isTyping ? 0 : HomeBarSize.room(isInCall: conversation.isInCall)
        content
            .safeAreaBar(edge: .bottom, spacing: 0) { Color.clear.frame(height: room).allowsHitTesting(false).accessibilityHidden(true) }
            .animation(.call(reduceMotion), value: conversation.isInCall)
            .ignoresSafeArea(.container, edges: .bottom)
            .toolbarVisibility(.hidden, for: .tabBar)
            .onKeyboard { isTyping = $0 }
    }
}

private struct WaveFade: ViewModifier {
    let isInCall: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content.mask {
            ZStack {
                VStack(spacing: 0) {
                    Rectangle()
                    LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom).frame(height: 24)
                    Color.clear.frame(height: HomeBarSize.room(isInCall: true))
                }
                Rectangle().opacity(isInCall ? 0 : 1)
            }
            .animation(.call(reduceMotion), value: isInCall)
            .ignoresSafeArea()
        }
    }
}

private struct HomeBarPlace: ViewModifier {
    let conversation: Conversation
    let status: CallStatus
    @State private var isTyping = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        let isInCall = conversation.isInCall
        content.overlay {
            ZStack(alignment: .bottom) {
                VStack(spacing: HomeBarSize.gap) {
                    VoiceWave(conversation: conversation, status: status)
                        .frame(width: HomeBarSize.wave.width, height: HomeBarSize.wave.height)
                        // It opens from the middle to both sides.
                        .mask { Rectangle().scaleEffect(x: isInCall ? 1 : 0) }
                        .opacity(isInCall ? 1 : 0)
                    HomeBar(conversation: conversation, status: status)
                }
                // With reduced motion the two shapes of the bar fade into each other.
                .id(reduceMotion && isInCall)
                .transition(.opacity)
            }
            .animation(.call(reduceMotion), value: isInCall)
            .padding(.bottom, HomeBarSize.bottom)
            .frame(maxHeight: .infinity, alignment: .bottom)
            .ignoresSafeArea(.all, edges: .bottom)
            // It stays where it is, behind the keyboard.
            .opacity(isTyping ? 0 : 1)
            .accessibilityHidden(isTyping)
            .onKeyboard { isTyping = $0 }
        }
    }
}

private extension View {
    /// Tells when the keyboard comes and goes, moving along with it.
    func onKeyboard(_ change: @escaping (Bool) -> Void) -> some View {
        onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
            withAnimation(.interpolatingSpring(mass: 3, stiffness: 1000, damping: 500)) { change(true) }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
            withAnimation(.interpolatingSpring(mass: 3, stiffness: 1000, damping: 500)) { change(false) }
        }
    }
}

/// The three pages. In a call the cube stands in for Vega's symbol, and the microphone and the end come out of the bar on
/// its left and right. Their glass is always there, folded into the bar, so a call that ends at once turns them around midway.
private struct HomeBar: View {
    let conversation: Conversation
    let status: CallStatus
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let isInCall = conversation.isInCall
        GlassEffectContainer(spacing: 0) {
            ZStack {
                side(.leading) {
                    EarButton(conversation: conversation, isNapping: status.isNapping, fill: .clear, size: HomeBarSize.button)
                }
                side(.trailing) { EndButton(conversation: conversation, size: HomeBarSize.button) }
                pages
                    .frame(maxWidth: isInCall ? .infinity : HomeBarSize.pages)
                    .padding(.horizontal, isInCall ? 12 + HomeBarSize.button + 8 : 24)
            }
        }
        .animation(.call(reduceMotion), value: conversation.page)
    }

    private func side(_ edge: HorizontalAlignment, @ViewBuilder button: () -> some View) -> some View {
        let isInCall = conversation.isInCall
        return ZStack {
            // Only the glass stays when it is folded: hiding the button in glass would leave it to VoiceOver.
            if isInCall { button().transition(.opacity) }
        }
        .frame(width: HomeBarSize.button, height: HomeBarSize.button)
        .glassEffect(.regular.interactive(isInCall), in: .circle)
        .allowsHitTesting(isInCall)
        .padding(.horizontal, isInCall ? 12 : 64)
        .frame(maxWidth: .infinity, alignment: Alignment(horizontal: edge, vertical: .center))
    }

    private var pages: some View {
        HStack(spacing: 0) {
            page(.sessions, "Oturumlar", "rectangle.stack", waiting: conversation.workCount.waiting)
            ZStack {
                if conversation.isInCall {
                    CallCube(conversation: conversation, status: status, opensPage: conversation.page != .vega) {
                        Group {
                            if conversation.isOnline {
                                LiveCube(conversation: conversation, status: status)
                            } else {
                                Image(systemName: status.symbol).foregroundStyle(status.tint).dynamicTypeSize(...DynamicTypeSize.xxLarge)
                            }
                        }
                        .pagePlace()
                    }
                    .accessibilityAddTraits(conversation.page == .vega ? .isSelected : [])
                    .accessibilityIdentifier("call-cube")
                    .transition(change)
                } else {
                    page(.vega, "Vega", "waveform").transition(change)
                }
            }
            // What comes in starts from where the narrowing bar is, on the spot of what leaves.
            .geometryGroup()
            page(.settings, "Ayarlar", "gearshape")
        }
        .background {
            GeometryReader { bar in
                Capsule().fill(Color.accentColor.opacity(0.22))
                    .frame(width: bar.size.width / 3)
                    .offset(x: bar.size.width / 3 * CGFloat(conversation.page.place))
                    .id(reduceMotion ? conversation.page : .vega)
                    .transition(.opacity)
            }
        }
        .padding(4)
        .glassEffect(.regular, in: .capsule)
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isTabBar)
        .accessibilityIdentifier("home-bar")
    }

    private var change: AnyTransition { reduceMotion ? .opacity : .scale(scale: 0.4).combined(with: .opacity) }

    private func page(_ page: HomePage, _ title: String, _ symbol: String, waiting: Int = 0) -> some View {
        let isShown = conversation.page == page
        return Button {
            if isShown { scrollPageToTop() } else { conversation.page = page }
        } label: {
            let look = VStack(spacing: 2) {
                Image(systemName: symbol).symbolVariant(.fill).font(.title3.weight(.medium)).frame(height: 26)
                Text(title).font(.caption2.weight(.semibold)).lineLimit(1).minimumScaleFactor(0.8)
            }
            // A symbol whose own colour changes is gone for a moment. These two fade into each other.
            ZStack {
                look.opacity(isShown ? 0 : 1)
                look.foregroundStyle(Color.accentColor).opacity(isShown ? 1 : 0)
            }
            .overlay(alignment: .top) {
                if waiting > 0 {
                    Text(waiting, format: .number).font(.caption2.weight(.bold)).foregroundStyle(.white)
                        .padding(.horizontal, 5).frame(minWidth: 18, minHeight: 18).background(.red, in: .capsule)
                        .fixedSize()
                        .offset(x: 14, y: -2)
                }
            }
            // Like the system's tab bar it keeps its size, and a long press shows it large.
            .dynamicTypeSize(.large)
            .pagePlace()
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .accessibilityValue(waiting > 0 ? "\(waiting) oturum bekliyor" : "")
        .accessibilityAddTraits(isShown ? .isSelected : [])
        .accessibilityShowsLargeContentViewer { Label(title, systemImage: symbol) }
    }
}

/// What the system's tab bar does when the page shown is touched again. SwiftUI offers no way to ask any page for it.
@MainActor
private func scrollPageToTop() {
    let window = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first
    var views: [UIView] = window.map { [$0] } ?? []
    while !views.isEmpty {
        let view = views.removeFirst()
        // A page that is not shown stays in the window, hidden or taken out.
        if view.isHidden || view.alpha == 0 { continue }
        if let list = view as? UIScrollView, let window, list.bounds.height > window.bounds.height / 2 {
            return list.setContentOffset(CGPoint(x: list.contentOffset.x, y: -list.adjustedContentInset.top), animated: true)
        }
        views += view.subviews
    }
}

private extension HomePage {
    /// From left to right.
    var place: Int {
        switch self {
        case .sessions: 0
        case .vega: 1
        case .settings: 2
        }
    }
}

private extension View {
    /// The place of a page in the bar.
    func pagePlace() -> some View { frame(maxWidth: .infinity).frame(height: HomeBarSize.bar - 8).contentShape(.capsule) }
}

/// Shows and says what Vega does. Touching it stops Vega's sentence; on the phone's speaker, where the microphone would
/// hear her instead of the user, nothing else does. On another page it leads back to Vega first.
struct CallCube<Look: View>: View {
    let conversation: Conversation
    let status: CallStatus
    var opensPage = false
    @ViewBuilder let look: Look

    var body: some View {
        Button { opensPage ? conversation.page = .vega : conversation.interrupt() } label: {
            look.accessibilityHidden(true).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Vega")
        .accessibilityValue([status.text, detail].compactMap { $0 }.joined(separator: ", "))
        .accessibilityHint(opensPage ? "Vega sayfasını açar" : "Vega konuşuyorsa susturur")
    }

    /// What the colour alone does not tell.
    private var detail: String? {
        guard conversation.isInCall, conversation.isOnline else { return nil }
        if conversation.isDeaf { return opensPage ? nil : "Susturmak için küpe dokun" }
        return conversation.isMuted ? "Vega seni duymuyor" : nil
    }
}

private extension Conversation {
    /// The loudness of whoever talks: Vega while she speaks, otherwise the user.
    var talkLevel: Float { avatar == .speaking ? voiceLevel : micLevel }
}

/// The cube moving with the talk. The level changes with every piece of sound, so only this view and the wave read it.
struct LiveCube: View {
    let conversation: Conversation
    let status: CallStatus

    var body: some View { AvatarView(state: state, level: conversation.talkLevel, tint: status.tint) }

    /// A nap goes on without a call too, and there the cube breathes the same.
    private var state: AvatarState { conversation.nap != nil && !conversation.isInCall && conversation.isOnline ? .napping : conversation.avatar }
}

/// The talk as a row of bars: dots in silence, still and pale while Vega hears nothing and says nothing.
struct VoiceWave: View {
    let conversation: Conversation
    let status: CallStatus
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isCovered) private var isCovered
    @State private var clock = WaveClock()
    /// The bars have sunk and paled, and nothing moves any more.
    @State private var isStill = false

    private var isResting: Bool {
        conversation.avatar != .speaking && (!conversation.isInCall || !conversation.isOnline || conversation.isMuted || conversation.nap != nil)
    }

    var body: some View {
        let isResting = isResting
        let level = isResting ? 0 : conversation.talkLevel
        let color = isResting ? Color.secondary.opacity(0.5) : status.tint
        TimelineView(.animation(minimumInterval: 1 / 30, paused: isResting && isStill || isCovered)) { timeline in
            Canvas { context, size in
                clock.advance(to: timeline.date, level: level, color: color.resolve(in: context.environment), reduceMotion: reduceMotion)
                for bar in VoiceWaveShape.bars(loudness: clock.loudness, at: timeline.date.timeIntervalSinceReferenceDate, isCalm: reduceMotion, in: size) {
                    context.fill(Path(roundedRect: bar, cornerRadius: bar.width / 2), with: .color(clock.color.shown))
                }
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .task(id: isResting) {
            isStill = false
            guard isResting, (try? await Task.sleep(for: .seconds(1.5))) != nil else { return }
            isStill = true
        }
    }
}

/// Lets the bars follow the sound without jumping.
private final class WaveClock {
    private(set) var loudness = 0.0
    private(set) var color = EasedColor()
    private var lastTick: Date?

    func advance(to now: Date, level: Float, color: Color.Resolved, reduceMotion: Bool) {
        let delta = min(lastTick.map { now.timeIntervalSince($0) } ?? 0, 0.1)
        lastTick = now
        loudness += (min(Double(level) * 8, 1) - loudness) * min(delta * (reduceMotion ? 3 : 14), 1)
        self.color.move(to: color, by: delta * 8)
    }
}

/// A colour in a drawing that changes over a moment. SwiftUI's animations do not reach into a canvas.
struct EasedColor {
    private var current: Color.Resolved?
    var shown: Color { current.map { Color($0) } ?? .clear }

    mutating func move(to target: Color.Resolved, by part: Double) {
        guard var next = current else { return current = target }
        var way = target.animatableData
        way -= next.animatableData
        way.scale(by: min(part, 1))
        next.animatableData += way
        current = next
    }
}

enum VoiceWaveShape {
    /// How far each bar rises at full voice.
    private static let heights = [0.25, 0.45, 0.75, 0.5, 0.85, 0.6, 1, 0.6, 0.85, 0.5, 0.75, 0.45, 0.25]

    /// The bars from left to right. In silence each is a dot; with `isCalm` they only rise a little and do not ripple.
    static func bars(loudness: Double, at time: TimeInterval, isCalm: Bool, in size: CGSize) -> [CGRect] {
        let step = size.width / CGFloat(heights.count)
        let width = step / 2
        return heights.enumerated().map { index, height in
            let ripple = isCalm ? 0.4 : 0.75 + 0.25 * sin(time * 9 + Double(index) * 1.7)
            let tall = width + (size.height - width) * loudness * height * ripple
            return CGRect(x: step * (CGFloat(index) + 0.5) - width / 2, y: (size.height - tall) / 2, width: width, height: tall)
        }
    }
}

/// The microphone, and in a nap the way to wake Vega.
struct EarButton: View {
    let conversation: Conversation
    let isNapping: Bool
    let fill: Color
    let size: CGFloat

    /// One button for all, so that its symbol and colour change in place.
    var body: some View {
        let isMuted = conversation.isMuted && !isNapping
        RoundButton(title: isNapping ? "Uyandır" : isMuted ? "Mikrofonu aç" : "Mikrofonu kapat",
                    symbol: isNapping ? "sun.max.fill" : isMuted ? "mic.slash.fill" : "mic.fill",
                    fill: isMuted ? .orange : fill, ink: isMuted ? .black : .primary, size: size) {
            if isNapping { conversation.setNap(false) } else { conversation.toggleMute() }
        }
    }
}

struct EndButton: View {
    let conversation: Conversation
    let size: CGFloat

    var body: some View {
        RoundButton(title: "Görüşmeyi bitir", symbol: "xmark", fill: .red, ink: .white, size: size, action: conversation.endCall)
    }
}
