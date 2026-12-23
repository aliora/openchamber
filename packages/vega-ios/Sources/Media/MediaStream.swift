import AVFoundation

/// Lets the system player read a file of the host part by part, over the same connection as everything else.
final class MediaStream: NSObject, AVAssetResourceLoaderDelegate, @unchecked Sendable {
    let asset: AVURLAsset
    /// Why the host did not give the file; the player itself only says that it failed.
    @MainActor private(set) var problem: MediaProblem?

    private let item: MediaItem
    @MainActor private weak var library: MediaLibrary?
    @MainActor private var requests: [ObjectIdentifier: Task<Void, Never>] = [:]

    @MainActor init(_ item: MediaItem, library: MediaLibrary) {
        self.item = item
        self.library = library
        let ending = item.type?.preferredFilenameExtension ?? (item.name as NSString).pathExtension
        asset = AVURLAsset(url: library.file(item).url ?? URL(string: "vega-media://file/\(item.id).\(ending)")!)
        super.init()
        asset.resourceLoader.setDelegate(self, queue: DispatchQueue(label: "vega.media.stream"))
    }

    func resourceLoader(_ loader: AVAssetResourceLoader, shouldWaitForLoadingOfRequestedResource request: AVAssetResourceLoadingRequest) -> Bool {
        Task { @MainActor in
            guard !request.isCancelled else { return }
            requests[ObjectIdentifier(request)] = Task {
                await answer(request)
                requests[ObjectIdentifier(request)] = nil
            }
        }
        return true
    }

    func resourceLoader(_ loader: AVAssetResourceLoader, didCancel request: AVAssetResourceLoadingRequest) {
        Task { @MainActor in requests.removeValue(forKey: ObjectIdentifier(request))?.cancel() }
    }

    @MainActor private func answer(_ request: AVAssetResourceLoadingRequest) async {
        do {
            guard let library else { throw CancellationError() }
            let wanted = request.dataRequest
            var offset = wanted?.requestedOffset ?? 0
            let end = wanted.map { $0.requestsAllDataToEndOfResource ? .max : $0.requestedOffset + Int64($0.requestedLength) } ?? 2
            while offset < end, !Task.isCancelled, !request.isCancelled {
                let piece = try await library.piece(of: item.id, from: offset, length: Int(min(Int64(MediaLibrary.pieceSize), end - offset)))
                guard !Task.isCancelled, !request.isCancelled else { return }
                if let information = request.contentInformationRequest {
                    information.contentType = item.type?.identifier
                    information.contentLength = piece.total
                    information.isByteRangeAccessSupported = true
                }
                wanted?.respond(with: piece.data)
                offset += Int64(piece.data.count)
                if offset >= piece.total || piece.data.isEmpty { break }
            }
            if !Task.isCancelled, !request.isCancelled { request.finishLoading() }
        } catch {
            guard !Task.isCancelled, !request.isCancelled else { return }
            problem = MediaProblem(error)
            request.finishLoading(with: error)
        }
    }
}
