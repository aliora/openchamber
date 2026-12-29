import AVFoundation
import Foundation
import Observation
import UIKit

enum AvatarState {
    case asleep, listening, thinking, speaking, napping
}

extension CallPhase {
    init(_ avatar: AvatarState, isWaiting: Bool, hasWork: Bool) {
        self = switch avatar {
        case .asleep: .connecting
        case .speaking: .speaking
        case .napping: .napping
        case .listening where isWaiting, .thinking where isWaiting: .waiting
        case .listening: .listening
        case .thinking: hasWork ? .working : .thinking
        }
    }
}

/// The talk with Vega, typed or spoken: what the screen shows and what the user can do.
@MainActor @Observable
final class Conversation {
    private static let noticeTime = Duration.seconds(4)
    private static let chatNoticeTime = Duration.seconds(8)
    private static let recentVoice: Float = 0.02
    /// A noisy place must not make Vega ask over and over.
    private static let askToRepeatPause: TimeInterval = 15
    private static let askToRepeatRecording = Bundle.main.url(forResource: "ask-to-repeat", withExtension: "pcm").flatMap { try? Data(contentsOf: $0) }

    private(set) var chat = Chat()
    /// Nil with a host that has only one.
    private(set) var chats: [ChatRow]?
    private(set) var chatNotice: ChatNotice?
    private(set) var isInCall = false
    private(set) var voice = VoiceState.asleep
    private(set) var isMuted = false
    private(set) var isSpeakerOff = false
    /// Vega speaks and the microphone would hear only her, so what the user says now is lost.
    private(set) var isDeaf = false
    private(set) var isMicrophoneDenied = false
    private(set) var micLevel: Float = 0
    private(set) var voiceLevel: Float = 0
    private(set) var hosts: [SessionHost] = []
    /// The session opened in the list.
    private(set) var panel: SessionPanel? { didSet { reportScreen() } }
    /// The session opened as a full screen, instead of the panel.
    var session: SessionChat? { sessions.last }
    /// That one with the sessions it was opened from under it. Only the last one is watched.
    private(set) var sessions: [SessionChat] = [] { didSet { reportScreen() } }
    /// Silent about a drop: the message itself shows that it waits.
    @ObservationIgnored private(set) lazy var sessionOutbox = SessionOutbox(drafts: DraftStore.load()) { [media] in
        try await media.patiently($0)
    } send: { [weak self] in self?.connection.send($0) ?? false }
    /// What the machines offer for a session; empty with a host that does not tell.
    @ObservationIgnored private(set) lazy var offers = SessionOffers { [weak self] in self?.connection.send($0) ?? false }
    /// False with a host that cannot start a session for the phone.
    private(set) var canStartSessions = false
    /// The session being put together. It stays when its sheet closes, until the machine has made it.
    private(set) var newSession: NewSession?
    /// The sheet of `newSession` is open.
    private(set) var isStartingSession = false
    /// Nil with a host that cannot send notices to the phone.
    private(set) var notices: NoticeChoices?
    /// Which of the two main pages is under everything.
    var page = HomePage.vega
    /// Counts the tapped notices that led somewhere.
    private(set) var visits = 0
    /// The words of a job that never reached its machine, on their way back to the field.
    var draft: String?
    /// Counts the answers that arrived from an opened session.
    private(set) var answeredInPanel = 0
    /// False with a host that cannot open a session yet.
    private(set) var canOpenSessions = false
    /// False with a host that shows a session only in the panel.
    private(set) var canChatWithSessions = false
    /// Until the server has told what it can do, only the phone's own copies can be shown.
    private var knowsServer = false
    @ObservationIgnored private let storedChats: StoredChats
    /// What a job asks.
    private(set) var question: PendingItem?
    /// What Vega itself asks in this chat.
    private(set) var ownQuestion: PendingItem?
    /// The card whose answer went out and is not confirmed yet.
    private(set) var answeredId: String?
    var questions: [PendingItem] { [question, ownQuestion].compactMap { $0 } }
    private(set) var notice: String?
    /// Why Vega cannot speak, in the host's words.
    private(set) var voiceProblem: String?
    /// Which services hear and speak instead of the first choice, and why.
    var voiceNote: String? {
        let notes = [voiceStages?.hearing == nil ? nil : hearingNote, voiceStages?.speech?.note].compactMap { $0 }
        return notes.isEmpty ? nil : notes.joined(separator: "\n")
    }
    private var voiceStages: VoiceStages?
    private var hearingNote: String?
    let approval: Approval
    let phone = PhoneDesk()
    let connection: Connection
    @ObservationIgnored private(set) lazy var directory = SessionDirectory(stored: SessionStore.load()) { [weak self] in
        self?.connection.send($0) ?? false
    } tell: { [weak self] in self?.tell($0) }
    let dictation = DictationModel()
    let media: MediaLibrary
    let reviews: Reviews
    let player = MediaPlayer()
    let outbox: Outbox
    /// False with a host that cannot take files yet.
    private(set) var canSendFiles = false
    /// Set while Vega naps, on every device alike.
    private(set) var nap: Nap? {
        didSet {
            napEar.isNapping = nap != nil
            if nap != nil { keepSoundHere() }
        }
    }
    /// False with a host that does not know the nap yet.
    private(set) var canNap = false

