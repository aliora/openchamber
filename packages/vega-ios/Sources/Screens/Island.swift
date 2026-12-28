import SwiftUI

/// Floats over the end of the chat: the text field, or the call with its three buttons. It grows while Vega works.
struct Island: View {
    let conversation: Conversation
    let phase: CallPhase
    @Namespace private var shapes
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// In a nap Vega still speaks, and then the awake cube says it.
    private var isNapping: Bool { conversation.nap != nil && !(conversation.isInCall && phase == .speaking) }

    var body: some View {
        VStack(spacing: 0) {
            if !isNapping, let work = conversation.chat.currentWork {
                WorkStrip(work: work).transition(.blurReplace)
            }
            if !conversation.outbox.isEmpty {
                AttachmentStrip(outbox: conversation.outbox).padding(.top, 2).transition(.blurReplace)
            }
            if isNapping {
                NapRow(conversation: conversation).transition(.blurReplace)
            }
            if conversation.isInCall, isNapping {
                EmptyView()
            } else if conversation.isInCall {
                CallRow(conversation: conversation, phase: phase, shapes: shapes).transition(.blurReplace)
            } else {
                Composer(conversation: conversation, shapes: shapes).transition(.blurReplace)
            }
        }
        .padding(8)
        .clipShape(.rect(cornerRadius: 32))
        .glassEffect(.regular, in: .rect(cornerRadius: 32))
        .animation(reduceMotion ? .easeInOut(duration: 0.2) : .spring(duration: 0.5, bounce: 0.18), value: conversation.isInCall)
        .animation(reduceMotion ? .easeInOut(duration: 0.2) : .spring(duration: 0.5, bounce: 0.18), value: conversation.chat.currentWork?.id)
        .animation(reduceMotion ? .easeInOut(duration: 0.2) : .spring(duration: 0.4), value: conversation.outbox.isEmpty)
        .animation(reduceMotion ? .easeInOut(duration: 0.2) : .spring(duration: 0.5, bounce: 0.18), value: isNapping)
    }
}

/// Vega naps: what goes on meanwhile, and the one thing to do about it.
private struct NapRow: View {
    let conversation: Conversation

    private var title: String { [CallPhase.napping.label, conversation.workCount.napLabel].compactMap { $0 }.joined(separator: " · ") }

    var body: some View {
        HStack(spacing: 8) {
            AvatarView(state: .napping, level: 0).frame(width: 48, height: 48)
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.subheadline.weight(.semibold)).contentTransition(.opacity)
                Text(detail.text).font(.caption).foregroundStyle(detail.isProblem ? .orange : .secondary)
            }
            .lineLimit(1)
            .minimumScaleFactor(0.75)
            .frame(maxWidth: .infinity, alignment: .leading)
            Button("Uyandır") { conversation.setNap(false) }
                .font(.subheadline.weight(.semibold))
                .buttonStyle(.plain)
                .padding(.horizontal, 16)
                .frame(minHeight: 44)
                .background(Color.primary.opacity(0.1), in: .capsule)
        }
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    }

    private var detail: (text: String, isProblem: Bool) {
        if !conversation.isOnline { return ("Bilgisayara bağlanıyor", true) }
        if let end = conversation.nap?.end { return ("\(end.formatted(date: .omitted, time: .shortened)) uyanır", false) }
        if !conversation.isInCall { return ("Yazdıklarını uyanınca okur", false) }
        return conversation.isMuted ? ("Mikrofon kapalı, düğmeyle uyandır", true) : ("“Vega uyan” deyince dinler", false)
    }
}

private struct WorkStrip: View {
    let work: WorkCard

    private var isWaiting: Bool { work.status == .waiting }

    var body: some View {
        HStack(spacing: 8) {
            Text(work.currentStep?.text ?? (isWaiting ? work.title : "Düşünüyor"))
                .lineLimit(1)
                .contentTransition(.opacity)
                .animation(.easeInOut(duration: 0.3), value: work.currentStep?.text)
            Spacer(minLength: 0)
            ElapsedTime(since: work.started)
        }
        .font(.footnote)
        .foregroundStyle(isWaiting ? AnyShapeStyle(.orange) : AnyShapeStyle(.secondary))
        .padding(.horizontal, 12)
        .padding(.top, 5)
        .padding(.bottom, 8)
        .accessibilityElement(children: .combine)
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    }
}

