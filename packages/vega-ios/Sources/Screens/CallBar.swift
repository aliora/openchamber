import SwiftUI

extension View {
    /// A page of the tab view. During a call the system's tab bar makes room for the bar that also holds the call.
    func callBar(_ conversation: Conversation, status: CallStatus) -> some View {
        modifier(CallBarPlace(conversation: conversation, status: status))
    }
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

private struct CallBarPlace: ViewModifier {
    let conversation: Conversation
    let status: CallStatus
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content
            .safeAreaBar(edge: .bottom, spacing: 0) {
                if conversation.isInCall {
                    CallBar(conversation: conversation, status: status)
                        .transition(reduceMotion ? .opacity : AnyTransition(.blurReplace))
                }
            }
            .toolbarVisibility(conversation.isInCall ? .hidden : .automatic, for: .tabBar)
            .animation(reduceMotion ? .easeInOut(duration: 0.2) : .spring(duration: 0.45, bounce: 0.12), value: conversation.isInCall)
    }
}

/// The tab bar of a call: the three pages, then the cube and what there is to do about the call, in one row.
private struct CallBar: View {
    let conversation: Conversation
    let status: CallStatus

    var body: some View {
        HStack(spacing: 0) {
            page(.sessions, "Oturumlar", "rectangle.stack", waiting: conversation.workCount.waiting)
            page(.vega, "Vega", "waveform")
            page(.settings, "Ayarlar", "gearshape")
            Divider().frame(height: 28).padding(.horizontal, 2)
            CallCube(conversation: conversation, status: status) {
                if conversation.isOnline {
                    AvatarView(state: conversation.avatar, level: level, tint: status.tint).frame(width: 40, height: 40)
                } else {
                    Image(systemName: status.symbol).foregroundStyle(status.tint)
                }
            }
            .frame(maxWidth: .infinity, minHeight: 44)
            .accessibilityIdentifier("call-cube")
            CallControls(conversation: conversation, isNapping: status.isNapping).frame(maxWidth: .infinity)
        }
        .padding(8)
        .glassEffect(.regular, in: .capsule)
        .padding(.horizontal, 12)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("call-bar")
    }

    private var level: Float { conversation.avatar == .speaking ? conversation.voiceLevel : conversation.micLevel }

    private func page(_ page: HomePage, _ title: String, _ symbol: String, waiting: Int = 0) -> some View {
        let isShown = conversation.page == page
        return Button { conversation.page = page } label: {
            Image(systemName: symbol)
                .symbolVariant(.fill)
                .font(.body.weight(.medium))
                .foregroundStyle(isShown ? Color.accentColor : .primary)
                .symbolPlace()
                .background(isShown ? Color.primary.opacity(0.1) : .clear, in: .circle)
                .overlay(alignment: .topTrailing) {
                    if waiting > 0 {
                        Text(waiting, format: .number).font(.caption2.weight(.bold)).foregroundStyle(.white)
                            .padding(.horizontal, 5).frame(minWidth: 18, minHeight: 18).background(.red, in: .capsule)
                            .dynamicTypeSize(...DynamicTypeSize.large)
                    }
                }
                .frame(maxWidth: .infinity)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .accessibilityValue(waiting > 0 ? "\(waiting) oturum bekliyor" : "")
        .accessibilityAddTraits(isShown ? .isSelected : [])
        .accessibilityShowsLargeContentViewer { Label(title, systemImage: symbol) }
    }
}

/// Shows and says what Vega does. Touching it stops Vega's sentence; on the phone's speaker, where the microphone would
/// hear her instead of the user, nothing else does.
struct CallCube<Look: View>: View {
    let conversation: Conversation
    let status: CallStatus
    @ViewBuilder let look: Look

    var body: some View {
        Button(action: conversation.interrupt) { look.accessibilityHidden(true).contentShape(.rect) }
            .buttonStyle(.plain)
            .accessibilityLabel(["Vega: \(status.text)", detail].compactMap { $0 }.joined(separator: ", "))
            .accessibilityHint("Vega konuşuyorsa susturur")
    }

    /// What the colour alone does not tell.
    private var detail: String? {
        guard conversation.isInCall, conversation.isOnline else { return nil }
        if conversation.isDeaf { return "Susturmak için küpe dokun" }
        return conversation.isMuted ? "Vega seni duymuyor" : nil
    }
}

/// The buttons of a call. Before a call there is the one that starts it, and in a nap the one that ends the nap.
struct CallControls: View {
    let conversation: Conversation
    let isNapping: Bool

    var body: some View {
        HStack(spacing: 4) {
            if isNapping {
                WakeButton(conversation: conversation)
            } else if conversation.isInCall {
                RoundButton(title: conversation.isMuted ? "Mikrofonu aç" : "Mikrofonu kapat",
                            symbol: conversation.isMuted ? "mic.slash.fill" : "mic.fill",
                            fill: conversation.isMuted ? .orange : .clear,
                            ink: conversation.isMuted ? .black : .primary, action: conversation.toggleMute)
                RoundButton(title: conversation.isSpeakerOff ? "Vega'nın sesini aç" : "Vega'nın sesini kapat",
                            symbol: conversation.isSpeakerOff ? "speaker.slash.fill" : "speaker.wave.2.fill",
                            fill: conversation.isSpeakerOff ? .orange : .clear,
                            ink: conversation.isSpeakerOff ? .black : .primary, action: conversation.toggleSpeaker)
            }
            if conversation.isInCall {
                RoundButton(title: "Görüşmeyi bitir", symbol: "xmark", fill: .red, ink: .white, action: conversation.endCall)
            } else {
                RoundButton(title: "Vega ile konuş", symbol: "waveform", fill: .accentColor, ink: .white) {
                    Task { await conversation.startCall() }
                }
            }
        }
        .fixedSize()
    }
}

struct WakeButton: View {
    let conversation: Conversation

    var body: some View {
        Button("Uyandır") { conversation.setNap(false) }
            .font(.subheadline.weight(.semibold))
            .buttonStyle(.plain)
            .padding(.horizontal, 14)
            .frame(minHeight: 44)
            .background(Color.primary.opacity(0.1), in: .capsule)
            .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    }
}
