import SwiftUI
import QuickLook

/// The files of one line: pictures first, then videos, recordings and everything else.
struct MediaRows: View {
    let items: [MediaItem]
    let isUser: Bool
    let conversation: Conversation

    private var images: [MediaItem] { items.filter { $0.kind == .image } }

    var body: some View {
        VStack(alignment: isUser ? .trailing : .leading, spacing: 8) {
            if !images.isEmpty { ImageGroup(images: images, isUser: isUser, conversation: conversation) }
            ForEach(items.filter { $0.kind != .image }) { item in
                switch item.kind {
                case .video: VideoTile(item: item, isUser: isUser, conversation: conversation)
                case .audio: AudioRow(item: item, conversation: conversation)
                case .file, .image: FileRow(item: item, conversation: conversation)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: isUser ? .trailing : .leading)
    }
}

/// The frame a picture gets before it is here, so the conversation does not move when it comes.
struct MediaFrame {
    /// Very long or wide pictures are cut; the full screen shows all of them.
    private static let shapes = 0.5...3.2
    private static let unknown = 4.0 / 3

    let size: CGSize

    init(_ item: MediaItem, width: CGFloat, height: CGFloat) {
        let aspect = min(max(item.aspect ?? Self.unknown, Self.shapes.lowerBound), Self.shapes.upperBound)
        let own = max(CGFloat(item.width ?? .infinity), 120)
        let fitted = min(width, height * aspect, own)
        size = CGSize(width: fitted, height: fitted / aspect)
    }
}

extension View {
    /// Tells whether the view is on the screen or within one screen of it, where heavy content is worth its memory.
    func nearScreen(_ change: @escaping (Bool) -> Void) -> some View {
        onGeometryChange(for: Bool.self) { proxy in
            guard let screen = proxy.bounds(of: .scrollView(axis: .vertical)) else { return true }
            return screen.insetBy(dx: 0, dy: -screen.height).intersects(CGRect(origin: .zero, size: proxy.size))
        } action: { change($0) }
    }
}

/// What a tile waits for before it loads.
private struct Demand: Equatable {
    let isNear: Bool
    let isOnline: Bool
}

private struct ImageGroup: View {
    let images: [MediaItem]
    let isUser: Bool
    let conversation: Conversation
    @State private var opened: MediaItem?
    @Namespace private var zoom

    private static let shown = 4
    private static let gap: CGFloat = 4

    var body: some View {
        Group {
            if images.count == 1 {
                FittedFrame(item: images[0], share: isUser ? 0.7 : 1) { tile(images[0], hidden: 0) }
            } else {
                VStack(spacing: Self.gap) {
                    ForEach(Array(stride(from: 0, to: min(images.count, Self.shown), by: 2)), id: \.self) { first in
                        HStack(spacing: Self.gap) {
                            square(first)
                            square(first + 1)
                        }
                    }
                }
                .padding(.leading, isUser ? 72 : 0)
            }
        }
        .fullScreenCover(item: $opened) { image in
            ImageViewer(images: images, shown: image, media: conversation.media)
                .navigationTransition(.zoom(sourceID: image.id, in: zoom))
        }
    }

    private func square(_ index: Int) -> some View {
        Color.clear.aspectRatio(1, contentMode: .fit).overlay {
            if index < images.count { tile(images[index], hidden: index == Self.shown - 1 ? images.count - Self.shown : 0) }
        }
    }

    private func tile(_ image: MediaItem, hidden: Int) -> some View {
        ImageTile(item: image, conversation: conversation, isSmall: images.count > 1) { opened = image }
            .overlay {
                if hidden > 0 {
                    ZStack {
                        Color.black.opacity(0.5)
                        Text("+\(hidden)").font(.title2.weight(.semibold)).foregroundStyle(.white)
                    }
                    .allowsHitTesting(false)
                }
            }
            .clipShape(.rect(cornerRadius: 14))
            .matchedTransitionSource(id: image.id, in: zoom)
    }
}

/// Measures the row once and gives its content the place the file will need.
struct FittedFrame<Content: View>: View {
    let item: MediaItem
    /// How much of the row it may take.
    let share: CGFloat
    @ViewBuilder let content: Content

    private static var tallest: CGFloat { 380 }

    var body: some View {
        MediaLayout(item: item, share: share, tallest: Self.tallest) { content }
    }
}

private struct MediaLayout: Layout {
    let item: MediaItem
    let share: CGFloat
    let tallest: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        MediaFrame(item, width: (proposal.width ?? 320) * share, height: tallest).size
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews[0].place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
    }
}

private struct ImageTile: View {
    let item: MediaItem
    let conversation: Conversation
    let isSmall: Bool
    let open: () -> Void
    @State private var picture: UIImage?
    @State private var isBroken = false
    @State private var isNear = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private static let longestSide = 1400

