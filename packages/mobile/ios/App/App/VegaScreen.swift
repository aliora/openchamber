import AVKit
import SwiftUI

/// The full-screen Vega call, laid out like the web Vega page: the close button at the top right, the
/// conversation, and at the bottom the last activity rows, a small cube and the call controls. The conversation
/// fills the whole screen and fades out before it reaches either end; the approval card slides up over everything.
struct VegaScreen: View {
    @ObservedObject var model: VegaCallModel
    @StateObject private var follower = VegaScrollFollower()
    @State private var confirmRevoke = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack(alignment: .bottom) {
            Color(.systemBackground).ignoresSafeArea()
            VegaTranscriptList(model: model, follower: follower)
                .safeAreaInset(edge: .top, spacing: 0) { topBar }
                .safeAreaInset(edge: .bottom, spacing: 0) { bottomBar }

            if let approval = model.approval {
                Color.black.opacity(0.25)
                    .ignoresSafeArea()
                    .transition(.opacity)
                    // Without its own zIndex a removed view falls behind the background, and closing shows as a cut.
                    .zIndex(1)
                    .accessibilityHidden(true)
                VegaApprovalSheet(approval: approval, onApprove: model.authenticate(always:), onDeny: model.deny)
                    .id(approval.item.id)
                    .transition(reduceMotion ? .opacity : .move(edge: .bottom))
                    .zIndex(2)
            }

            if let error = model.errorMessage {
                Text(error)
                    .font(.footnote.weight(.medium))
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(Capsule().fill(Color(.secondarySystemBackground)))
                    .frame(maxHeight: .infinity, alignment: .top)
                    .padding(.top, 56)
                    .transition(.opacity)
                    .zIndex(3)
            }
        }
        .animation(reduceMotion ? .easeOut(duration: 0.2) : .spring(response: 0.4, dampingFraction: 0.85), value: model.approval?.item.id)
        .animation(.easeInOut(duration: 0.2), value: model.errorMessage)
        .fullScreenCover(item: $model.media) { media in
            VegaMediaView(media: media, url: model.mediaURL(media)) { model.media = nil }
        }
        .confirmationDialog("Otomatik onay kapatılsın mı?", isPresented: $confirmRevoke, titleVisibility: .visible) {
            Button("Otomatik onayı kapat", role: .destructive) { model.revokeAutoApprove() }
        } message: {
            Text("Sonraki her izin yeniden Face ID ister.")
        }
    }

    private var topBar: some View {
        VStack(spacing: 0) {
            header
            if let notice {
                Text(notice)
                    .font(.footnote)
                    .foregroundColor(.secondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 24)
                    .padding(.top, 8)
            }
        }
    }

    private var bottomBar: some View {
        VStack(spacing: 0) {
            ForEach(questions) { item in
                VegaQuestionCard(item: item) { model.answer(item, text: $0) }
                    .padding(.horizontal, 16)
                    .padding(.bottom, 8)
            }
            VegaActivityRows(activities: model.activities)
                .allowsHitTesting(false)
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            cube
                .frame(maxWidth: .infinity)
                .overlay(alignment: .trailing) { VegaJumpButton(follower: follower) }
                .padding(.top, 8)
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            controls
        }
    }

    private var cube: some View {
        TimelineView(.periodic(from: .now, by: 0.5)) { timeline in
            let status = activityStatus(now: timeline.date)
            VStack(spacing: 4) {
                VegaStatusFade(value: status) {
                    Image(systemName: status?.symbol ?? "circle")
                        .font(.footnote)
                        .foregroundColor(.secondary)
                        .opacity(status == nil ? 0 : 1)
                }
                .frame(height: 18)
                .accessibilityHidden(true)
                VegaAvatarView(state: model.avatarState, level: model.avatarLevel)
                    .frame(width: 60, height: 60)
                    .contentShape(Rectangle())
                    .onTapGesture { model.interrupt() }
                VegaStatusFade(value: status?.label ?? statusText) {
                    Text(status?.label ?? statusText)
                        .font(.subheadline)
                        .foregroundColor(.secondary)
                }
            }
        }
    }

    private var header: some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Vega").font(.headline)
                Text(model.hostLabel)
                    .font(.caption)
                    .foregroundColor(.secondary)
            }
            Spacer()
            if model.autoApprove {
                VegaAutoApproveBadge(until: model.autoApproveUntil) { confirmRevoke = true }
            }
            Button(action: model.end) {
                Image(systemName: "xmark")
                    .font(.body.weight(.semibold))
                    .foregroundColor(.primary)
                    .frame(width: 44, height: 44)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text("Kapat"))
        }
        .padding(.leading, 20)
        .padding(.trailing, 8)
        .padding(.top, 4)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }

    /// Every open question, once each, under the conversation: a job that asks something may have started far up
    /// the list, and a question there would go unseen by someone following the bottom.
    private var questions: [VegaPendingItem] {
        var items = model.jobs.compactMap(\.pending)
        if let pending = model.pending, !items.contains(where: { $0.id == pending.id }) { items.append(pending) }
        return items.filter { !$0.isPermission }
    }

    private var notice: String? {
        if model.micDenied { return String(localized: "Mikrofon izni yok. Ayarlar'dan OpenChamber için mikrofonu aç.") }
        if model.connection == .open && !model.voiceAvailable {
            return model.reason.map { String(localized: "Ses kapalı: \($0)") } ?? String(localized: "Ses kapalı.")
        }
        return model.connection == .open ? model.reason : nil
    }

    private var statusText: String {
        switch model.connection {
        case .connecting: return String(localized: "Bağlanıyor…")
        case .closed: return String(localized: "Yeniden bağlanıyor…")
        case .open: break
        }
        switch model.avatarState {
        case .asleep: return model.voiceState == .connecting ? String(localized: "Uyanıyor…") : String(localized: "Uyuyor")
        case .listening: return model.micOn ? String(localized: "Dinliyor") : String(localized: "Mikrofon kapalı")
        case .thinking: return String(localized: "Düşünüyor")
        case .speaking: return String(localized: "Konuşuyor")
        }
    }

    /// What the cube says Vega is doing, from the voice state and the latest job activity; the web cube follows the same order.
    private func activityStatus(now: Date) -> VegaActivityStatus? {
        guard model.connection == .open else { return nil }
        if model.avatarState == .speaking { return .speaking }
        if let latest = model.activities.last, now.timeIntervalSince(latest.receivedAt) < VegaActivityRows.visibleFor {
            if latest.kind == "write" { return .writing }
            if latest.kind == "command" { return .command }
        }
        switch model.avatarState {
        case .listening: return model.micOn ? .listening : nil
        case .thinking: return .thinking
        default: return nil
        }
    }

    private var controls: some View {
        HStack(spacing: 32) {
            VegaCallButton(
                systemImage: model.micOn ? "mic.fill" : "mic.slash.fill",
                title: model.micOn ? "Sessiz" : "Sessizde",
                tint: model.micOn ? nil : .red,
                action: model.toggleMic
            )
            .disabled(model.micDenied)
            VegaCallButton(
                systemImage: model.speakerMuted ? "speaker.slash.fill" : "speaker.wave.2.fill",
                title: "Hoparlör",
                active: model.speakerMuted,
                action: model.toggleSpeaker
            )
        }
        // The call chrome keeps its layout at the largest text sizes; the transcript scales in full.
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .padding(.top, 8)
        .padding(.bottom, 8)
    }
}

