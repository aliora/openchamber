import AVFoundation
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// The ways to add a file to a message: the photo library, the camera, the files app and the pasteboard.
struct AttachMenu<Label: View, More: View>: View {
    let conversation: Conversation
    let outbox: Outbox
    /// Takes pasted words; without it only files are pasted.
    var onText: ((String) -> Void)?
    /// How the button is called. It is another one where the menu also holds `more`.
    var title = "Ekle"
    @ViewBuilder let label: Label
    @ViewBuilder let more: More

    @State private var showsPhotos = false
    @State private var showsCamera = false
    @State private var showsFiles = false
    @State private var isCameraDenied = false
    @State private var photos: [PhotosPickerItem] = []
    @Environment(\.openURL) private var openURL

    var body: some View {
        Menu {
            Button("Fotoğraflar", systemImage: "photo.on.rectangle") { showsPhotos = true }
            if UIImagePickerController.isSourceTypeAvailable(.camera) {
                Button("Kamera", systemImage: "camera", action: openCamera)
            }
            Button("Dosyalar", systemImage: "folder") { showsFiles = true }
            Button("Yapıştır", systemImage: "doc.on.clipboard", action: paste)
            Section { more }
        } label: {
            label
        }
        .menuOrder(.fixed)
        .accessibilityLabel(title)
        .accessibilityIdentifier("attach")
        .photosPicker(isPresented: $showsPhotos, selection: $photos, maxSelectionCount: max(1, outbox.room), matching: .any(of: [.images, .videos]),
                      preferredItemEncoding: .current)
        .onChange(of: photos) { takePhotos() }
        .fileImporter(isPresented: $showsFiles, allowedContentTypes: [.data], allowsMultipleSelection: true, onCompletion: takeFiles)
        .fullScreenCover(isPresented: $showsCamera) {
            // Recording a video would take the microphone away from the call.
            Camera(allowsVideo: !conversation.isInCall) { shot in
                showsCamera = false
                if let shot { outbox.add(shot.kind, shot.file) }
            }
            .ignoresSafeArea()
        }
        .alert("Kamera izni kapalı.", isPresented: $isCameraDenied) {
            Button("Ayarlar") { if let settings = URL(string: UIApplication.openSettingsURLString) { openURL(settings) } }
            Button("Vazgeç", role: .cancel) {}
        }
    }

    private func openCamera() {
        Task {
            if await AVCaptureDevice.requestAccess(for: .video) { showsCamera = true } else { isCameraDenied = true }
        }
    }

    private func takePhotos() {
        for photo in photos {
            let kind = photo.supportedContentTypes.contains { $0.conforms(to: .movie) } ? MediaItem.Kind.video : .image
            outbox.add(kind) {
                guard let picked = try await photo.loadTransferable(type: PickedPhoto.self) else { throw CocoaError(.fileReadUnknown) }
                return picked.file
            }
        }
        if !photos.isEmpty { photos = [] }
    }

    private func takeFiles(_ result: Result<[URL], Error>) {
        guard case .success(let files) = result else { return }
        for file in files.prefix(outbox.room) {
            outbox.add(PickedFile.kind(of: UTType(filenameExtension: file.pathExtension))) {
                let isOpen = file.startAccessingSecurityScopedResource()
                defer { if isOpen { file.stopAccessingSecurityScopedResource() } }
                return try await Task.detached { try PickedFile.copy(file) }.value
            }
        }
    }

    private func paste() {
        let board = UIPasteboard.general
        var found = false
        for provider in board.itemProviders.prefix(outbox.room) {
            guard let type = PickedFile.type(in: provider) else { continue }
            found = true
            outbox.add(PickedFile.kind(of: type)) { try await PickedFile.load(provider, as: type) }
        }
        if found { return }
        if let onText, let text = board.string, !text.isEmpty { return onText(text) }
        conversation.tell("Panoda eklenecek bir şey yok.")
    }
}

extension AttachMenu where More == EmptyView {
    init(conversation: Conversation, outbox: Outbox, onText: ((String) -> Void)? = nil, @ViewBuilder label: () -> Label) {
        self.init(conversation: conversation, outbox: outbox, onText: onText, label: label) { EmptyView() }
    }
}

private struct PickedPhoto: Transferable {
    let file: URL

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .movie) { PickedPhoto(file: try PickedFile.copy($0.file)) }
        FileRepresentation(importedContentType: .image) { PickedPhoto(file: try PickedFile.copy($0.file)) }
    }
}

/// The system's camera.
private struct Camera: UIViewControllerRepresentable {
    struct Shot {
        let kind: MediaItem.Kind
        let file: Attachment.Source
    }

    let allowsVideo: Bool
    let onDone: (Shot?) -> Void

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.mediaTypes = allowsVideo ? [UTType.image.identifier, UTType.movie.identifier] : [UTType.image.identifier]
        picker.videoQuality = .typeHigh
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ picker: UIImagePickerController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(onDone: onDone) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        private let onDone: (Shot?) -> Void

        init(onDone: @escaping (Shot?) -> Void) { self.onDone = onDone }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { onDone(nil) }

        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            let name = Date().formatted(.verbatim("'Kamera' \(year: .defaultDigits)-\(month: .twoDigits)-\(day: .twoDigits) \(hour: .twoDigits(clock: .twentyFourHour, hourCycle: .zeroBased)).\(minute: .twoDigits).\(second: .twoDigits)", timeZone: .current, calendar: .current))
            if let movie = info[.mediaURL] as? URL {
                // The picker deletes its file when it goes away.
                let copy = Result { try PickedFile.copy(movie, name: "\(name).\(movie.pathExtension.lowercased())") }
                onDone(Shot(kind: .video) { try copy.get() })
            } else if let photo = info[.originalImage] as? UIImage {
                onDone(Shot(kind: .image) {
                    guard let data = photo.jpegData(compressionQuality: 0.9) else { throw CocoaError(.fileWriteUnknown) }
                    return try PickedFile.write(data, name: "\(name).jpg")
                })
            } else {
                onDone(nil)
            }
        }
    }
}