    init(item: MediaItem, conversation: Conversation, isSmall: Bool, open: @escaping () -> Void) {
        (self.item, self.conversation, self.isSmall, self.open) = (item, conversation, isSmall, open)
        _picture = State(initialValue: conversation.media.readyPicture(item, longestSide: Self.longestSide))
    }

    private var file: MediaFile { conversation.media.file(item) }

    var body: some View {
        Color.primary.opacity(0.06)
            .overlay {
                if let picture {
                    Button(action: open) {
                        Color.clear
                            .overlay(alignment: .top) { Image(uiImage: picture).resizable().scaledToFill() }
                            .clipped()
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .transition(.opacity)
                    .accessibilityLabel("Resim: \(item.name)")
                    .accessibilityHint("Tam ekran açar")
                } else if isBroken {
                    MediaProblemView(problem: .failed("Resim açılamadı."), isSmall: isSmall, retry: nil)
                } else if let problem = file.problem {
                    MediaProblemView(problem: problem, isSmall: isSmall) { Task { await load(again: true) } }
                } else {
                    MediaProgress(progress: file.progress).accessibilityLabel("\(item.name) yükleniyor")
                }
            }
            .clipped()
            .nearScreen { near in
                isNear = near
                picture = near ? picture ?? conversation.media.readyPicture(item, longestSide: Self.longestSide) : nil
            }
            .task(id: Demand(isNear: isNear, isOnline: conversation.isOnline)) { if isNear { await load(again: false) } }
    }

    private func load(again: Bool) async {
        guard picture == nil else { return }
        if again { await file.load() } else { await file.loadIfUseful() }
        guard file.url != nil else { return }
        let loaded = await conversation.media.picture(item, longestSide: Self.longestSide)
        guard isNear else { return }
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { picture = loaded }
        isBroken = loaded == nil
    }
}

struct MediaProblemView: View {
    let problem: MediaProblem
    var isSmall = false
    var ink = Color.secondary
    let retry: (() -> Void)?

    var body: some View {
        VStack(spacing: 8) {
            Image(systemName: problem == .gone ? "trash.slash" : "exclamationmark.triangle").font(.title3)
            if !isSmall { Text(problem.text).font(.footnote).multilineTextAlignment(.center) }
            if problem.canRetry, let retry {
                Button("Yeniden dene", action: retry).font(.footnote.weight(.medium)).buttonStyle(.bordered).buttonBorderShape(.capsule)
            }
        }
        .foregroundStyle(ink)
        .padding(12)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(problem.text)
    }
}

private struct VideoTile: View {
    let item: MediaItem
    let isUser: Bool
    let conversation: Conversation
    @State private var poster: UIImage?
    @State private var problem: MediaProblem?
    @State private var isOpen = false
    @State private var isNear = false
    @Namespace private var zoom
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(item: MediaItem, isUser: Bool, conversation: Conversation) {
        (self.item, self.isUser, self.conversation) = (item, isUser, conversation)
        _poster = State(initialValue: conversation.media.readyPoster(item))
    }

    var body: some View {
        FittedFrame(item: item, share: isUser ? 0.7 : 1) {
            Color.primary.opacity(0.06)
                .overlay { if let poster { Image(uiImage: poster).resizable().scaledToFill().transition(.opacity) } }
                .overlay { if let problem { MediaProblemView(problem: problem) { Task { await load(again: true) } } } else { play } }
                .overlay(alignment: .bottomTrailing) { if problem == nil { LengthMark(item: item) } }
                .clipShape(.rect(cornerRadius: 14))
        }
        .matchedTransitionSource(id: item.id, in: zoom)
        .nearScreen { near in
            isNear = near
            poster = near ? poster ?? conversation.media.readyPoster(item) : nil
        }
        .task(id: Demand(isNear: isNear, isOnline: conversation.isOnline)) { if isNear { await load(again: false) } }
        .fullScreenCover(isPresented: $isOpen) {
            VideoScreen(item: item, conversation: conversation).navigationTransition(.zoom(sourceID: item.id, in: zoom))
        }
    }

