import SwiftUI

/// The whole app: one conversation. Below it stands the text field, or the voice bar during a call.
struct ChatScreen: View {
    let conversation: Conversation
    let onUnpair: () -> Void
    @State private var asksToUnpair = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Transcript(conversation: conversation)
            .safeAreaInset(edge: .top, spacing: 0) { header }
            .safeAreaInset(edge: .bottom, spacing: 0) { footer }
            .background(Color(.systemBackground))
            .animation(reduceMotion ? nil : .snappy(duration: 0.25), value: conversation.isInCall)
            .animation(.easeInOut(duration: 0.2), value: conversation.notice)
            .confirmationDialog("Bu bilgisayarın eşleştirmesi kaldırılsın mı?", isPresented: $asksToUnpair, titleVisibility: .visible) {
                Button("Eşleştirmeyi kaldır", role: .destructive, action: onUnpair)
            } message: {
                Text("Yeniden bağlanmak için bilgisayardaki kodu okutman gerekir.")
            }
    }

    private var header: some View {
        HStack {
            VStack(alignment: .leading, spacing: 1) {
                Text("Vega").font(.headline)
                HStack(spacing: 5) {
                    Circle().fill(connectionColor).frame(width: 7, height: 7).accessibilityHidden(true)
                    Text(connectionText).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            .accessibilityElement(children: .combine)
            Spacer()
            Menu("Seçenekler", systemImage: "ellipsis") {
                Button("Eşleştirmeyi kaldır", systemImage: "link.badge.minus", role: .destructive) { asksToUnpair = true }
            }
            .labelStyle(.iconOnly)
            .frame(width: 44, height: 44)
            .contentShape(.rect)
        }
        .padding(.leading, 20)
        .padding(.trailing, 8)
        .padding(.vertical, 4)
        .background(.bar)
    }

    private var footer: some View {
        VStack(spacing: 8) {
            Notices(conversation: conversation, onPairAgain: onUnpair)
            if conversation.isInCall {
                VoiceBar(conversation: conversation).transition(.opacity)
            } else {
                Composer(conversation: conversation).transition(.opacity)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.bar)
    }

    private var connectionText: String {
        switch conversation.connection.status {
        case .online: conversation.connection.host.label
        case .connecting: "Bağlanıyor…"
        case .offline: "Bilgisayara ulaşılamıyor"
        case .rejected: "Eşleştirme geçersiz"
        }
    }

    private var connectionColor: Color {
        switch conversation.connection.status {
        case .online: .green
        case .connecting: .orange
        case .offline, .rejected: .red
        }
    }
}

/// What stands in the way right now, one line each, above the text field.
private struct Notices: View {
    let conversation: Conversation
    let onPairAgain: () -> Void
    @Environment(\.openURL) private var openURL

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if conversation.connection.status == .rejected {
                row("Bilgisayar bu telefonu artık tanımıyor.", "link.badge.plus", action: ("Yeniden eşleştir", onPairAgain))
            }
            if conversation.isMicrophoneDenied {
                row("Konuşmak için mikrofon izni gerekiyor.", "mic.slash", action: ("Ayarlar", openSettings))
            }
            if let problem = conversation.voiceProblem, conversation.connection.status == .online {
                row(problem, "speaker.slash")
            }
            switch conversation.dictation.status {
            case .downloading(let part):
                row("Türkçe dikte indiriliyor, %\(Int(part * 100)). Bu sırada yazabilirsin.", "arrow.down.circle")
            case .failed:
                row("Türkçe dikte indirilemedi. Yazarak devam edebilirsin.", "exclamationmark.circle",
                    action: ("Tekrar dene", conversation.dictation.prepare))
            case .unavailable:
                row("Bu telefonda Türkçe dikte yok. Yazarak devam edebilirsin.", "mic.slash")
            case .checking, .ready:
                EmptyView()
            }
            if let notice = conversation.notice {
                row(notice, "info.circle").transition(.opacity)
            }
        }
    }

    private func openSettings() {
        if let settings = URL(string: UIApplication.openSettingsURLString) { openURL(settings) }
    }

    private func row(_ text: String, _ symbol: String, action: (title: String, run: () -> Void)? = nil) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Label(text, systemImage: symbol).foregroundStyle(.secondary)
            Spacer(minLength: 8)
            if let action { Button(action.title, action: action.run).fixedSize() }
        }
        .font(.footnote)
        .padding(.horizontal, 8)
    }
}