    @ObservationIgnored private let listener = Listener()
    @ObservationIgnored private let hearingAddress: HearingAddress
    @ObservationIgnored private let audio = CallAudio()
    @ObservationIgnored private let notification = CallNotification()
    @ObservationIgnored private var spoken = SpokenTurns()
    @ObservationIgnored private var napNotes = NapNotes()
    @ObservationIgnored private var takesNapNotes = false
    @ObservationIgnored private var napEar = NapEar()
    @ObservationIgnored private var lastAskedToRepeat = Date.distantPast
    @ObservationIgnored private var noticeTimer: Task<Void, Never>?
    @ObservationIgnored private var chatNoticeTimer: Task<Void, Never>?
    private var activeChatId: String?
    /// The history that comes next is of another chat.
    @ObservationIgnored private var isSwitching = false
    @ObservationIgnored private var isInForeground = true { didSet { reportScreen() } }
    /// A tap comes before the line is there.
    @ObservationIgnored private var tapped: SealedNotice.Target?
    /// The host answers a wake with a state other than asleep; until then asleep does not mean that it hung up.
    @ObservationIgnored private var isAwake = false
    /// The history comes before the first state and tells which sentences had arrived.
    @ObservationIgnored private var mustResend = false
    /// Whether this line has told the host where the phone is and what it shows.
    @ObservationIgnored private var isRegistered = false

    init(host: PairedHost, approval: Approval? = nil, storedChats: StoredChats = StoredChats()) {
        self.storedChats = storedChats
        let connection = Connection(host: host)
        self.connection = connection
        let media = MediaLibrary { try await connection.http($0) }
        self.media = media
        reviews = Reviews { try await connection.http($0) }
        outbox = Outbox { try await media.patiently($0) }
        hearingAddress = HearingAddress { [weak connection] in connection?.send(.hearingToken(id: $0)) ?? false }
        PickedFile.discardAll()
        self.approval = approval ?? Approval()
        chat.restore(ChatStore.load())
        self.approval.send = { [weak self] in self?.send($0) ?? false }
        directory.onDelete = { [storedChats] in storedChats.remove($0) }
        phone.send = { [weak connection] in connection?.send(.phoneResult($0)) }
        player.isInCall = { [weak self] in self?.isInCall ?? false }
        connection.onOpen = { [weak self] in self?.opened() }
        // From here on the lists are all there is, also when the app never reaches the background.
        connection.onDrop = { [weak self] in self.map { SessionStore.save($0.directory.machines) } }
        connection.onFrame = { [weak self] in self?.receive($0) }
        audio.onChunk = { [weak self] in self?.hear($0) }
        audio.isMidTurn = { [weak self] in self.map { $0.voice == .speaking && $0.isOnline && !$0.isSpeakerOff } ?? false }
        audio.onDeaf = { [weak self] in self?.deafnessChanged($0) }
        audio.player.onLevel = { [weak self] in self?.voiceLevel = $0 }
        let services = ServiceHearing(isAllowed: { [weak self] in self?.mayUseServices ?? false }, open: { [hearingAddress, weak connection] stage, id in
            switch stage {
            case .elevenLabs: ScribeEar { try await hearingAddress.spend() }
            case .google: HostEar(id: id) { connection?.send($0) ?? false }
            }
        })
        services.onNote = { [weak self] in self?.hearingNote = $0 }
        listener.services = services
        listener.onEvent = { [weak self] in self?.heard($0) }
        CallButtons.toggleMicrophone = { [weak self] in self?.toggleMute() }
        CallButtons.silence = { [weak self] in self?.interrupt() }
        CallButtons.end = { [weak self] in self?.endCall() }
        CallButtons.wake = { [weak self] in self?.setNap(false) }
    }

