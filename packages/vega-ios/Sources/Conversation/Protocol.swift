import Foundation

// The `/api/vega/ws` messages (packages/web/server/lib/vega/DOCUMENTATION.md). What this build does not know is
// ignored, so an older or newer server never breaks the screen.

enum VoiceState: String, Decodable {
    case asleep, connecting, listening, thinking, speaking
}

/// The kind of action a permission is; an always-approve rule on the server covers every later one of the same kind.
struct ApprovalType: Decodable, Equatable {
    let kind: String
    let tool: String?
    let rule: String?

    private static let kinds = [
        "answer_question": "Oturum sorularına yanıtlar", "reply_permission": "Oturum izinlerine yanıtlar",
        "send_to_session": "Başka oturumlara mesajlar", "run_scheduled": "Zamanlanmış görevleri çalıştırma",
        "toggle_scheduled": "Zamanlanmış görevleri açıp kapatma", "change_setting": "Ayarları değiştirme",
    ]
    private static let rules = [
        "delete": "silme", "push": "push ya da birleştirme", "deploy": "deploy ya da yeniden başlatma",
        "payment": "ödeme", "unattended": "araçları sormadan çalıştırır",
    ]

    var label: String {
        let toolLabel = tool.map { "Araç: \($0)" }
        let ruleLabel = rule?.split(separator: "+").map { Self.rules[String($0)] ?? String($0) }.joined(separator: " + ")
        return [Self.kinds[kind] ?? (toolLabel == nil ? kind : nil), toolLabel, ruleLabel].compactMap { $0 }.joined(separator: " · ")
    }
}

/// Something Vega cannot decide alone: a permission or a question.
struct PendingItem: Decodable, Equatable, Identifiable {
    let id: String
    let jobId: String
    let kind: String
    let title: String
    var detail: String?
    var critical: Bool?
    var irreversible: Bool?
    /// Vega can take it back afterwards, though it still asks every time.
    var undoable: Bool?
    /// Absent when the server offers no always-approve rule for this item.
    var approvalType: ApprovalType?

    /// What the card shows line by line; an older server sends only `detail`.
    var fields: Lossy<Field>?
    /// Absent when the server asks for this kind of work every time.
    var today: Today?
    /// What to ask, one by one; an older server sends only `title` and `detail`.
    var questions: Lossy<Question>?

    struct Field: Codable, Equatable {
        let label: String
        let value: String
    }

    /// What "do not ask again today" covers: the same work of the same account, for these people when it reaches any.
    struct Today: Decodable, Equatable {
        let recipients: [String]
    }

    var isPermission: Bool { kind == "permission" }
    var isIrreversible: Bool { irreversible == true }
}

struct JobStep: Decodable, Equatable {
    let kind: String
    let detail: String
}

struct Job: Decodable, Equatable, Identifiable {
    let id: String
    /// Absent from an older server.
    var hostId: String?
    let hostLabel: String
    let sessionId: String
    let title: String
    let status: String
    var startedAt: Double?
    var step: JobStep?
}

/// Vega neither listens nor speaks until it is woken; its work goes on.
struct Nap: Decodable, Equatable {
    /// The server's clock in ms.
    var until: Double?

    var end: Date? { until.map { Date(timeIntervalSince1970: $0 / 1000) } }
}

/// Which service hears and which one speaks. `note` says in the host's words why it is not the first choice.
struct VoiceStages: Decodable, Equatable {
    struct Service: Decodable, Equatable {
        let stage: String
        let note: String?
    }

    let hearing: Service?
    let speech: Service?
}

/// Why a service did not hear a sentence. One of the account lasts until the user acts, any other passes.
struct HearingProblem: Error, Decodable, Equatable {
    let account: Bool
    let reason: String?
}

/// The host's answer about one sentence: where its sound may go, or what Google heard.
struct HearingAnswer: Decodable, Equatable {
    let id: String
    var url: URL?
    var text: String?
    var error: HearingProblem?
}

