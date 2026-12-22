import SwiftUI

/// The call: what Vega is doing and the three things to do about it. Touching the cube stops Vega's sentence.
struct VoiceBar: View {
    let conversation: Conversation

    var body: some View {
        // The end of Vega's voice is read off the audio clock, which nothing announces.
        TimelineView(.periodic(from: .now, by: 0.2)) { _ in
            let state = conversation.avatar
            HStack(spacing: 10) {
                Button(action: conversation.interrupt) {
                    HStack(spacing: 8) {
                        AvatarView(state: state, level: state == .speaking ? conversation.voiceLevel : conversation.micLevel)
                            .frame(width: 52, height: 52)
                        Text(status(state)).font(.subheadline.weight(.medium)).lineLimit(2).minimumScaleFactor(0.8)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityHint("Vega konuşuyorsa susturur")
                RoundButton(title: conversation.isMuted ? "Mikrofonu aç" : "Mikrofonu kapat",
                            symbol: conversation.isMuted ? "mic.slash.fill" : "mic.fill",
                            fill: conversation.isMuted ? .primary : Color(.secondarySystemFill),
                            ink: conversation.isMuted ? Color(.systemBackground) : .primary, action: conversation.toggleMute)
                RoundButton(title: conversation.isSpeakerOff ? "Vega'nın sesini aç" : "Vega'nın sesini kapat",
                            symbol: conversation.isSpeakerOff ? "speaker.slash.fill" : "speaker.wave.2.fill",
                            fill: conversation.isSpeakerOff ? .primary : Color(.secondarySystemFill),
                            ink: conversation.isSpeakerOff ? Color(.systemBackground) : .primary, action: conversation.toggleSpeaker)
                RoundButton(title: "Görüşmeyi bitir", symbol: "xmark", fill: .red, ink: .white, action: conversation.endCall)
            }
        }
        .padding(8)
        .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 34))
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    }

    private func status(_ state: AvatarState) -> String {
        guard conversation.connection.status == .online else { return "Yeniden bağlanıyor…" }
        return switch state {
        case .asleep: "Uyanıyor…"
        case .listening: conversation.isMuted ? "Mikrofon kapalı" : "Dinliyor"
        case .thinking: "Düşünüyor"
        case .speaking: "Konuşuyor"
        }
    }
}