    /// The host has none when it is set to hear on its own machine only.
    private var mayUseServices: Bool { napEar.isAwake && isOnline && voiceStages?.hearing != nil }
    /// Nothing more of what is being said goes to a service, and none is made ready.
    private func keepSoundHere() {
        listener.services?.cancel()
        hearingAddress.stop()
    }

    private var isWorking: Bool { voice == .thinking || chat.currentWork != nil || (chat.cards == nil && chat.jobs.contains { $0.status == "running" }) }
    private var isWaiting: Bool { question != nil || approval.item != nil || chat.currentWork?.status == .waiting }
    var isVegaAudible: Bool { audio.player.isAudible }
    var isOnline: Bool { connection.status == .online }
    var activeChat: ChatRow? { chats?.first { $0.id == activeChatId } }
    var isAnotherChatWaiting: Bool { chats?.contains { $0.state == .waiting && $0.id != activeChatId } ?? false }
    var workCount: WorkCount { WorkCount(cards: chat.cards ?? [], hosts: hosts.asking(for: reviews.board)) }
    /// The session behind `workCount` when it is the only one that waits.
    var onlyWaiting: SessionPlace? { workCount.waiting == 1 ? hosts.asking(for: reviews.board).onlyWaiting : nil }

    var phase: CallPhase { CallPhase(avatar, isWaiting: isWaiting, hasWork: chat.currentWork != nil) }

    /// What goes on during the nap and when it ends.
    var napDetail: String? {
        let parts = [workCount.napLabel, nap?.end.map { "\($0.formatted(date: .omitted, time: .shortened)) uyanır" }].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    private var notificationState: CallActivity.ContentState {
        if phase == .napping { return CallActivity.ContentState(phase: .napping, isMuted: isMuted, napDetail: napDetail) }
        return CallActivity.ContentState(phase: phase, isMuted: isMuted, isDeaf: isDeaf, work: chat.currentWork.map {
            CallActivity.Work(title: CallActivity.publicStep($0.title) ?? "Bir iş sürüyor", step: $0.currentStep.flatMap { CallActivity.publicStep($0.text) },
                              stepCount: $0.stepCount, startedAt: $0.started)
        })
    }

    var avatar: AvatarState {
        guard isInCall, connection.status == .online else { return .asleep }
        if audio.player.isAudible || isDeaf { return .speaking }
        if nap != nil { return .napping }
        return switch voice {
        case .asleep, .connecting: .asleep
        case .speaking: .speaking
        case .thinking, .listening: isWorking && micLevel < Self.recentVoice ? .thinking : .listening
        }
    }

    // MARK: - The app comes and goes

    func enteredForeground() {
        isInForeground = true
        if isOnline {
            session?.lineCameBack()
            refreshReviews()
        }
        connection.start()
        directory.enteredForeground()
        audio.recover()
        dictation.prepare()
    }

    /// A call goes on behind the lock screen; without one there is nothing to keep the line for.
    func enteredBackground() {
        isInForeground = false
        tapped = nil
        ChatStore.save(chat.lines)
        SessionStore.save(directory.machines)
        DraftStore.save(sessionOutbox.drafts)
        directory.enteredBackground()
        session?.close()
        storedChats.finish()
        if !isInCall { leaveLine() }
    }

    /// An app that Vega just opened must not cost the answer that it is open.
    private func leaveLine() {
        let time = UIApplication.shared.beginBackgroundTask()
        Task {
            await phone.settle()
            if !isInForeground, !isInCall { connection.stop() }
            UIApplication.shared.endBackgroundTask(time)
        }
    }

    func leave() {
        endCall()
        Task {
            await PhoneNotices.shared.forget()
            connection.stop()
        }
        ChatStore.forget()
        SessionStore.forget()
        DraftStore.forget()
        storedChats.forget()
        napNotes.forget()
        ownQuestion = nil
        (panel, sessions) = (nil, [])
        sessionOutbox.clear()
        offers.clear()
        newSession?.files.clear()
        (newSession, isStartingSession) = (nil, false)
        LastStart.forget()
        phone.forget()
        player.stop()
        outbox.clear()
        media.forget()
        reviews.forget()
    }

    // MARK: - Typing

    /// False when the text did not go out and belongs back in the field.
    func write(_ text: String) -> Bool {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return true }
        return send(.text(text))
    }

