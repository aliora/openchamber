import SwiftUI

/// The whole app: the active chat, with the island floating over its end.
struct ChatScreen: View {
    let conversation: Conversation
    let onUnpair: () -> Void
    @State private var asksToUnpair = false
    @State private var showsSessions = false
    @State private var showsChats = false
    @State private var showsNotices = false
    @State private var phase = CallPhase.connecting

    var body: some View {
        Transcript(conversation: conversation) { showsSessions = true }
            .id(conversation.chat.id)
            .safeAreaInset(edge: .top, spacing: 0) {
                VStack(spacing: 4) {
                    header
                    workPill
                }
            }
            .safeAreaBar(edge: .bottom, spacing: 0) { footer }
            .background { Backlight(mood: mood) }
            .animation(.easeInOut(duration: 0.2), value: conversation.notice)
            .animation(.easeInOut(duration: 0.2), value: conversation.chatNotice)
            .task(id: conversation.isInCall) { await followCall() }
            .sensoryFeedback(trigger: conversation.chat.currentWork) { before, after in
                if after?.status == .waiting, before?.status != .waiting { return .warning }
                return before != nil && after == nil ? .success : nil
            }
            .sensoryFeedback(.impact(weight: .light), trigger: conversation.isInCall)
            .sensoryFeedback(trigger: conversation.chatNotice) { _, notice in notice?.isApproval == true ? .warning : nil }
            .sheet(isPresented: $showsSessions) { SessionsSheet(conversation: conversation) }
            .sheet(isPresented: $showsChats) { ChatsSheet(conversation: conversation) }
            .sheet(isPresented: $showsNotices) { NoticesSheet(conversation: conversation) }
            .onChange(of: conversation.visit, initial: true) { _, visit in
                guard let visit else { return }
                (showsSessions, showsChats, showsNotices) = (visit.showsSessions, false, false)
                conversation.endVisit()
            }
            .confirmationDialog("Bu bilgisayarın eşleştirmesi kaldırılsın mı?", isPresented: $asksToUnpair, titleVisibility: .visible) {
                Button("Eşleştirmeyi kaldır", role: .destructive, action: onUnpair)
            } message: {
                Text("Yeniden bağlanmak için bilgisayardaki kodu okutman gerekir.")
            }
    }

    private var header: some View {
        HStack(spacing: 4) {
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
                if let chat = conversation.activeChat {
                    Button("Bağlamı sıfırla", systemImage: "arrow.counterclockwise", action: conversation.resetChat).disabled(chat.empty)
                }
                if conversation.notices != nil {
                    Button("Bildirimler", systemImage: "bell") { showsNotices = true }
                }
                Button("Eşleştirmeyi kaldır", systemImage: "link.badge.minus", role: .destructive) { asksToUnpair = true }
            }
            .labelStyle(.iconOnly)
            .frame(width: 44, height: 44)
            .contentShape(.rect)
            title.frame(maxWidth: .infinity)
            Group {
                if let chat = conversation.activeChat {
                    Button("Yeni sohbet", systemImage: "square.and.pencil", action: conversation.startChat)
                        .labelStyle(.iconOnly)
                        .frame(width: 44, height: 44)
                        .contentShape(.rect)
                        .disabled(chat.empty)
                }
            }
            .frame(width: 44)
        }
        .font(.body.weight(.medium))
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        // The text that scrolls under the bar must not show through its words.
        .background { Color(.systemBackground).ignoresSafeArea(edges: .top) }
        .overlay(alignment: .bottom) {
            LinearGradient(colors: [Color(.systemBackground), Color(.systemBackground).opacity(0)], startPoint: .top, endPoint: .bottom)
                .frame(height: 12).offset(y: 12).allowsHitTesting(false)
        }
    }

    @ViewBuilder private var title: some View {
        if let chat = conversation.activeChat {
            Button { showsChats = true } label: {
                VStack(spacing: 1) {
                    HStack(spacing: 5) {
                        Text(chat.name).font(.headline).lineLimit(1)
                        Image(systemName: "chevron.down").font(.caption2.weight(.bold)).foregroundStyle(.secondary)
                        if conversation.isAnotherChatWaiting { Circle().fill(.orange).frame(width: 8, height: 8) }
                    }
                    connectionLine
                }
                .frame(minHeight: 44)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Sohbet: \(chat.name)")
            .accessibilityValue([connectionText, conversation.isAnotherChatWaiting ? "Başka bir sohbet seni bekliyor" : nil].compactMap { $0 }.joined(separator: ", "))
            .accessibilityHint("Sohbetleri gösterir")
        } else {
            VStack(spacing: 1) {
                Text("Vega").font(.headline)
                connectionLine
            }
            .accessibilityElement(children: .combine)
        }
    }

    private var connectionLine: some View {
        HStack(spacing: 5) {
            Circle().fill(connectionColor).frame(width: 7, height: 7).accessibilityHidden(true)
            Text(connectionText).font(.caption).foregroundStyle(.secondary).lineLimit(1)
        }
    }

    private var workPill: some View {
        Group {
            if let label = conversation.workCount.label {
                WorkPill(label: label, isWaiting: conversation.workCount.waiting > 0, action: showWork)
                    .transition(.blurReplace)
            }
        }
        .animation(.spring(duration: 0.4), value: conversation.workCount)
    }

    /// A single waiting session needs no list to be picked from.
    private func showWork() {
        if conversation.workCount.waiting == 1, let only = conversation.hosts.onlyWaiting { _ = conversation.openSession(only) }
        showsSessions = true
    }

    private var footer: some View {
        VStack(spacing: 8) {
            if let notice = conversation.chatNotice {
                ChatNoticeRow(notice: notice) { conversation.open(notice.chatId) }.transition(.blurReplace)
            }
            Notices(conversation: conversation, onPairAgain: onUnpair)
            if conversation.isInCall, conversation.canSendFiles { CallFiles(conversation: conversation).transition(.blurReplace) }
            Island(conversation: conversation, phase: conversation.isDeaf ? .speaking : phase)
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

/// What happened in another chat; a tap goes there.
private struct ChatNoticeRow: View {
    let notice: ChatNotice
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 10) {
                Image(systemName: notice.isApproval ? "hand.raised.fill" : "checkmark.circle.fill")
                    .foregroundStyle(notice.isApproval ? .orange : .green)
                VStack(alignment: .leading, spacing: 1) {
                    Text(notice.name).font(.footnote.weight(.semibold)).lineLimit(1)
                    Text(notice.text).font(.footnote).foregroundStyle(.secondary).lineLimit(2)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).foregroundStyle(.tertiary)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .frame(minHeight: 44)
            .contentShape(.rect)
            .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 22))
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(notice.name) sohbetinde: \(notice.text)")
        .accessibilityHint("O sohbeti açar")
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
