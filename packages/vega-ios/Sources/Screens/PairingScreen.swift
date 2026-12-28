import SwiftUI
import VisionKit

/// Shown until the phone knows a computer.
struct PairingScreen: View {
    let onPaired: (PairedHost) -> Void
    @State private var link = ""
    @State private var isPairing = false
    @State private var problem: String?

    var body: some View {
        ScrollView {
            VStack(spacing: 24) {
                AvatarView(state: .listening, level: 0).frame(width: 96, height: 96)
                VStack(spacing: 8) {
                    Text("Vega'ya bağlan").font(.title.bold()).multilineTextAlignment(.center)
                    Text("Bilgisayarında OpenChamber'ı aç, Ayarlar'da cihaz eşleştirme kodunu göster ve buradan okut.")
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                }
                if DataScannerViewController.isSupported {
                    CodeScanner { code in Task { await pair(code) } }
                        .frame(height: 280)
                        .clipShape(.rect(cornerRadius: 24))
                }
                linkField
                if let problem {
                    Label(problem, systemImage: "exclamationmark.circle").font(.callout).foregroundStyle(.red)
                }
            }
            .padding(24)
            .frame(maxWidth: 480)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Color(.systemBackground))
    }

    private var linkField: some View {
        VStack(spacing: 12) {
            TextField("Eşleştirme bağlantısını yapıştır", text: $link)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.go)
                .onSubmit { Task { await pair(link) } }
                .padding(14)
                .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 14))
                .accessibilityIdentifier("pairing-link")
            Button { Task { await pair(link) } } label: {
                ZStack {
                    Text("Bağlan").opacity(isPairing ? 0 : 1)
                    if isPairing { ProgressView() }
                }
                .font(.headline)
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .disabled(link.isEmpty || isPairing)
        }
    }

    private func pair(_ code: String) async {
        guard !isPairing else { return }
        isPairing = true
        defer { isPairing = false }
        problem = nil
        do {
            let host = try await Pairing.redeem(code)
            try PairedHostStore.save(host)
            onPaired(host)
        } catch let error as PairingError {
            problem = error.errorDescription
        } catch {
            problem = "Eşleştirme telefona kaydedilemedi. Tekrar dene."
        }
    }
}

private struct CodeScanner: UIViewControllerRepresentable {
    let onCode: (String) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onCode: onCode) }

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])], isHighlightingEnabled: true)
        scanner.delegate = context.coordinator
        return scanner
    }

    func updateUIViewController(_ scanner: DataScannerViewController, context: Context) {
        if !scanner.isScanning { try? scanner.startScanning() }
    }

    static func dismantleUIViewController(_ scanner: DataScannerViewController, coordinator: Coordinator) {
        scanner.stopScanning()
    }

    @MainActor final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        private let onCode: (String) -> Void

        init(onCode: @escaping (String) -> Void) { self.onCode = onCode }

        func dataScanner(_ scanner: DataScannerViewController, didAdd items: [RecognizedItem], allItems: [RecognizedItem]) {
            for case .barcode(let code) in items {
                if let text = code.payloadStringValue { return onCode(text) }
            }
        }
    }
}
