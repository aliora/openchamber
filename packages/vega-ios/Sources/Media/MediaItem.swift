import Foundation
import UniformTypeIdentifiers

/// A file in the conversation. The host knows where it is; the phone asks for it by id.
struct MediaItem: Codable, Equatable, Hashable, Identifiable, Sendable {
    enum Kind: String, Codable, Sendable {
        case image, video, audio, file

        /// A kind of a newer server is still a file to open.
        init(from decoder: Decoder) throws {
            self = Kind(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .file
        }
    }

    let id: String
    let kind: Kind
    let name: String
    let mime: String
    var size: Int64?
    var width: Double?
    var height: Double?
    /// In seconds.
    var duration: Double?

    /// Width over height, when the host could read it.
    var aspect: Double? {
        guard let width, let height, width > 0, height > 0 else { return nil }
        return width / height
    }

    var sizeLabel: String? { size.map { $0.formatted(.byteCount(style: .file)) } }
    var durationLabel: String? { duration.map(Self.clock) }

    var typeLabel: String {
        let ending = (name as NSString).pathExtension
        return ending.isEmpty ? "Dosya" : ending.uppercased()
    }

    var type: UTType? { UTType(mimeType: mime) ?? UTType(filenameExtension: (name as NSString).pathExtension) }

    var symbol: String {
        switch (kind, (name as NSString).pathExtension.lowercased()) {
        case (.image, _): "photo"
        case (.video, _), (_, "webm"): "film"
        case (.audio, _), (_, "ogg"): "waveform"
        case (_, "csv"), (_, "tsv"), (_, "xls"), (_, "xlsx"): "tablecells"
        case (_, "ppt"), (_, "pptx"): "rectangle.on.rectangle"
        case (_, "zip"): "doc.zipper"
        case (_, "pdf"), (_, "doc"), (_, "docx"): "doc.richtext"
        default: "doc.text"
        }
    }

    static func clock(_ seconds: Double) -> String {
        guard seconds.isFinite, seconds >= 0 else { return "0:00" }
        let whole = Int(seconds.rounded())
        let minutes = whole / 60 % 60, rest = String(format: "%02d", whole % 60)
        return whole < 3600 ? "\(minutes):\(rest)" : "\(whole / 3600):\(String(format: "%02d", minutes)):\(rest)"
    }
}

/// Why a file is not here, in the words the screen shows.
enum MediaProblem: Error, Equatable {
    case gone
    case refused(String)
    case offline
    case failed(String)
    case unplayable

    var text: String {
        switch self {
        case .gone: "Bu dosya artık yok."
        case .refused(let reason), .failed(let reason): reason
        case .offline: "Bağlantı yok, dosya alınamadı."
        case .unplayable: "Bu dosya telefonda oynatılamıyor."
        }
    }

    var canRetry: Bool {
        switch self {
        case .gone, .refused, .unplayable: false
        case .offline, .failed: true
        }
    }

    private struct Answer: Decodable { let error: String?, code: String? }

    init(_ response: HostResponse) {
        let answer = try? response.decoded(Answer.self)
        self = switch (response.status, answer?.code) {
        case (410, _), (404, "gone"): .gone
        case (403, "refused"), (413, _): .refused(answer?.error ?? "Bu dosya gösterilemiyor.")
        case (404, _): .failed("Bilgisayardaki OpenChamber sürümü dosya gönderemiyor.")
        default: .failed(answer?.error ?? "Dosya alınamadı.")
        }
    }

    init(_ error: Error) {
        self = error as? MediaProblem ?? .offline
    }
}
