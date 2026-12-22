import Foundation

// The `/api/vega/ws` protocol as packages/ui/src/lib/vega/vega-client.ts speaks it. Text frames carry
// JSON, binary frames carry PCM16 LE audio (16 kHz mono up, 24 kHz mono down). A message type or field
// this build does not know is ignored, so an older or newer server never breaks the screen.

enum VegaVoiceState: String, Decodable {
    case asleep, connecting, listening, thinking, speaking
}

/// The kind of action a permission is; an always-approve rule on the server covers every later one of the same kind.
struct VegaApprovalType: Decodable, Equatable {
    let kind: String
    let tool: String?
    let rule: String?

    var label: String {
        let toolLabel = tool.map { String(localized: "Araç: \($0)") }
        return [kindLabel ?? (toolLabel == nil ? kind : nil), toolLabel, ruleLabel].compactMap { $0 }.joined(separator: " · ")
    }

    /// Every reason the action is irreversible (`delete+unattended`), in words.
    private var ruleLabel: String? {
        rule?.split(separator: "+").map { name in
            switch name {
            case "delete": return String(localized: "silme")
            case "push": return String(localized: "push ya da birleştirme")
            case "deploy": return String(localized: "deploy ya da yeniden başlatma")
            case "payment": return String(localized: "ödeme")
            case "unattended": return String(localized: "araçları sormadan çalıştırır")
            default: return String(name)
            }
        }.joined(separator: " + ")
    }

    private var kindLabel: String? {
        switch kind {
        case "answer_question": return String(localized: "Oturum sorularına yanıtlar")
        case "reply_permission": return String(localized: "Oturum izinlerine yanıtlar")
        case "send_to_session": return String(localized: "Başka oturumlara mesajlar")
        case "run_scheduled": return String(localized: "Zamanlanmış görevleri çalıştırma")
        case "toggle_scheduled": return String(localized: "Zamanlanmış görevleri açıp kapatma")
        case "change_setting": return String(localized: "Ayarları değiştirme")
        default: return nil
        }
    }
}

struct VegaPendingItem: Decodable, Equatable, Identifiable {
    let id: String
    let jobId: String
    let kind: String
    let title: String
    let detail: String
    let critical: Bool
    let irreversible: Bool
    /// Absent when the server offers no always-approve rule for this item.
    let approvalType: VegaApprovalType?

    var isPermission: Bool { kind == "permission" }

    private enum CodingKeys: String, CodingKey {
        case id, jobId, kind, title, detail, critical, irreversible, approvalType
    }

    init(id: String, jobId: String, kind: String, title: String, detail: String, critical: Bool, irreversible: Bool, approvalType: VegaApprovalType? = nil) {
        self.id = id
        self.jobId = jobId
        self.kind = kind
        self.title = title
        self.detail = detail
        self.critical = critical
        self.irreversible = irreversible
        self.approvalType = approvalType
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        jobId = try container.decode(String.self, forKey: .jobId)
        kind = try container.decode(String.self, forKey: .kind)
        title = try container.decode(String.self, forKey: .title)
        detail = try container.decodeIfPresent(String.self, forKey: .detail) ?? ""
        critical = try container.decodeIfPresent(Bool.self, forKey: .critical) ?? false
        irreversible = try container.decodeIfPresent(Bool.self, forKey: .irreversible) ?? false
        approvalType = try container.decodeIfPresent(VegaApprovalType.self, forKey: .approvalType)
    }
}

/// What a job is doing now; the screen words it. `kind` stays text, so one a newer server adds reads as no step.
struct VegaJobStep: Decodable, Equatable {
    let kind: String
    let detail: String
}

struct VegaJob: Decodable, Equatable, Identifiable {
    let id: String
    let hostId: String
    let hostLabel: String
    let sessionId: String
    let title: String
    let status: String
    /// Server clock in ms; optional so a message from an older server still decodes.
    let startedAt: Double?
    let endedAt: Double?
    let pending: VegaPendingItem?
    var step: VegaJobStep?

    var isRunning: Bool { status == "running" || status == "waiting" }
}

struct VegaStateMessage: Decodable {
    let state: VegaVoiceState
    let voiceAvailable: Bool
    let reason: String?
    let grantAvailable: Bool?
    let autoApprove: Bool?
    let conversationId: String?
    let autoApproveExpiresInMs: Double?
}

/// A page Vega drew. It never fails to decode: one bad page must not cost the whole history.
struct VegaPage: Decodable, Equatable {
    let html: String?

    private enum CodingKeys: String, CodingKey { case html }

    init(from decoder: Decoder) throws {
        html = try? decoder.container(keyedBy: CodingKeys.self).decode(String.self, forKey: .html)
    }
}

struct VegaTranscriptLine: Decodable, Equatable, Identifiable {
    let id: String
    let role: String
    var text: String
    var final: Bool
    var source: String?
    var flags: [String]?
    /// When the server first sent the line, in ms on its clock; absent from older servers.
    var at: Double?
    /// Drawn instead of the text, which is then the page's title.
    var page: VegaPage?
    /// Arrived live on this device, so it is revealed as Vega says it; saved history shows at once.
    var streamed = false

