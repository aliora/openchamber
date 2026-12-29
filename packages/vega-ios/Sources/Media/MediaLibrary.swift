import AVFoundation
import ImageIO
import Observation
import UIKit

/// One part of a file and what the host says about the whole.
struct MediaPiece {
    let data: Data
    let total: Int64
    /// Changes when the file does; parts of two versions must not be put together.
    let version: String?

    init(_ response: HostResponse) throws {
        let range = response.headers["content-range"]
        let size = range.flatMap { $0.split(separator: "/").last }.flatMap { Int64($0) }
        switch response.status {
        case 200: (data, total) = (response.body, Int64(response.body.count))
        case 206: (data, total) = (response.body, size ?? Int64(response.body.count))
        // An empty file has no first byte to ask for.
        case 416 where size == 0: (data, total) = (Data(), 0)
        default: throw MediaProblem(response)
        }
        version = response.headers["etag"]
    }
}

/// The files of the conversation on this phone. They come in parts, over any connection, and stay in the cache.
@MainActor @Observable
final class MediaLibrary {
    typealias Send = @MainActor (HostRequest) async throws -> HostResponse

    /// Small enough for a slow relay, large enough to keep a video going.
    nonisolated static let pieceSize = 512 * 1024
    private static let pieceLimit = Duration.seconds(60)
    private nonisolated static let waits: [Duration] = [.seconds(1), .seconds(2), .seconds(4)]
    private nonisolated static let cacheLimit: Int64 = 500 << 20

    @ObservationIgnored let send: Send
    /// Where the computer serves the files, each under its id.
    @ObservationIgnored private let route: String
    @ObservationIgnored private let folder: URL
    @ObservationIgnored private let waits: [Duration]
    @ObservationIgnored private var files: [String: MediaFile] = [:]
    @ObservationIgnored private let pictures = NSCache<NSString, UIImage>()

    init(route: String = "/api/vega/media", folder: URL = .cachesDirectory.appending(path: "media"), waits: [Duration] = MediaLibrary.waits, send: @escaping Send) {
        self.route = route
        self.folder = folder
        self.waits = waits
        self.send = send
        pictures.totalCostLimit = 120 << 20
        Task.detached(priority: .background) { Self.trim(folder, to: Self.cacheLimit) }
    }

    func file(_ item: MediaItem) -> MediaFile {
        if let known = files[item.id] { return known }
        let file = MediaFile(item, folder: folder.appending(path: item.id), library: self)
        files[item.id] = file
        return file
    }

    func forget() {
        files = [:]
        pictures.removeAllObjects()
        try? FileManager.default.removeItem(at: folder)
    }

    /// A dropped line is mostly back within seconds, so a part is asked for again before it counts as failed.
    func piece(of id: String, from offset: Int64, length: Int = pieceSize) async throws -> MediaPiece {
        let request = HostRequest(path: "\(route)/\(id)", headers: ["Range": "bytes=\(offset)-\(offset + Int64(length) - 1)"], limit: Self.pieceLimit)
        return try MediaPiece(await patiently(request))
    }

    func patiently(_ request: HostRequest) async throws -> HostResponse {
        for wait in waits {
            do { return try await send(request) } catch { try Task.checkCancellation() }
            try await Task.sleep(for: wait)
        }
        return try await send(request)
    }

    /// A picture no larger than it is needed, read without holding the full one in memory.
    func picture(_ item: MediaItem, longestSide: Int) async -> UIImage? {
        let key = "\(item.id):\(longestSide)" as NSString
        if let known = pictures.object(forKey: key) { return known }
        guard let url = file(item).url else { return nil }
        let picture = await Task.detached(priority: .userInitiated) { Self.shrink(url, longestSide: longestSide) }.value
        if let picture { remember(picture, key) }
        return picture
    }

    /// The picture if it can be shown without waiting, so a row coming back does not blink.
    func readyPicture(_ item: MediaItem, longestSide: Int) -> UIImage? {
        pictures.object(forKey: "\(item.id):\(longestSide)" as NSString)
    }

    /// A frame near the start of a video. Only the parts it needs are fetched.
    func poster(_ item: MediaItem) async throws -> UIImage {
        let key = "\(item.id):poster" as NSString
        if let known = pictures.object(forKey: key) { return known }
        let saved = folder.appending(path: item.id).appending(path: "poster.jpg")
        if let known = UIImage(contentsOfFile: saved.path) {
            remember(known, key)
            return known
        }
        let stream = MediaStream(item, library: self)
        let generator = AVAssetImageGenerator(asset: stream.asset)
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: 1000, height: 1000)
        let start = CMTime(seconds: min(1, (item.duration ?? 0) / 10), preferredTimescale: 600)
        do {
            let poster = UIImage(cgImage: try await generator.image(at: start).image)
            try? FileManager.default.createDirectory(at: saved.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? poster.jpegData(compressionQuality: 0.8)?.write(to: saved)
            remember(poster, key)
            return poster
        } catch {
            throw stream.problem ?? .unplayable
        }
    }

