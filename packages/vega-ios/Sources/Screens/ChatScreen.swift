import SwiftUI

/// The whole app: one conversation, with the island floating over its end.
struct ChatScreen: View {
    let conversation: Conversation
    let onUnpair: () -> Void
    @State private var asksToUnpair = false
    @State private var showsSessions = false
    @State private var phase = CallPhase.connecting

    var body: some View {
        Transcript(conversation: conversation)
            .safeAreaBar(edge: .top, spacing: 0) { header }
            .safeAreaBar(edge: .bottom, spacing: 0) { footer }
            .background { Backlight(mood: mood) }
            .animation(.easeInOut(duration: 0.2), value: conversation.notice)
            .task(id: conversation.isInCall) { await followCall() }
            .sensoryFeedback(trigger: conversation.chat.currentWork) { before, after in
                if after?.status == .waiting, before?.status != .waiting { return .warning }
                return before != nil && after == nil ? .success : nil
            }
            .sensoryFeedback(.impact(weight: .light), trigger: conversation.isInCall)
            .sheet(isPresented: $showsSessions) { SessionsSheet(conversation: conversation) }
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
            if let label = conversation.workCount.label {
                WorkPill(label: label, isWaiting: conversation.workCount.waiting > 0) { showsSessions = true }
                    .transition(.blurReplace)
            }
            Menu("Seçenekler", systemImage: "ellipsis") {
                if !conversation.hosts.isEmpty {
                    Button("Oturumlar", systemImage: "list.bullet") { showsSessions = true }
                }
                if conversation.canNap, conversation.nap == nil {
                    Button("Uyut", systemImage: "moon.zzz") { conversation.setNap(true) }
                }
                if conversation.nap != nil, conversation.isInCall {
                    Button("Görüşmeyi bitir", systemImage: "xmark", action: conversation.endCall)
                }
                Button("Eşleştirmeyi kaldır", systemImage: "link.badge.minus", role: .destructive) { asksToUnpair = true }
            }
            .labelStyle(.iconOnly)
            .frame(width: 44, height: 44)
            .contentShape(.rect)
        }
        .padding(.leading, 20)
        .padding(.trailing, 8)
        .padding(.vertical, 4)
        .animation(.spring(duration: 0.4), value: conversation.workCount)
    }

    private var footer: some View {
        VStack(spacing: 8) {
            Notices(conversation: conversation, onPairAgain: onUnpair)
            if conversation.isInCall, conversation.canSendFiles { CallFiles(conversation: conversation).transition(.blurReplace) }
            Island(conversation: conversation, phase: phase)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
    }

    private var mood: Backlight.Mood {
        if conversation.nap != nil, phase != .speaking { return .call(.napping) }
        if conversation.isInCall { return .call(phase) }
        return switch conversation.chat.currentWork?.status {
        case .waiting: .call(.waiting)
        case .running: .call(.working)
        default: .rest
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

/// Files during a call: picked and sent from above the call's own buttons.
private struct CallFiles: View {
    let conversation: Conversation
    @State private var isSending = false

    var body: some View {
        HStack(spacing: 8) {
            Spacer()
            AttachMenu(conversation: conversation) {
                Image(systemName: "plus").font(.title3.weight(.medium)).foregroundStyle(Color.primary)
                    .frame(width: 44, height: 44).glassEffect(.regular.interactive(), in: .circle)
            }
            .disabled(isSending)
            if !conversation.outbox.isEmpty {
                SendButton(isSending: isSending) {
                    isSending = true
                    Task {
                        _ = await conversation.writeWithFiles("")
                        isSending = false
                    }
                }
            }
        }
        .padding(.trailing, 8)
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
            if let note = conversation.voiceNote, conversation.connection.status == .online {
                row(note, "waveform")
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

private struct WorkPill: View {
    let label: String
    let isWaiting: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Image(systemName: isWaiting ? "hand.raised.fill" : "circle.fill")
                    .font(.system(size: isWaiting ? 11 : 7))
                    .foregroundStyle(isWaiting ? .orange : CallPhase.working.tint)
                    .symbolEffect(.pulse, isActive: !isWaiting)
                Text(label).font(.footnote.weight(.medium)).lineLimit(1).contentTransition(.numericText())
            }
            .padding(.horizontal, 12)
            .frame(minHeight: 34)
            .glassEffect(.regular.interactive(), in: .capsule)
            .frame(minHeight: 44)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
        .accessibilityHint("Oturumları gösterir")
    }
}