private struct VegaCallButton: View {
    let systemImage: String
    let title: LocalizedStringKey
    var active = false
    var tint: Color?
    let action: () -> Void
    @ScaledMetric(relativeTo: .body) private var diameter: CGFloat = 56

    var body: some View {
        Button(action: action) {
            VStack(spacing: 4) {
                Image(systemName: systemImage)
                    .font(.title3)
                    .foregroundColor(tint != nil ? .white : (active ? Color(.systemBackground) : .primary))
                    .frame(width: diameter, height: diameter)
                    .background(Circle().fill(tint ?? (active ? Color.primary : Color(.secondarySystemFill))))
                Text(title)
                    .font(.caption2)
                    .foregroundColor(.secondary)
                    .lineLimit(1)
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(title))
    }
}

/// "Otomatik onay açık · 42 dk"; a tap asks before revoking.
struct VegaAutoApproveBadge: View {
    let until: Date?
    let onTap: () -> Void

    var body: some View {
        TimelineView(.periodic(from: .now, by: 15)) { timeline in
            Button(action: onTap) {
                Label(text(now: timeline.date), systemImage: "checkmark.shield.fill")
                    .font(.caption.weight(.semibold))
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
                    .foregroundColor(.green)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(Capsule().fill(Color.green.opacity(0.15)))
            }
            .buttonStyle(.plain)
            .accessibilityHint(Text("Otomatik onayı kapatmak için dokun"))
        }
    }

