import Foundation
import LocalAuthentication
import Observation

/// Who confirmed that the owner of the phone approves.
enum Identity {
    case confirmed
    /// The phone has no passcode, so nobody can be told apart.
    case unprotected
    case refused
}

/// A permission waiting for the user. An action that cannot be undone never passes without Face ID.
@MainActor @Observable
final class Approval {
    enum Phase: Equatable {
        case idle, authenticating, refused, passcodeRequired
    }

    private(set) var item: PendingItem?
    private(set) var phase = Phase.idle
    /// False when the message could not leave the phone.
    @ObservationIgnored var send: (ClientMessage) -> Bool = { _ in false }

    @ObservationIgnored private let identify: (String) async -> Identity
    @ObservationIgnored private var waiting: PendingItem?
    @ObservationIgnored private var answered: Set<String> = []

    init(identify: @escaping (String) async -> Identity = Approval.askFaceID) {
        self.identify = identify
    }

    func pendingChanged(_ pending: PendingItem?) {
        waiting = pending
        let next = pending.flatMap { $0.isPermission && !answered.contains($0.id) ? $0 : nil }
        guard next != item else { return }
        if next?.id != item?.id { phase = .idle }
        item = next
    }

    func approve(always: Bool) async {
        guard let item, phase != .authenticating else { return }
        phase = .authenticating
        let identity = await identify(item.isIrreversible ? "Geri alınamaz işi onayla: \(item.title)" : "Vega'nın isteğini onayla: \(item.title)")
        // The host may have asked for something else meanwhile; one glance answers one request.
        guard self.item?.id == item.id else { return }
        switch identity {
        case .refused:
            phase = .refused
        case .unprotected where item.isIrreversible:
            phase = .passcodeRequired
        case .confirmed, .unprotected:
            answer(always && !item.isIrreversible ? .approveAlways(item, faceID: identity == .confirmed) : .approve(item, approved: true))
        }
    }

    /// A standing approval would let the next one through without Face ID.
    var offersAlways: Bool { item?.approvalType != nil && item?.isIrreversible == false }

    func deny() {
        guard let item, phase != .authenticating else { return }
        answer(.approve(item, approved: false))
    }

    /// The host could not carry the answer out: the request still waits.
    func answerFailed(_ itemId: String) {
        guard answered.remove(itemId) != nil else { return }
        pendingChanged(waiting)
        phase = .refused
    }

    private func answer(_ message: ClientMessage) {
        guard let item, send(message) else { return phase = .idle }
        answered.insert(item.id)
        self.item = nil
        phase = .idle
    }

    /// A fresh context every time, so one glance never approves two requests. It does not ask first whether Face ID is
    /// available: right after unlocking, the answer is a false no.
    nonisolated static func askFaceID(_ reason: String) async -> Identity {
        let context = LAContext()
        context.touchIDAuthenticationAllowableReuseDuration = 0
        do {
            return try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) ? .confirmed : .refused
        } catch {
            return (error as? LAError)?.code == .passcodeNotSet ? .unprotected : .refused
        }
    }
}
