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
    /// When the last decision was made; 0 before the first.
    var at: Double?
    /// The session that is asked for it. A computer that ties none to it, or an older one, leaves it out.
    var session: ReviewSession?
    /// What is asked about the video, "publish" or nothing. A decision names it, so only an app that asked about publishing says yes to it.
    var question: String?
    /// When the video is to go out.
    var publishAt: Double?

    var id: String { story }
    var isForPublishing: Bool { question == "publish" }
    var place: ReviewPlace { ReviewPlace(story: story, sha: sha) }
    var sessionPlace: SessionPlace { session.map { SessionPlace(hostId: $0.hostId, sessionId: $0.sessionId) } ?? .videos }

    /// The file for the player. Its id is also its path on the computer and its folder in the cache.
    var video: MediaItem? {
        guard hasVideo, !sha.isEmpty else { return nil }
        return MediaItem(id: "\(story)/\(sha)", kind: .video, name: "\(story).mp4", mime: "video/mp4", size: bytes, width: 1080, height: 1920, duration: seconds)
    }

    /// "Çarşamba 20:00", with the date when that day is not one of the coming week.
    func publishTime(_ now: Date = .now) -> String? {
        guard isForPublishing, let publishAt else { return nil }
        let date = Date(timeIntervalSince1970: publishAt), turkish = Locale(identifier: "tr_TR")
        let time = date.formatted(.dateTime.hour(.twoDigits(amPM: .omitted)).minute(.twoDigits).locale(turkish))
        let isNear = date >= now && date < Calendar.current.startOfDay(for: now).addingTimeInterval(6 * 86_400)
        let day = date.formatted(isNear ? .dateTime.weekday(.wide).locale(turkish) : .dateTime.day().month(.wide).weekday(.wide).locale(turkish))
        return "\(day) \(time)"
    }

    private enum CodingKeys: String, CodingKey {
        case story, title, sha, seconds, bytes, turn, note, renewed, undoable, at, session, question
        case hasVideo = "has_video", arrivedAt = "arrived_at", publishAt = "publish_at"
    }
}

struct ReviewSession: Decodable, Equatable {
    let hostId: String
    let sessionId: String
    var title: String?
    var hostLabel: String?
}

extension SessionPlace {
    /// Where the videos without a session are. No machine knows it.
    static let videos = SessionPlace(hostId: "", sessionId: "videos")
}

/// The video that is on the screen. A newer file of the same story is another place.
struct ReviewPlace: Hashable, Identifiable {
    let story: String
    let sha: String

    var id: Self { self }
}

/// A video with where it stands.
struct ReviewItem: Equatable, Identifiable {
    let group: ReviewGroup
    let card: ReviewCard

    var id: String { card.id }

    /// The message by which the session heard of the decision, unless one after it took the decision back.
    func message(in messages: [SessionMessage]) -> String? {
        func says(_ message: SessionMessage, _ words: [String]) -> Bool {
            message.isUser && words.contains { message.text?.hasPrefix("\($0) (\(card.story))") == true }
        }
        guard let last = messages.last(where: { says($0, group.spoken + ["Karar geri alındı"]) }) else { return nil }
        return says(last, group.spoken) ? last.id : nil
    }

    /// Without that message a decision stays at the end of the session for a day.
    func isRecent(_ now: Date = .now) -> Bool { group == .waiting || now.timeIntervalSince1970 - (card.at ?? 0) < 86_400 }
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

    /// Every video that can be watched, what waits last.
    private var items: [ReviewItem] {
        let groups: [(ReviewGroup, [ReviewCard])] = [(.approved, approved), (.fix, fix), (.trash, trash), (.waiting, waiting)]
        return groups.flatMap { group, cards in cards.filter { $0.video != nil }.map { ReviewItem(group: group, card: $0) } }
    }

    func find(_ place: ReviewPlace) -> ReviewItem? { items.first { $0.card.place == place } }

    func newest(of story: String) -> ReviewPlace? { items.first { $0.card.story == story }?.card.place }

    /// What was decided within a day and has nothing waiting beside it, the last one first.
    fileprivate var decided: [ReviewCard] {
        let waiting = Set(waiting.filter { $0.video != nil }.map(\.sessionPlace))
        return items.filter { $0.isRecent() }.map(\.card).filter { !waiting.contains($0.sessionPlace) }.sorted { ($0.at ?? 0) > ($1.at ?? 0) }
    }