    private func text(now: Date) -> String {
        guard let until else { return String(localized: "Otomatik onay açık") }
        let minutes = max(Int(ceil(until.timeIntervalSince(now) / 60)), 0)
        return String(localized: "Otomatik onay açık · \(minutes) dk")
    }
}

/// The last four things the jobs did, each fading out about four seconds after it came in. Never spoken.
private struct VegaActivityRows: View {
    let activities: [VegaActivity]
    static let visibleFor: TimeInterval = 4
    private static let fadeFor: TimeInterval = 1.5

    var body: some View {
        TimelineView(.periodic(from: .now, by: 0.25)) { timeline in
            VStack(alignment: .leading, spacing: 4) {
                ForEach(activities) { activity in
                    let opacity = opacity(for: activity, now: timeline.date)
                    if opacity > 0 {
                        Label(activity.label, systemImage: symbol(for: activity.kind))
                            .font(.footnote)
                            .foregroundColor(.secondary)
                            .lineLimit(1)
                            .opacity(opacity)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 24)
            .animation(.easeOut(duration: 0.25), value: activities)
        }
    }

    private func opacity(for activity: VegaActivity, now: Date) -> Double {
        let age = now.timeIntervalSince(activity.receivedAt)
        if age < Self.visibleFor { return 1 }
        return max(0, 1 - (age - Self.visibleFor) / Self.fadeFor)
    }

    private func symbol(for kind: String) -> String {
        switch kind {
        case "read": return "doc.text"
        case "write": return "square.and.pencil"
        case "command": return "terminal"
        case "search": return "magnifyingglass"
        case "web": return "globe"
        case "agent": return "person.2"
        case "approval": return "checkmark.shield"
        default: return "circle.dashed"
        }
    }
}

/// A question a job asks; answered by voice or here.
private struct VegaQuestionCard: View {
    let item: VegaPendingItem
    let onAnswer: (String) -> Void
    @State private var answer = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(item.title, systemImage: "questionmark.bubble")
                .font(.subheadline.weight(.semibold))
            if !item.detail.isEmpty {
                Text(item.detail).font(.footnote).foregroundColor(.secondary)
            }
            TextField("Yanıtını yaz ya da söyle", text: $answer)
                .textFieldStyle(.roundedBorder)
                .submitLabel(.send)
                .onSubmit {
                    onAnswer(answer)
                    answer = ""
                }
        }
        .padding(14)
        .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Color(.secondarySystemBackground)))
    }
}

private enum VegaActivityStatus: Equatable {
    case listening, thinking, writing, command, speaking

    var symbol: String {
        switch self {
        case .listening: return "waveform"
        case .thinking: return "brain"
        case .writing: return "pencil"
        case .command: return "command"
        case .speaking: return "speaker.wave.2"
        }
    }

    var label: String {
        switch self {
        case .listening: return String(localized: "Dinliyor")
        case .thinking: return String(localized: "Düşünüyor")
        case .writing: return String(localized: "Yazıyor")
        case .command: return String(localized: "Komut çalıştırıyor")
        case .speaking: return String(localized: "Konuşuyor")
        }
    }
}

/// Cross-fades its content when `value` changes; with Reduce Motion the change is instant.
private struct VegaStatusFade<Value: Equatable, Content: View>: View {
    let value: Value
    @ViewBuilder let content: () -> Content
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            content()
                .id(String(describing: value))
                .transition(.opacity)
        }
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.18), value: value)
    }
}

private enum VegaTimelineItem: Identifiable {
    case line(VegaTranscriptLine)
    case job(VegaJob)

    var id: String {
        switch self {
        case .line(let line): return "line:\(line.id)"
        case .job(let job): return "job:\(job.id)"
        }
    }

    /// Lines and jobs in one stream, oldest first: a job sits after the last line sent before it started, both on
    /// the server clock. A line without a time keeps its place after the line before it, as on the web.
    static func build(lines: [VegaTranscriptLine], jobs: [VegaJob]) -> [VegaTimelineItem] {
        let cards = jobs.sorted { ($0.startedAt ?? .infinity) < ($1.startedAt ?? .infinity) }
        var merged: [VegaTimelineItem] = []
        var next = 0
        var previousAt = -Double.infinity
        for line in lines {
            previousAt = line.at ?? previousAt
            while next < cards.count, (cards[next].startedAt ?? .infinity) < previousAt {
                merged.append(.job(cards[next]))
                next += 1
            }
            merged.append(.line(line))
        }
        merged.append(contentsOf: cards[next...].map { .job($0) })
        return merged
    }
}