    var isUser: Bool { role == "user" }
    var isFlagged: Bool { !(flags ?? []).isEmpty }

    private enum CodingKeys: String, CodingKey {
        case id, role, text, final, source, flags, at, page
    }
}

struct VegaActivity: Decodable, Equatable, Identifiable {
    let id: String
    let kind: String
    let label: String
    var receivedAt = Date()

    private enum CodingKeys: String, CodingKey {
        case id, kind, label
    }
}

struct VegaMedia: Decodable, Equatable, Identifiable {
    let id: String
    let kind: String
    let url: String
    let caption: String?

    var isVideo: Bool { kind == "video" }
}

struct VegaShowRequest: Decodable {
    let jobId: String
    let sessionId: String
    let hostId: String
}

enum VegaServerMessage {
    case state(VegaStateMessage)
    case transcript(VegaTranscriptLine)
    case history([VegaTranscriptLine])
    case jobs([VegaJob])
    case jobStep(jobId: String, VegaJobStep?)
    case pending(VegaPendingItem?)
    case show(VegaShowRequest)
    /// `itemId` names the card whose answer could not be carried out.
    case error(String, itemId: String?)
    case audioFlush
    case activity(VegaActivity)
    case media(VegaMedia)

    private struct Envelope: Decodable {
        let type: String
    }

    private struct HistoryBody: Decodable {
        let lines: [VegaTranscriptLine]
    }

    private struct JobsBody: Decodable {
        let jobs: [VegaJob]
    }

    private struct JobStepBody: Decodable {
        let jobId: String
        let step: VegaJobStep?
    }

    private struct PendingBody: Decodable {
        let item: VegaPendingItem?
    }

    private struct ErrorBody: Decodable {
        let message: String
        let itemId: String?
    }

    static func parse(_ text: String) -> VegaServerMessage? {
        guard let data = text.data(using: .utf8) else { return nil }
        let decoder = JSONDecoder()
        guard let envelope = try? decoder.decode(Envelope.self, from: data) else { return nil }
        do {
            switch envelope.type {
            case "state": return .state(try decoder.decode(VegaStateMessage.self, from: data))
            case "transcript": return .transcript(try decoder.decode(VegaTranscriptLine.self, from: data))
            case "history": return .history(try decoder.decode(HistoryBody.self, from: data).lines)
            case "jobs": return .jobs(try decoder.decode(JobsBody.self, from: data).jobs)
            case "job.step":
                let body = try decoder.decode(JobStepBody.self, from: data)
                return .jobStep(jobId: body.jobId, body.step)
            case "pending": return .pending(try decoder.decode(PendingBody.self, from: data).item)
            case "show": return .show(try decoder.decode(VegaShowRequest.self, from: data))
            case "error":
                let body = try decoder.decode(ErrorBody.self, from: data)
                return .error(body.message, itemId: body.itemId)
            case "audio.flush": return .audioFlush
            case "activity": return .activity(try decoder.decode(VegaActivity.self, from: data))
            case "media": return .media(try decoder.decode(VegaMedia.self, from: data))
            default: return nil
            }
        } catch {
            return nil
        }
    }
}

enum VegaGrantMethod: String {
    case faceid, button
}

enum VegaClientMessage {
    case hello(clientId: String)
    /// `rejoin` marks a phone coming back after a drop; it never takes the call from another device.
    case wake(rejoin: Bool)
    case sleep
    /// Mutes or opens the microphone; the call goes on either way.
    case mic(on: Bool)
    case interrupt
    case approve(VegaPendingItem, approved: Bool)
    case approveAlways(VegaPendingItem, method: VegaGrantMethod)
    case revoke
    case answer(VegaPendingItem, text: String)
    case text(String)

    var json: String {
        let body: [String: Any]
        switch self {
        case .hello(let clientId):
            body = ["type": "hello", "clientId": clientId, "platform": "ios"]
        case .wake(let rejoin):
            body = rejoin ? ["type": "wake", "rejoin": true] : ["type": "wake"]
        case .sleep:
            body = ["type": "sleep"]
        case .mic(let on):
            body = ["type": "mic", "on": on]
        case .interrupt:
            body = ["type": "interrupt"]
        case .approve(let item, let approved):
            body = ["type": "approve", "jobId": item.jobId, "itemId": item.id, "decision": approved ? "approve" : "deny"]
        case .approveAlways(let item, let method):
            body = [
                "type": "approve", "jobId": item.jobId, "itemId": item.id, "decision": "approve",
                "scope": "always", "method": method.rawValue,
            ]
        case .revoke:
            body = ["type": "revoke"]
        case .answer(let item, let text):
            body = ["type": "answer", "jobId": item.jobId, "itemId": item.id, "answer": text]
        case .text(let text):
            body = ["type": "text", "text": text]
        }
        guard let data = try? JSONSerialization.data(withJSONObject: body) else { return "{}" }
        return String(decoding: data, as: UTF8.self)
    }
}