    private var play: some View {
        Button { isOpen = true } label: {
            ZStack {
                Color.clear
                PlayMark()
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Video: \(item.name)")
        .accessibilityValue(item.durationLabel ?? "")
        .accessibilityHint("Oynatır")
    }

    private func load(again: Bool) async {
        guard poster == nil, again || problem == nil || problem == .offline, conversation.isOnline || conversation.media.file(item).url != nil else { return }
        problem = nil
        do {
            let loaded = try await conversation.media.poster(item)
            guard isNear else { return }
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { poster = loaded }
        } catch let failure as MediaProblem {
            // A video without a readable frame may still play.
            if failure != .unplayable, !Task.isCancelled { problem = failure }
        } catch {}
    }
}

/// A recording with its own small player.
private struct AudioRow: View {
    let item: MediaItem
    let conversation: Conversation
    @State private var dragged: Double?

    private var player: MediaPlayer { conversation.player }
    private var isMine: Bool { player.item == item }
    private var length: Double { isMine && player.duration > 0 ? player.duration : item.duration ?? 0 }
    private var time: Double { dragged ?? (isMine ? player.time : 0) }
    private var problem: MediaProblem? { isMine ? player.problem : nil }

    var body: some View {
        HStack(spacing: 12) {
            Button {
                if isMine, player.isPlaying { player.pause() } else { player.play(item, from: conversation.media) }
            } label: {
                Image(systemName: isMine && player.isPlaying ? "pause.fill" : "play.fill")
                    .font(.body)
                    .contentTransition(.symbolEffect(.replace))
                    .foregroundStyle(.white)
                    .symbolPlace()
                    .background(Color.accentColor, in: .circle)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(isMine && player.isPlaying ? "Duraklat" : "Oynat: \(item.name)")
            VStack(alignment: .leading, spacing: 2) {
                Text(item.name).font(.subheadline.weight(.medium)).lineLimit(1).truncationMode(.middle)
                if let problem {
                    Text(problem.text).font(.caption).foregroundStyle(.secondary)
                } else {
                    Slider(value: Binding { min(time, max(length, 0.1)) } set: { dragged = $0 }, in: 0...max(length, 0.1)) { isEditing in
                        if !isEditing, let target = dragged {
                            player.seek(to: target)
                            dragged = nil
                        }
                    }
                    .controlSize(.mini)
                    .disabled(!isMine)
                    .accessibilityLabel("Konum")
                    .accessibilityValue(MediaItem.clock(time))
                    HStack {
                        Text(MediaItem.clock(time))
                        Spacer()
                        if length > 0 { Text(MediaItem.clock(length)) }
                    }
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.secondary)
                    .accessibilityHidden(true)
                }
            }
            ShareButton(file: conversation.media.file(item)).foregroundStyle(.secondary)
        }
        .padding(12)
        .background(Color.primary.opacity(0.05), in: .rect(cornerRadius: 16))
        .onDisappear { if isMine, !player.isPlaying { player.stop() } }
    }
}

/// Any other file: its name and size; it opens in the system's preview, which can also share it.
private struct FileRow: View {
    let item: MediaItem
    let conversation: Conversation
    @State private var preview: URL?

    private var file: MediaFile { conversation.media.file(item) }

    var body: some View {
        Button(action: open) {
            HStack(spacing: 12) {
                Image(systemName: item.symbol)
                    .font(.title3)
                    .foregroundStyle(Color.accentColor)
                    .symbolPlace(width: 40, height: 40)
                    .background(Color.accentColor.opacity(0.12), in: .rect(cornerRadius: 10))
                VStack(alignment: .leading, spacing: 2) {
                    Text(item.name).font(.subheadline.weight(.medium)).lineLimit(2).truncationMode(.middle)
                    Text(detail).font(.caption).foregroundStyle(.secondary)
                }
                .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                if let progress = file.progress {
                    MediaProgress(progress: progress)
                } else if file.problem?.canRetry == true {
                    Image(systemName: "arrow.clockwise").foregroundStyle(.secondary)
                } else if file.problem == nil {
                    Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
                }
            }
            .padding(12)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .background(Color.primary.opacity(0.05), in: .rect(cornerRadius: 16))
        .disabled(file.problem.map { !$0.canRetry } ?? false)
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isButton)
        .accessibilityLabel("Dosya: \(item.name)")
        .accessibilityValue(detail)
        .accessibilityHint(file.problem?.canRetry == true ? "Yeniden dener" : "Önizlemeyi açar")
        .accessibilityAction(.default, open)
        .quickLookPreview($preview)
    }

    private var detail: String {
        if let problem = file.problem { return problem.canRetry ? "\(problem.text) Yeniden dene" : problem.text }
        return [item.typeLabel, item.sizeLabel].compactMap { $0 }.joined(separator: " · ")
    }

    private func open() {
        Task {
            await file.load()
            preview = file.url
        }
    }
}

/// On the first picture of a video.
struct PlayMark: View {
    var body: some View {
        Image(systemName: "play.fill")
            .font(.title2)
            .foregroundStyle(.white)
            .frame(width: 56, height: 56)
            .background(.black.opacity(0.45), in: .circle)
    }
}

struct LengthMark: View {
    let item: MediaItem

    var body: some View {
        if let label = item.durationLabel {
            Text(label)
                .font(.caption.weight(.medium).monospacedDigit())
                .foregroundStyle(.white)
                .padding(.horizontal, 7)
                .padding(.vertical, 3)
                .background(.black.opacity(0.55), in: .capsule)
                .padding(8)
                .accessibilityHidden(true)
        }
    }
}
