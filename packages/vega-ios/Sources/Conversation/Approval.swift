import Foundation
import LocalAuthentication
import Observation
import UIKit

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
    @ObservationIgnored private let isOnScreen: () -> Bool
    @ObservationIgnored private var waiting: PendingItem?
    @ObservationIgnored private var answered: Set<String> = []

    init(identify: @escaping (String) async -> Identity = Approval.askFaceID,
         isOnScreen: @escaping () -> Bool = { UIApplication.shared.applicationState == .active }) {
        self.identify = identify
        self.isOnScreen = isOnScreen
    }

    /// Whether the owner of the phone stands behind a choice that no longer asks anybody. A phone without a passcode cannot tell.
    func confirmsOwner(_ reason: String) async -> Identity { await identify(reason) }

    /// For a request shown elsewhere, with the same check of who approves.
    func another() -> Approval { Approval(identify: identify, isOnScreen: isOnScreen) }

    func pendingChanged(_ pending: PendingItem?) {
        waiting = pending
        let next = pending.flatMap { $0.isPermission && !answered.contains($0.id) ? $0 : nil }
        guard next != item else { return }
        if next?.id != item?.id { phase = .idle }
        item = next
    }

    /// Nothing leaves the phone before the owner is confirmed. A cancelled or failed check leaves the card open.
    func approve(_ scope: ApprovalScope = .once) async {
        guard let item, phase != .authenticating, isOnScreen(), scope == .once || scope == widerScope else { return }
        phase = .authenticating
        let identity = await identify("Vega'nın isteğini onayla: \(item.title)")
        // The host may have asked for something else meanwhile; one glance answers one request.
        guard self.item?.id == item.id else { return }
        switch identity {
        case .refused:
            phase = .refused
        case .unprotected where item.isIrreversible:
            phase = .passcodeRequired
        case .confirmed, .unprotected:
            answer(.approve(item, scope, faceID: identity == .confirmed))
        }
    }

    /// The user said yes aloud, which asks for Face ID like the button does. A locked phone leaves the card waiting.
    func approveAloud(_ itemId: String) async {
        guard item?.id == itemId else { return }
        await approve()
    }

    /// What the button between yes and no gives. A standing approval would let the next irreversible one through unseen.
    var widerScope: ApprovalScope? {
        if item?.today != nil { return .today }
        return item?.approvalType != nil && item?.isIrreversible == false ? .always : nil
    }

    func deny() {
        guard let item, phase != .authenticating else { return }
        answer(.deny(item))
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