    func readyPoster(_ item: MediaItem) -> UIImage? { pictures.object(forKey: "\(item.id):poster" as NSString) }

    private func remember(_ picture: UIImage, _ key: NSString) {
        pictures.setObject(picture, forKey: key, cost: Int(picture.size.width * picture.scale * picture.size.height * picture.scale * 4))
    }

    nonisolated static func shrink(_ url: URL, longestSide: Int) -> UIImage? {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true, kCGImageSourceThumbnailMaxPixelSize: longestSide,
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary).map { UIImage(cgImage: $0) }
    }

    /// Keeps the files used last.
    nonisolated static func trim(_ folder: URL, to limit: Int64) {
        let files = FileManager.default
        let keys: Set<URLResourceKey> = [.contentModificationDateKey]
        let entries = (try? files.contentsOfDirectory(at: folder, includingPropertiesForKeys: Array(keys))) ?? []
        let newestFirst = entries.map { entry in
            let size = ((try? files.contentsOfDirectory(at: entry, includingPropertiesForKeys: [.fileSizeKey])) ?? [])
                .reduce(Int64(0)) { $0 + Int64((try? $1.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0) }
            return (entry, size, (try? entry.resourceValues(forKeys: keys))?.contentModificationDate ?? .distantPast)
        }.sorted { $0.2 > $1.2 }
        var total: Int64 = 0
        for (entry, size, _) in newestFirst {
            total += size
            if total > limit { try? files.removeItem(at: entry) }
        }
    }
}

/// One file on its way to this phone, or already here.
@MainActor @Observable
final class MediaFile: Identifiable {
    let item: MediaItem
    private(set) var url: URL?
    /// From 0 to 1 while it is coming.
    private(set) var progress: Double?
    private(set) var problem: MediaProblem?

    @ObservationIgnored private let folder: URL
    @ObservationIgnored private weak var library: MediaLibrary?
    @ObservationIgnored private var loading: Task<Void, Never>?
    @ObservationIgnored private var version: String?

    fileprivate init(_ item: MediaItem, folder: URL, library: MediaLibrary) {
        self.item = item
        self.folder = folder
        self.library = library
        guard FileManager.default.fileExists(atPath: destination.path) else { return }
        url = destination
        try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: folder.path)
    }

    private var destination: URL {
        let name = item.name.replacingOccurrences(of: "/", with: "-")
        return folder.appending(path: "file").appending(path: name.isEmpty || name.hasPrefix(".") ? "dosya" + name : name)
    }

    private var part: URL { folder.appending(path: "part") }

    /// Fetches the file once, however many ask; after a break it goes on where it stopped.
    func load() async {
        guard url == nil else { return }
        if loading == nil {
            (progress, problem) = (0, nil)
            loading = Task {
                do {
                    try await fetch()
                    url = destination
                } catch {
                    problem = MediaProblem(error)
                }
                (loading, progress) = (nil, nil)
            }
        }
        await loading?.value
    }

    /// What a row does when it appears or the connection comes back: a file that is gone is not asked for again.
    func loadIfUseful() async {
        if problem == nil || problem == .offline { await load() }
    }

    /// Takes a file the phone already has, such as one the user just sent.
    func adopt(_ local: URL) {
        guard url == nil, loading == nil else { return }
        try? FileManager.default.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
        if (try? FileManager.default.copyItem(at: local, to: destination)) != nil { url = destination }
    }

    private func fetch() async throws {
        guard let library else { throw CancellationError() }
        try FileManager.default.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
        if version == nil || !FileManager.default.fileExists(atPath: part.path) { FileManager.default.createFile(atPath: part.path, contents: nil) }
        let handle = try FileHandle(forWritingTo: part)
        defer { try? handle.close() }
        var offset = Int64(try handle.seekToEnd())
        while true {
            let piece = try await library.piece(of: item.id, from: offset)
            if offset > 0, piece.version != version {
                try handle.truncate(atOffset: 0)
                (offset, version) = (0, nil)
                continue
            }
            version = piece.version
            try handle.write(contentsOf: piece.data)
            offset += Int64(piece.data.count)
            progress = piece.total > 0 ? Double(offset) / Double(piece.total) : 1
            if offset >= piece.total { break }
            if piece.data.isEmpty { throw MediaProblem.failed("Dosya yarım geldi.") }
        }
        try? FileManager.default.removeItem(at: destination)
        try FileManager.default.moveItem(at: part, to: destination)
    }
}