    /// Sends the picked files with the words, once the host has them all.
    func writeWithFiles(_ text: String) async -> Bool {
        guard let items = await outbox.arrived() else {
            tell("Bir dosya gönderilemedi. Yeniden dene ya da kaldır.")
            return false
        }
        guard !items.isEmpty else { return write(text) }
        guard send(.text(text.trimmingCharacters(in: .whitespacesAndNewlines), files: items.map(\.id))) else { return false }
        for (attachment, item) in zip(outbox.attachments, items) {
            if let file = attachment.file { media.file(item).adopt(file) }
        }
        outbox.clear()
        return true
    }

    func arrived(_ lineId: String) {
        chat.arrived(lineId)
    }

    /// The host decides whether it can still be taken back, and sends the changed card.
    func undo(_ card: PhoneCard) {
        _ = send(.phoneUndo(cardId: card.id))
    }

    /// Also while the question is still read out: Vega falls silent and takes the answer.
    func answer(_ item: PendingItem, _ answers: QuestionAnswers) {
        guard answeredId != item.id, answers.isComplete(for: item.asked) else { return }
        interrupt()
        if send(.answer(item, answers)) { answeredId = item.id }
    }

    // MARK: - The sessions

    /// False when the session can only be opened in OpenChamber.
    func openSession(_ place: SessionPlace) -> Bool {
        guard canOpenSessions else { return false }
        panel = SessionPanel(place: place, row: row(place), approval: approval.another()) { [weak self] in self?.send($0) ?? false }
        return true
    }

    func closeSession() { panel = nil }

    /// The sheet for a new session on that machine, with what an earlier look at it left there.
    func startSession(on hostId: String) {
        guard canStartSessions else { return }
        let start = newSession ?? NewSession(offers: offers, approval: approval.another(), last: LastStart.load(), files: sessionOutbox.newFiles()) { [weak self] in
            self?.connection.send($0) ?? false
        }
        start.open(on: hostId)
        (newSession, isStartingSession) = (start, true)
    }

    func closeNewSession() {
        isStartingSession = false
        if newSession?.isWorthKeeping == false { newSession = nil }
    }

    /// The machine has made it: what was written goes there, and it opens unless the user has left the sheet.
    private func sessionStarted(_ start: NewSession) {
        LastStart.save(start.remembered)
        sessionOutbox.adopt(start.text, start.files, for: start.place)
        let isLooking = isStartingSession
        (newSession, isStartingSession) = (nil, false)
        if isLooking, openSessionChat(start.place) {
            session?.write()
        } else {
            Task { [sessionOutbox] in _ = await sessionOutbox.sendDraft(to: start.place) }
            tell("Yeni oturum açıldı.")
        }
    }

    /// `onTop` keeps the session it was opened from under it. False when the host cannot show it as a chat.
    func openSessionChat(_ place: SessionPlace, onTop: Bool = false) -> Bool {
        guard canChatWithSessions || !knowsServer || place == .videos else { return false }
        guard session?.place != place else { return true }
        panel = nil
        let chat = SessionChat(place: place, row: row(place) ?? reviewRow(place), approval: approval.another(), outbox: sessionOutbox, store: storedChats) { [weak self] in
            place == .videos ? false : self?.connection.send($0) ?? false
        }
        sessions = (onTop ? sessions : []) + [chat]
        return true
    }

    /// Back leads to where the session was opened; `depth` is how many stay.
    func closeSessionChats(to depth: Int = 0) {
        guard depth < sessions.count else { return }
        session?.close()
        sessions = Array(sessions.prefix(depth))
        session?.lineCameBack()
    }

    func goTo(_ page: HomePage) {
        closeSessionChats()
        self.page = page
    }

    /// Back to Vega with the session's name already in the field.
    func askVega(about title: String) {
        goTo(.vega)
        draft = "“\(title)” oturumu: "
    }

