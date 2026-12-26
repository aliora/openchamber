import Foundation
import Observation

/// A session opened from the list: what it said last, and what it waits for, which is decided right here.
@MainActor @Observable
final class SessionPanel {
    nonisolated static let gone = "Bu istek artık beklemiyor. Başka bir cihazdan cevaplanmış ya da süresi dolmuş olabilir."
    private static let unsent = "Cevabın iletilemedi, istek hâlâ bekliyor. Tekrar dene."

    let place: SessionPlace
    let row: SessionRow?
    private(set) var detail: SessionDetail?
    private(set) var answeredId: String?
    private(set) var notice: String?
    /// The answer arrived and nothing else waits here.
    private(set) var isDone = false
    let approval: Approval

    /// A session opened as a chat hears of every change until it closes.
    @ObservationIgnored private let watches: Bool
    @ObservationIgnored private let send: (ClientMessage) -> Bool
    /// An answer sent before the line dropped may never have arrived.
    @ObservationIgnored private var isAnswerUncertain = false

    init(place: SessionPlace, row: SessionRow?, approval: Approval, watches: Bool = false, send: @escaping (ClientMessage) -> Bool) {
        (self.place, self.row, self.approval, self.watches, self.send) = (place, row, approval, watches, send)
        approval.send = { [weak self] in self?.reply($0) ?? false }
        refresh()
    }

    var title: String { detail?.title ?? row?.title ?? "Oturum" }
    var status: WorkStatus? { detail?.status ?? row?.status }
    var question: PendingItem? { detail?.pending.flatMap { $0.isPermission ? nil : $0 } }

    func refresh() { _ = send(watches ? .watchSession(place) : .openSession(place)) }

    func lineCameBack() {
        isAnswerUncertain = answeredId != nil
        refresh()
    }

    func answer(_ item: PendingItem, _ answers: QuestionAnswers) {
        guard answeredId != item.id, answers.isComplete(for: item.asked) else { return }
        _ = reply(.answer(item, answers))
    }

    private func reply(_ message: ClientMessage) -> Bool {
        guard let item = detail?.pending, send(.replyInSession(place, message)) else { return false }
        (answeredId, notice) = (item.id, nil)
        return true
    }

    func receive(_ next: SessionDetail) {
        guard next.place == place else { return }
        let before = detail?.pending
        detail = next
        approval.pendingChanged(next.pending)
        if let answer = next.answer {
            answered(answer, next)
        } else if isAnswerUncertain, next.failed == nil, let answeredId {
            answered(.init(itemId: answeredId, result: next.pending?.id == answeredId ? .failed : .gone), next)
        } else if let before, next.failed == nil, next.pending?.id != before.id, answeredId != before.id {
            notice = Self.gone
        }
    }

    private func answered(_ answer: SessionDetail.Answer, _ next: SessionDetail) {
        (answeredId, isAnswerUncertain) = (nil, false)
        switch answer.result {
        case .sent:
            notice = nil
            isDone = next.pending == nil
        case .gone:
            notice = Self.gone
        case .failed:
            notice = answer.message ?? Self.unsent
            approval.answerFailed(answer.itemId)
        }
    }
}

/// Each opening is its own screen, which keeps its contents while it slides away.
extension SessionPanel: Hashable {
    nonisolated static func == (lhs: SessionPanel, rhs: SessionPanel) -> Bool { lhs === rhs }
    nonisolated func hash(into hasher: inout Hasher) { hasher.combine(ObjectIdentifier(self)) }
}