/// Keeps the conversation at its end while it grows. SwiftUI can not tell a finger from its own scrolling before
/// iOS 18, so this reads the scroll view underneath: any scroll up stops the following, and coming back to the end
/// or the jump button starts it again.
@MainActor private final class VegaScrollFollower: NSObject, ObservableObject {
    @Published private(set) var following = true
    private weak var scrollView: UIScrollView?
    private var observations: [NSKeyValueObservation] = []
    private var displayLink: CADisplayLink?
    private var isGliding = false
    private var lastOffset: CGFloat = 0
    private var lastContentHeight: CGFloat = 0
    private static let stickThreshold: CGFloat = 48
    /// The distance left shrinks by this factor every second, whatever the frame rate.
    private static let glideRate = 12.0

    func attach(to scrollView: UIScrollView) {
        guard scrollView !== self.scrollView else { return }
        self.scrollView = scrollView
        observations = [
            scrollView.observe(\.contentOffset) { [weak self] _, _ in MainActor.assumeIsolated { self?.scrolled() } },
            scrollView.observe(\.contentSize) { [weak self] _, _ in MainActor.assumeIsolated { self?.settle() } },
        ]
        settle()
    }

    func detach() {
        observations = []
        scrollView = nil
        stopGliding()
    }

    func jumpToEnd() {
        following = true
        settle()
    }

    /// Call when the content, the viewport or the bars over it change size.
    func settle() {
        guard following, let scrollView, abs(distanceToEnd(scrollView)) > 0.5, displayLink == nil else { return }
        let link = CADisplayLink(target: self, selector: #selector(glide))
        link.add(to: .main, forMode: .common)
        displayLink = link
    }

    private func scrolled() {
        guard let scrollView else { return }
        let end = endOffset(scrollView)
        // Past either edge the list only bounces, which is not the user leaving the end.
        let offset = min(max(scrollView.contentOffset.y, -scrollView.adjustedContentInset.top), end)
        let moved = offset - lastOffset
        let resized = scrollView.contentSize.height != lastContentHeight
        lastOffset = offset
        lastContentHeight = scrollView.contentSize.height
        guard !isGliding, scrollView.isTracking || scrollView.isDecelerating || !resized else { return }
        if moved < -0.5, end - offset > 1 {
            setFollowing(false)
        } else if moved > 0, end - offset < Self.stickThreshold {
            setFollowing(true)
            settle()
        }
    }

    private func setFollowing(_ value: Bool) {
        if following != value { following = value }
    }

    @objc private func glide(_ link: CADisplayLink) {
        guard following, let scrollView else { return stopGliding() }
        // A finger on the list holds it still; the glide goes on once it lifts.
        if scrollView.isTracking || scrollView.isDecelerating { return }
        let distance = distanceToEnd(scrollView)
        let step = max(abs(distance) * (1 - exp(-Self.glideRate * (link.targetTimestamp - link.timestamp))), 1 / scrollView.traitCollection.displayScale)
        isGliding = true
        defer { isGliding = false }
        if UIAccessibility.isReduceMotionEnabled || abs(distance) > scrollView.bounds.height || step >= abs(distance) {
            scrollView.contentOffset.y = endOffset(scrollView)
            stopGliding()
        } else {
            scrollView.contentOffset.y += distance < 0 ? -step : step
        }
    }

    private func stopGliding() {
        displayLink?.invalidate()
        displayLink = nil
    }

    private func endOffset(_ scrollView: UIScrollView) -> CGFloat {
        let inset = scrollView.adjustedContentInset
        return max(-inset.top, scrollView.contentSize.height - scrollView.bounds.height + inset.bottom)
    }

    private func distanceToEnd(_ scrollView: UIScrollView) -> CGFloat {
        endOffset(scrollView) - scrollView.contentOffset.y
    }
}

/// Hands the scroll view around it to the follower.
private struct VegaScrollProbe: UIViewRepresentable {
    let follower: VegaScrollFollower

    func makeUIView(context: Context) -> ProbeView { ProbeView(follower: follower) }
    func updateUIView(_ view: ProbeView, context: Context) {}