    /// Like its card in the chat, it silences Vega.
    func answerInPanel(_ item: PendingItem, _ answers: QuestionAnswers) {
        interrupt()
        (session?.panel ?? panel)?.answer(item, answers)
    }

    private func row(_ place: SessionPlace) -> SessionRow? {
        machines.first { $0.id == place.hostId }?.sessions.first { $0.id == place.sessionId }
    }

    /// A session that only its video names.
    private func reviewRow(_ place: SessionPlace) -> SessionRow? {
        var row = listed.first { $0.id == place.hostId }?.sessions.first { $0.id == place.sessionId }
        row?.status = .done
        return row
    }

    /// Opens the session as a chat, or its panel with a host that cannot send a chat.
    @discardableResult
    func show(_ place: SessionPlace) -> Bool { openSessionChat(place) || openSession(place) }

    func children(of place: SessionPlace) -> [SessionRow] {
        machines.first { $0.id == place.hostId }?.sessions.filter { $0.parentID == place.sessionId } ?? []
    }

    var machines: [SessionHost] { directory.hasEverySession ? directory.machines.withSteps(of: hosts) : hosts }

    /// What the list of sessions shows: the machines, and in them the videos that wait.
    var listed: [SessionHost] { machines.asking(for: reviews.board) }

    /// The machine of a session, also when only the session's own words name it.
    func machine(_ id: String, label: String?) -> SessionMachine? {
        machines.first { $0.id == id }?.machine ?? label.map { SessionMachine(id: id, label: $0) }
    }

    private func sessionsChanged(_ hosts: [SessionHost]) {
        let before = panel.flatMap { row($0.place) }
        self.hosts = hosts
        guard let panel, let now = row(panel.place) else { return }
        if now.status != before?.status || now.updatedAt != before?.updatedAt { panel.refresh() }
    }

    // MARK: - The notices

    func follow(_ target: SealedNotice.Target) {
        tapped = target
        followTapped()
    }

    private func followTapped() {
        guard let target = tapped else { return }
        if target.kind == "undelivered" {
            // Vega's own chat is behind it.
            goTo(.vega)
            draft = target.draft
        } else if target.kind == "review", let story = target.story, let sha = target.sha {
            let video = ReviewPlace(story: story, sha: sha)
            _ = openSessionChat(reviews.board?.find(video)?.card.sessionPlace ?? SessionPlace(hostId: target.hostId, sessionId: target.sessionId) ?? .videos)
            panel = nil
            reviews.shown = video
        } else if let place = SessionPlace(hostId: target.hostId, sessionId: target.sessionId), openSessionChat(place) {
            // What the phone kept of it does not wait for the line.
        } else {
            guard isOnline, canOpenSessions else { return }
            if let hostId = target.hostId, let sessionId = target.sessionId {
                _ = openSession(SessionPlace(hostId: hostId, sessionId: sessionId))
            } else {
                goTo(.sessions)
            }
        }
        tapped = nil
        closeNewSession()
        visits += 1
    }

    /// The lists are read again whenever they may have changed.
    func refreshReviews() { Task { await reviews.refresh() } }

    /// False with a server that neither sends notices nor silences a session for OpenChamber.
    var canMute: Bool { directory.hasEverySession || notices != nil }

    func isMuted(_ place: SessionPlace) -> Bool {
        directory.hasEverySession ? row(place)?.muted == true : notices?.muted.contains(place) == true
    }

    func isMuted(_ line: SessionList.Line) -> Bool {
        directory.hasEverySession ? line.row.muted == true : notices?.muted.contains(line.place) == true
    }

    func mute(_ place: SessionPlace, _ isMuted: Bool) {
        if directory.hasEverySession { return directory.order(.mute(isMuted), place) }
        guard send(.mute(place, isMuted)) else { return }
        notices?.muted.removeAll { $0 == place }
        if isMuted { notices?.muted.append(place) }
    }

    func setNotice(_ event: String, _ isOn: Bool) {
        if send(.setNotice(event, isOn)) { notices?.settings[event] = isOn }
    }

    private func reportScreen() {
        if notices != nil { connection.send(.onScreen(isInForeground, session.flatMap { $0.place == .videos ? nil : $0.place } ?? panel?.place)) }
    }

    // MARK: - The chats

    func startChat() { _ = send(.newChat) }

    func open(_ chatId: String) {
        if chatId != activeChatId { _ = send(.openChat(chatId)) }
    }

