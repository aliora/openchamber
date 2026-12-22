import Foundation
import Observation
import Speech

/// The Turkish recogniser is a download the phone makes once; until it is there, Vega can only be typed to.
@MainActor @Observable
final class DictationModel {
    enum Status: Equatable {
        case checking
        case downloading(Double)
        case ready
        case unavailable
        case failed
    }

    private(set) var status = Status.checking
    @ObservationIgnored private var work: Task<Void, Never>?

    func prepare() {
        guard work == nil, status != .ready else { return }
        work = Task {
            await install()
            work = nil
        }
    }

    private func install() async {
        let transcriber = Dictation.makeTranscriber()
        switch await AssetInventory.status(forModules: [transcriber]) {
        case .installed:
            status = .ready
        case .unsupported:
            status = .unavailable
        default:
            await download(transcriber)
        }
    }

    private func download(_ transcriber: DictationTranscriber) async {
        status = .downloading(0)
        do {
            if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
                let progress = Task {
                    while !Task.isCancelled {
                        status = .downloading(request.progress.fractionCompleted)
                        try? await Task.sleep(for: .milliseconds(500))
                    }
                }
                defer { progress.cancel() }
                try await request.downloadAndInstall()
            }
            status = .ready
        } catch {
            status = .failed
        }
    }
}
