import SwiftUI

extension View {
    /// The video under review over the whole screen.
    func showsReview(_ conversation: Conversation) -> some View {
        fullScreenCover(item: Bindable(conversation.reviews).shown) { place in
            NavigationStack {
                ReviewPage(place: place, conversation: conversation, reviews: conversation.reviews)
                    .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("Kapat", systemImage: "xmark", role: .close) { conversation.reviews.shown = nil } } }
            }
            // A newer file of the story starts from its own beginning.
            .id(place)
        }
    }
}

/// A video in the chat of its session: under it the question, and after the answer what was decided.
struct ReviewBlock: View {
    let item: ReviewItem
    /// The session has the decision as a message of its own, with the note in it.
    let isTold: Bool
    let conversation: Conversation
    @State private var isTrashing = false
    @State private var isWritingNote = false

    private var card: ReviewCard { item.card }
    private var reviews: Reviews { conversation.reviews }
    private var isWaiting: Bool { item.group == .waiting }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if isWaiting {
                VStack(alignment: .leading, spacing: 4) {
                    Text("“\(card.title)” videosu \(card.renewed ? "yenilendi" : "hazır").")
                    if card.renewed, !card.note.isEmpty { Text("Notun: \(card.note)").font(.footnote).foregroundStyle(.secondary) }
                }
                .fixedSize(horizontal: false, vertical: true)
            }
            if let video = card.video {
                ReviewPoster(video: video, title: card.title, width: isWaiting ? 162 : 108, conversation: conversation) { reviews.shown = card.place }
            }
            if isWaiting { question } else { decided }
            if let refusal = reviews.refusal(for: card) {
                Label(refusal, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(.orange)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .sheet(isPresented: $isWritingNote) {
            NoteSheet(limit: reviews.board?.noteLimit ?? 1000) { reviews.settle(.fix, card, note: $0) }
        }
    }

    private var question: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 6) {
                Label(card.session == nil ? "Onayını bekliyor" : "Bu oturum soruyor", systemImage: "questionmark.bubble.fill").font(.subheadline.weight(.semibold)).foregroundStyle(.tint)
                Text(card.isForPublishing ? "Bu video YouTube'da yayınlansın mı?" : "Bu videoyu onaylıyor musun?").font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
            }
            .fixedSize(horizontal: false, vertical: true)
            VStack(spacing: 8) {
                option(card.approval, card.publishTime()) { reviews.settle(.approve, card) }
                option("Düzelt", "Ne değişsin, notunu yaz") { isWritingNote = true }
                option("Çöpe at") { isTrashing = true }
                    .foregroundStyle(.red)
                    .confirmationDialog("Bu video çöpe atılsın mı?", isPresented: $isTrashing, titleVisibility: .visible) {
                        Button("Çöpe at", role: .destructive) { reviews.settle(.trash, card) }
                        Button("Vazgeç", role: .cancel) {}
                    }
            }
            if !conversation.isOnline { Text("Bağlantı yok. Gelince cevaplayabilirsin.").font(.footnote) }
        }
        .disabled(isShut)
        .opacity(isShut ? 0.6 : 1)
        .overlay { if isOnItsWay { ProgressView() } }
        .card(tint: .accentColor)
    }

    private func option(_ label: String, _ description: String? = nil, action: @escaping () -> Void) -> some View {
        Button(action: action) { OptionRow(option: .init(value: label, label: label, description: description)) }.buttonStyle(OptionStyle())
    }

    private var decided: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack {
                Label { Text(item.label).foregroundStyle(.secondary) } icon: { Image(systemName: "checkmark").foregroundStyle(.green) }
                    .font(.subheadline)
                Spacer()
                if isOnItsWay {
                    ProgressView()
                } else if card.undoable {
                    Button("Geri al") { reviews.settle(.undo, card) }.font(.subheadline.weight(.semibold)).frame(minHeight: 44).disabled(isShut)
                }
            }
            .frame(minHeight: 44)
            if !isTold, !card.note.isEmpty { Text("Notun: \(card.note)").font(.footnote).foregroundStyle(.secondary) }
        }
    }

    private var isShut: Bool { reviews.isDeciding || !conversation.isOnline }
    private var isOnItsWay: Bool { reviews.deciding == card.story }
}