    func items(in place: SessionPlace) -> [ReviewItem] { items.filter { $0.card.sessionPlace == place } }
}

enum ReviewGroup {
    case waiting, approved, fix, trash

    /// How the computer begins the message that tells the session.
    fileprivate var spoken: [String] {
        switch self {
        case .waiting: []
        case .approved: ["Onayla", "Yayınla"]
        case .fix: ["Düzelt"]
        case .trash: ["Çöpe at"]
        }
    }
}

extension [SessionHost] {
    /// A session whose video waits for the owner waits like one that asks something. It is a row also when its machine is away or
    /// no longer has it, while there is something to decide or take back. The videos without a session have one of their own.
    func asking(for board: ReviewBoard?) -> [SessionHost] {
        guard let board else { return self }
        var hosts = self
        for card in board.waiting.reversed() where card.video != nil { hosts.wait(for: card) }
        for card in board.decided { hosts.wait(for: card, isDecided: true) }
        return hosts
    }

    private mutating func wait(for card: ReviewCard, isDecided: Bool = false) {
        let place = card.sessionPlace
        let host = firstIndex { $0.id == place.hostId } ?? endIndex
        if host == endIndex { append(SessionHost(id: place.hostId, label: card.session?.hostLabel ?? "Vega", online: card.session == nil, sessions: [])) }
        let row = self[host].sessions.firstIndex { $0.id == place.sessionId } ?? self[host].sessions.endIndex
        if row == self[host].sessions.endIndex {
            self[host].sessions.append(SessionRow(id: place.sessionId, title: card.session?.title ?? "Video onayı", status: .done, updatedAt: (isDecided ? card.at ?? 0 : card.arrivedAt) * 1000))
        }
        if !isDecided { (self[host].sessions[row].status, self[host].sessions[row].asks) = (.waiting, "video") }
    }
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

/// The videos that wait for the owner's word. Only a tap on the card in its session or on the video itself calls `decide`: no spoken word, notice button or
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
    /// Why the last decision does not count, and for which story.
    private(set) var refusal: (story: String, text: String)?
    /// The story whose decision is on its way.
    private(set) var deciding: String?
    var isDeciding: Bool { deciding != nil }
    /// The video over the whole screen.
    var shown: ReviewPlace?
    let library: MediaLibrary

    @ObservationIgnored private let send: MediaLibrary.Send
    /// Counts what makes an answer that is still on its way too old to show.
    @ObservationIgnored private var round = 0

    init(folder: URL = .cachesDirectory.appending(path: "reviews"), send: @escaping MediaLibrary.Send) {
        self.send = send
        library = MediaLibrary(route: Self.route, folder: folder, send: send)
    }

    func refusal(for card: ReviewCard) -> String? { refusal?.story == card.story ? refusal?.text : nil }

    func dropRefusal() { refusal = nil }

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
        (deciding, refusal) = (card.story, nil)
        defer { deciding = nil }
        round += 1
        do {
            let order = Order(story: card.story, decision: decision.rawValue, sha: card.sha, turn: card.turn, note: note,
                              question: decision == .undo ? nil : card.question)
            let request = HostRequest(method: "POST", path: "\(Self.route)/decision", headers: ["Content-Type": "application/json"],
                                      body: try JSONEncoder().encode(order), limit: Self.limit)
            (board, problem) = (try await ask(request), nil)
            // The computer asks something else by now, so this approval was no answer to it.
            if decision == .approve, board?.waiting.contains(where: { $0.place == card.place }) == true {
                refusal = (card.story, "Soru değişti, onayın sayılmadı. Yeniden bak.")
                return false
            }
            return true
        } catch let problem as ReviewProblem {
            await read()
            refusal = (card.story, Self.words(problem))
            return false
        } catch {
            // The answer got lost, perhaps not the decision, so the list tells.
            await read()
            guard problem == nil, let now = board?.find(card.place) else {
                refusal = (card.story, "Bağlantı koptu. Kararın ulaşıp ulaşmadığı bağlantı dönünce burada görünür.")
                return false
            }
            if now.group == decision.group, now.card.turn > card.turn { return true }
            refusal = (card.story, "Kararın gitmedi. Yeniden dene.")
            return false
        }
    }

    func forget() {
        round += 1
        (board, problem, refusal, shown) = (nil, nil, nil, nil)
        library.forget()
    }

    private struct Order: Encodable {
        let story: String, decision: String, sha: String, turn: Int, note: String, question: String?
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
