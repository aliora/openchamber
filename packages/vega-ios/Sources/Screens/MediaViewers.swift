import AVKit
import ImageIO
import Photos
import SwiftUI

/// Pictures over the whole screen: two fingers or a double tap zoom, a swipe goes to the next one.
struct ImageViewer: View {
    let images: [MediaItem]
    let media: MediaLibrary
    @State private var shown: MediaItem
    @Environment(\.dismiss) private var dismiss

    init(images: [MediaItem], shown: MediaItem, media: MediaLibrary) {
        self.images = images
        self.media = media
        _shown = State(initialValue: shown)
    }

    var body: some View {
        TabView(selection: $shown) {
            ForEach(images) { ImagePage(item: $0, media: media).tag($0) }
        }
        .tabViewStyle(.page(indexDisplayMode: .never))
        .ignoresSafeArea()
        .background(.black)
        .overlay(alignment: .top) {
            ViewerBar(title: images.count > 1 ? "\((images.firstIndex(of: shown) ?? 0) + 1) / \(images.count)" : "", file: media.file(shown), close: { dismiss() })
        }
        .environment(\.colorScheme, .dark)
        .statusBarHidden()
    }
}

private struct ImagePage: View {
    let item: MediaItem
    let media: MediaLibrary
    @State private var picture: UIImage?

    private static let longestSide = 3600

    var body: some View {
        ZStack {
            if let picture {
                ZoomableImage(picture: picture, animation: item.mime == "image/gif" ? media.file(item).url : nil)
                    .accessibilityElement()
                    .accessibilityLabel("Resim: \(item.name)")
                    .accessibilityAddTraits(.isImage)
            } else if let problem = media.file(item).problem {
                MediaProblemView(problem: problem, ink: .white) { Task { await load() } }
            } else {
                ProgressView().tint(.white)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task { await load() }
    }

    private func load() async {
        await media.file(item).load()
        picture = await media.picture(item, longestSide: Self.longestSide)
    }
}

private struct ZoomableImage: UIViewRepresentable {
    let picture: UIImage
    /// A moving picture, played from its file.
    let animation: URL?

    func makeUIView(context: Context) -> ZoomView { ZoomView(picture: picture, animation: animation) }

    func updateUIView(_ view: ZoomView, context: Context) {}
}

private final class ZoomView: UIScrollView, UIScrollViewDelegate {
    private let content = UIImageView()
    private var laidOut = CGSize.zero

    init(picture: UIImage, animation: URL?) {
        super.init(frame: .zero)
        content.image = picture
        content.contentMode = .scaleAspectFit
        content.accessibilityIgnoresInvertColors = true
        addSubview(content)
        delegate = self
        maximumZoomScale = 6
        showsVerticalScrollIndicator = false
        showsHorizontalScrollIndicator = false
        contentInsetAdjustmentBehavior = .never
        let tap = UITapGestureRecognizer(target: self, action: #selector(doubleTapped))
        tap.numberOfTapsRequired = 2
        addGestureRecognizer(tap)
        guard let animation, !UIAccessibility.isReduceMotionEnabled else { return }
        CGAnimateImageAtURLWithBlock(animation as CFURL, nil) { [weak self] _, frame, stop in
            guard let self else { return stop.pointee = true }
            content.image = UIImage(cgImage: frame)
        }
    }

    required init?(coder: NSCoder) { nil }

    override func layoutSubviews() {
        super.layoutSubviews()
        if bounds.size != laidOut, let size = content.image?.size, size.width > 0, size.height > 0 {
            laidOut = bounds.size
            zoomScale = 1
            let scale = min(bounds.width / size.width, bounds.height / size.height)
            content.frame = CGRect(x: 0, y: 0, width: size.width * scale, height: size.height * scale)
            contentSize = content.frame.size
            // A long page has to reach a readable width.
            maximumZoomScale = max(6, bounds.width / max(1, content.frame.width) * 2)
        }
        let spare = CGSize(width: max(0, bounds.width - content.frame.width), height: max(0, bounds.height - content.frame.height))
        contentInset = UIEdgeInsets(top: spare.height / 2, left: spare.width / 2, bottom: spare.height / 2, right: spare.width / 2)
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { content }

    @objc private func doubleTapped(_ tap: UITapGestureRecognizer) {
        let isAnimated = !UIAccessibility.isReduceMotionEnabled
        guard zoomScale <= 1.01 else { return setZoomScale(1, animated: isAnimated) }
        let point = tap.location(in: content)
        let scale = max(2.5, bounds.width / max(1, content.frame.width))
        let size = CGSize(width: bounds.width / scale, height: bounds.height / scale)
        zoom(to: CGRect(x: point.x - size.width / 2, y: point.y - size.height / 2, width: size.width, height: size.height), animated: isAnimated)
    }
}

/// A video over the whole screen with the system's own controls.
struct VideoScreen: View {
    let item: MediaItem
    let conversation: Conversation
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            if let problem = conversation.player.problem {
                MediaProblemView(problem: problem, ink: .white) { conversation.player.play(item, from: conversation.media) }
            } else {
                PlayerView(player: conversation.player.player).ignoresSafeArea(edges: .bottom).padding(.top, 52)
            }
        }
        .overlay(alignment: .top) { ViewerBar(title: "", file: conversation.media.file(item), close: { dismiss() }) }
        .environment(\.colorScheme, .dark)
        .onAppear { conversation.player.play(item, from: conversation.media) }
        .onDisappear { if conversation.player.item == item { conversation.player.stop() } }
    }
}

private struct PlayerView: UIViewControllerRepresentable {
    let player: AVPlayer

    func makeUIViewController(context: Context) -> AVPlayerViewController {
        let controller = AVPlayerViewController()
        controller.player = player
        controller.allowsPictureInPicturePlayback = false
        return controller
    }

    func updateUIViewController(_ controller: AVPlayerViewController, context: Context) {}
}

private struct ViewerBar: View {
    let title: String
    let file: MediaFile
    let close: () -> Void

    var body: some View {
        ZStack {
            Text(title).font(.subheadline.weight(.medium).monospacedDigit())
            HStack(spacing: 4) {
                button("Kapat", "xmark", close)
                Spacer()
                SaveButton(file: file)
                ShareButton(file: file)
            }
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 8)
        .frame(height: 52)
        .background { LinearGradient(colors: [.black.opacity(0.55), .clear], startPoint: .top, endPoint: .bottom).ignoresSafeArea().allowsHitTesting(false) }
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    }

    private func button(_ title: String, _ symbol: String, _ action: @escaping () -> Void) -> some View {
        Button(title, systemImage: symbol, action: action).buttonStyle(BarButton())
    }
}

private struct BarButton: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .labelStyle(.iconOnly)
            .font(.body.weight(.medium))
            .frame(width: 44, height: 44)
            .contentShape(.rect)
            .opacity(configuration.isPressed ? 0.5 : 1)
    }
}