private struct ReviewPoster: View {
    let video: MediaItem
    let title: String
    let width: CGFloat
    let conversation: Conversation
    let onOpen: () -> Void
    @State private var poster: UIImage?

    private struct Demand: Equatable {
        let id: String
        let isOnline: Bool
    }

    var body: some View {
        Button(action: onOpen) {
            Color.primary.opacity(0.06)
                .overlay { if let poster { Image(uiImage: poster).resizable().scaledToFill() } }
                .overlay { PlayMark() }
                .overlay(alignment: .bottomTrailing) { LengthMark(item: video) }
                .frame(width: width, height: width * 16 / 9)
                .clipShape(.rect(cornerRadius: 14))
                .contentShape(.rect(cornerRadius: 14))
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Video: \(title)")
        .accessibilityValue(video.durationLabel ?? "")
        .accessibilityHint("Tam ekran oynatır")
        .task(id: Demand(id: video.id, isOnline: conversation.isOnline)) {
            let library = conversation.reviews.library
            poster = library.readyPoster(video)
            if poster == nil, conversation.isOnline { poster = try? await library.poster(video) }
        }
    }
}

private extension Reviews {
    /// The owner's tap.
    func settle(_ decision: ReviewDecision, _ card: ReviewCard, note: String = "") {
        Task {
            let counts = await decide(decision, card, note: note)
            AccessibilityNotification.Announcement(counts ? ReviewItem(group: decision.group, card: card).label : refusal(for: card) ?? "").post()
        }
    }
}

/// One video. The decision is about the file that plays here; when another takes its place the page says so and decides nothing.
private struct ReviewPage: View {
    let place: ReviewPlace
    let conversation: Conversation
    let reviews: Reviews
    @State private var isTrashing = false
    @State private var isWritingNote = false

    private var found: ReviewItem? { reviews.board?.find(place) }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            if let video = found?.card.video {
                if let problem = conversation.player.problem {
                    MediaProblemView(problem: problem, ink: .white) { play(video) }
                } else {
                    PlayerView(player: conversation.player.player)
                }
            } else if reviews.board != nil {
                gone
            } else if let problem = reviews.problem {
                ContentUnavailableView(problem, systemImage: "exclamationmark.triangle")
            } else {
                ProgressView().tint(.white)
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { if let found { footer(found.group, found.card) } }
        .navigationTitle(found?.card.title ?? "Video")
        .navigationBarTitleDisplayMode(.inline)
        .environment(\.colorScheme, .dark)
        .toolbarColorScheme(.dark, for: .navigationBar)
        .onChange(of: found?.card.video, initial: true) { old, video in
            if let video, old != video || conversation.player.item != video { play(video) }
        }
        .onDisappear { if conversation.player.item?.id == "\(place.story)/\(place.sha)" { conversation.player.stop() } }
        .sheet(isPresented: $isWritingNote) {
            if let card = found?.card { NoteSheet(limit: reviews.board?.noteLimit ?? 1000) { reviews.settle(.fix, card, note: $0) } }
        }
    }

    private var gone: some View {
        ContentUnavailableView {
            Label("Bu video değişti ya da kaldırıldı", systemImage: "arrow.triangle.2.circlepath")
        } actions: {
            if let newer = reviews.board?.newest(of: place.story) {
                Button("Yeni videoyu aç") { reviews.shown = newer }.buttonStyle(ReviewButton(fill: .white, ink: .black)).fixedSize().padding(.top, 12)
            }
        }
    }