    final class ProbeView: UIView {
        private let follower: VegaScrollFollower

        init(follower: VegaScrollFollower) {
            self.follower = follower
            super.init(frame: .zero)
            isUserInteractionEnabled = false
        }

        @available(*, unavailable) required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard window != nil else { return follower.detach() }
            let ancestors = sequence(first: self as UIView, next: \.superview)
            if let scrollView = ancestors.lazy.compactMap({ $0 as? UIScrollView }).first { follower.attach(to: scrollView) }
        }
    }
}

private struct VegaJumpButton: View {
    @ObservedObject var follower: VegaScrollFollower
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Button(action: follower.jumpToEnd) {
            Image(systemName: "arrow.down")
                .font(.body.weight(.semibold))
                .foregroundColor(.primary)
                .frame(width: 44, height: 44)
                .background(Circle().fill(Color(.secondarySystemFill)))
        }
        .buttonStyle(.plain)
        .padding(.trailing, 16)
        .opacity(follower.following ? 0 : 1)
        .allowsHitTesting(!follower.following)
        .accessibilityHidden(follower.following)
        .accessibilityLabel(Text("En son mesaja in"))
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.18), value: follower.following)
    }
}

/// The conversation with job rows in time order. It scrolls behind the bars above and below it, which lie in its
/// safe area, and fades out before it reaches them.
private struct VegaTranscriptList: View {
    @ObservedObject var model: VegaCallModel
    let follower: VegaScrollFollower
    /// The first and last rows rest clear of the fades.
    private static let fadeHeight: CGFloat = 28

    var body: some View {
        let items = VegaTimelineItem.build(lines: model.transcript, jobs: model.jobs)
        let lastVegaID = model.transcript.last(where: { !$0.isUser })?.id
        ScrollView {
            LazyVStack(spacing: 8) {
                ForEach(items) { item in
                    switch item {
                    case .line(let line):
                        VegaTranscriptRow(
                            line: line,
                            speaking: line.id == lastVegaID && model.avatarState == .speaking
                        )
                    case .job(let job):
                        VegaJobRow(job: job, onOpen: { model.open(job) }, onShow: { model.show(job) })
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, Self.fadeHeight)
            .background(VegaScrollProbe(follower: follower))
        }
        .background(GeometryReader { geometry in
            Color.clear
                .onChange(of: geometry.safeAreaInsets) { _ in follower.settle() }
                .onChange(of: geometry.size) { _ in follower.settle() }
        })
        .mask {
            VStack(spacing: 0) {
                LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: .bottom).frame(height: Self.fadeHeight)
                Color.black
                LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom).frame(height: Self.fadeHeight)
            }
        }
    }
}

/// A compact job row in the conversation: title, host, status and running time, with Open and Show.
/// While the job waits on a question or permission the row is tinted and drops the buttons; the question
/// itself shows under the conversation.
private struct VegaJobRow: View {
    let job: VegaJob
    let onOpen: () -> Void
    let onShow: () -> Void

    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    Image(systemName: "terminal").font(.caption).foregroundColor(.secondary)
                    Text(job.title).font(.subheadline.weight(.medium)).lineLimit(1)
                    Spacer(minLength: 4)
                    Text(job.hostLabel)
                        .font(.caption2)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(RoundedRectangle(cornerRadius: 4).fill(Color(.tertiarySystemFill)))
                }
                HStack(spacing: 8) {
                    Label(statusText, systemImage: statusSymbol)
                        .labelStyle(.titleAndIcon)
                        .foregroundColor(statusColor)
                        .lineLimit(1)
                    TimelineView(.periodic(from: .now, by: 1)) { timeline in
                        Text(elapsed(now: timeline.date)).monospacedDigit().foregroundColor(.secondary)
                    }
                    Spacer(minLength: 4)
                    if job.pending == nil {
                        Button("Aç", action: onOpen)
                        Button("Göster", action: onShow)
                    }
                }
                .font(.caption)
                .buttonStyle(.borderless)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(background))
            Spacer(minLength: 48)
        }
        .accessibilityElement(children: .contain)
    }

    private var background: Color {
        guard let item = job.pending else { return Color(.secondarySystemBackground) }
        return (item.irreversible ? Color.red : Color.orange).opacity(0.15)
    }

    private var statusText: String {
        switch job.status {
        case "waiting": return String(localized: "seni bekliyor")
        case "done": return String(localized: "bitti")
        case "error": return String(localized: "hata")
        default: return String(localized: "çalışıyor")
        }
    }

    private var statusSymbol: String {
        switch job.status {
        case "done": return "checkmark"
        case "error": return "xmark"
        default: return "circle.fill"
        }
    }

    private var statusColor: Color {
        switch job.status {
        case "waiting": return .orange
        case "error": return .red
        case "done": return .secondary
        default: return .blue
        }
    }

    private func elapsed(now: Date) -> String {
        guard let startedAt = job.startedAt else { return "" }
        let end = job.endedAt ?? now.timeIntervalSince1970 * 1000
        let seconds = max(0, Int((end - startedAt) / 1000))
        if seconds < 60 { return String(localized: "\(seconds) sn") }
        if seconds < 3600 { return String(localized: "\(seconds / 60) dk") }
        return String(localized: "\(seconds / 3600) sa \(seconds / 60 % 60) dk")
    }
}

