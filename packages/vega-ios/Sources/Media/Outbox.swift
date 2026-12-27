import AVFoundation
import ImageIO
import Observation
import UIKit
import UniformTypeIdentifiers

/// The files the user picked and has not sent yet. They go to the host at once, so sending the message is quick.
@MainActor @Observable
final class Outbox {
    static let limit = 20

    private(set) var attachments: [Attachment] = []
    @ObservationIgnored private let send: Upload.Send

    init(send: @escaping Upload.Send) {
        self.send = send
    }

    var isEmpty: Bool { attachments.isEmpty }
    var room: Int { Self.limit - attachments.count }

    /// `file` copies or makes the file; the row stands there meanwhile.
    func add(_ kind: MediaItem.Kind, _ file: @escaping Attachment.Source) {
        guard room > 0 else { return }
        let attachment = Attachment(kind: kind, source: file, send: send)
        attachments.append(attachment)
        attachment.start()
    }

    func remove(_ attachment: Attachment) {
        attachment.discard()
        attachments.removeAll { $0.id == attachment.id }
    }

    func clear() {
        attachments.forEach { $0.discard() }
        attachments = []
    }

    /// Hands the files over with their message; whoever takes them discards them.
    func handOver() -> [Attachment] {
        defer { attachments = [] }
        return attachments
    }

    func takeBack(_ files: [Attachment]) { attachments += files }

    /// What the lost line stopped goes on by itself.
    func cameOnline() {
        for attachment in attachments where attachment.problem == .offline { attachment.start() }
    }

    /// The files in the order they were picked once all have arrived, nil when one could not.
    func arrived() async -> [MediaItem]? {
        for attachment in attachments where attachment.problem?.canRetry == true { attachment.start() }
        for attachment in attachments { await attachment.finish() }
        let items = attachments.compactMap(\.item)
        return items.count == attachments.count ? items : nil
    }
}

/// One picked file on its way to the host.
@MainActor @Observable
final class Attachment: Identifiable, Equatable {
    typealias Source = @Sendable () async throws -> URL

    let id = UUID()
    let kind: MediaItem.Kind
    private(set) var file: URL?
    private(set) var thumbnail: UIImage?
    /// From 0 to 1 while it is on its way.
    private(set) var progress: Double? = 0
    private(set) var problem: MediaProblem?
    /// Set once the host has all of it.
    private(set) var item: MediaItem?

    @ObservationIgnored private let source: Source
    @ObservationIgnored private let send: Upload.Send
    @ObservationIgnored private var upload: Upload?
    @ObservationIgnored private var work: Task<Void, Never>?

    fileprivate init(kind: MediaItem.Kind, source: @escaping Source, send: @escaping Upload.Send) {
        (self.kind, self.source, self.send) = (kind, source, send)
    }

    var name: String { file?.lastPathComponent ?? "Dosya" }

    func start() {
        guard work == nil, item == nil else { return }
        (progress, problem) = (progress ?? 0, nil)
        work = Task {
            do {
                let file = try await prepared()
                let upload = upload ?? Upload(file, send: send)
                self.upload = upload
                let item = try await upload.run { self.progress = $0 }
                if !Task.isCancelled { self.item = item }
            } catch {
                if !Task.isCancelled { problem = file == nil ? .refused("Dosya okunamadı.") : MediaProblem(error) }
            }
            (work, progress) = (nil, nil)
        }
    }

    func finish() async { await work?.value }

    func discard() {
        work?.cancel()
        if let file { PickedFile.discard(file) }
    }

    nonisolated static func == (lhs: Attachment, rhs: Attachment) -> Bool { lhs === rhs }

    private func prepared() async throws -> URL {
        if let file { return file }
        let file = try await source()
        if Task.isCancelled {
            PickedFile.discard(file)
            throw CancellationError()
        }
        self.file = file
        thumbnail = await PickedFile.thumbnail(file, kind)
        return file
    }
}

