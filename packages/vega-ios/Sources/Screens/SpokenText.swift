import SwiftUI

/// A line of Vega's that appears word by word: at the pace of its voice in a call, faster when nothing is heard.
struct SpokenText: View {
    let line: Line
    let conversation: Conversation
    @State private var progress = Reveal(shown: 0, rest: 0)
    @State private var written = 0
    @State private var end = Date.now
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// Letters a second of Vega's voice, and of a text nobody reads out.
    private static let voicePace = 15.0
    private static let readingPace = 90.0
    private static let voiceDelay = Duration.milliseconds(1200)

    private var isVoiced: Bool { conversation.isInCall && !conversation.isSpeakerOff && conversation.voiceProblem == nil }

    var body: some View {
        Text(line.text)
            .textRenderer(WordReveal(progress: progress))
            .task(id: line.text) { await reveal() }
    }

    private func reveal() async {
        guard !reduceMotion else { return conversation.arrived(line.id) }
        if isVoiced, written == 0 { await wait(until: { conversation.isVegaAudible }, atMost: Self.voiceDelay) }
        let added = Double(max(0, line.text.count - written))
        written = line.text.count
        let duration = max(0, end.timeIntervalSinceNow) + added / (isVoiced ? Self.voicePace : Self.readingPace)
        end = .now + duration
        withAnimation(.linear(duration: duration)) { progress.shown = Double(written) + WordReveal.edge }
        if conversation.isVegaAudible {
            await wait(until: { !conversation.isVegaAudible }, atMost: .seconds(duration))
        } else {
            try? await Task.sleep(for: .seconds(duration))
        }
        guard !Task.isCancelled, line.final else { return }
        // What the voice left out is shown once it is silent.
        withAnimation(.easeOut(duration: 0.4)) { progress.rest = 1 }
        try? await Task.sleep(for: .milliseconds(450))
        if !Task.isCancelled { conversation.arrived(line.id) }
    }

    private func wait(until isMet: () -> Bool, atMost limit: Duration) async {
        let deadline = ContinuousClock.now + limit
        while !Task.isCancelled, !isMet(), ContinuousClock.now < deadline { try? await Task.sleep(for: .milliseconds(100)) }
    }
}

private struct Reveal: Equatable {
    var shown: Double
    var rest: Double
}

private struct WordReveal: TextRenderer {
    /// How many letters fade in at once.
    static let edge = 9.0

    var progress: Reveal

    var animatableData: AnimatablePair<Double, Double> {
        get { AnimatablePair(progress.shown, progress.rest) }
        set { progress = Reveal(shown: newValue.first, rest: newValue.second) }
    }

    func draw(layout: Text.Layout, in context: inout GraphicsContext) {
        var position = 0.0
        for line in layout {
            for run in line {
                for glyph in run {
                    let written = min(max((progress.shown - position) / Self.edge, 0), 1)
                    let opacity = max(written, progress.rest)
                    position += 1
                    guard opacity < 1 else { context.draw(glyph); continue }
                    guard opacity > 0 else { continue }
                    var soft = context
                    soft.opacity = opacity
                    soft.addFilter(.blur(radius: 3 * (1 - opacity)))
                    soft.draw(glyph)
                }
            }
        }
    }
}
