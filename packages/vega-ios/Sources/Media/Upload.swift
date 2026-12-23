import Foundation

/// Sends one file to the host in parts, so a dropped line costs one part and no file is held in memory.
@MainActor
final class Upload {
    typealias Send = MediaLibrary.Send

    /// The relay hands parts below 512 KB on at once.
    nonisolated static let pieceSize = 256 * 1024
    nonisolated static let limit: Int64 = 200 << 20
    private static let route = "/api/vega/media"
    private static let pieceLimit = Duration.seconds(60)

    private struct Start: Encodable { let name: String, size: Int64 }
    private struct Answer: Decodable { let id: String?, offset: Int64?, item: MediaItem?, code: String? }

    private let file: URL
    private let send: Send
    /// What the host already has; a second try goes on from here.
    private var id: String?
    private var offset: Int64 = 0

    init(_ file: URL, send: @escaping Send) {
        self.file = file
        self.send = send
    }

    func run(progress: (Double) -> Void) async throws -> MediaItem {
        let size = Int64(try file.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0)
        guard size > 0 else { throw MediaProblem.refused("Dosya boş.") }
        guard size <= Self.limit else { throw MediaProblem.refused("Dosya çok büyük, en çok 200 MB gönderilebilir.") }
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        while true {
            try Task.checkCancellation()
            guard let id else {
                let start = HostRequest(method: "POST", path: Self.route, headers: ["Content-Type": "application/json"],
                                        body: try JSONEncoder().encode(Start(name: file.lastPathComponent, size: size)))
                (id, offset) = (try read(await send(start)).id, 0)
                if id == nil { throw MediaProblem.failed("Dosya gönderilemedi.") }
                continue
            }
            try handle.seek(toOffset: UInt64(offset))
            let part = try handle.read(upToCount: Self.pieceSize) ?? Data()
            let response = try await send(HostRequest(method: "PUT", path: "\(Self.route)/\(id)?offset=\(offset)",
                                                      headers: ["Content-Type": "application/octet-stream"], body: part, limit: Self.pieceLimit))
            if response.status == 410 {
                self.id = nil
                throw MediaProblem.failed("Dosya gönderilemedi.")
            }
            let answer = try read(response)
            if let item = answer.item { return item }
            // After a lost answer the host may have more than this phone knows.
            guard let next = answer.offset, next >= 0, next <= size, next != offset else { throw MediaProblem.failed("Dosya gönderilemedi.") }
            offset = next
            progress(Double(offset) / Double(size))
        }
    }

    private func read(_ response: HostResponse) throws -> Answer {
        let answer = try? response.decoded(Answer.self)
        if let answer, response.status == 200 || (response.status == 409 && answer.code == "offset") { return answer }
        throw MediaProblem(response)
    }
}