    func resetChat() { _ = send(.resetChat) }

    func rename(_ chatId: String, to name: String) {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if !name.isEmpty { _ = send(.renameChat(chatId, name: name)) }
    }

    func archive(_ chatId: String, _ archived: Bool) { _ = send(.archiveChat(chatId, archived)) }

    private func chatsChanged(_ chats: [ChatRow], activeId: String) {
        if let activeChatId, activeChatId != activeId { isSwitching = true }
        activeChatId = activeId
        self.chats = chats
        if let notice = chatNotice, notice.chatId == activeId || (notice.isApproval && chats.first { $0.id == notice.chatId }?.state != .waiting) {
            chatNotice = nil
        }
    }

    /// An approval stays until it is answered; a result is only announced.
    private func announce(_ notice: ChatNotice) {
        chatNoticeTimer?.cancel()
        chatNotice = notice
        guard !notice.isApproval else { return }
        chatNoticeTimer = Task {
            try? await Task.sleep(for: Self.chatNoticeTime)
            if !Task.isCancelled { chatNotice = nil }
        }
    }

    // MARK: - The call

    func startCall() async {
        guard !isInCall else { return }
        dictation.prepare()
        guard dictation.status == .ready else { return tell("Türkçe dikte henüz hazır değil. Yazarak devam edebilirsin.") }
        isMicrophoneDenied = await !AVAudioApplication.requestRecordPermission()
        guard !isMicrophoneDenied, !isInCall else { return }
        player.stop()
        do {
            try audio.start()
        } catch {
            audio.stop()
            return tell("Ses başlatılamadı. Başka bir görüşme açıksa kapatıp tekrar dene.")
        }
        (isInCall, isAwake, isMuted) = (true, false, false)
        listener.start()
        listener.services?.forgetAccountProblems()
        if mayUseServices { hearingAddress.renew() }
        connection.send(.wake(rejoin: false))
        notification.start { [weak self] in self?.notificationState ?? .init(phase: .connecting, isMuted: false) }
    }

    func endCall() {
        guard isInCall else { return }
        stopCall()
        connection.send(.sleep)
    }

    func toggleMute() {
        guard isInCall else { return }
        isMuted.toggle()
        micLevel = 0
        if isMuted { listener.stop() } else { listener.start() }
        connection.send(.mic(on: !isMuted))
    }

    func toggleSpeaker() {
        isSpeakerOff.toggle()
        audio.player.muted = isSpeakerOff
    }

    /// Awake at once here, so that what is said right after the order is already heard.
    func setNap(_ on: Bool, said: Utterance? = nil) {
        guard send(.nap(on: on, said: said)) else { return }
        napEar.isOrdered = on
        if on { return keepSoundHere() }
        nap = nil
        if isInCall, mayUseServices { hearingAddress.renew() }
    }

    /// Written on the phone first; the host's line for it takes its place.
    private func writeDown(_ note: Utterance) {
        guard takesNapNotes else { return }
        if !napNotes.add(note) { tell("Söylediğin telefona yazılamadı.") }
        chat.receive(Line(note: note))
        connection.send(.napNote(note))
    }

    func clearNapNotes() {
        guard send(.clearNapNotes) else { return }
        napNotes.forget()
        chat.clearNapNotes()
    }

    func interrupt() {
        guard audio.player.isAudible || voice == .speaking else { return }
        audio.player.flush()
        connection.send(.interrupt)
        // The host's word for it takes a moment, and the microphone waits for the end of the turn.
        if voice == .speaking { voice = .listening }
    }

    private func stopCall() {
        notification.stop()
        listener.stop()
        hearingAddress.stop()
        audio.stop()
        isInCall = false
        (micLevel, voiceLevel) = (0, 0)
        if !isInForeground { connection.stop() }
    }

    // MARK: - Hearing

    private func hear(_ chunk: AudioChunk) {
        // A recording that plays is not the user talking.
        guard isInCall, !isMuted, !player.isAudible else { return }
        micLevel = nap == nil ? chunk.level : 0
        listener.feed(chunk, vegaAudible: audio.player.isAudible)
    }

    private func deafnessChanged(_ isDeaf: Bool) {
        self.isDeaf = isDeaf
        guard isDeaf else { return }
        micLevel = 0
        listener.closeEar()
    }