/// Puts a picture or video into the photo library.
private struct SaveButton: View {
    private enum Progress { case ready, saving, saved, failed }

    let file: MediaFile
    @State private var progress = Progress.ready
    @State private var isDenied = false
    @Environment(\.openURL) private var openURL

    var body: some View {
        Button(action: save) {
            if progress == .saving { ProgressView().tint(.white) } else { Label(title, systemImage: symbol) }
        }
        .buttonStyle(BarButton())
        .disabled(progress == .saving)
        .sensoryFeedback(trigger: progress) { _, now in Self.feedback(now) }
        .onChange(of: file.id) { progress = .ready }
        .alert("Fotoğraflar'a kaydetme izni kapalı.", isPresented: $isDenied) {
            Button("Ayarlar") { if let settings = URL(string: UIApplication.openSettingsURLString) { openURL(settings) } }
            Button("Vazgeç", role: .cancel) {}
        }
    }

    private static func feedback(_ progress: Progress) -> SensoryFeedback? {
        switch progress {
        case .ready, .saving: nil
        case .saved: .success
        case .failed: .error
        }
    }

    private var title: String {
        switch progress {
        case .ready, .saving: "Fotoğraflar'a kaydet"
        case .saved: "Kaydedildi"
        case .failed: "Kaydedilemedi, yeniden dene"
        }
    }

    private var symbol: String {
        switch progress {
        case .ready, .saving: "square.and.arrow.down"
        case .saved: "checkmark"
        case .failed: "exclamationmark.triangle"
        }
    }

    private func save() {
        progress = .saving
        Task {
            await file.load()
            guard let url = file.url else { return progress = .failed }
            guard await PHPhotoLibrary.requestAuthorization(for: .addOnly) == .authorized else {
                (progress, isDenied) = (.ready, true)
                return
            }
            progress = await Self.add(url, isVideo: file.item.kind == .video) ? .saved : .failed
        }
    }

    /// Photos runs the change on a queue of its own.
    private nonisolated static func add(_ file: URL, isVideo: Bool) async -> Bool {
        do {
            try await PHPhotoLibrary.shared().performChanges {
                PHAssetCreationRequest.forAsset().addResource(with: isVideo ? .video : .photo, fileURL: file, options: nil)
            }
            return true
        } catch {
            return false
        }
    }
}

/// Fetches the file if it is not here yet and opens the share sheet.
struct ShareButton: View {
    let file: MediaFile
    @State private var isWorking = false
    @State private var shared: SharedFile?

    var body: some View {
        Button {
            isWorking = true
            Task {
                await file.load()
                isWorking = false
                shared = file.url.map(SharedFile.init)
            }
        } label: {
            if isWorking { MediaProgress(progress: file.progress) } else { Label("Paylaş: \(file.item.name)", systemImage: "square.and.arrow.up") }
        }
        .buttonStyle(BarButton())
        .disabled(isWorking)
        .sheet(item: $shared) { ShareSheet(items: [$0.url]).presentationDetents([.medium, .large]).ignoresSafeArea() }
    }
}

struct SharedFile: Identifiable {
    let url: URL
    var id: URL { url }
}

struct ShareSheet: UIViewControllerRepresentable {
    let items: [Any]

    func makeUIViewController(context: Context) -> UIActivityViewController { UIActivityViewController(activityItems: items, applicationActivities: nil) }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
