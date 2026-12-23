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

struct StateMessage: Decodable {
    let state: VoiceState
    let voiceAvailable: Bool
    let reason: String?
}

struct Line: Codable, Equatable, Identifiable {
    /// A page Vega drew. It never fails to decode: one bad page must not cost the whole history.
    struct Page: Codable, Equatable {
        let html: String?

        private enum CodingKeys: String, CodingKey { case html }

        init(from decoder: Decoder) {
            html = try? decoder.container(keyedBy: CodingKeys.self).decode(String.self, forKey: .html)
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

    var isUser: Bool { role == "user" }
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
    case hello(clientId: String)
    /// `rejoin` marks a phone coming back after a drop; it never takes the call from another device.
    case wake(rejoin: Bool)
    case sleep
    case mic(on: Bool)
    case interrupt
    case text(String)
    case utterance(Utterance, final: Bool)
    case approve(PendingItem, approved: Bool)
    case approveAlways(PendingItem, faceID: Bool)
    case answer(PendingItem, text: String)

    var json: String {
        let body: [String: Any] = switch self {
        case .hello(let clientId):
            ["type": "hello", "clientId": clientId, "platform": "ios", "capabilities": ["utterance", "work"]]
        case .wake(let rejoin):
            ["type": "wake", "rejoin": rejoin]
        case .sleep:
            ["type": "sleep"]
        case .mic(let on):
            ["type": "mic", "on": on]
        case .interrupt:
            ["type": "interrupt"]
        case .text(let text):
            ["type": "text", "text": text]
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