    private func heard(_ event: Listener.Event) {
        let verdict = napEar.hear(event)
        switch verdict {
        case .forVega: break
        case .wakes(let order): setNap(false, said: order)
        case .note(let note): writeDown(note)
        case .keptHere: break
        }
        guard verdict == .forVega else {
            // The host may have been told of a sentence that began before the nap; a note ends it there too.
            if case .ended(let id, _) = event, let message = spoken.ended("", id: id) {
                if case .note = verdict, takesNapNotes { return }
                connection.send(message)
            }
            return
        }
        let message: ClientMessage?
        switch event {
        case .began(let id, let startedAt):
            audio.player.pause(beforehand: audio.takesTurns)
            message = spoken.began(id: id, at: startedAt)
        case .words(let id, let text):
            audio.player.flush()
            // A late word of hers would close the microphone in the middle of the sentence.
            if audio.takesTurns { audio.player.pause(beforehand: true) }
            message = spoken.heard(text, id: id)
        case .noise(let id):
            audio.player.resume()
            message = spoken.silent(id: id)
        case .ended(let id, let text):
            if text.isEmpty { audio.player.resume() } else { audio.player.flush() }
            message = spoken.ended(text, id: id)
        case .missed:
            askToRepeat()
            message = nil
        }
        if let message { connection.send(message) }
    }

    /// The phone alone knows that it could not read the sentence, so it asks with a recording of Vega's voice.
    private func askToRepeat() {
        guard Date().timeIntervalSince(lastAskedToRepeat) > Self.askToRepeatPause else { return }
        lastAskedToRepeat = Date()
        tell("Seni duyamadım, tekrar söyler misin?")
        if Self.asksAloud(during: chat.currentWork), let recording = Self.askToRepeatRecording { audio.player.enqueue(recording) }
    }

    /// The user is not expected to speak while Vega works, so what was not understood was mostly the room.
    nonisolated static func asksAloud(during work: WorkCard?) -> Bool { work?.status != .running }

    // MARK: - The host

    private func opened() {
        // Another device may have begun a nap meanwhile, so the services wait for the host's word.
        voiceStages = nil
        napEar.isOrdered = false
        keepSoundHere()
        if isInCall {
            connection.send(.wake(rejoin: isAwake))
            isAwake = false
            if isMuted { connection.send(.mic(on: false)) }
        }
        chat.dropUnfinished()
        mustResend = true
        isRegistered = false
        directory.lineOpened()
        outbox.cameOnline()
        refreshReviews()
        panel?.lineCameBack()
        // A call goes on behind the lock screen, where no session is read.
        if isInForeground { session?.lineCameBack() }
    }

    func receive(_ frame: SocketFrame) {
        switch frame {
        case .binary(let sound):
            if isInCall { audio.player.enqueue(sound) }
        case .text(let text):
            if let message = ServerMessage(text) { receive(message) }
        }
    }

