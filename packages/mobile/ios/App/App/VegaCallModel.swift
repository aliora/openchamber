import Foundation
import LocalAuthentication
import UIKit

/// What the avatar shows; `thinking` also covers Vega listening while a job runs and nobody speaks.
enum VegaAvatarState {
    case asleep, listening, thinking, speaking
}

/// The approval sheet: one permission card with Approve, Deny and Always approve; Face ID confirms both approvals.
struct VegaApproval: Equatable {
    enum Phase {
        case idle
        case authenticating
        /// Face ID was cancelled or failed; the buttons try again.
        case retry
        /// The device has no passcode or biometrics and the action is irreversible: it can only be denied.
        case passcodeRequired
        case approved
    }

    let item: VegaPendingItem
    let hostLabel: String?
    let canAlwaysApprove: Bool
    /// Which of the two approve buttons was pressed last.
    var always = false
    var phase: Phase = .idle
}

/// The native Vega call: the broker connection, the microphone gate and everything the screen shows.
@MainActor
final class VegaCallModel: ObservableObject {
    private static let transcriptLimit = 200
    private static let activityLimit = 4
    private static let listeningLevelFloor: Float = 0.02

    @Published private(set) var connection: VegaConnection = .connecting
    @Published private(set) var voiceState: VegaVoiceState = .asleep
    @Published private(set) var voiceAvailable = true
    @Published private(set) var reason: String?
    @Published private(set) var transcript: [VegaTranscriptLine] = []
    @Published private(set) var jobs: [VegaJob] = []
    @Published private(set) var pending: VegaPendingItem?
    @Published private(set) var activities: [VegaActivity] = []
    @Published var media: VegaMedia?
    @Published private(set) var autoApprove = false
    @Published private(set) var autoApproveUntil: Date?
    @Published private(set) var micOn = true
    @Published private(set) var micDenied = false
    @Published private(set) var speakerMuted = false
    @Published private(set) var micLevel: Float = 0
    @Published private(set) var outputLevel: Float = 0
    @Published private(set) var errorMessage: String?
    @Published private(set) var approval: VegaApproval?

    let hostLabel: String
    private let transport: VegaTransport
    private let audio: VegaAudioEngine?
    private let clientId: String
    private let mediaBase: URL?
    /// Renewed with the endpoint on a reconnect, so a picture opened after sleep does not carry an expired token.
    var urlToken: String?
    let pageTemplates: VegaPageTemplates?
    private let onShow: (VegaShowRequest) -> Void
    private let onEnd: () -> Void

    private var grantAvailable = false
    private var detector = VegaSpeechDetector()
    private var preRoll = VegaPreRoll()
    private var waking = false
    /// The last state the server sent; nil until the first one, when opening the screen starts the call.
    private var lastServerState: VegaVoiceState?
    private var handledItems: Set<String> = []
    private var authContext: LAContext?
    private var errorWork: DispatchWorkItem?
    private var activeObserver: NSObjectProtocol?
    private var ended = false

    init(
        transport: VegaTransport,
        audio: VegaAudioEngine?,
        clientId: String,
        hostLabel: String,
        mediaBase: URL?,
        urlToken: String?,
        pageTemplates: VegaPageTemplates?,
        onShow: @escaping (VegaShowRequest) -> Void,
        onEnd: @escaping () -> Void
    ) {
        self.transport = transport
        self.audio = audio
        self.clientId = clientId
        self.hostLabel = hostLabel
        self.mediaBase = mediaBase
        self.urlToken = urlToken
        self.pageTemplates = pageTemplates
        self.onShow = onShow
        self.onEnd = onEnd
    }

    var avatarState: VegaAvatarState {
        guard connection == .open else { return .asleep }
        switch voiceState {
        case .asleep, .connecting: return .asleep
        case .speaking: return .speaking
        case .thinking: return .thinking
        case .listening:
            if audio?.player.isPlaying == true { return .speaking }
            let jobRunning = jobs.contains(where: \.isRunning)
            return jobRunning && micLevel < Self.listeningLevelFloor ? .thinking : .listening
        }
    }

    var avatarLevel: Float {
        switch avatarState {
        case .speaking: return outputLevel
        case .listening: return micOn ? micLevel : 0
        case .asleep, .thinking: return 0
        }
    }

    // MARK: - Lifecycle