struct StateMessage: Decodable {
    let state: VoiceState
    let voiceAvailable: Bool
    let reason: String?
    /// Whether the user can send files; absent from an older server.
    var files: Bool?
    /// Whether a session can be opened and answered here; absent from an older server.
    var sessionPanel: Bool?
    /// Whether a session can be opened as a chat, written to and stopped; absent from an older server.
    var sessions: Bool?
    /// Whether the server lists every session and can name, silence, archive and delete one; absent from an older server.
    var sessionCatalog: Bool?
    /// Whether a session can be started from here; absent from an older server.
    var sessionCreate: Bool?
    /// Whether the server can send notices to this phone; absent from an older server.
    var phoneNotices: Bool?
    let nap: Nap?
    /// False with a server that does not know the nap and leaves the field out.
    let canNap: Bool
    /// Whether the server writes down what is said during a nap; an older one must not get it.
    let takesNapNotes: Bool
    /// Absent from a server that cannot have speech heard for the phone.
    let voiceStages: VoiceStages?

    private enum CodingKeys: String, CodingKey { case state, voiceAvailable, reason, files, sessionPanel, sessions, sessionCatalog, sessionCreate, phoneNotices, nap, napNotes, voiceStages }

    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        state = try fields.decode(VoiceState.self, forKey: .state)
        voiceAvailable = try fields.decode(Bool.self, forKey: .voiceAvailable)
        reason = try fields.decodeIfPresent(String.self, forKey: .reason)
        files = try fields.decodeIfPresent(Bool.self, forKey: .files)
        sessionPanel = try fields.decodeIfPresent(Bool.self, forKey: .sessionPanel)
        sessions = try fields.decodeIfPresent(Bool.self, forKey: .sessions)
        sessionCatalog = try fields.decodeIfPresent(Bool.self, forKey: .sessionCatalog)
        sessionCreate = try fields.decodeIfPresent(Bool.self, forKey: .sessionCreate)
        phoneNotices = try fields.decodeIfPresent(Bool.self, forKey: .phoneNotices)
        nap = try fields.decodeIfPresent(Nap.self, forKey: .nap)
        canNap = fields.contains(.nap)
        takesNapNotes = try fields.decodeIfPresent(Bool.self, forKey: .napNotes) == true
        voiceStages = try? fields.decodeIfPresent(VoiceStages.self, forKey: .voiceStages)
    }
}

/// Which events the owner wants to hear of, by the server's names, and the sessions that stay silent.
struct NoticeChoices: Decodable, Equatable {
    var settings: [String: Bool]
    var muted: [SessionPlace]
}

/// A list that loses only what cannot be read, never the message around it.
struct Lossy<Element: Codable & Equatable>: Codable, Equatable {
    private struct Anything: Decodable {}

    var items: [Element]

    init(_ items: [Element]) { self.items = items }

    init(from decoder: Decoder) {
        items = []
        guard var list = try? decoder.unkeyedContainer() else { return }
        while !list.isAtEnd {
            if let item = try? list.decode(Element.self) { items.append(item) } else if (try? list.decode(Anything.self)) == nil { return }
        }
    }

    func encode(to encoder: Encoder) throws { try items.encode(to: encoder) }
}

struct Line: Codable, Equatable, Identifiable {
    /// A page Vega drew. It never fails to decode: one bad page must not cost the whole history.
    struct Page: Codable, Equatable {
        let html: String?
        /// The pictures the page names as `vega-media:<id>`.
        let images: Lossy<MediaItem>?

        private enum CodingKeys: String, CodingKey { case html, images }

        init(from decoder: Decoder) {
            let fields = try? decoder.container(keyedBy: CodingKeys.self)
            html = try? fields?.decode(String.self, forKey: .html)
            images = try? fields?.decode(Lossy<MediaItem>.self, forKey: .images)
        }
    }

    let id: String
    let role: String
    var text: String
    var final: Bool
    var source: String?
    /// The utterance this line answers.
    var turn: String?
    /// The server's clock in ms.
    var at: Double?
    var page: Page?
    /// Markdown to read, next to the words that are spoken.
    var screen: String?
    var media: Lossy<MediaItem>?
    /// Said or written while Vega napped; Vega reads it on waking.
    var napping: Bool?
    /// `reset`: from here on Vega knows nothing of what is above.
    var mark: String?
    /// The question this line reads out; its card stands for it while it waits.
    var asks: String?
    /// The question this line of the user answers.
    var reply: Reply?

    struct Reply: Codable, Equatable {
        struct Pair: Codable, Equatable {
            let question: String
            let answer: String
        }

        let id: String
        let questions: Lossy<Pair>
    }

