import SwiftUI
import UniformTypeIdentifiers

/// "Vega" in the share menu of other apps.
final class ShareViewController: UIViewController {
    private var share: Share?

    override func viewDidLoad() {
        super.viewDidLoad()
        let share = Share { [weak self] in self?.extensionContext?.completeRequest(returningItems: nil) }
        self.share = share
        let screen = UIHostingController(rootView: ShareSheetScreen(share: share))
        addChild(screen)
        screen.view.frame = view.bounds
        screen.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(screen.view)
        screen.didMove(toParent: self)
        let items = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
        share.take(items.flatMap { $0.attachments ?? [] })
    }
}

/// What is shared and its way to the computer. It has a line of its own: the app may be closed.
@MainActor @Observable
final class Share {
    private static let connectLimit = Duration.seconds(20)
    private static let answerLimit = Duration.seconds(20)

    var text = ""
    private(set) var problem: String?
    private(set) var isSending = false
    private(set) var isSent = false
    private(set) var canSend = false
    let outbox: Outbox
    let connection: Connection?
    private let close: () -> Void
    /// The host puts what it took into the conversation, which is how this side knows.
    @ObservationIgnored private var answer: CheckedContinuation<String?, Never>?

    init(close: @escaping () -> Void) {
        self.close = close
        let connection = PairedHostStore.load().map { Connection(host: $0, capabilities: ["media"]) }
        self.connection = connection
        outbox = Outbox { request in
            guard let connection else { throw URLError(.notConnectedToInternet) }
            let deadline = ContinuousClock.now + Self.connectLimit
            while connection.status != .online, ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(100)) }
            return try await connection.http(request)
        }
        guard let connection else {
            problem = "Önce Vega uygulamasını bilgisayarınla eşleştir."
            return
        }
        connection.onOpen = { [weak self] in self?.outbox.cameOnline() }
        connection.onFrame = { [weak self] in self?.receive($0) }
        connection.start()
    }

    var isEmpty: Bool { outbox.isEmpty && text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    func take(_ providers: [NSItemProvider]) {
        for provider in providers {
            nonisolated(unsafe) let provider = provider
            if let type = PickedFile.type(in: provider) {
                outbox.add(PickedFile.kind(of: type)) { try await PickedFile.load(provider, as: type) }
            } else if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
                outbox.add(.file) { try PickedFile.copy(try await Self.address(in: provider)) }
            } else {
                Task { if let words = await Self.words(in: provider) { text += (text.isEmpty ? "" : "\n") + words } }
            }
        }
    }

    func send() {
        (isSending, problem) = (true, nil)
        Task {
            problem = await deliver()
            isSending = false
            guard problem == nil else { return }
            isSent = true
            try? await Task.sleep(for: .milliseconds(700))
            finish()
        }
    }

    func finish() {
        connection?.stop()
        outbox.clear()
        close()
    }

    /// Nil when it arrived, otherwise why not.
    private func deliver() async -> String? {
        guard let items = await outbox.arrived() else { return "Bir dosya gönderilemedi. Yeniden dene ya da kaldır." }
        guard let connection, connection.send(.share(text.trimmingCharacters(in: .whitespacesAndNewlines), files: items.map(\.id))) else { return "Bilgisayara ulaşılamıyor." }
        let limit = Task {
            try await Task.sleep(for: Self.answerLimit)
            answered("Bilgisayardan yanıt gelmedi. Vega'yı açıp ulaştı mı diye bak.")
        }
        defer { limit.cancel() }
        return await withCheckedContinuation { answer = $0 }
    }

    private func answered(_ problem: String?) {
        answer?.resume(returning: problem)
        answer = nil
    }

    private func receive(_ frame: SocketFrame) {
        guard case .text(let json) = frame, let message = ServerMessage(json) else { return }
        switch message {
        case .state(let state):
            canSend = state.files == true
            if !canSend { problem = "Bilgisayardaki OpenChamber sürümü dosya alamıyor." }
        case .transcript(let line) where line.isUser && line.final: answered(nil)
        case .error(let text, _): answered(text)
        default: break
        }
    }

    private static func address(in provider: NSItemProvider) async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            _ = provider.loadObject(ofClass: URL.self) { url, error in
                continuation.resume(with: url.map(Result.success) ?? .failure(error ?? CocoaError(.fileReadUnknown)))
            }
        }
    }

    private static func words(in provider: NSItemProvider) async -> String? {
        await withCheckedContinuation { continuation in
            if provider.canLoadObject(ofClass: URL.self) {
                _ = provider.loadObject(ofClass: URL.self) { url, _ in continuation.resume(returning: url?.absoluteString) }
            } else {
                _ = provider.loadObject(ofClass: String.self) { text, _ in continuation.resume(returning: text) }
            }
        }
    }
}

struct ShareSheetScreen: View {
    @Bindable var share: Share
    @FocusState private var isFocused: Bool

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if !share.outbox.isEmpty { AttachmentStrip(outbox: share.outbox) }
                    TextField("Bir şey ekle", text: $share.text, axis: .vertical)
                        .lineLimit(3...10)
                        .focused($isFocused)
                        .padding(14)
                        .background(Color.primary.opacity(0.06), in: .rect(cornerRadius: 16))
                    if let status {
                        Text(status).font(.footnote).foregroundStyle(.secondary)
                    }
                }
                .padding(16)
                .disabled(share.isSending || share.isSent)
            }
            .navigationTitle("Vega")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Vazgeç", action: share.finish) }
                ToolbarItem(placement: .confirmationAction) {
                    if share.isSent {
                        Image(systemName: "checkmark").foregroundStyle(.green).accessibilityLabel("Gönderildi")
                    } else if share.isSending {
                        ProgressView().accessibilityLabel("Gönderiliyor")
                    } else {
                        Button("Gönder", action: share.send).disabled(share.isEmpty || !share.canSend)
                    }
                }
            }
        }
        .sensoryFeedback(.success, trigger: share.isSent) { $1 }
    }

    private var status: String? {
        if let problem = share.problem { return problem }
        return switch share.connection?.status {
        case .connecting: "Bilgisayara bağlanıyor…"
        case .offline: "Bilgisayara ulaşılamıyor, yeniden deneniyor."
        case .rejected: "Bilgisayar bu telefonu artık tanımıyor. Vega'yı açıp yeniden eşleştir."
        case .online, nil: nil
        }
    }
}