    private func receive(_ message: ServerMessage) {
        switch message {
        case .state(let state):
            stateChanged(state)
        case .transcript(let line):
            spoken.received(line)
            napNotes.received(line)
            chat.receive(line)
        case .history(let lines):
            for line in lines {
                spoken.received(line)
                napNotes.received(line)
            }
            if isSwitching { (chat, isSwitching) = (Chat(), false) }
            chat.restore(lines)
        case .jobs(let jobs):
            chat.jobs = jobs
        case .jobStep(let jobId, let step):
            chat.setStep(step, of: jobId)
        case .work(let cards):
            chat.cards = cards
        case .workCard(let card):
            chat.receive(card)
        case .workWithdrawn(let id):
            chat.withdraw(id)
        case .sessions(let hosts):
            sessionsChanged(hosts)
        case .sessionMachines(let machines):
            directory.receive(machines)
        case .sessionPage(let page):
            directory.receive(page)
        case .sessionChange(let change):
            directory.receive(change)
        case .session(let detail):
            for session in sessions { session.receive(detail) }
            panel?.receive(detail)
            if panel?.isDone == true { (panel, answeredInPanel) = (nil, answeredInPanel + 1) }
        case .sessionDone(let done):
            sessionOutbox.receive(done)
            directory.receive(done)
            if let newSession {
                if newSession.receive(done) { sessionStarted(newSession) } else if done.action == "create", !isStartingSession, let problem = newSession.problem { tell(problem) }
            }
            for session in sessions { session.receive(done) }
        case .sessionLive(let patch):
            session?.receive(patch)
        case .sessionOlder(let answer):
            for session in sessions { session.receive(answer) }
        case .sessionStep(let answer):
            for session in sessions { session.receive(answer) }
        case .sessionImage(let answer):
            for session in sessions { session.receive(answer) }
        case .sessionSetup(let setup):
            if offers.options[setup.hostId] == nil { offers.ask(setup.hostId) }
            for session in sessions { session.receive(setup) }
        case .sessionOptions(let options):
            offers.receive(options)
            newSession?.fill()
        case .sessionAccounts(let accounts):
            offers.receive(accounts)
            newSession?.fill()
        case .sessionPlaces(let places):
            offers.receive(places)
            newSession?.fill()
        case .chats(let activeId, let chats):
            chatsChanged(chats, activeId: activeId)
        case .chatNotice(let notice):
            announce(notice)
        case .pending(let item):
            question = item.flatMap { $0.isPermission ? nil : $0 }
            answeredId = nil
            approval.pendingChanged(item)
        case .question(let item):
            ownQuestion = item
            answeredId = nil
        case .approveRequest(let itemId):
            Task { await approval.approveAloud(itemId) }
        case .error(let text, let itemId):
            tell(text)
            if let itemId { approval.answerFailed(itemId) }
            if itemId == answeredId { answeredId = nil }
        case .names(let names):
            listener.names = names
            if isInCall, mayUseServices { hearingAddress.renew() }
        case .audioFlush:
            audio.player.flush()
        case .hearingToken(let answer):
            hearingAddress.receive(answer)
        case .hearingText(let answer):
            listener.services?.receive(answer)
        case .phoneCall(let call):
            phone.receive(call)
        case .phoneCancel(let id):
            phone.cancel(id)
        case .notices(let choices):
            let isNew = !isRegistered
            (notices, isRegistered) = (choices, true)
            guard isNew else { break }
            reportScreen()
            Task { await PhoneNotices.shared.register { [connection] in try await connection.http($0) } }
        case .phoneCards(let cards):
            chat.phoneCards = cards
        case .phoneCard(let card):
            chat.receive(card)
        }
    }

    private func stateChanged(_ state: StateMessage) {
        let couldUseServices = mayUseServices
        voice = state.state
        voiceStages = state.voiceStages
        canSendFiles = state.files == true
        canOpenSessions = state.sessionPanel == true
        canChatWithSessions = state.sessions == true
        canStartSessions = state.sessionCreate == true && canChatWithSessions
        knowsServer = true
        if !canChatWithSessions, let place = sessions.first?.place {
            closeSessionChats()
            _ = openSession(place)
        }
        directory.serverSends(everySession: state.sessionCatalog == true)
        if state.phoneNotices != true { notices = nil }
        followTapped()
        if nap == nil, state.nap != nil {
            micLevel = 0
            // A sentence that began before the nap may have paused Vega's last words.
            audio.player.resume()
        }
        (nap, canNap, takesNapNotes) = (state.nap, state.canNap, state.takesNapNotes)
        if isInCall, !couldUseServices, mayUseServices { hearingAddress.renew() }
        voiceProblem = state.voiceAvailable ? nil : state.reason ?? "Ses şu an kapalı."
        if mustResend {
            mustResend = false
            sessionOutbox.lineCameBack()
            newSession?.lineCameBack()
            for utterance in spoken.undelivered { connection.send(.utterance(utterance, final: true)) }
            for note in napNotes.unconfirmed where takesNapNotes {
                chat.receive(Line(note: note))
                connection.send(.napNote(note))
            }
        }
        guard isInCall else { return }
        if state.state != .asleep {
            isAwake = true
        } else if isAwake {
            stopCall()
        }
    }

    private func send(_ message: ClientMessage) -> Bool {
        guard connection.send(message) else {
            tell("Bağlantı yok, gönderilemedi.")
            return false
        }
        return true
    }

    func tell(_ text: String) {
        notice = text
        noticeTimer?.cancel()
        noticeTimer = Task {
            try? await Task.sleep(for: Self.noticeTime)
            if !Task.isCancelled { notice = nil }
        }
    }
}

enum HomePage {
    case sessions, vega, settings
}