    var isUser: Bool { role == "user" }
    /// Shown together with the others said during that nap.
    var isNapNote: Bool { isUser && napping == true && files.isEmpty }
    var files: [MediaItem] { media?.items ?? [] }
    var isEmpty: Bool { text.isEmpty && screen == nil && files.isEmpty && page == nil }

    /// The words to show. A line of files alone carries their names for clients that cannot show them.
    var words: String { !files.isEmpty && text == files.map(\.name).joined(separator: ", ") ? "" : text }
}

/// One of the chats as the list shows it.
struct ChatRow: Codable, Equatable, Identifiable {
    enum State: String, Codable {
        case idle, running, waiting

        init(from decoder: Decoder) throws {
            self = State(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .idle
        }
    }

    let id: String
    let name: String
    let lastLine: String
    /// The server's clock in ms.
    let usedAt: Double
    let archived: Bool
    /// Nothing was said in it yet.
    let empty: Bool
    let state: State

    var used: Date { Date(timeIntervalSince1970: usedAt / 1000) }
}

/// Something happened in a chat that is not on the screen.
struct ChatNotice: Decodable, Equatable {
    let chatId: String
    let name: String
    let kind: String
    let text: String

    var isApproval: Bool { kind == "approval" }
}

enum ServerMessage {
    case state(StateMessage)
    case transcript(Line)
    case history([Line])
    case jobs([Job])
    case jobStep(jobId: String, JobStep?)
    /// What Vega handed over, instead of `jobs`, from a server that knows the `work` capability.
    case work([WorkCard])
    case workCard(WorkCard)
    case workWithdrawn(String)
    case sessions([SessionHost])
    /// Every machine, before each answers with a page or a change.
    case sessionMachines([SessionMachine])
    case sessionPage(SessionPage)
    case sessionChange(SessionChange)
    /// The session the user opened, or what became of the answer given there.
    case session(SessionDetail)
    case sessionDone(SessionDone)
    /// What the watched session just added to its answer.
    case sessionLive(SessionPatch)
    case sessionOlder(OlderAnswer)
    case sessionStep(StepAnswer)
    case sessionImage(ImageAnswer)
    /// The choices and the waiting messages of the watched session.
    case sessionSetup(SessionSetup)
    case sessionOptions(SessionOptions)
    case sessionAccounts(SessionAccounts)
    case sessionPlaces(SessionPlaces)
    /// Every chat, the most recently used first; before the history of the active one.
    case chats(activeId: String, [ChatRow])
    case chatNotice(ChatNotice)
    case pending(PendingItem?)
    /// What Vega itself asks in this chat.
    case question(PendingItem?)
    /// The user said yes aloud; the approval still needs Face ID.
    case approveRequest(itemId: String)
    /// `itemId` names the card whose answer could not be carried out.
    case notices(NoticeChoices)
    case error(String, itemId: String?)
    case names([String])
    case audioFlush
    /// Carries a one-use address of ElevenLabs.
    case hearingToken(HearingAnswer)
    case hearingText(HearingAnswer)
    /// Work for the phone itself.
    case phoneCall(PhoneCall)
    case phoneCancel(String)
    case phoneCards([PhoneCard])
    case phoneCard(PhoneCard)

    private struct Envelope: Decodable { let type: String }
    private struct History: Decodable { let lines: [Line] }
    private struct Jobs: Decodable { let jobs: [Job] }
    private struct Step: Decodable { let jobId: String, step: JobStep? }
    private struct Work: Decodable { let cards: [WorkCard] }
    private struct Changed: Decodable { let card: WorkCard }
    private struct Withdrawn: Decodable {
        struct Card: Decodable { let id: String, status: String }
        let card: Card
    }
    private struct Sessions: Decodable { let hosts: [SessionHost] }
    private struct Machines: Decodable { let machines: [SessionMachine] }
    private struct Chats: Decodable { let activeId: String, chats: Lossy<ChatRow> }
    private struct Pending: Decodable { let item: PendingItem? }
    private struct SpokenYes: Decodable { let itemId: String }
    private struct Problem: Decodable { let message: String, itemId: String? }
    private struct Names: Decodable { let names: [String] }
    private struct Asked: Decodable { let call: PhoneCall }
    private struct Cancelled: Decodable { let id: String }
    private struct PhoneCards: Decodable { let cards: Lossy<PhoneCard> }
    private struct PhoneChange: Decodable { let card: PhoneCard }

