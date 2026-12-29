import SwiftUI

extension View {
    /// The review of finished videos, over everything else.
    func reviews(_ conversation: Conversation) -> some View {
        fullScreenCover(isPresented: Bindable(conversation.reviews).isOpen) { ReviewScreen(conversation: conversation, reviews: conversation.reviews) }
    }
}

/// Stands at the top of the chat only while a video waits.
struct ReviewPill: View {
    let reviews: Reviews

    var body: some View {
        Group {
            if let label = reviews.board?.waitingLabel {
                Button(action: reviews.open) {
                    HStack(spacing: 6) {
                        Image(systemName: "play.rectangle.fill").font(.system(size: 11)).foregroundStyle(.orange)
                        Text(label).font(.footnote.weight(.medium)).lineLimit(1).contentTransition(.numericText())
                    }
                    .padding(.horizontal, 12)
                    .frame(minHeight: 34)
                    .glassEffect(.regular.interactive(), in: .capsule)
                    .frame(minHeight: 44)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .dynamicTypeSize(...DynamicTypeSize.xxLarge)
                .accessibilityHint("Videoyu açar")
                .transition(.blurReplace)
            }
        }
        .animation(.spring(duration: 0.4), value: reviews.board?.waitingLabel)
    }
}

/// The list of videos, and one of them with the owner's decision.
struct ReviewScreen: View {
    let conversation: Conversation
    @Bindable var reviews: Reviews

    var body: some View {
        NavigationStack(path: $reviews.path) {
            list
                .navigationTitle("Video onayı")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .topBarTrailing) { closeButton } }
                .navigationDestination(for: ReviewPlace.self) { place in
                    ReviewPage(place: place, conversation: conversation, reviews: reviews)
                        .toolbar { ToolbarItem(placement: .topBarTrailing) { closeButton } }
                        // A newer file of the story starts from its own beginning.
                        .id(place)
                }
        }
        .task(id: conversation.isOnline) { if conversation.isOnline { await reviews.refresh() } }
    }

    private var closeButton: some View { Button("Kapat", systemImage: "xmark", role: .close, action: reviews.close) }

    private var list: some View {
        List {
            if let board = reviews.board {
                section("Onay bekliyor", board.waiting)
                section("Düzeltilecek", board.fix)
                section("Onaylandı", board.approved)
                section("Çöpte", board.trash)
            }
        }
        .refreshable { await reviews.refresh() }
        .overlay {
            if reviews.board == nil {
                if let problem = reviews.problem { ContentUnavailableView(problem, systemImage: "exclamationmark.triangle") } else { ProgressView() }
            } else if reviews.board?.isEmpty == true {
                ContentUnavailableView("Bekleyen video yok", systemImage: "checkmark.circle")
            }
        }
    }

    @ViewBuilder private func section(_ title: String, _ cards: [ReviewCard]) -> some View {
        if !cards.isEmpty {
            Section(title) {
                ForEach(cards) { card in
                    NavigationLink(value: card.place) { ReviewRow(card: card, reviews: reviews) }.disabled(card.video == nil)
                }
            }
        }
    }
}

private struct ReviewRow: View {
    let card: ReviewCard
    let reviews: Reviews
    @State private var poster: UIImage?

    var body: some View {
        HStack(spacing: 12) {
            Color.primary.opacity(0.06)
                .overlay { if let poster { Image(uiImage: poster).resizable().scaledToFill() } else { Image(systemName: "film").foregroundStyle(.secondary) } }
                .frame(width: 45, height: 80)
                .clipShape(.rect(cornerRadius: 8))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(card.title).font(.body.weight(.medium)).lineLimit(2)
                Text(detail).font(.subheadline).foregroundStyle(.secondary)
                if !card.note.isEmpty { Text(card.note).font(.subheadline).foregroundStyle(.secondary).lineLimit(2) }
            }
        }
        .accessibilityElement(children: .combine)
        .task(id: card.place) {
            guard let video = card.video else { return }
            poster = reviews.library.readyPoster(video)
            if poster == nil { poster = try? await reviews.library.poster(video) }
        }
    }

    private var detail: String {
        let parts = [card.video == nil ? "Video yok" : card.video?.durationLabel, Date(timeIntervalSince1970: card.arrivedAt).listTime, card.renewed ? "Yenilendi" : nil]
        return parts.compactMap { $0 }.joined(separator: " · ")
    }
}

/// One video. The decision is about the file that plays here; when another takes its place the page says so and decides nothing.
private struct ReviewPage: View {
    let place: ReviewPlace
    let conversation: Conversation
    let reviews: Reviews
    @State private var isTrashing = false
    @State private var isWritingNote = false

    private var found: (group: ReviewGroup, card: ReviewCard)? { reviews.board?.find(place) }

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
            if let card = found?.card { NoteSheet(limit: reviews.board?.noteLimit ?? 1000) { note in decide(.fix, card, note: note) } }
        }
    }

    private var gone: some View {
        ContentUnavailableView {
            Label("Bu video değişti ya da kaldırıldı", systemImage: "arrow.triangle.2.circlepath")
        } actions: {
            if let newer = reviews.board?.newest(of: place.story) {
                Button("Yeni videoyu aç") { reviews.path = [newer] }.buttonStyle(ReviewButton(fill: .white, ink: .black)).fixedSize().padding(.top, 12)
            }
        }
    }

    private func footer(_ group: ReviewGroup, _ card: ReviewCard) -> some View {
        VStack(spacing: 10) {
            if let refusal = reviews.refusal {
                Label(refusal, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(.orange).multilineTextAlignment(.leading)
            }
            if !card.note.isEmpty {
                Text("Notun: \(card.note)").font(.footnote).foregroundStyle(.secondary).lineLimit(3).frame(maxWidth: .infinity, alignment: .leading)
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
                    Button("Çöpe at", role: .destructive) { decide(.trash, card) }
                    Button("Vazgeç", role: .cancel) {}
                }
            Button("Düzelt") { isWritingNote = true }.buttonStyle(ReviewButton(fill: .white.opacity(0.14), ink: .white))
            Button("Onayla") { decide(.approve, card) }.buttonStyle(ReviewButton(fill: .white, ink: .black))
        }
    }

    private func decided(_ group: ReviewGroup, _ card: ReviewCard) -> some View {
        HStack {
            Label(group.label, systemImage: group.symbol).font(.body.weight(.medium)).frame(minHeight: 48)
            Spacer()
            if card.undoable {
                Button("Geri al") { decide(.undo, card) }.buttonStyle(ReviewButton(fill: .white.opacity(0.14), ink: .white)).fixedSize()
            }
        }
    }

    private func play(_ video: MediaItem) { conversation.player.play(video, from: reviews.library) }

    private func decide(_ decision: ReviewDecision, _ card: ReviewCard, note: String = "") {
        Task {
            let counts = await reviews.decide(decision, card, note: note)
            AccessibilityNotification.Announcement(counts ? decision.group.label : reviews.refusal ?? "").post()
        }
    }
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

private extension ReviewGroup {
    var label: String {
        switch self {
        case .waiting: "Onay bekliyor"
        case .approved: "Onaylandı"
        case .fix: "Düzeltilecek"
        case .trash: "Çöpe atıldı"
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