/// Copies of what the user picked, each in a folder of its own so that it keeps its name.
enum PickedFile {
    private static let longestSide = 4096
    private static var folder: URL { .temporaryDirectory.appending(path: "outbox") }

    static func kind(of type: UTType?) -> MediaItem.Kind {
        guard let type else { return .file }
        if type.conforms(to: .image) { return .image }
        if type.conforms(to: .movie) { return .video }
        return type.conforms(to: .audio) ? .audio : .file
    }

    /// The computer's tools read JPEG but not the phone's own HEIC.
    static func copy(_ original: URL, name: String? = nil) throws -> URL {
        let place = try place(for: name ?? original.lastPathComponent)
        let type = UTType(filenameExtension: original.pathExtension)
        if let type, type.conforms(to: .heic) || type.conforms(to: .heif) || type.conforms(to: .rawImage),
           let source = CGImageSourceCreateWithURL(original as CFURL, nil),
           case let jpeg = place.deletingPathExtension().appendingPathExtension("jpg"),
           let target = CGImageDestinationCreateWithURL(jpeg as CFURL, UTType.jpeg.identifier as CFString, 1, nil) {
            CGImageDestinationAddImageFromSource(target, source, 0, [
                kCGImageDestinationLossyCompressionQuality: 0.9, kCGImageDestinationImageMaxPixelSize: longestSide,
            ] as CFDictionary)
            if CGImageDestinationFinalize(target) { return jpeg }
        }
        try FileManager.default.copyItem(at: original, to: place)
        return place
    }

    static func write(_ data: Data, name: String) throws -> URL {
        let place = try place(for: name)
        try data.write(to: place)
        return place
    }

    static func discard(_ file: URL) {
        try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
    }

    /// What an earlier run of the app left behind.
    static func discardAll() {
        try? FileManager.default.removeItem(at: folder)
    }

    /// The file behind something pasted or shared from another app.
    static func load(_ provider: NSItemProvider, as type: UTType) async throws -> URL {
        let suggested = provider.suggestedName
        return try await withCheckedThrowingContinuation { continuation in
            _ = provider.loadFileRepresentation(for: type) { file, _, error in
                guard let file else { return continuation.resume(throwing: error ?? CocoaError(.fileReadUnknown)) }
                // The file is gone once this returns.
                continuation.resume(with: Result { try copy(file, name: named(suggested, like: file)) })
            }
        }
    }

    /// The type to ask a provider for, nil when it holds no file.
    static func type(in provider: NSItemProvider) -> UTType? {
        let types = provider.registeredContentTypes.filter { !$0.conforms(to: .url) && !$0.conforms(to: .plainText) }
        return types.first { $0.conforms(to: .image) || $0.conforms(to: .movie) || $0.conforms(to: .audio) } ?? types.first { $0.conforms(to: .data) }
    }

    static func thumbnail(_ file: URL, _ kind: MediaItem.Kind) async -> UIImage? {
        switch kind {
        case .image:
            return await Task.detached { MediaLibrary.shrink(file, longestSide: 240) }.value
        case .video:
            let generator = AVAssetImageGenerator(asset: AVURLAsset(url: file))
            generator.appliesPreferredTrackTransform = true
            generator.maximumSize = CGSize(width: 240, height: 240)
            return (try? await generator.image(at: .zero)).map { UIImage(cgImage: $0.image) }
        case .audio, .file:
            return nil
        }
    }

    private static func named(_ suggested: String?, like file: URL) -> String {
        guard let suggested, !suggested.isEmpty else { return file.lastPathComponent }
        return (suggested as NSString).pathExtension.lowercased() == file.pathExtension.lowercased() ? suggested : "\(suggested).\(file.pathExtension)"
    }

    private static func place(for name: String) throws -> URL {
        let own = folder.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: own, withIntermediateDirectories: true)
        return own.appending(path: name.replacingOccurrences(of: "/", with: "-"))
    }
}