/// Lines already revealed once, so a row LazyVStack recreates does not type its text again.
@MainActor private var vegaRevealedLines = Set<String>()

private struct VegaFadingLetters {
    let start: Int
    let end: Int
    let appeared: Date
}

private struct VegaTranscriptRow: View {
    let line: VegaTranscriptLine
    let speaking: Bool
    @State private var shown: Double = 0
    /// The letters still fading in, in groups that appeared together, and the time they are drawn at.
    @State private var fading: [VegaFadingLetters] = []
    @State private var clock = Date()
    @State private var finished = false
    @State private var rowWidth: CGFloat = 0
    @State private var textSize = CGSize.zero
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private static let sideGap: CGFloat = 48
    private static let spacing: CGFloat = 8
    private static let textInset: CGFloat = 12
    /// iOS moves a word down so the last line never holds just one, and back up when the next word comes. Zero-width
    /// spaces at the end switch that off, so written words stay on their line.
    private static let keepsLines = "\u{200B}\u{200B}\u{200B}\u{200B}"
    private static let fadeSeconds: TimeInterval = 0.22

    var body: some View {
        HStack(spacing: Self.spacing) {
            if line.isUser { Spacer(minLength: Self.sideGap) }
            VStack(alignment: line.isUser ? .trailing : .leading, spacing: 2) {
                if let tag = sourceTag {
                    HStack(spacing: 4) {
                        Text(tag)
                        if line.isFlagged {
                            Image(systemName: "exclamationmark.triangle.fill").foregroundColor(.orange)
                        }
                    }
                    .font(.caption2)
                    .foregroundColor(.secondary)
                }
                revealedText
                    .font(line.role == "narrator" ? .footnote : .body)
                    .foregroundColor(textColor)
                    .padding(.horizontal, Self.textInset)
                    .padding(.vertical, 8)
                    .background(line.isUser ? Color.accentColor.opacity(0.18) : Color(.secondarySystemBackground))
                    .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
            }
            if !line.isUser { Spacer(minLength: Self.sideGap) }
        }
        .background(sizeReader { rowWidth = $0.width })
        .accessibilityElement(children: .combine)
        .task(id: [line.text, String(line.final)]) { await reveal() }
    }

    /// One colour from the first interim to the final text, so finishing a line is not a jump.
    private var textColor: Color { line.role == "narrator" ? .secondary : .primary }

    private var animates: Bool {
        line.streamed && !reduceMotion && !finished && !vegaRevealedLines.contains(line.id)
    }

    @ViewBuilder private var revealedText: some View {
        if animates {
            // The text wraps at the full width and only the frame around it grows, so letters and bubble move together.
            (rowWidth > 0 ? growingText : Text(""))
                .fixedSize(horizontal: false, vertical: true)
                .background(sizeReader { size in withAnimation(.easeOut(duration: 0.18)) { textSize = size } })
                .frame(width: max(0, rowWidth - Self.sideGap - Self.spacing - 2 * Self.textInset), alignment: .leading)
                .frame(width: textSize.width, height: textSize.height, alignment: .topLeading)
        } else {
            Text(line.text + Self.keepsLines)
        }
    }

