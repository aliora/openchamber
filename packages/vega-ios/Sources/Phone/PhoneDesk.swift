import UIKit

/// Runs what Vega asks of this phone. A new ability is one handler in `handlers` and one entry in the server's
/// `phone-actions.js`.
@MainActor
final class PhoneDesk {
    /// Each checks its inputs and returns what it would do. The names are those of the server.
    static let handlers: [String: PhoneHandler] = [
        CalendarWork.handlers, ReminderWork.handlers, AlarmWork.handlers, ContactWork.handlers,
        PlaceWork.handlers, WindowWork.handlers, DeviceWork.handlers,
    ].reduce(into: [:]) { $0.merge($1) { first, _ in first } }

    /// Hands an answer to the line. A lost one is asked for again by the server.
    var send: (_ result: [String: Any]) -> Void = { _ in }

    private let handlers: [String: PhoneHandler]
    private let log: PhoneLog
    private var running: [String: Task<Void, Never>] = [:]

    init(handlers: [String: PhoneHandler] = PhoneDesk.handlers, log: PhoneLog? = nil) {
        self.handlers = handlers
        self.log = log ?? PhoneLog()
    }

    func receive(_ call: PhoneCall) {
        guard running[call.id] == nil else { return }
        running[call.id] = Task {
            let result = await answer(call)
            running[call.id] = nil
            send(result)
        }
    }

    /// Stops what has not changed anything yet.
    func cancel(_ id: String) {
        running[id]?.cancel()
    }

    /// The owner left this Vega; what it did here can no longer be taken back from it.
    func forget() {
        running.values.forEach { $0.cancel() }
        log.forget()
    }

    /// Returns once nothing runs, or after a few seconds. Opening another app must not cost the answer.
    func settle() async {
        for _ in 0..<10 {
            try? await Task.sleep(for: .milliseconds(500))
            if running.isEmpty { return }
        }
    }

    func answer(_ call: PhoneCall) async -> [String: Any] {
        do {
            if let known = log.entry(call.id) {
                guard let answer = known.answer, var result = (try? JSONSerialization.jsonObject(with: answer)) as? [String: Any]
                else { throw PhoneFailure(code: .unknown, message: "Interrupted") }
                result["done"] = true
                return result
            }
            guard call.action != "undo" else { return try await undo(call) }
            guard let handler = handlers[call.action] else { throw PhoneFailure(code: .unsupported, message: call.action) }
            let plan = try await handler(call)
            if call.describe == true { return Self.result(call.id, card: plan.ask, undo: !plan.isFinal) }
            if plan.reachesOthers, call.approved != true { throw PhoneFailure(code: .ask, message: "Other people are in it.") }
            try Task.checkCancellation()
            guard plan.changes else { return Self.result(call.id, data: try await plan.run().data) }
            return try await once(call.id, plan.run)
        } catch {
            return Self.result(call.id, failure: Self.failure(error))
        }
    }

    private func once(_ id: String, _ run: @MainActor () async throws -> PhonePlan.Done) async throws -> [String: Any] {
        do { try log.begin(id) } catch { throw PhoneFailure.failed("The phone could not write to its storage, so nothing was done.") }
        do {
            let done = try await run()
            let result = Self.result(id, card: done.card, data: done.data, undo: done.undo != nil)
            log.finish(id, answer: (try? JSONSerialization.data(withJSONObject: result)) ?? Data(), undo: done.undo)
            return result
        } catch {
            log.drop(id)
            throw error
        }
    }

    private func undo(_ call: PhoneCall) async throws -> [String: Any] {
        guard let id = call.parameters.id, let step = log.entry(id)?.undo else { throw PhoneFailure.failed("This can no longer be taken back.") }
        return try await once(call.id) {
            try await step.run()
            return .init()
        }
    }

    private static func failure(_ error: Error) -> PhoneFailure {
        switch error {
        case let failure as PhoneFailure: failure
        case is CancellationError: .failed("Cancelled.")
        default: .failed(String(error.localizedDescription.prefix(400)))
        }
    }

    private static func result(_ id: String, card: PhoneText? = nil, data: Any? = nil, undo: Bool = false) -> [String: Any] {
        var result = answered(id, ok: true)
        if let card {
            var shown: [String: Any] = ["title": String(card.title.prefix(500)), "undo": undo]
            if let detail = card.detail { shown["detail"] = String(detail.prefix(500)) }
            if !card.fields.isEmpty { shown["fields"] = card.fields.map { ["label": $0.label, "value": String($0.value.prefix(500))] } }
            result["card"] = shown
        }
        if let data { result["data"] = data }
        return result
    }

    private static func result(_ id: String, failure: PhoneFailure) -> [String: Any] {
        var result = answered(id, ok: false)
        result["error"] = ["code": failure.code.rawValue, "message": failure.message]
        return result
    }

    private static func answered(_ id: String, ok: Bool) -> [String: Any] {
        let zone = TimeZone.current
        return ["id": id, "ok": ok, "time": "\(PhoneTime.text(.now)) \(zone.identifier)"]
    }
}

extension PhoneUndo {
    @MainActor
    func run() async throws {
        switch self {
        case .removeEvent(let id): try await CalendarWork.remove(id)
        case .restoreEvent(let record, let id): try await CalendarWork.restore(record, to: id)
        case .removeReminder(let id): try await ReminderWork.remove(id)
        case .restoreReminder(let record, let id): try await ReminderWork.restore(record, to: id)
        case .cancelAlarm(let id): try AlarmWork.cancel(id)
        case .setAlarm(let record): try await AlarmWork.set(record)
        case .removeContact(let id): try await ContactWork.remove(id)
        case .restoreContact(let record): try await ContactWork.restore(record)
        case .cancelNotification(let id): try await DeviceWork.cancelNotification(id)
        }
    }
}

enum PhoneAccess {
    /// A permission the owner turned off is only turned on again in Settings; the card says which one.
    static func denied(_ name: String) -> PhoneFailure { .init(code: .permission, message: "\(name) izni kapalı") }

    /// The system shows its permission window, and any other window, only over an app in front.
    @MainActor
    static func requireFront() throws {
        guard UIApplication.shared.applicationState != .background else { throw PhoneFailure.background }
    }
}