    func start() {
        transport.onConnection = { [weak self] connection in self?.connectionChanged(connection) }
        transport.onText = { [weak self] text in
            guard let message = VegaServerMessage.parse(text) else { return }
            self?.handle(message)
        }
        transport.onBinary = { [weak self] frame in self?.audio?.player.enqueue(frame) }
        audio?.player.onLevel = { [weak self] level in self?.outputLevel = level }
        audio?.onSegment = { [weak self] segment, level in self?.handleSegment(segment, level: level) }
        activeObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main
        ) { [weak self] _ in
            Task { @MainActor in self?.becameActive() }
        }
        transport.start()
        startAudio()
    }

    private func becameActive() {
        audio?.recoverIfNeeded()
        transport.resume()
    }

    func end() {
        guard !ended else { return }
        ended = true
        if let activeObserver { NotificationCenter.default.removeObserver(activeObserver) }
        authContext?.invalidate()
        transport.send(text: VegaClientMessage.sleep.json)
        audio?.stop()
        transport.stop()
        onEnd()
    }

    private func startAudio() {
        guard let audio else { return }
        VegaAudioEngine.requestMicrophone { [weak self] granted in
            guard let self, !self.ended else { return }
            self.micDenied = !granted
            self.micOn = granted
            do {
                try audio.start()
            } catch {
                self.showError(String(localized: "Ses başlatılamadı: \(error.localizedDescription)"))
            }
            if granted { self.requestWake() }
        }
    }

    private func connectionChanged(_ next: VegaConnection) {
        connection = next
        guard next == .open else {
            voiceState = .asleep
            // A wake sent on the dropped socket never gets its answer; left set it would block the next one,
            // and the old server only streams Vega's voice to the client that woke it.
            waking = false
            // Its end would go unheard; what was answered comes back with the saved history.
            transcript.removeAll { $0.isUser && !$0.final }
            return
        }
        transport.send(text: VegaClientMessage.hello(clientId: clientId).json)
        guard !micDenied, lastServerState != .asleep else { return }
        requestWake(rejoin: lastServerState != nil)
        if !micOn { transport.send(text: VegaClientMessage.mic(on: false).json) }
    }

    private func requestWake(rejoin: Bool = false) {
        guard connection == .open, voiceState == .asleep, !waking else { return }
        waking = true
        transport.send(text: VegaClientMessage.wake(rejoin: rejoin).json)
    }

    // MARK: - Controls

    /// Mutes or opens the microphone and nothing else: the call, Vega's voice and the jobs go on.
    func toggleMic() {
        guard !micDenied else { return }
        micOn.toggle()
        if micOn {
            detector.reset()
            transport.send(text: VegaClientMessage.mic(on: true).json)
            requestWake()
        } else {
            transport.send(text: VegaClientMessage.mic(on: false).json)
            _ = preRoll.drain()
            waking = false
            micLevel = 0
        }
    }

    func toggleSpeaker() {
        speakerMuted.toggle()
        audio?.player.muted = speakerMuted
    }

    /// Cuts Vega off mid-sentence, like the web stop button.
    func interrupt() {
        guard voiceState == .speaking || audio?.player.isPlaying == true else { return }
        audio?.player.flush()
        transport.send(text: VegaClientMessage.interrupt.json)
    }

    func revokeAutoApprove() {
        transport.send(text: VegaClientMessage.revoke.json)
    }

    func answer(_ item: VegaPendingItem, text: String) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        if !transport.send(text: VegaClientMessage.answer(item, text: trimmed).json) {
            showError(String(localized: "Bağlantı yok."))
        }
    }

    /// Opens the job's session in the app underneath, the way a `show` from the server does.
    func open(_ job: VegaJob) {
        onShow(VegaShowRequest(jobId: job.id, sessionId: job.sessionId, hostId: job.hostId))
    }

    /// Asks Vega to show what the job did, like the web Show button.
    func show(_ job: VegaJob) {
        if !transport.send(text: VegaClientMessage.text(String(localized: "\"\(job.title)\" ne yaptı, göster.")).json) {
            showError(String(localized: "Bağlantı yok."))
        }
    }

    func mediaURL(_ media: VegaMedia) -> URL? {
        guard var components = URLComponents(string: media.url) else { return nil }
        if components.scheme == nil, let mediaBase, let resolved = URL(string: media.url, relativeTo: mediaBase) {
            components = URLComponents(url: resolved, resolvingAgainstBaseURL: true) ?? components
        }
        var query = components.queryItems ?? []
        if let urlToken, !urlToken.isEmpty, !query.contains(where: { $0.name == "oc_url_token" }) {
            query.append(URLQueryItem(name: "oc_url_token", value: urlToken))
            components.queryItems = query
        }
        return components.url
    }

    // MARK: - Microphone gate

    private func handleSegment(_ segment: Data, level: Float) {
        guard micOn else { return }
        micLevel = level
        // The server flips back to listening before queued voice has played, so the speaker decides:
        // its echo must not reach Gemini as the user cutting in.
        let vegaAudible = voiceState == .speaking || (audio?.player.isPlaying ?? false)
        let speech = detector.push(level: level, strict: vegaAudible)
        if isListening(voiceState) {
            if !vegaAudible || speech { transport.send(binary: segment) }
            return
        }
        preRoll.push(segment, waking: waking)
        if speech && voiceState == .asleep { requestWake() }
    }

    private func isListening(_ state: VegaVoiceState) -> Bool {
        state == .listening || state == .thinking || state == .speaking
    }

    // MARK: - Server messages

    private func handle(_ message: VegaServerMessage) {
        switch message {
        case .state(let state):
            voiceState = state.state
            lastServerState = state.state
            voiceAvailable = state.voiceAvailable
            reason = state.reason
            grantAvailable = state.grantAvailable ?? false
            autoApprove = state.autoApprove ?? false
            autoApproveUntil = autoApprove ? state.autoApproveExpiresInMs.map { Date().addingTimeInterval($0 / 1000) } : nil
            if isListening(state.state) {
                waking = false
                for segment in preRoll.drain() { transport.send(binary: segment) }
            } else if state.state == .asleep {
                waking = false
            }
        case .transcript(let line):
            applyTranscript(line)
        case .history(let lines):
            applyHistory(lines)
        case .jobs(let next):
            jobs = next
        case .jobStep(let jobId, let step):
            guard let index = jobs.firstIndex(where: { $0.id == jobId }) else { return }
            jobs[index].step = step
        case .pending(let item):
            pending = item
            pendingChanged(item)
        case .show(let request):
            onShow(request)
        case .error(let text, let itemId):
            showError(text)
            if let itemId { replyFailed(itemId) }
        case .audioFlush:
            audio?.player.flush()
        case .activity(let activity):
            activities = Array((activities + [activity]).suffix(Self.activityLimit))
        case .media(let next):
            media = next
        }
    }

    private func applyTranscript(_ line: VegaTranscriptLine) {
        // The server withdraws words it showed live but will not answer by finishing the line empty.
        if line.isUser && line.final && line.text.isEmpty {
            transcript.removeAll { $0.id == line.id }
            return
        }
        var line = line
        line.streamed = true
        if let index = transcript.firstIndex(where: { $0.id == line.id }) {
            line.at = transcript[index].at ?? line.at
            transcript[index] = line
            return
        }
        transcript = Array((transcript + [line]).suffix(Self.transcriptLimit))
    }

    /// The server's saved lines replace every finished line; a line still being spoken stays after them.
    private func applyHistory(_ lines: [VegaTranscriptLine]) {
        let ids = Set(lines.map(\.id))
        let live = transcript.filter { !$0.final && !ids.contains($0.id) }
        transcript = Array((lines + live).suffix(Self.transcriptLimit))
    }

    private func showError(_ text: String) {
        errorMessage = text
        errorWork?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.errorMessage = nil }
        errorWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 4, execute: work)
    }

    // MARK: - Approval

    private func pendingChanged(_ item: VegaPendingItem?) {
        if let current = approval, current.item.id != item?.id {
            authContext?.invalidate()
            if current.phase != .approved { approval = nil }
        }
        guard let item, item.isPermission, !handledItems.contains(item.id), approval?.item.id != item.id else { return }
        let host = jobs.first { $0.id == item.jobId }?.hostLabel
        approval = VegaApproval(item: item, hostLabel: host, canAlwaysApprove: item.approvalType != nil && grantAvailable)
    }

    /// The server could not save or send the answer: the request still waits, so its card comes back.
    private func replyFailed(_ itemId: String) {
        guard handledItems.remove(itemId) != nil else { return }
        if var current = approval, current.item.id == itemId {
            current.phase = .retry
            approval = current
        } else {
            pendingChanged(pending)
        }
    }

    /// A fresh context every time with no reuse window, so one glance never approves two cards.
    func authenticate(always: Bool) {
        guard var current = approval, current.phase == .idle || current.phase == .retry else { return }
        let context = LAContext()
        context.touchIDAuthenticationAllowableReuseDuration = 0
        current.always = always
        current.phase = .authenticating
        approval = current
        authContext = context
        let itemId = current.item.id
        let reason = current.item.irreversible
            ? String(localized: "Geri dönüşsüz işlemi onayla: \(current.item.title)")
            : String(localized: "Vega'nın isteğini onayla: \(current.item.title)")
        // No canEvaluatePolicy pre-check: it reports false transiently (right after unlock, before the app is fully
        // in front), which would skip Face ID. Only on a device without a passcode is the button press itself enough.
        context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { success, error in
            DispatchQueue.main.async { [weak self] in
                guard let self, var latest = self.approval, latest.item.id == itemId else { return }
                if success {
                    self.approve(latest, method: .faceid)
                } else if (error as? LAError)?.code == .passcodeNotSet {
                    if latest.item.irreversible {
                        latest.phase = .passcodeRequired
                        self.approval = latest
                    } else {
                        self.approve(latest, method: .button)
                    }
                } else {
                    latest.phase = .retry
                    self.approval = latest
                }
            }
        }
    }

    private func approve(_ current: VegaApproval, method: VegaGrantMethod) {
        let message: VegaClientMessage = current.always
            ? .approveAlways(current.item, method: method)
            : .approve(current.item, approved: true)
        guard transport.send(text: message.json) else {
            var retry = current
            retry.phase = .retry
            approval = retry
            showError(String(localized: "Bağlantı yok, onay gönderilemedi."))
            return
        }
        handledItems.insert(current.item.id)
        var approved = current
        approved.phase = .approved
        approval = approved
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        let itemId = current.item.id
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.1) { [weak self] in
            if self?.approval?.item.id == itemId, self?.approval?.phase == .approved { self?.approval = nil }
        }
    }

    func deny() {
        guard let current = approval, current.phase != .approved else { return }
        authContext?.invalidate()
        handledItems.insert(current.item.id)
        approval = nil
        transport.send(text: VegaClientMessage.approve(current.item, approved: false).json)
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
    }
}
