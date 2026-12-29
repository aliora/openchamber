import Foundation
import Observation

/// One finished video and what the owner said about it.
struct ReviewCard: Decodable, Equatable, Identifiable {
    let story: String
    let title: String
    /// Names this very file. Empty while there is none.
    let sha: String
    let hasVideo: Bool
    let seconds: Double?
    let bytes: Int64
    let arrivedAt: Double
    /// Goes up with every decision, so an old screen cannot decide.
    let turn: Int
    let note: String
    /// Another video took the place of one that was sent back; `note` is what it was sent back with.
    let renewed: Bool
    let undoable: Bool

    var id: String { story }
    var place: ReviewPlace { ReviewPlace(story: story, sha: sha) }

    /// The file for the player. Its id is also its path on the computer and its folder in the cache.
    var video: MediaItem? {
        guard hasVideo, !sha.isEmpty else { return nil }
        return MediaItem(id: "\(story)/\(sha)", kind: .video, name: "\(story).mp4", mime: "video/mp4", size: bytes, width: 1080, height: 1920, duration: seconds)
    }

    private enum CodingKeys: String, CodingKey {
        case story, title, sha, seconds, bytes, turn, note, renewed, undoable
        case hasVideo = "has_video", arrivedAt = "arrived_at"
    }
}

/// The video that is on the screen. A newer file of the same story is another place.
struct ReviewPlace: Hashable {
    let story: String
    let sha: String
}

struct ReviewBoard: Decodable, Equatable {
    var waiting: [ReviewCard] = []
    var approved: [ReviewCard] = []
    var fix: [ReviewCard] = []
    var trash: [ReviewCard] = []
    var noteLimit = 1000

    private enum CodingKeys: String, CodingKey {
        case waiting, approved, fix, trash
        case noteLimit = "note_limit"
    }

    private var groups: [(ReviewGroup, [ReviewCard])] { [(.waiting, waiting), (.approved, approved), (.fix, fix), (.trash, trash)] }

    func find(_ place: ReviewPlace) -> (group: ReviewGroup, card: ReviewCard)? {
        for (group, cards) in groups {
            if let card = cards.first(where: { $0.place == place }) { return (group, card) }
        }
        return nil
    }

    func newest(of story: String) -> ReviewPlace? { groups.flatMap(\.1).first { $0.story == story && !$0.sha.isEmpty }?.place }

    var isEmpty: Bool { groups.allSatisfy { $0.1.isEmpty } }
    var waitingLabel: String? { waiting.isEmpty ? nil : "\(waiting.count) video onay bekliyor" }
}

enum ReviewGroup {
    case waiting, approved, fix, trash
}

enum ReviewDecision: String {
    case approve, fix, trash, undo

    /// Where the card is once the decision counts.
    var group: ReviewGroup {
        switch self {
        case .approve: .approved
        case .fix: .fix
        case .trash: .trash
        case .undo: .waiting
        }
    }
}

/// The videos that wait for the owner's word. Only a tap on `ReviewScreen` calls `decide`: no spoken word, notice button or
/// message of the server leads there.
@MainActor @Observable
final class Reviews {
    private static let route = "/api/vega/reviews"
    /// The computer reads a new video whole before its first answer.
    private static let limit = Duration.seconds(40)

    /// Nil with a computer that has no videos to review, and until it has answered.
    private(set) var board: ReviewBoard?
    /// Why the lists could not be read.
    private(set) var problem: String?
    /// Why the last decision does not count.
    private(set) var refusal: String?
    private(set) var isDeciding = false
    var isOpen = false
    /// The video opened from the list; empty shows the list.
    var path: [ReviewPlace] = [] {
        didSet { refusal = nil }
    }
    let library: MediaLibrary

    @ObservationIgnored private let send: MediaLibrary.Send
    /// Counts what makes an answer that is still on its way too old to show.
    @ObservationIgnored private var round = 0

    init(folder: URL = .cachesDirectory.appending(path: "reviews"), send: @escaping MediaLibrary.Send) {
        self.send = send
        library = MediaLibrary(route: Self.route, folder: folder, send: send)
    }

    /// Straight to the video when it is the only one.
    func open() {
        let only = board?.waiting.count == 1 ? board?.waiting.first : nil
        show(only.flatMap { $0.video == nil ? nil : $0.place })
    }

    func show(_ place: ReviewPlace?) {
        (path, isOpen) = (place.map { [$0] } ?? [], true)
    }

    func close() { (path, isOpen) = ([], false) }

    /// Left out while a decision is on its way: its answer brings the lists.
    func refresh() async {
        if !isDeciding { await read() }
    }

    private func read() async {
        round += 1
        let mine = round
        do {
            let board = try await ask(HostRequest(path: Self.route, limit: Self.limit))
            if mine == round { (self.board, problem) = (board, nil) }
        } catch {
            guard mine == round else { return }
            // Neither a computer without reviews nor an older one has the lists.
            if case ReviewProblem.none = error { board = nil }
            problem = Self.words(error)
        }
    }

    /// True once the decision counts. It is sent once and never repeated by itself.
    @discardableResult
    func decide(_ decision: ReviewDecision, _ card: ReviewCard, note: String = "") async -> Bool {
        guard !isDeciding else { return false }
        (isDeciding, refusal) = (true, nil)
        defer { isDeciding = false }
        round += 1
        do {
            let order = Order(story: card.story, decision: decision.rawValue, sha: card.sha, turn: card.turn, note: note)
            let request = HostRequest(method: "POST", path: "\(Self.route)/decision", headers: ["Content-Type": "application/json"],
                                      body: try JSONEncoder().encode(order), limit: Self.limit)
            (board, problem) = (try await ask(request), nil)
            return true
        } catch let problem as ReviewProblem {
            await read()
            refusal = Self.words(problem)
            return false
        } catch {
            // The answer got lost, perhaps not the decision, so the list tells.
            await read()
            guard problem == nil, let now = board?.find(card.place) else {
                refusal = "Bağlantı koptu. Kararın ulaşıp ulaşmadığı bağlantı dönünce burada görünür."
                return false
            }
            if now.group == decision.group, now.card.turn > card.turn { return true }
            refusal = "Kararın gitmedi. Yeniden dene."
            return false
        }
    }

    func forget() {
        round += 1
        close()
        (board, problem) = (nil, nil)
        library.forget()
    }

    private struct Order: Encodable {
        let story: String, decision: String, sha: String, turn: Int, note: String
    }

    private struct Answer: Decodable { let error: String?, code: String? }

    private enum ReviewProblem: Error {
        case none, told(String)
    }

    private func ask(_ request: HostRequest) async throws -> ReviewBoard {
        let response = try await send(request)
        if response.status == 200 {
            guard let board = try? response.decoded(ReviewBoard.self) else { throw ReviewProblem.told("Onay listesi okunamadı.") }
            return board
        }
        let answer = try? response.decoded(Answer.self)
        if response.status == 404, answer?.code != "gone" { throw ReviewProblem.none }
        throw ReviewProblem.told(answer?.error ?? "Onay listesi alınamadı.")
    }

    private static func words(_ error: Error) -> String {
        switch error {
        case ReviewProblem.none: "Bu bilgisayarda video onayı yok."
        case ReviewProblem.told(let words): words
        default: "Bilgisayara ulaşılamıyor."
        }
    }
}
