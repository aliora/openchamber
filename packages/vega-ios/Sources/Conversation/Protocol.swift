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
    /// Absent when the server offers no always-approve rule for this item.
    var approvalType: ApprovalType?

    var isPermission: Bool { kind == "permission" }
    var isIrreversible: Bool { irreversible == true }
}

struct JobStep: Decodable, Equatable {
    let kind: String
    let detail: String
}

struct Job: Decodable, Equatable, Identifiable {
    let id: String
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

struct StateMessage: Decodable {
    let state: VoiceState
    let voiceAvailable: Bool
    let reason: String?
    /// Whether the user can send files; absent from an older server.
    var files: Bool?
    let nap: Nap?
    /// False with a server that does not know the nap and leaves the field out.
    let canNap: Bool

    private enum CodingKeys: String, CodingKey { case state, voiceAvailable, reason, files, nap }

    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        state = try fields.decode(VoiceState.self, forKey: .state)
        voiceAvailable = try fields.decode(Bool.self, forKey: .voiceAvailable)
        reason = try fields.decodeIfPresent(String.self, forKey: .reason)
        files = try fields.decodeIfPresent(Bool.self, forKey: .files)
        nap = try fields.decodeIfPresent(Nap.self, forKey: .nap)
        canNap = fields.contains(.nap)
    }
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
    /// Written while Vega napped, so Vega never read it.
    var napping: Bool?

    var isUser: Bool { role == "user" }
    var files: [MediaItem] { media?.items ?? [] }
    var isEmpty: Bool { text.isEmpty && screen == nil && files.isEmpty && page == nil }

    /// The words to show. A line of files alone carries their names for clients that cannot show them.
    var words: String { !files.isEmpty && text == files.map(\.name).joined(separator: ", ") ? "" : text }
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
    case pending(PendingItem?)
    /// `itemId` names the card whose answer could not be carried out.
    case error(String, itemId: String?)
    case names([String])
    case audioFlush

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
    private struct Pending: Decodable { let item: PendingItem? }
    private struct Problem: Decodable { let message: String, itemId: String? }
    private struct Names: Decodable { let names: [String] }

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
        case "pending": body(Pending.self).map { .pending($0.item) }
        case "error": body(Problem.self).map { .error($0.message, itemId: $0.itemId) }
        case "names": body(Names.self).map { .names($0.names) }
        case "audio.flush": .audioFlush
        default: nil
        }
        guard let message else { return nil }
        self = message
    }
}

/// A sentence the phone heard. It keeps its id when it is sent again, so the host answers it once.
struct Utterance: Equatable {
    let id: String
    var text: String
    var startedAt: Date
}

enum ClientMessage {
    /// What the app understands beyond plain lines.
    static let capabilities = ["utterance", "work", "media", "nap"]

    case hello(clientId: String, capabilities: [String] = ClientMessage.capabilities)
    /// `rejoin` marks a phone coming back after a drop; it never takes the call from another device.
    case wake(rejoin: Bool)
    case sleep
    case nap(on: Bool)
    case mic(on: Bool)
    case interrupt
    case text(String, files: [String] = [])
    /// From the share menu, which must not take a call from the app.
    case share(String, files: [String])
    case utterance(Utterance, final: Bool)
    case approve(PendingItem, approved: Bool)
    case approveAlways(PendingItem, faceID: Bool)
    case answer(PendingItem, text: String)

    var json: String {
        let body: [String: Any] = switch self {
        case .hello(let clientId, let capabilities):
            ["type": "hello", "clientId": clientId, "platform": "ios", "capabilities": capabilities]
        case .wake(let rejoin):
            ["type": "wake", "rejoin": rejoin]
        case .sleep:
            ["type": "sleep"]
        case .nap(let on):
            ["type": "nap", "on": on]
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
        case .approve(let item, let approved):
            ["type": "approve", "jobId": item.jobId, "itemId": item.id, "decision": approved ? "approve" : "deny"]
        case .approveAlways(let item, let faceID):
            ["type": "approve", "jobId": item.jobId, "itemId": item.id, "decision": "approve", "scope": "always",
             "method": faceID ? "faceid" : "button"]
        case .answer(let item, let text):
            ["type": "answer", "jobId": item.jobId, "itemId": item.id, "answer": text]
        }
        let data = (try? JSONSerialization.data(withJSONObject: body, options: .sortedKeys)) ?? Data()
        return String(decoding: data, as: UTF8.self)
    }
}