    /// The rest of the word being revealed is laid out unseen, so a word never starts on one line and hops to the next.
    private var growingText: Text {
        let characters = Array(line.text)
        let count = min(Int(shown), characters.count)
        let settled = min(fading.first?.start ?? count, count)
        let wordEnd = characters[count...].firstIndex(where: \.isWhitespace) ?? characters.count
        return Text(String(characters[..<settled]))
            + fading.reduce(Text("")) { text, group in
                let letters = String(characters[min(group.start, count)..<min(group.end, count)])
                return text + Text(letters).foregroundColor(textColor.opacity(min(1, clock.timeIntervalSince(group.appeared) / Self.fadeSeconds)))
            }
            + Text(String(characters[count..<wordEnd]) + Self.keepsLines).foregroundColor(.clear)
    }

    private func sizeReader(_ onSize: @escaping (CGSize) -> Void) -> some View {
        GeometryReader { geometry in
            Color.clear
                .onAppear { onSize(geometry.size) }
                .onChange(of: geometry.size) { onSize($0) }
        }
    }

    /// Runs until every letter is out and has finished its own fade, so a line that ends or pauses is left fully drawn.
    /// Concatenated `Text` can not move single letters, so iOS keeps the web's fade and leaves out its slide.
    private func reveal() async {
        guard animates else { return }
        let target = line.text.count
        var last = Date()
        while Int(shown) < target || !fading.isEmpty {
            try? await Task.sleep(nanoseconds: 16_000_000)
            if Task.isCancelled { return }
            let now = Date()
            let before = Int(shown)
            shown = Self.nextRevealLength(shown, target: Double(target), elapsed: now.timeIntervalSince(last), spoken: speaking || line.isUser || !line.final)
            fading.removeAll { now.timeIntervalSince($0.appeared) >= Self.fadeSeconds }
            if Int(shown) > before { fading.append(VegaFadingLetters(start: before, end: Int(shown), appeared: now)) }
            clock = now
            last = now
        }
        guard line.final else { return }
        vegaRevealedLines.insert(line.id)
        finished = true
    }

    /// Same pacing as the web: spoken text chases the voice transcript within 0.35 s; written text flows at 40
    /// characters a second and never takes longer than 6 s.
    private static func nextRevealLength(_ shown: Double, target: Double, elapsed: TimeInterval, spoken: Bool) -> Double {
        if shown >= target { return target }
        let gap = target - shown
        let perSecond = spoken ? gap / 0.35 : max(40, target / 6)
        return min(target, shown + max(1, perSecond * elapsed))
    }

    private var sourceTag: String? {
        if line.isUser { return nil }
        switch line.source {
        case "manager": return String(localized: "Yönetici")
        case "narrator": return String(localized: "Anlatıcı")
        case "system": return String(localized: "Sistem")
        case "gemini": return "Vega"
        default: return line.isFlagged ? "Vega" : nil
        }
    }
}

/// A picture full screen (swipe down to close) or a video in the system player.
private struct VegaMediaView: View {
    let media: VegaMedia
    let url: URL?
    let onClose: () -> Void
    @State private var dragOffset: CGFloat = 0
    @State private var player: AVPlayer?

    var body: some View {
        ZStack(alignment: .topTrailing) {
            Color.black.ignoresSafeArea()
            content
                .offset(y: max(dragOffset, 0))
                .gesture(
                    DragGesture()
                        .onChanged { dragOffset = $0.translation.height }
                        .onEnded { value in
                            if value.translation.height > 120 { onClose() } else { withAnimation { dragOffset = 0 } }
                        }
                )
            Button(action: onClose) {
                Image(systemName: "xmark.circle.fill")
                    .font(.title)
                    .symbolRenderingMode(.hierarchical)
                    .foregroundColor(.white)
            }
            .padding()
            .accessibilityLabel(Text("Kapat"))
        }
        .overlay(alignment: .bottom) {
            if let caption = media.caption, !caption.isEmpty {
                Text(caption)
                    .font(.footnote)
                    .foregroundColor(.white)
                    .padding()
            }
        }
    }

    @ViewBuilder private var content: some View {
        if let url {
            if media.isVideo {
                VideoPlayer(player: player)
                    .onAppear {
                        player = AVPlayer(url: url)
                        player?.play()
                    }
                    .onDisappear { player?.pause() }
            } else {
                AsyncImage(url: url) { phase in
                    switch phase {
                    case .success(let image): image.resizable().scaledToFit()
                    case .failure: Label("Görsel açılamadı", systemImage: "photo").foregroundColor(.white)
                    default: ProgressView().tint(.white)
                    }
                }
            }
        } else {
            Label("Görsel açılamadı", systemImage: "photo").foregroundColor(.white)
        }
    }
}