    init?(_ text: String) {
        let data = Data(text.utf8)
        func body<Body: Decodable>(_ type: Body.Type) -> Body? { try? JSONDecoder().decode(type, from: data) }
        let message: ServerMessage? = switch body(Envelope.self)?.type {
        case "state": body(StateMessage.self).map(Self.state)
        case "transcript": body(Line.self).map(Self.transcript)
        case "history": body(History.self).map { .history($0.lines) }
        case "jobs": body(Jobs.self).map { .jobs($0.jobs) }
        case "job.step": body(Step.self).map { .jobStep(jobId: $0.jobId, $0.step) }
        case "work": body(Work.self).map { .work($0.cards) }
        case "work.card": body(Changed.self).map { .workCard($0.card) }
            ?? body(Withdrawn.self).flatMap { $0.card.status == "withdrawn" ? .workWithdrawn($0.card.id) : nil }
        case "sessions": body(Sessions.self).map { .sessions($0.hosts) }
        case "sessions.machines": body(Machines.self).map { .sessionMachines($0.machines) }
        case "sessions.page": body(SessionPage.self).map(Self.sessionPage)
        case "sessions.change": body(SessionChange.self).map(Self.sessionChange)
        case "session": body(SessionDetail.self).map(Self.session)
        case "session.done": body(SessionDone.self).map(Self.sessionDone)
        case "session.live": body(SessionPatch.self).map(Self.sessionLive)
        case "session.older": body(OlderAnswer.self).map(Self.sessionOlder)
        case "session.step": body(StepAnswer.self).map(Self.sessionStep)
        case "session.image": body(ImageAnswer.self).map(Self.sessionImage)
        case "session.composer": body(SessionSetup.self).map(Self.sessionSetup)
        case "session.options": body(SessionOptions.self).map(Self.sessionOptions)
        case "session.accounts": body(SessionAccounts.self).map(Self.sessionAccounts)
        case "session.places": body(SessionPlaces.self).map(Self.sessionPlaces)
        case "chats": body(Chats.self).map { .chats(activeId: $0.activeId, $0.chats.items) }
        case "chat.notice": body(ChatNotice.self).map(Self.chatNotice)
        case "pending": body(Pending.self).map { .pending($0.item) }
        case "question": body(Pending.self).map { .question($0.item) }
        case "approve.request": body(SpokenYes.self).map { .approveRequest(itemId: $0.itemId) }
        case "notices": body(NoticeChoices.self).map(Self.notices)
        case "error": body(Problem.self).map { .error($0.message, itemId: $0.itemId) }
        case "names": body(Names.self).map { .names($0.names) }
        case "audio.flush": .audioFlush
        case "hearing.token": body(HearingAnswer.self).map(Self.hearingToken)
        case "hearing.text": body(HearingAnswer.self).map(Self.hearingText)
        case "phone.call": body(Asked.self).map { .phoneCall($0.call) }
        case "phone.cancel": body(Cancelled.self).map { .phoneCancel($0.id) }
        case "phone.cards": body(PhoneCards.self).map { .phoneCards($0.cards.items) }
        case "phone.card": body(PhoneChange.self).map { .phoneCard($0.card) }
        default: nil
        }
        guard let message else { return nil }
        self = message
    }
}

/// A sentence the phone heard. It keeps its id when it is sent again, so the host answers it once.
struct Utterance: Codable, Equatable {
    let id: String
    var text: String
    var startedAt: Date