    private func footer(_ group: ReviewGroup, _ card: ReviewCard) -> some View {
        VStack(spacing: 10) {
            if let refusal = reviews.refusal(for: card) {
                Label(refusal, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(.orange).multilineTextAlignment(.leading)
            }
            if !card.note.isEmpty {
                Text("Notun: \(card.note)").font(.footnote).foregroundStyle(.secondary).lineLimit(3).frame(maxWidth: .infinity, alignment: .leading)
            }
            if group == .waiting, card.isForPublishing {
                Text(["YouTube'da yayınlansın mı?", card.publishTime()].compactMap(\.self).joined(separator: " "))
                    .font(.subheadline).frame(maxWidth: .infinity, alignment: .leading)
            }
            if group == .waiting { choices(card) } else { decided(group, card) }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .disabled(reviews.isDeciding)
        .overlay { if reviews.isDeciding { ProgressView().tint(.white) } }
        .background { Color.black.ignoresSafeArea() }
        .foregroundStyle(.white)
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    }

    private func choices(_ card: ReviewCard) -> some View {
        HStack(spacing: 8) {
            Button("Çöpe at", systemImage: "trash") { isTrashing = true }
                .labelStyle(.iconOnly)
                .tint(.red)
                .buttonStyle(ReviewButton(fill: .white.opacity(0.14), ink: .white))
                .frame(width: 56)
                .confirmationDialog("Bu video çöpe atılsın mı?", isPresented: $isTrashing, titleVisibility: .visible) {
                    Button("Çöpe at", role: .destructive) { reviews.settle(.trash, card) }
                    Button("Vazgeç", role: .cancel) {}
                }
            Button("Düzelt") { isWritingNote = true }.buttonStyle(ReviewButton(fill: .white.opacity(0.14), ink: .white))
            Button(card.approval) { reviews.settle(.approve, card) }.buttonStyle(ReviewButton(fill: .white, ink: .black))
        }
    }

    private func decided(_ group: ReviewGroup, _ card: ReviewCard) -> some View {
        HStack {
            Label(ReviewItem(group: group, card: card).label, systemImage: group.symbol).font(.body.weight(.medium)).frame(minHeight: 48)
            Spacer()
            if card.undoable {
                Button("Geri al") { reviews.settle(.undo, card) }.buttonStyle(ReviewButton(fill: .white.opacity(0.14), ink: .white)).fixedSize()
            }
        }
    }

    private func play(_ video: MediaItem) { conversation.player.play(video, from: reviews.library) }
}

private struct ReviewButton: ButtonStyle {
    let fill: Color
    let ink: Color
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.semibold))
            .lineLimit(1)
            .foregroundStyle(ink)
            .padding(.horizontal, 14)
            .frame(maxWidth: .infinity, minHeight: 48)
            .background(fill, in: .capsule)
            .contentShape(.capsule)
            .opacity(configuration.isPressed || !isEnabled ? 0.4 : 1)
    }
}

/// What has to change in the video.
private struct NoteSheet: View {
    let limit: Int
    let onSend: (String) -> Void
    @State private var note = ""
    @FocusState private var isFocused: Bool
    @Environment(\.dismiss) private var dismiss

    private var words: String { note.trimmingCharacters(in: .whitespacesAndNewlines) }
    /// Counted as the computer counts it.
    private var length: Int { words.unicodeScalars.count }

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 8) {
                TextField("Ne değişsin?", text: $note, axis: .vertical).lineLimit(4...10).focused($isFocused).accessibilityIdentifier("review-note")
                if length > limit * 9 / 10 {
                    Text("\(length) / \(limit)").font(.footnote.monospacedDigit()).foregroundStyle(length > limit ? .red : .secondary)
                }
                Spacer(minLength: 0)
            }
            .padding(20)
            .navigationTitle("Düzeltme notu")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Vazgeç") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Gönder") {
                        onSend(words)
                        dismiss()
                    }
                    .disabled(words.isEmpty || length > limit)
                }
            }
        }
        .presentationDetents([.medium, .large])
        .onAppear { isFocused = true }
    }
}

private extension ReviewCard {
    var approval: String { isForPublishing ? "Yayınla" : "Onayla" }
}

private extension ReviewItem {
    var label: String { group == .approved && card.isForPublishing ? "Yayınla dedin" : group.label }
}

private extension ReviewGroup {
    var label: String {
        switch self {
        case .waiting: "Onay bekliyor"
        case .approved: "Onayladın"
        case .fix: "Düzelt dedin"
        case .trash: "Çöpe attın"
        }
    }

    var symbol: String {
        switch self {
        case .waiting: "clock"
        case .approved: "checkmark.circle.fill"
        case .fix: "pencil.circle.fill"
        case .trash: "trash.circle.fill"
        }
    }
}
