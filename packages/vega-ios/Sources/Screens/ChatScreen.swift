import SwiftUI

/// The active chat with Vega, with the island floating over its end. In a call the call bar takes the island's place.
struct ChatScreen: View {
    let conversation: Conversation
    let onMenu: () -> Void
    let onChats: () -> Void
    let phase: CallPhase
    let onUnpair: () -> Void
    /// Outlives the text field, which is away during a call.
    @State private var text = ""
    @State private var isSendingFiles = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Transcript(conversation: conversation)
            .id(conversation.chat.id)
            .fadesUnderWave(conversation)
            .safeAreaInset(edge: .top, spacing: 0) {
                VStack(spacing: 4) {
                    header
                    workPill
                    ReviewPill(reviews: conversation.reviews)
                }
            }
            .safeAreaBar(edge: .bottom, spacing: 0) { footer }
            .background { Backlight(mood: mood) }
            .animation(.easeInOut(duration: 0.2), value: conversation.notice)
            .animation(.easeInOut(duration: 0.2), value: conversation.chatNotice)
            .sensoryFeedback(trigger: conversation.chat.currentWork) { before, after in
                if after?.status == .waiting, before?.status != .waiting { return .warning }
                return before != nil && after == nil ? .success : nil
            }
            .sensoryFeedback(.impact(weight: .light), trigger: conversation.isInCall)
            .sensoryFeedback(trigger: conversation.chatNotice) { _, notice in notice?.isApproval == true ? .warning : nil }
    }

    private var header: some View {
        HStack(spacing: 4) {
            MenuButton(action: onMenu).frame(width: 88, alignment: .leading)
            title.frame(maxWidth: .infinity)
            HStack(spacing: 0) {
                if let chat = conversation.activeChat {
                    Button("Yeni sohbet", systemImage: "square.and.pencil", action: conversation.startChat)
                        .labelStyle(.iconOnly)
                        .symbolPlace()
                        .contentShape(.rect)
                        .disabled(chat.empty)
                }
                if conversation.isInCall, conversation.canSendFiles {
                    AttachMenu(conversation: conversation, outbox: conversation.outbox, title: "Seçenekler") {
                        Image(systemName: "ellipsis").symbolPlace().contentShape(.rect)
                    } more: {
                        options
                    }
                    .disabled(isSendingFiles)
                } else if conversation.isInCall || conversation.canNap || conversation.activeChat != nil {
                    Menu("Seçenekler", systemImage: "ellipsis") { options }.labelStyle(.iconOnly).symbolPlace().contentShape(.rect)
                }
            }
            .frame(width: 88, alignment: .trailing)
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

    @ViewBuilder private var options: some View {
        if conversation.isInCall {
            Button(conversation.isSpeakerOff ? "Vega'nın sesini aç" : "Vega'nın sesini kapat",
                   systemImage: conversation.isSpeakerOff ? "speaker.wave.2" : "speaker.slash", action: conversation.toggleSpeaker)
        }
        if conversation.canNap, conversation.nap == nil {
            Button("Uyut", systemImage: "moon.zzz") { conversation.setNap(true) }
        }
        if let chat = conversation.activeChat {
            Button("Bağlamı sıfırla", systemImage: "arrow.counterclockwise", action: conversation.resetChat).disabled(chat.empty)
        }
    }

    @ViewBuilder private var title: some View {
        if let chat = conversation.activeChat {
            Button(action: onChats) {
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
        if conversation.workCount.waiting == 1, let only = conversation.hosts.onlyWaiting,
           conversation.show(only) { return }
        conversation.goTo(.sessions)
    }

    private var footer: some View {
        VStack(spacing: 8) {
            if let notice = conversation.chatNotice {
                ChatNoticeRow(notice: notice) { conversation.open(notice.chatId) }.transition(.blurReplace)
            }
            Notices(conversation: conversation, onPairAgain: onUnpair)
            if !conversation.isInCall {
                Island(conversation: conversation, text: $text).transition(reduceMotion ? .opacity : AnyTransition(Melt()))
            } else if !conversation.outbox.isEmpty {
                CallFiles(conversation: conversation, isSending: $isSendingFiles).transition(.blurReplace)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .animation(.call(reduceMotion), value: conversation.isInCall)
        .animation(.easeInOut(duration: 0.25), value: conversation.outbox.isEmpty)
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

/// The text field sinks into the bar below it as a call begins, and rises out of it afterwards.
private struct Melt: Transition {
    func body(content: Content, phase: TransitionPhase) -> some View {
        content
            .scaleEffect(phase.isIdentity ? 1 : 0.7, anchor: .bottom)
            .offset(y: phase.isIdentity ? 0 : 60)
            .blur(radius: phase.isIdentity ? 0 : 8)
            .opacity(phase.isIdentity ? 1 : 0)
    }
}

/// The files picked during a call, which has no text field to send them with.
private struct CallFiles: View {
    let conversation: Conversation
    @Binding var isSending: Bool

    var body: some View {
        HStack(spacing: 8) {
            AttachmentStrip(outbox: conversation.outbox).disabled(isSending)
            SendButton(isSending: isSending) {
                isSending = true
                Task {
                    _ = await conversation.writeWithFiles("")
                    isSending = false
                }
            }
        }
        .padding(8)
        .clipShape(.rect(cornerRadius: 24))
        .glassEffect(.regular, in: .rect(cornerRadius: 24))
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
struct Notices: View {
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
            // The button for it is in a menu, so the silence would have no reason on the screen.
            if conversation.isInCall, conversation.isSpeakerOff {
                row("Vega'nın sesi kapalı.", "speaker.slash", action: ("Sesi aç", conversation.toggleSpeaker))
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