/// What Vega is doing and the three things to do about it. Touching the cube stops Vega's sentence; on the phone's speaker,
/// where the microphone would hear her instead of the user, nothing else does. The height is the same in every state.
private struct CallRow: View {
    let conversation: Conversation
    let phase: CallPhase
    let shapes: Namespace.ID

    private static let cubeSize: CGFloat = 96

    private var level: Float { phase == .speaking ? conversation.voiceLevel : conversation.micLevel }
    private var isOnline: Bool { conversation.connection.status == .online }
    private var isSilenced: Bool { conversation.isMuted && phase == .listening }
    private var label: String { !isOnline ? "Yeniden bağlanıyor" : isSilenced ? "Mikrofon kapalı" : phase.label }

    var body: some View {
        Button(action: conversation.interrupt) {
            VStack(spacing: 2) {
                AvatarView(state: conversation.avatar, level: level)
                    .matchedGeometryEffect(id: "voice", in: shapes)
                    .frame(width: Self.cubeSize, height: Self.cubeSize)
                Text(label)
                    .font(.subheadline.weight(.semibold))
                    // The words differ in width: a crossfade would show both at once.
                    .contentTransition(.identity)
                    .animation(nil, value: phase)
                ZStack {
                    Text(verbatim: " ").font(.caption).accessibilityHidden(true)
                    detail
                }
                .frame(minHeight: Wave.height)
            }
            .lineLimit(1)
            .minimumScaleFactor(0.75)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityHint("Vega konuşuyorsa susturur")
        .frame(maxWidth: .infinity)
        .padding(.bottom, 6)
        .overlay(alignment: .top) { controls.frame(height: Self.cubeSize) }
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    }

    private var controls: some View {
        HStack(spacing: 8) {
            RoundButton(title: conversation.isMuted ? "Mikrofonu aç" : "Mikrofonu kapat",
                        symbol: conversation.isMuted ? "mic.slash.fill" : "mic.fill",
                        fill: conversation.isMuted ? .orange : Color.primary.opacity(0.1),
                        ink: conversation.isMuted ? .black : .primary, action: conversation.toggleMute)
            RoundButton(title: conversation.isSpeakerOff ? "Vega'nın sesini aç" : "Vega'nın sesini kapat",
                        symbol: conversation.isSpeakerOff ? "speaker.slash.fill" : "speaker.wave.2.fill",
                        fill: conversation.isSpeakerOff ? .orange : Color.primary.opacity(0.1),
                        ink: conversation.isSpeakerOff ? .black : .primary, action: conversation.toggleSpeaker)
            Spacer()
            RoundButton(title: "Görüşmeyi bitir", symbol: "xmark", fill: .red, ink: .white, action: conversation.endCall)
        }
        .padding(.horizontal, 6)
    }

    @ViewBuilder private var detail: some View {
        if isSilenced {
            Text("Vega seni duymuyor").font(.caption).foregroundStyle(.orange)
        } else if conversation.isMuted, phase != .speaking {
            Text("Mikrofon kapalı").font(.caption).foregroundStyle(.orange)
        } else if conversation.isDeaf {
            Text("Susturmak için küpe dokun").font(.caption).foregroundStyle(.secondary)
        } else if phase == .listening || phase == .speaking {
            Wave(level: level, tint: phase.tint)
        }
    }
}

/// The last moments of a voice, newest on the right.
private struct Wave: View {
    let level: Float
    let tint: Color
    @State private var levels = [CGFloat](repeating: 0, count: 14)
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    static let height: CGFloat = 16

    var body: some View {
        HStack(spacing: 3) {
            ForEach(levels.indices, id: \.self) { index in
                Capsule().fill(tint).frame(width: 3, height: 3 + (Self.height - 3) * levels[index])
            }
        }
        .frame(height: Self.height)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.12), value: levels)
        .onChange(of: level) { _, level in
            let loudness = CGFloat(min(1, (level * 6).squareRoot()))
            levels = reduceMotion ? levels.map { _ in loudness } : levels.dropFirst() + [loudness]
        }
        .accessibilityHidden(true)
    }
}