    /// The host's line for it.
    var lineId: String { "said-\(id)" }
}

/// How far one approval reaches. The server decides what `today` and `always` cover.
enum ApprovalScope: String {
    case once, today, always
}

indirect enum ClientMessage {
    /// What the app understands beyond plain lines.
    static let capabilities = ["utterance", "work", "media", "nap", "confirm", "phone", "chats", "questions", "notices"]

    case hello(clientId: String, device: String? = nil, capabilities: [String] = ClientMessage.capabilities)
    /// `rejoin` marks a phone coming back after a drop; it never takes the call from another device.
    case wake(rejoin: Bool)
    case sleep
    /// `said` is the sentence that woke Vega.
    case nap(on: Bool, said: Utterance? = nil)
    case napNote(Utterance)
    case clearNapNotes
    case mic(on: Bool)
    case interrupt
    case text(String, files: [String] = [])
    /// From the share menu, which must not take a call from the app.
    case share(String, files: [String])
    case utterance(Utterance, final: Bool)
    case hearingToken(id: String)
    /// Until `hearingEnd` or `hearingCancel` the sound on this line is this sentence.
    case hearingStart(id: String)
    case hearingEnd(id: String)
    case hearingCancel(id: String)
    case approve(PendingItem, ApprovalScope, faceID: Bool)
    case deny(PendingItem)
    case answer(PendingItem, QuestionAnswers)
    /// The answer to a `phone.call`, as `PhoneDesk` made it.
    case phoneResult([String: Any])
    case phoneUndo(cardId: String)
    case newChat
    case openChat(String)
    /// Vega forgets what was said in the active chat; the text stays.
    case resetChat
    case renameChat(String, name: String)
    case archiveChat(String, Bool)
    case openSession(SessionPlace)
    /// An answer as its card gives it, for what this session waits for.
    case replyInSession(SessionPlace, ClientMessage)
    /// The session on the screen, one at a time, until `unwatchSession`.
    case watchSession(SessionPlace)
    case unwatchSession
    case readOlder(SessionPlace, from: String)
    /// `file` names one of the changed files; without it the output is meant.
    case readStep(SessionPlace, SessionStep, file: Int?, from: Int)
    case showImage(SessionPlace, SessionImage)
    case sendToSession(SessionMail)
    case stopSession(SessionPlace)
    case choose(SessionChoice, SessionPlace, messageId: String)
    case unqueue(QueuedMessage, SessionPlace, messageId: String)
    case sendQueuedNow(QueuedMessage, SessionPlace, messageId: String)
    /// What a machine offers, and the accounts it has for one engine.
    case sessionOptions(hostId: String, directory: String? = nil)
    case sessionAccounts(hostId: String, engine: String)
    case sessionPlaces(hostId: String)
    case createSession(NewSessionOrder)
    /// Every session of every machine, until `endSessionList`; `have` names the lists this phone already keeps.
    case listSessions(have: [String: String])
    case endSessionList
    case order(SessionOrder, SessionPlace, messageId: String)
    case setNotice(String, Bool)
    case mute(SessionPlace, Bool)
    /// What the owner looks at, which needs no notice: a session, or the chat without one.
    case onScreen(Bool, SessionPlace?)

    var json: String {
        let data = (try? JSONSerialization.data(withJSONObject: body, options: .sortedKeys)) ?? Data()
        return String(decoding: data, as: UTF8.self)
    }

    private var body: [String: Any] {
        switch self {
        case .hello(let clientId, let device, let capabilities):
            ["type": "hello", "clientId": clientId, "platform": "ios", "capabilities": capabilities].merging(device.map { ["device": $0] } ?? [:]) { $1 }
        case .wake(let rejoin):
            ["type": "wake", "rejoin": rejoin]
        case .sleep:
            ["type": "sleep"]
        case .nap(let on, let said):
            ["type": "nap", "on": on].merging(said.map { ["said": $0.text, "id": $0.id] } ?? [:]) { $1 }
        case .napNote(let note):
            ClientMessage.utterance(note, final: true).body.merging(["nap": true]) { $1 }
        case .clearNapNotes:
            ["type": "nap.notes.clear"]
        case .mic(let on):
            ["type": "mic", "on": on]
        case .interrupt:
            ["type": "interrupt"]
        case .text(let text, let files):
            files.isEmpty ? ["type": "text", "text": text] : ["type": "text", "text": text, "files": files]
        case .share(let text, let files):
            ["type": "text", "text": text, "files": files, "share": true]
        case .utterance(let utterance, let final):
            ["type": "utterance", "id": utterance.id, "text": utterance.text, "final": final,
             "startedAgoMs": max(0, Int(-utterance.startedAt.timeIntervalSinceNow * 1000))]
        case .hearingToken(let id):
            ["type": "hearing.token", "id": id]
        case .hearingStart(let id):
            ["type": "hearing.start", "id": id]
        case .hearingEnd(let id):
            ["type": "hearing.end", "id": id]
        case .hearingCancel(let id):
            ["type": "hearing.cancel", "id": id]
        case .approve(let item, let scope, let faceID):
            ["type": "approve", "jobId": item.jobId, "itemId": item.id, "decision": "approve",
             "method": faceID ? "faceid" : "button"].merging(scope == .once ? [:] : ["scope": scope.rawValue]) { $1 }
        case .deny(let item):
            ["type": "approve", "jobId": item.jobId, "itemId": item.id, "decision": "deny"]
        case .answer(let item, let answers):
            // An older server reads only `answer`.
            ["type": "answer", "jobId": item.jobId, "itemId": item.id, "answer": answers.text(of: item.asked), "answers": answers.values(of: item.asked)]
        case .phoneResult(let result):
            result.merging(["type": "phone.result"]) { $1 }
        case .phoneUndo(let cardId):
            ["type": "phone.undo", "id": cardId]
        case .newChat:
            ["type": "chat.new"]
        case .openChat(let id):
            ["type": "chat.open", "id": id]
        case .resetChat:
            ["type": "chat.reset"]
        case .renameChat(let id, let name):
            ["type": "chat.rename", "id": id, "name": name]
        case .archiveChat(let id, let archived):
            ["type": "chat.archive", "id": id, "archived": archived]
        case .openSession(let place):
            ["type": "session.open", "hostId": place.hostId, "sessionId": place.sessionId]
        case .replyInSession(let place, let answer):
            answer.body.filter { $0.key != "jobId" }
                .merging(["type": "session.reply", "hostId": place.hostId, "sessionId": place.sessionId]) { $1 }
        case .watchSession(let place):
            // An older server knows neither `live` nor `composer`; it sends whole answers and no choices.
            ["type": "session.watch", "hostId": place.hostId, "sessionId": place.sessionId, "live": true, "composer": true]
        case .unwatchSession:
            ["type": "session.unwatch"]
        case .readOlder(let place, let from):
            ["type": "session.older", "hostId": place.hostId, "sessionId": place.sessionId, "from": from]
        case .readStep(let place, let step, let file, let from):
            ["type": "session.step", "hostId": place.hostId, "sessionId": place.sessionId, "messageId": step.messageId, "stepId": step.id,
             "part": file == nil ? "output" : "diff", "file": file ?? 0, "from": from]
        case .showImage(let place, let image):
            ["type": "session.image", "hostId": place.hostId, "sessionId": place.sessionId, "messageId": image.messageId, "n": image.n]
        case .sendToSession(let mail):
            // An older server does not know `waits` and hands the message into the running turn.
            ["type": "session.send", "hostId": mail.place.hostId, "sessionId": mail.place.sessionId, "messageId": mail.id, "text": mail.text, "waits": true]
                .merging(mail.files.isEmpty ? [:] : ["attachments": mail.files.compactMap(\.item?.id)]) { $1 }
        case .stopSession(let place):
            ["type": "session.stop", "hostId": place.hostId, "sessionId": place.sessionId]
        case .choose(let choice, let place, let messageId):
            choice.body.merging(["type": "session.choose", "hostId": place.hostId, "sessionId": place.sessionId, "messageId": messageId]) { $1 }
        case .unqueue(let message, let place, let messageId):
            ["type": "session.unqueue", "hostId": place.hostId, "sessionId": place.sessionId, "messageId": messageId, "itemId": message.id]
        case .sendQueuedNow(let message, let place, let messageId):
            ["type": "session.sendNow", "hostId": place.hostId, "sessionId": place.sessionId, "messageId": messageId, "itemId": message.id]
        case .sessionOptions(let hostId, let directory):
            ["type": "session.options", "hostId": hostId].merging(directory.map { ["directory": $0] } ?? [:]) { $1 }
        case .sessionPlaces(let hostId):
            ["type": "session.places", "hostId": hostId]
        case .createSession(let order):
            order.body
        case .sessionAccounts(let hostId, let engine):
            ["type": "session.accounts", "hostId": hostId, "engine": engine]
        case .listSessions(let have):
            ["type": "sessions.all", "have": have]
        case .endSessionList:
            ["type": "sessions.all", "on": false]
        case .order(let order, let place, let messageId):
            order.body.merging(["hostId": place.hostId, "sessionId": place.sessionId, "messageId": messageId]) { $1 }
        case .setNotice(let event, let isOn):
            ["type": "notices.set", "settings": [event: isOn]]
        case .mute(let place, let isMuted):
            ["type": "notices.mute", "hostId": place.hostId, "sessionId": place.sessionId, "muted": isMuted]
        case .onScreen(let isActive, let place):
            ["type": "notices.screen", "active": isActive].merging(place.map { ["hostId": $0.hostId, "sessionId": $0.sessionId] } ?? [:]) { $1 }
        }
    }
}
